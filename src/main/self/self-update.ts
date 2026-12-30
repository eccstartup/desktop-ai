/**
 * 第 5–6 层代码演化的候选审查与自我更新。
 *
 * 自动演化任务仍然只在受信任仓库的独立工作树里改动和验证；这里把
 * 「验证通过 → 合并候选 → 自签名构建 → 交给独立更新器 / 版本监督者」
 * 这条宿主侧的收尾路径显式化，供界面审查和（用户开启后）自动完成。
 *
 * 权限边界：
 * - 只有用户登记的受信任仓库、且候选确实是宿主创建的工作树里的提交才会被合并；
 * - 合并前主工作区必须干净；冲突会中止合并并保留候选现场；
 * - 自我更新只调用宿主固定的命令白名单（npm version / typecheck / dist），
 *   模型不能追加命令，也不经过模型提示词；
 * - 改动签名、构建、权限策略等安全边界文件时，自动更新一律停下；
 *   界面人工点「构建并更新」也必须显式确认后才能继续；
 * - 构建使用仓库现有的本地固定自签名，不推送、不发布、不改变签名身份。
 */

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type {
  EvolutionAbandonResult,
  EvolutionCandidateDetail,
  EvolutionCandidateSnapshot,
  EvolutionCandidateSummary,
  EvolutionMergeResult,
  SelfUpdateResult
} from '../../shared/api'
import { listAgents } from '../agents/identity-registry'
import { trustedRootFor } from '../code/trust'
import { removeEvolutionWorktree } from '../code/worktree'
import { dataPath, getSettings, readDataJson, writeDataJson } from '../store'
import { desktopSelfStore } from './desktop-self'
import { EvolutionManager, type SelfEvolutionRecord } from '../../../vendor/zhiliao-core/src/self/index'
import {
  installUpdateViaSupervisor,
  sha256File
} from '../updater'
import { prepareDesktopUpdateHandoff } from './update-handoff'
import { stopSupervisorBridge, type SupervisorInstallResult } from './supervisor-bridge'

const STATE_FILE = 'self-update-state.json'
const MAX_UPDATES = 30
const PATCH_LIMIT = 200_000
const DEFAULT_BUILD_TIMEOUT_MS = 30 * 60_000
const DEFAULT_VERIFY_TIMEOUT_MS = 5 * 60_000

/**
 * 自我更新唯一允许的宿主命令。界面和调度器都不能追加其他命令；
 * 需要更多步骤时应扩展这里的白名单并走代码审查。
 */
export const SELF_UPDATE_COMMANDS = {
  versionBump: { command: 'npm', args: ['version', 'patch', '--no-git-tag-version'] },
  typecheck: { command: 'npm', args: ['run', 'typecheck'] },
  build: { command: 'npm', args: ['run', 'dist'] }
} as const

/**
 * 修改这些路径意味着改变签名、构建、更新或权限边界，不能由自动自我更新应用。
 * 运行时代码（src、test、docs、vendor 内核源码）不在此列，可以在验证后更新。
 */
export const SELF_UPDATE_PROTECTED_PATHS = [
  '.signing',
  'build',
  'electron-builder.yml',
  'package.json',
  'package-lock.json',
  'scripts/adhoc-sign.sh',
  'scripts/notarize.sh',
  'scripts/package.sh',
  'scripts/release-mac.sh',
  'scripts/build-supervisor.mjs',
  'scripts/build-desktop-helper.sh',
  'scripts/supervisor',
  'src/main/agents/permission-profiles.ts',
  'src/main/agent/policy.ts',
  'src/main/agent/task-policy.ts',
  'src/main/extensions',
  'src/main/updater.ts',
  'src/main/self/supervisor-bridge.ts',
  'src/main/self/evolution-candidates.ts',
  'vendor/zhiliao-core/src/runtime/sandbox.ts',
  'vendor/zhiliao-core/src/runtime/extension-guard-source.ts',
  'vendor/zhiliao-core/src/extensions/types.ts'
]

interface MergeRecord {
  mergedAt: number
  mergeCommit?: string
  repoRoot?: string
}

interface UpdateRecord {
  at: number
  agentId: string
  evolutionId: string
  ok: boolean
  stage?: string
  version?: string
  reason?: string
  dmgPath?: string
  logFile?: string
}

interface SelfUpdateStateFile {
  formatVersion: 1
  merges: Record<string, MergeRecord>
  updates: UpdateRecord[]
}

export interface CommandResult {
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
}

export interface SelfUpdateDeps {
  /** 测试注入；默认用 node:child_process.spawn 在仓库中直接执行（不经 shell）。 */
  runCommand?: (
    command: string,
    args: string[],
    options: { cwd: string; timeoutMs?: number; onOutput?: (chunk: string) => void }
  ) => Promise<CommandResult>
  /** 测试注入；默认交给独立更新器 / 版本监督者。 */
  install?: (dmgPath: string, version: string, digest: string) => Promise<SupervisorInstallResult>
  /** 测试注入；默认通知监督者桥接层这次退出是更新。 */
  stopForUpdate?: (reason: 'update') => void
  /** 测试注入；默认读取当前运行应用版本。 */
  appVersion?: () => string
  now?: () => number
  /** 测试注入；默认写桌面交接状态。 */
  prepareHandoff?: (input: {
    version: string
    commit?: string
    branch?: string
    worktree?: string
    expectedChange?: string
  }) => void
}

function key(agentId: string, evolutionId: string): string {
  return `${agentId}:${evolutionId}`
}

function stateFile(): SelfUpdateStateFile {
  const raw = readDataJson<Partial<SelfUpdateStateFile>>(STATE_FILE, {})
  if (raw && raw.formatVersion === 1 && raw.merges && typeof raw.merges === 'object') {
    return {
      formatVersion: 1,
      merges: { ...raw.merges },
      updates: Array.isArray(raw.updates) ? [...raw.updates].slice(0, MAX_UPDATES) : []
    }
  }
  return { formatVersion: 1, merges: {}, updates: [] }
}

function saveState(state: SelfUpdateStateFile): void {
  writeDataJson(STATE_FILE, {
    formatVersion: 1,
    merges: state.merges,
    updates: state.updates.slice(0, MAX_UPDATES)
  })
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 20_000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
        else
          resolve({
            ok: false,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? error.message ?? '')
          })
      }
    )
  })
}

function defaultRunCommand(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number; onOutput?: (chunk: string) => void }
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const kill = (signal: NodeJS.Signals): void => {
      try {
        if (child.pid) process.kill(-child.pid, signal)
      } catch {
        try {
          child.kill(signal)
        } catch {
          /* 进程已退出 */
        }
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), 5_000)
    }, options.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS)
    child.stdout?.on('data', (chunk) => {
      const text = String(chunk)
      stdout += text
      options.onOutput?.(text)
    })
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk)
      stderr += text
      options.onOutput?.(text)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({
        ok: false,
        exitCode: null,
        stdout,
        stderr: `${stderr}${error.message}`,
        ...(timedOut ? { timedOut } : {})
      })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code,
        stdout,
        stderr,
        ...(timedOut ? { timedOut } : {})
      })
    })
  })
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function canonical(target: string): string {
  try {
    return fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function isProtected(file: string): boolean {
  const normalized = file.replace(/\\/g, '/')
  return SELF_UPDATE_PROTECTED_PATHS.some(
    (entry) => normalized === entry || normalized.startsWith(`${entry}/`)
  )
}

function canReadPackageName(repoRoot: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      name?: unknown
      version?: unknown
    }
    return typeof raw.name === 'string' ? raw.name : undefined
  } catch {
    return undefined
  }
}

function packageVersion(repoRoot: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof raw.version === 'string' ? raw.version : undefined
  } catch {
    return undefined
  }
}

function compareSemver(a: string, b: string): number {
  const parse = (value: string): number[] => {
    const main = value.split('-')[0] ?? ''
    return main.split('.').map((part) => {
      const n = Number.parseInt(part, 10)
      return Number.isFinite(n) ? n : 0
    })
  }
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

async function candidateFiles(
  repoRoot: string,
  commit: string
): Promise<{ files: string[]; additions: number; deletions: number }> {
  const result = await runGit(repoRoot, ['show', '--numstat', '--format=', '--no-renames', commit])
  if (!result.ok) return { files: [], additions: 0, deletions: 0 }
  const files: string[] = []
  let additions = 0
  let deletions = 0
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue
    const [added, removed, ...rest] = line.split('\t')
    const file = rest.join('\t').trim()
    if (!file) continue
    files.push(file)
    additions += Number.parseInt(added ?? '', 10) || 0
    deletions += Number.parseInt(removed ?? '', 10) || 0
  }
  return { files, additions, deletions }
}

interface Located {
  record: SelfEvolutionRecord
  repoRoot: string
  worktree?: string
  reason?: string
}

async function locateCandidate(agentId: string, evolutionId: string): Promise<Located | undefined> {
  const store = desktopSelfStore(agentId)
  if (!store.exists()) return undefined
  const read = store.read()
  if (!read.ok) return undefined
  const record = read.state.evolutions.find((item) => item.id === evolutionId)
  if (!record) return undefined
  const commit = record.candidate?.commit
  if (!commit) return { record, repoRoot: '', reason: '演化目标还没有候选提交' }
  const worktree = record.candidate?.worktree
  if (!worktree) return { record, repoRoot: '', reason: '候选没有记录工作树位置' }
  const realWorktree = canonical(worktree)
  const worktreeBase = canonical(dataPath('evolution-worktrees'))
  if (!isInside(worktreeBase, realWorktree)) {
    return { record, repoRoot: '', reason: '候选目录不是宿主创建的演化工作树' }
  }
  const repoRoot = trustedRootFor(realWorktree)
  if (!repoRoot) return { record, repoRoot: '', reason: '候选所在仓库未被登记为受信任仓库' }
  if (!fs.existsSync(realWorktree)) {
    return { record, repoRoot, worktree: realWorktree, reason: '候选工作树不存在（可能已被清理）' }
  }
  const head = await runGit(realWorktree, ['rev-parse', 'HEAD'])
  if (!head.ok || head.stdout.trim() !== commit) {
    return { record, repoRoot, worktree: realWorktree, reason: '候选工作树的 HEAD 与记录不一致' }
  }
  return { record, repoRoot, worktree: realWorktree }
}

async function mergedInfo(
  repoRoot: string,
  commit: string
): Promise<{ merged: boolean; mergeCommit?: string }> {
  if (!repoRoot) return { merged: false }
  const ancestor = await runGit(repoRoot, ['merge-base', '--is-ancestor', commit, 'HEAD'])
  if (!ancestor.ok) return { merged: false }
  const head = await runGit(repoRoot, ['rev-parse', 'HEAD'])
  return { merged: true, ...(head.ok ? { mergeCommit: head.stdout.trim() } : {}) }
}

function summaryFrom(
  agentId: string,
  record: SelfEvolutionRecord,
  repoRoot: string,
  worktree: string | undefined,
  files: { files: string[]; additions: number; deletions: number },
  merged: { merged: boolean; mergeCommit?: string },
  saved: MergeRecord | undefined,
  reason: string | undefined
): EvolutionCandidateSummary {
  const protectedFiles = files.files.filter(isProtected)
  const commit = record.candidate?.commit ?? ''
  return {
    agentId,
    evolutionId: record.id,
    title: record.title,
    rung: record.rung,
    status: record.status,
    updatedAt: record.updatedAt,
    commit,
    ...(record.candidate?.branch ? { branch: record.candidate.branch } : {}),
    ...(worktree ? { worktree } : {}),
    ...(repoRoot ? { repoRoot } : {}),
    ...(record.verification ? { verification: record.verification } : {}),
    ...(record.candidate?.expectedChange
      ? { expectedChange: record.candidate.expectedChange }
      : {}),
    acceptanceCriteria: [...record.acceptanceCriteria],
    files: [...files.files],
    additions: files.additions,
    deletions: files.deletions,
    protectedFiles,
    merged: merged.merged,
    ...(saved?.mergedAt ? { mergedAt: saved.mergedAt } : {}),
    ...(merged.mergeCommit || saved?.mergeCommit
      ? { mergeCommit: merged.mergeCommit ?? saved?.mergeCommit }
      : {}),
    selfRepo: repoRoot ? canReadPackageName(repoRoot) === 'zhiliao' : false,
    mergeable: !reason && !merged.merged && Boolean(repoRoot),
    ...(reason ? { reason } : {})
  }
}

/** 列出所有身份或指定身份的代码演化候选（第 5–6 层有候选提交的演化目标）。 */
export async function listEvolutionCandidates(agentId?: string): Promise<EvolutionCandidateSnapshot> {
  const state = stateFile()
  const agentIds = agentId
    ? [agentId]
    : listAgents()
        .map((agent) => agent.id)
        .filter(Boolean)
  const candidates: EvolutionCandidateSummary[] = []
  for (const id of agentIds) {
    const store = desktopSelfStore(id)
    if (!store.exists()) continue
    const read = store.read()
    if (!read.ok) continue
    for (const record of read.state.evolutions) {
      if (!record.candidate?.commit) continue
      const located = await locateCandidate(id, record.id)
      if (!located) continue
      const files = located.repoRoot
        ? await candidateFiles(located.repoRoot, record.candidate.commit)
        : { files: [], additions: 0, deletions: 0 }
      const merged = await mergedInfo(located.repoRoot, record.candidate.commit)
      candidates.push(
        summaryFrom(
          id,
          record,
          located.repoRoot,
          located.worktree,
          files,
          merged,
          state.merges[key(id, record.id)],
          located.reason
        )
      )
    }
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt)
  return { candidates }
}

/** 读取一个候选的差异与验证结果。 */
export async function reviewEvolutionCandidate(
  agentId: string,
  evolutionId: string
): Promise<EvolutionCandidateDetail | { ok: false; error: string }> {
  const located = await locateCandidate(agentId, evolutionId)
  if (!located) return { ok: false, error: '没有找到这个演化候选' }
  const commit = located.record.candidate?.commit ?? ''
  if (!located.repoRoot || !commit) {
    return { ok: false, error: located.reason ?? '候选缺少仓库或提交' }
  }
  const state = stateFile()
  const files = await candidateFiles(located.repoRoot, commit)
  const merged = await mergedInfo(located.repoRoot, commit)
  const patchResult = await runGit(located.repoRoot, [
    'show',
    '--stat',
    '--patch',
    '--format=',
    '--no-renames',
    commit
  ])
  const fullPatch = patchResult.ok ? patchResult.stdout : ''
  const patchTruncated = fullPatch.length > PATCH_LIMIT
  return {
    ...summaryFrom(
      agentId,
      located.record,
      located.repoRoot,
      located.worktree,
      files,
      merged,
      state.merges[key(agentId, evolutionId)],
      located.reason
    ),
    patch: patchTruncated ? fullPatch.slice(0, PATCH_LIMIT) : fullPatch,
    patchTruncated
  }
}

/**
 * 把已验证的候选提交合并到受信任仓库的主工作区。
 * 不推送、不覆盖未提交改动；冲突时中止合并并保留候选工作树。
 */
export async function mergeEvolutionCandidate(
  agentId: string,
  evolutionId: string,
  deps: SelfUpdateDeps = {}
): Promise<EvolutionMergeResult> {
  const located = await locateCandidate(agentId, evolutionId)
  if (!located) return { ok: false, error: '没有找到这个演化候选' }
  if (located.reason || !located.repoRoot || !located.record.candidate?.commit) {
    return { ok: false, error: located.reason ?? '候选不完整' }
  }
  const commit = located.record.candidate.commit
  const repoRoot = located.repoRoot
  const already = await mergedInfo(repoRoot, commit)
  if (already.merged) {
    return { ok: true, merged: true, ...(already.mergeCommit ? { mergeCommit: already.mergeCommit } : {}) }
  }
  const status = await runGit(repoRoot, ['status', '--porcelain'])
  if (!status.ok) return { ok: false, error: status.stderr.trim() || '无法读取主工作区状态' }
  if (status.stdout.trim()) {
    return { ok: false, error: '主工作区有未提交改动，先提交或暂存后再合并候选' }
  }
  const title = located.record.title.slice(0, 120)
  const merged = await runGit(
    repoRoot,
    ['merge', '--no-ff', '--no-edit', '-m', `zhiliao: 合并演化候选 ${title}`, commit],
    60_000
  )
  if (!merged.ok) {
    await runGit(repoRoot, ['merge', '--abort'])
    return { ok: false, error: merged.stderr.trim() || merged.stdout.trim() || '合并候选失败' }
  }
  const head = await runGit(repoRoot, ['rev-parse', 'HEAD'])
  const mergeCommit = head.ok ? head.stdout.trim() : undefined
  const state = stateFile()
  state.merges[key(agentId, evolutionId)] = {
    mergedAt: (deps.now ?? Date.now)(),
    ...(mergeCommit ? { mergeCommit } : {}),
    repoRoot
  }
  saveState(state)
  return { ok: true, merged: true, ...(mergeCommit ? { mergeCommit } : {}) }
}

/**
 * 放弃候选：清理宿主创建的独立工作树和分支，并标记演化目标放弃。
 * 已合并进主工作区的候选不能从这里回退，避免静默改动用户代码。
 */
export async function abandonEvolutionCandidate(
  agentId: string,
  evolutionId: string,
  reason = '用户放弃候选'
): Promise<EvolutionAbandonResult> {
  const located = await locateCandidate(agentId, evolutionId)
  if (!located) return { ok: false, error: '没有找到这个演化候选' }
  const commit = located.record.candidate?.commit
  if (located.repoRoot && commit) {
    const already = await mergedInfo(located.repoRoot, commit)
    if (already.merged) {
      return { ok: false, error: '候选已经合并进主工作区，不能直接放弃；请在仓库中回退对应提交' }
    }
  }
  if (located.worktree && fs.existsSync(located.worktree)) {
    const removed = await removeEvolutionWorktree(located.worktree)
    if (!removed.ok) return { ok: false, error: removed.error ?? '清理候选工作树失败' }
  }
  if (located.repoRoot && located.record.candidate?.branch) {
    await runGit(located.repoRoot, ['branch', '-D', located.record.candidate.branch])
  }
  try {
    const manager = new EvolutionManager({ store: desktopSelfStore(agentId) })
    manager.abandonEvolution(evolutionId, reason)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  const state = stateFile()
  if (state.merges[key(agentId, evolutionId)]) {
    delete state.merges[key(agentId, evolutionId)]
    saveState(state)
  }
  return { ok: true }
}

let selfUpdateRunning = false

/**
 * 从候选完成一次受控自我更新：
 * 合并 → 确认版本提升 → 类型检查 → 自签名构建 → 交给独立更新器 / 监督者。
 *
 * 命令、保护路径与版本提升都由宿主决定；模型没有追加命令的入口。
 */
export async function selfUpdateFromCandidate(
  agentId: string,
  evolutionId: string,
  options: { approveProtected?: boolean; deps?: SelfUpdateDeps } = {}
): Promise<SelfUpdateResult> {
  const deps = options.deps ?? {}
  const now = deps.now ?? (() => Date.now())
  if (selfUpdateRunning) {
    return { ok: false, stage: 'validate', reason: '另一个自我更新正在进行' }
  }
  selfUpdateRunning = true
  let updateRecord: UpdateRecord | undefined
  try {
    const located = await locateCandidate(agentId, evolutionId)
    if (!located) return { ok: false, stage: 'validate', reason: '没有找到这个演化候选' }
    if (located.reason || !located.repoRoot || !located.record.candidate?.commit) {
      return { ok: false, stage: 'validate', reason: located.reason ?? '候选不完整' }
    }
    const commit = located.record.candidate.commit
    const repoRoot = located.repoRoot
    if (canReadPackageName(repoRoot) !== 'zhiliao') {
      return {
        ok: false,
        stage: 'validate',
        reason: '这个候选所属仓库不是知了自身源码仓库，只提供合并 / 放弃，不自动更新应用'
      }
    }
    const files = await candidateFiles(repoRoot, commit)
    const protectedFiles = files.files.filter(isProtected)
    if (protectedFiles.length && options.approveProtected !== true) {
      return {
        ok: false,
        stage: 'validate',
        reason: `候选修改了签名 / 构建 / 权限边界文件，需要人工审查并显式确认：${protectedFiles.join('、')}`,
        protectedFiles
      }
    }
    const merged = await mergeEvolutionCandidate(agentId, evolutionId, deps)
    if (!merged.ok) {
      return { ok: false, stage: 'merge', reason: merged.error ?? '合并候选失败' }
    }
    const run = deps.runCommand ?? defaultRunCommand
    const currentVersion = deps.appVersion ? deps.appVersion() : app.getVersion()
    let version = packageVersion(repoRoot) ?? ''
    if (!version) return { ok: false, stage: 'version', reason: '仓库 package.json 缺少版本号' }
    if (compareSemver(version, currentVersion) <= 0) {
      const bump = await run(SELF_UPDATE_COMMANDS.versionBump.command, [
        ...SELF_UPDATE_COMMANDS.versionBump.args
      ], { cwd: repoRoot, timeoutMs: 120_000 })
      if (!bump.ok) {
        updateRecord = { at: now(), agentId, evolutionId, ok: false, stage: 'version', reason: '提升版本号失败' }
        return {
          ok: false,
          stage: 'version',
          reason: `提升版本号失败：${(bump.stderr || bump.stdout).trim().slice(-500)}`
        }
      }
      version = packageVersion(repoRoot) ?? ''
      if (!version) return { ok: false, stage: 'version', reason: '提升版本号后无法读取版本' }
      const stageFiles = ['package.json']
      if (fs.existsSync(path.join(repoRoot, 'package-lock.json'))) stageFiles.push('package-lock.json')
      const add = await runGit(repoRoot, ['add', ...stageFiles])
      const commitBump = add.ok
        ? await runGit(repoRoot, ['commit', '-m', `zhiliao: 自我更新版本 ${version}`])
        : { ok: false }
      if (!add.ok || !commitBump.ok) {
        return { ok: false, stage: 'version', version, reason: '提升版本号后提交失败' }
      }
    }
    const verify = await run(SELF_UPDATE_COMMANDS.typecheck.command, [
      ...SELF_UPDATE_COMMANDS.typecheck.args
    ], { cwd: repoRoot, timeoutMs: DEFAULT_VERIFY_TIMEOUT_MS })
    if (!verify.ok) {
      updateRecord = { at: now(), agentId, evolutionId, ok: false, stage: 'verify', version, reason: '类型检查失败' }
      return {
        ok: false,
        stage: 'verify',
        version,
        reason: `类型检查失败：${(verify.stderr || verify.stdout).trim().slice(-800)}`
      }
    }
    const logDir = dataPath('self-update')
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 })
    const logFile = path.join(logDir, `build-${now()}.log`)
    const fd = fs.openSync(logFile, 'a', 0o600)
    let build: CommandResult
    try {
      build = await run(
        SELF_UPDATE_COMMANDS.build.command,
        [...SELF_UPDATE_COMMANDS.build.args],
        {
          cwd: repoRoot,
          timeoutMs: DEFAULT_BUILD_TIMEOUT_MS,
          onOutput: (chunk) => {
            try {
              fs.writeSync(fd, chunk)
            } catch {
              /* 日志写失败不影响构建 */
            }
          }
        }
      )
    } finally {
      fs.closeSync(fd)
    }
    if (!build.ok) {
      updateRecord = { at: now(), agentId, evolutionId, ok: false, stage: 'build', version, reason: '自签名构建失败', logFile }
      return {
        ok: false,
        stage: 'build',
        version,
        logFile,
        reason: `自签名构建失败：${(build.stderr || build.stdout).trim().slice(-800)}`
      }
    }
    const dmgPath = path.join(repoRoot, 'dist', `zhiliao-${version}-arm64.dmg`)
    if (!fs.existsSync(dmgPath)) {
      updateRecord = { at: now(), agentId, evolutionId, ok: false, stage: 'build', version, reason: '构建完成但没有找到安装包', logFile }
      return { ok: false, stage: 'build', version, logFile, reason: `构建完成但没有找到安装包：${dmgPath}` }
    }
    const digest = await sha256File(dmgPath)
    try {
      if (deps.prepareHandoff) {
        deps.prepareHandoff({
          version,
          commit,
          ...(located.record.candidate?.branch ? { branch: located.record.candidate.branch } : {}),
          ...(located.worktree ? { worktree: located.worktree } : {}),
          ...(located.record.candidate?.expectedChange || located.record.title
            ? { expectedChange: located.record.candidate?.expectedChange ?? located.record.title }
            : {})
        })
      } else {
        const prepared = prepareDesktopUpdateHandoff({
          version,
          reason: '知了自己构建并更新',
          commit,
          ...(located.record.candidate?.branch ? { branch: located.record.candidate.branch } : {}),
          ...(located.worktree ? { worktree: located.worktree } : {}),
          ...(located.record.candidate?.expectedChange || located.record.title
            ? { expectedChange: located.record.candidate?.expectedChange ?? located.record.title }
            : {})
        })
        if (!prepared.ok) {
          console.warn('[知了] 自我更新交接未完全写入：', prepared.errors.join('；'))
        }
      }
    } catch (err) {
      console.warn('[知了] 写自我更新交接失败：', err)
    }
    const install = deps.install ?? installUpdateViaSupervisor
    const installed = await install(dmgPath, version, digest)
    if (!installed.ok || !installed.delegated) {
      const reason =
        installed.error ??
        installed.reason ??
        (installed.delegated ? '独立更新器没有完成安装' : '本机还没有安装外部版本监督者')
      updateRecord = { at: now(), agentId, evolutionId, ok: false, stage: 'install', version, reason, dmgPath, logFile }
      return { ok: false, stage: 'install', version, dmgPath, logFile, reason }
    }
    const stop = deps.stopForUpdate ?? ((reason: 'update') => stopSupervisorBridge(reason))
    stop('update')
    updateRecord = { at: now(), agentId, evolutionId, ok: true, stage: 'install', version, dmgPath, logFile }
    return { ok: true, stage: 'install', version, dmgPath, logFile, restarting: true }
  } finally {
    selfUpdateRunning = false
    if (updateRecord) {
      const state = stateFile()
      state.updates = [updateRecord, ...state.updates].slice(0, MAX_UPDATES)
      saveState(state)
    }
  }
}

/**
 * 调度器在候选提交完成后调用：只有用户显式开启「自动完成自我更新」时才继续。
 * 任何失败只记录到 self-update-state.json，不把已完成的演化目标改成失败。
 */
export async function maybeAutoSelfUpdate(
  agentId: string,
  evolutionId: string
): Promise<SelfUpdateResult | undefined> {
  try {
    if (getSettings().selfEvolution.autoUpdate !== true) return undefined
    const located = await locateCandidate(agentId, evolutionId)
    if (!located || located.record.rung < 5) return undefined
    return await selfUpdateFromCandidate(agentId, evolutionId)
  } catch (err) {
    console.warn('[知了] 自动自我更新失败：', err)
    return { ok: false, stage: 'validate', reason: err instanceof Error ? err.message : String(err) }
  }
}

/** 供界面读取最近的自我更新尝试记录。 */
export function selfUpdateHistory(): UpdateRecord[] {
  return [...stateFile().updates]
}
