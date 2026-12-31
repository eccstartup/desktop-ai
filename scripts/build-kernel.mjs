#!/usr/bin/env node
/**
 * 构建应用自带的默认内核 bundle、可写内核源码副本与离线工具链。
 *
 * 产物 out/kernel/：
 *   default/            默认内核 bundle（稳定宿主在没有可用版本槽时回退）
 *   source/             可写内核源码副本（首次启动复制到 userData/kernel/source）
 *   tests/              内核测试用例（与源码一起用于应用内验证）
 *   builder.mjs         应用内构建器
 *   toolchain/          TypeScript、@types/node、Node 26 可执行文件
 *
 * 这些产物随 DMG 附加，使应用在没有任何外部源码仓库 / 全局 npm / Node 的机器上
 * 也能自己编译、验证、签名并切换到新的内核版本。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outRoot = path.join(root, 'out', 'kernel')
const defaultDir = path.join(outRoot, 'default')
const toolchainDir = path.join(outRoot, 'toolchain')
const coreRoot = path.join(root, 'vendor', 'zhiliao-core')
const coreSrc = path.join(coreRoot, 'src')
const coreTests = path.join(coreRoot, 'test')
const coreBuilder = path.join(coreRoot, 'tools', 'kernel-builder.mjs')

/** 与发布基线一致的 Node 26（扩展权限模型需要）。 */
const NODE_VERSION = '26.15.1'
const nodePlatform = process.platform === 'darwin' ? 'darwin' : process.platform
const nodeArch = process.arch === 'arm64' ? 'arm64' : 'x64'
const nodeArchive = `node-v${NODE_VERSION}-${nodePlatform}-${nodeArch}`

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 失败（退出码 ${String(result.status)}）`)
}

/**
 * macOS 的 os.tmpdir() 通常位于 /var（指向 /private/var）符号链接下。
 * 内核扩展沙箱只放行真实路径，Node 在解析入口时却会先读符号链接父目录，
 * 因此构建子进程使用规范化后的临时目录，避免测试因路径形状误失败。
 */
function canonicalTempDir() {
  try {
    return fs.realpathSync(os.tmpdir())
  } catch {
    return os.tmpdir()
  }
}

function walk(dir, prefix = '') {
  const files = []
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(absolute, relative))
    else if (entry.isFile()) files.push(relative)
  }
  return files.sort()
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function ensureNodeBinary() {
  const cacheRoot = path.join(root, '.cache', 'kernel-node')
  const cached = path.join(cacheRoot, nodeArchive, 'bin', 'node')
  if (fs.existsSync(cached)) return { binary: cached, license: path.join(cacheRoot, nodeArchive, 'LICENSE') }
  // 当前进程本身就是满足基线的官方 Node 二进制时（例如 CI 的 Node 26），直接复用。
  try {
    const current = fs.realpathSync(process.execPath)
    const version = spawnSync(current, ['-p', 'process.version'], { encoding: 'utf8' }).stdout.trim()
    if (version === `v${NODE_VERSION}` && !current.includes('/Cellar/')) {
      return { binary: current, license: undefined }
    }
  } catch {
    /* 继续下载 */
  }
  fs.mkdirSync(cacheRoot, { recursive: true })
  const archive = path.join(cacheRoot, `${nodeArchive}.tar.xz`)
  if (!fs.existsSync(archive)) {
    console.log(`[build-kernel] 下载 Node v${NODE_VERSION} 工具链（${nodePlatform}-${nodeArch}）…`)
    run('curl', ['-fsSL', '--retry', '3', '-o', archive, `https://nodejs.org/dist/v${NODE_VERSION}/${nodeArchive}.tar.xz`])
  }
  run('tar', ['-xJf', archive, '-C', cacheRoot, `${nodeArchive}/bin/node`, `${nodeArchive}/LICENSE`])
  if (!fs.existsSync(cached)) throw new Error('Node 工具链解压失败')
  return { binary: cached, license: path.join(cacheRoot, nodeArchive, 'LICENSE') }
}

function prepareToolchain() {
  fs.rmSync(toolchainDir, { recursive: true, force: true })
  fs.mkdirSync(path.join(toolchainDir, 'typescript', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(toolchainDir, '@types', 'node'), { recursive: true })
  fs.mkdirSync(path.join(toolchainDir, 'node_modules', 'undici-types'), { recursive: true })
  fs.mkdirSync(path.join(toolchainDir, 'node'), { recursive: true })

  const tsRoot = path.join(root, 'node_modules', 'typescript')
  fs.copyFileSync(path.join(tsRoot, 'package.json'), path.join(toolchainDir, 'typescript', 'package.json'))
  fs.copyFileSync(path.join(tsRoot, 'LICENSE.txt'), path.join(toolchainDir, 'typescript', 'LICENSE.txt'))
  fs.copyFileSync(path.join(tsRoot, 'lib', 'typescript.js'), path.join(toolchainDir, 'typescript', 'lib', 'typescript.js'))
  for (const name of fs.readdirSync(path.join(tsRoot, 'lib'))) {
    if (/^lib\..*\.d\.ts$/.test(name)) {
      fs.copyFileSync(path.join(tsRoot, 'lib', name), path.join(toolchainDir, 'typescript', 'lib', name))
    }
  }

  const nodeTypes = path.join(root, 'node_modules', '@types', 'node')
  fs.cpSync(nodeTypes, path.join(toolchainDir, '@types', 'node'), { recursive: true })
  const undici = path.join(root, 'node_modules', 'undici-types')
  if (fs.existsSync(undici)) {
    fs.cpSync(undici, path.join(toolchainDir, 'node_modules', 'undici-types'), { recursive: true })
  }

  const node = ensureNodeBinary()
  fs.copyFileSync(node.binary, path.join(toolchainDir, 'node', 'node'))
  fs.chmodSync(path.join(toolchainDir, 'node', 'node'), 0o755)
  if (node.license && fs.existsSync(node.license)) {
    fs.copyFileSync(node.license, path.join(toolchainDir, 'node', 'LICENSE'))
  }
  const check = spawnSync(path.join(toolchainDir, 'node', 'node'), ['-p', 'process.version'], { encoding: 'utf8' })
  if (check.status !== 0) throw new Error(`Node 工具链无法运行：${check.stderr}`)
  console.log(`[build-kernel] Node 工具链：${check.stdout.trim()}`)
}

function buildDefaultKernel(nodeBinary) {
  fs.rmSync(defaultDir, { recursive: true, force: true })
  const resultFile = path.join(outRoot, 'default-build-result.json')
  const tmp = canonicalTempDir()
  const run = spawnSync(
    nodeBinary,
    [
      coreBuilder,
      '--source', coreSrc,
      '--out', defaultDir,
      '--typescript', path.join(toolchainDir, 'typescript', 'lib', 'typescript.js'),
      '--type-roots', path.join(toolchainDir, '@types'),
      '--tests', coreTests,
      '--result', resultFile
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }
    }
  )
  if (run.status !== 0) {
    console.error(run.stdout)
    console.error(run.stderr)
    try {
      console.error(fs.readFileSync(resultFile, 'utf8'))
    } catch {
      /* ignore */
    }
    throw new Error('默认内核构建失败')
  }
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
  if (!result.ok) throw new Error('默认内核构建结果无效')
  try {
    fs.unlinkSync(resultFile)
  } catch {
    /* ignore */
  }
  const manifestFile = path.join(defaultDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  manifest.bundled = true
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
  return { manifest, summary: result.summary }
}

function main() {
  fs.mkdirSync(outRoot, { recursive: true })
  prepareToolchain()
  const nodeBinary = path.join(toolchainDir, 'node', 'node')
  const { manifest, summary } = buildDefaultKernel(nodeBinary)

  const sourceOut = path.join(outRoot, 'source')
  fs.rmSync(sourceOut, { recursive: true, force: true })
  fs.cpSync(coreSrc, sourceOut, { recursive: true })
  // 内核仓库自己的 package.json 提供版本号；不复制依赖与构建产物。
  fs.copyFileSync(path.join(coreRoot, 'package.json'), path.join(outRoot, 'source', 'package.json'))
  const testsOut = path.join(outRoot, 'tests')
  fs.rmSync(testsOut, { recursive: true, force: true })
  fs.cpSync(coreTests, testsOut, { recursive: true })
  fs.copyFileSync(coreBuilder, path.join(outRoot, 'builder.mjs'))
  fs.copyFileSync(path.join(coreRoot, 'LICENSE'), path.join(outRoot, 'LICENSE'))

  console.log(
    `[build-kernel] 默认内核 ${manifest.kernelVersion}（${summary.tests.passed}/${summary.tests.total} 测试通过），` +
      `源码、测试、构建器与工具链已输出到 ${outRoot}`
  )
}

main()
