#!/usr/bin/env node
/**
 * 把独立仓库 zhiliao-core 的某个提交同步为桌面端的源码快照。
 *
 *   npm run sync:core                 # 取 origin/main，替换 vendor/zhiliao-core
 *   npm run sync:core -- --ref <ref>  # 指定分支、标签或提交
 *   npm run check:core                # 只校验，不修改文件
 *
 * 核心仓库按以下顺序查找：
 *   ZHILIAO_CORE_DIR → ../zhiliao-core → .cache/zhiliao-core（缺失时自动克隆）。
 * 快照内容等于 `git archive <commit>`；同步记录写在
 * vendor/zhiliao-core.snapshot.json，并更新根 README 里的独立仓库版本。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const snapshotDir = path.join(root, 'vendor', 'zhiliao-core')
const markerPath = path.join(root, 'vendor', 'zhiliao-core.snapshot.json')
const readmePath = path.join(root, 'README.md')
const cacheRepo = path.join(root, '.cache', 'zhiliao-core')
const siblingRepo = path.resolve(root, '..', 'zhiliao-core')
const REPOSITORY = 'https://github.com/eccstartup/zhiliao-core.git'
const SNAPSHOT_VERSION_PATTERN = /（独立仓库版本 `[0-9a-f]{7,40}`/

const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const noFetch = args.includes('--no-fetch')
const noTest = args.includes('--no-test')
const force = args.includes('--force')
let ref = 'origin/main'
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--ref') {
    ref = args[index + 1]
    index += 1
  } else if (args[index].startsWith('--ref=')) {
    ref = args[index].slice('--ref='.length)
  }
}
if (!ref) fail('--ref 需要一个分支、标签或提交')

function fail(message) {
  console.error(`sync-core: ${message}`)
  process.exit(1)
}

function git(cwd, gitArgs) {
  return execFileSync('git', ['-C', cwd, ...gitArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

/** 与 build-kernel 一致：macOS 下用真实临时路径，避免 /var 符号链接触发内核沙箱测试误拒。 */
function canonicalTempEnv() {
  let tmp = os.tmpdir()
  try {
    tmp = fs.realpathSync(tmp)
  } catch {
    /* 保持 os.tmpdir() */
  }
  return { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }
}

function isGitRepository(dir) {
  return fs.existsSync(path.join(dir, '.git'))
}

function findCoreRepository() {
  const configured = process.env.ZHILIAO_CORE_DIR
  if (configured) {
    const dir = path.resolve(configured)
    if (!isGitRepository(dir)) fail(`ZHILIAO_CORE_DIR 不是 Git 仓库：${dir}`)
    return dir
  }
  if (isGitRepository(siblingRepo)) return siblingRepo
  if (isGitRepository(cacheRepo)) return cacheRepo
  if (checkOnly) return null
  fs.mkdirSync(path.dirname(cacheRepo), { recursive: true })
  console.log(`克隆 zhiliao-core 到 ${path.relative(root, cacheRepo)} ...`)
  try {
    execFileSync('git', ['clone', '--quiet', '--filter=blob:none', REPOSITORY, cacheRepo], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    fail(`无法克隆 ${REPOSITORY}：${error.stderr?.toString().trim() ?? error.message}`)
  }
  return cacheRepo
}

function resolveCommit(repo, requested) {
  const hasOriginMain = (() => {
    try {
      git(repo, ['rev-parse', '--verify', '--quiet', 'origin/main^{commit}'])
      return true
    } catch {
      return false
    }
  })()
  const target = requested === 'origin/main' && !hasOriginMain ? 'main' : requested
  try {
    return git(repo, ['rev-parse', '--verify', `${target}^{commit}`])
  } catch {
    fail(`核心仓库里找不到引用 ${target}`)
  }
}

function readMarker() {
  if (!fs.existsSync(markerPath)) return null
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    if (typeof marker.commit !== 'string') throw new Error('缺少 commit')
    return marker
  } catch (error) {
    fail(`快照记录无法读取：${markerPath}（${error.message}）`)
  }
}

function exportArchive(repo, commit, destination) {
  const tarPath = path.join(destination, 'snapshot.tar')
  fs.mkdirSync(destination, { recursive: true })
  git(repo, ['archive', '--format=tar', '--output', tarPath, commit])
  execFileSync('tar', ['-xf', tarPath, '-C', destination], { stdio: ['ignore', 'pipe', 'pipe'] })
  fs.rmSync(tarPath, { force: true })
  return destination
}

/** 上游 .gitignore 里的本地产物不参与快照比对（例如 vendor 里构建出的 dist）。 */
function isLocalArtifact(relative) {
  return (
    relative === 'dist' ||
    relative.startsWith('dist/') ||
    relative === 'node_modules' ||
    relative.startsWith('node_modules/') ||
    relative.endsWith('.tgz') ||
    relative === '.DS_Store' ||
    relative.endsWith('/.DS_Store')
  )
}

function listFiles(dir, prefix = '', files = new Map()) {
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (isLocalArtifact(relative)) continue
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) listFiles(absolute, relative, files)
    else if (entry.isFile()) files.set(relative, absolute)
  }
  return files
}

function compareTrees(exported, snapshot) {
  const expected = listFiles(exported)
  const actual = listFiles(snapshot)
  const issues = []
  for (const [relative, expectedPath] of expected) {
    const actualPath = actual.get(relative)
    if (!actualPath) {
      issues.push(`缺少 ${relative}`)
    } else if (!fs.readFileSync(expectedPath).equals(fs.readFileSync(actualPath))) {
      issues.push(`内容不同 ${relative}`)
    }
  }
  for (const relative of actual.keys()) {
    if (!expected.has(relative)) issues.push(`多余 ${relative}`)
  }
  return issues
}

function withExportedCommit(repo, commit, callback) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-core-snapshot-'))
  try {
    const exported = exportArchive(repo, commit, temporary)
    return callback(exported)
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
}

function checkSnapshot(repo, marker) {
  const issues = []
  const readme = fs.readFileSync(readmePath, 'utf8')
  const shortCommit = marker.commit.slice(0, 7)
  if (!readme.includes(`（独立仓库版本 \`${shortCommit}\``)) {
    issues.push(`README 没有记录独立仓库版本 ${shortCommit}`)
  }
  if (!fs.existsSync(snapshotDir)) {
    issues.push('缺少 vendor/zhiliao-core')
  } else if (repo) {
    let hasCommit = false
    try {
      git(repo, ['cat-file', '-e', `${marker.commit}^{commit}`])
      hasCommit = true
    } catch {
      // 本地仓库还没有这个提交（例如浅克隆或离线），只能校验元数据。
    }
    if (hasCommit) {
      issues.push(...withExportedCommit(repo, marker.commit, (exported) => compareTrees(exported, snapshotDir)))
    } else {
      console.log(`提示：核心仓库里没有提交 ${marker.commit}，跳过逐文件比对`)
    }
  } else {
    console.log('提示：没有找到本地 zhiliao-core 仓库，只校验快照记录与 README 版本')
  }
  if (issues.length > 0) {
    console.error('sync-core: 快照校验失败：')
    for (const issue of issues) console.error(`  - ${issue}`)
    process.exit(1)
  }
  console.log(`sync-core: 快照一致，独立仓库版本 ${shortCommit}（${marker.commit}）`)
}

function updateReadme(commit) {
  const readme = fs.readFileSync(readmePath, 'utf8')
  const shortCommit = commit.slice(0, 7)
  if (!SNAPSHOT_VERSION_PATTERN.test(readme)) {
    fail('README 里找不到「（独立仓库版本 `…`）」标记，未修改任何文件')
  }
  return readme.replace(SNAPSHOT_VERSION_PATTERN, `（独立仓库版本 \`${shortCommit}\``)
}

function replaceSnapshot(exported) {
  fs.mkdirSync(path.dirname(snapshotDir), { recursive: true })
  const backup = `${snapshotDir}.sync-old-${process.pid}`
  const hadSnapshot = fs.existsSync(snapshotDir)
  if (hadSnapshot) fs.renameSync(snapshotDir, backup)
  try {
    fs.renameSync(exported, snapshotDir)
  } catch (error) {
    if (hadSnapshot && fs.existsSync(backup)) fs.renameSync(backup, snapshotDir)
    throw error
  }
  if (hadSnapshot) fs.rmSync(backup, { recursive: true, force: true })
}

function runCoreTests() {
  const typescript = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!fs.existsSync(typescript)) {
    console.warn('sync-core: 没找到根目录的 TypeScript，跳过内核构建与测试（npm install 后可重跑 --force）')
    return
  }
  console.log('构建并测试内核快照 ...')
  execFileSync(process.execPath, [typescript, '-p', path.join(snapshotDir, 'tsconfig.json')], {
    cwd: snapshotDir,
    stdio: 'inherit'
  })
  const testDir = path.join(snapshotDir, 'test')
  const tests = fs
    .readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => path.join('test', name))
  execFileSync(process.execPath, ['--test', ...tests], {
    cwd: snapshotDir,
    stdio: 'inherit',
    env: canonicalTempEnv()
  })
}

const repo = findCoreRepository()
const marker = readMarker()

if (checkOnly) {
  if (!marker) fail(`缺少快照记录 ${markerPath}，先运行 npm run sync:core`)
  checkSnapshot(repo, marker)
  process.exit(0)
}

if (!repo) fail('找不到 zhiliao-core 仓库')
if (!noFetch) {
  try {
    execFileSync('git', ['-C', repo, 'fetch', '--quiet', 'origin'], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    console.warn(`sync-core: 拉取远程引用失败，使用本地已有引用（${error.stderr?.toString().trim() || error.message}）`)
  }
}

const commit = resolveCommit(repo, ref)
const shortCommit = commit.slice(0, 7)
if (marker?.commit === commit && !force) {
  checkSnapshot(repo, marker)
  console.log('sync-core: 已是最新快照')
  process.exit(0)
}

const nextReadme = updateReadme(commit)
if (marker?.commit && marker.commit !== commit) {
  try {
    const log = git(repo, ['log', '--oneline', `${marker.commit}..${commit}`])
    if (log) console.log(`新增提交：\n${log}`)
    const stat = git(repo, ['diff', '--stat', marker.commit, commit])
    if (stat) console.log(stat)
  } catch {
    console.log(`无法在核心仓库里比较旧提交 ${marker.commit}，按新快照整体替换`)
  }
}

withExportedCommit(repo, commit, (exported) => {
  replaceSnapshot(exported)
})
fs.writeFileSync(readmePath, nextReadme)
fs.writeFileSync(
  markerPath,
  `${JSON.stringify(
    {
      repository: REPOSITORY,
      ref,
      commit,
      syncedAt: new Date().toISOString()
    },
    null,
    2
  )}\n`
)

checkSnapshot(repo, readMarker())
console.log(`sync-core: 已同步 ${shortCommit} 到 vendor/zhiliao-core`)
if (!noTest) runCoreTests()
console.log('sync-core: 完成；桌面端集成请再运行 npm run typecheck 和 npm test')
