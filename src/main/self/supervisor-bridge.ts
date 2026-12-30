/**
 * 桌面应用侧的监督者桥接。
 *
 * 应用不拥有版本选择权：如果由外部监督者启动，它会设置
 * ZHILIAO_VERSION_SLOT / ZHILIAO_SUPERVISOR_ROOT。这里负责写启动握手、
 * 周期心跳、before-quit 的 stopping 原因，并提供界面读取版本槽信息的函数。
 *
 * 没有监督者环境（没有 ZHILIAO_VERSION_SLOT）时 startSupervisorBridge 安全 no-op。
 * 读取 state.json 失败时 supervisorInfo() 返回 undefined，界面不应因此报错。
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import {
  SUPERVISOR_PROTOCOL_VERSION,
  parseSupervisorHandshake,
  type SupervisorHandshake,
  type SupervisorStopReason
} from '../../../scripts/supervisor/protocol'
import {
  assertSafeSlotId,
  atomicWriteJson,
  normalizeSha256,
  readJsonFile
} from '../../../scripts/supervisor/fs-utils'
import type { StartupSelfCheckResult } from '../../../vendor/zhiliao-core/src/self/handoff'

export interface SupervisorSlotView {
  id: string
  version: string
  path: string
}

export interface SupervisorCandidateView extends SupervisorSlotView {
  status: string
}

export interface SupervisorRunningView {
  slotId: string
  version?: string
  path?: string
  pid?: number
  role?: string
  startedAt?: number
  kernelCurrent?: string
  kernelStable?: string
  candidate?: string
  retryAt?: number
  awaitingUpdate?: boolean
}

export interface SupervisorInfo {
  root: string
  installed: boolean
  current?: SupervisorSlotView
  stable?: SupervisorSlotView
  candidate?: SupervisorCandidateView
  quarantined: Array<{ id: string; version: string; reason?: string }>
  lastRollbackReason?: string
  running?: SupervisorRunningView
  handshake?: SupervisorHandshake
  observationWindowMs?: number
  maxCandidateFailures?: number
  updatedAt?: number
}

interface KernelStateFile {
  formatVersion?: number
  current?: string
  stable?: string
  candidate?: string
  slots?: Record<
    string,
    { id?: string; version?: string; path?: string; kind?: string; status?: string; failureReason?: string }
  >
  lastRollbackReason?: string
  observationWindowMs?: number
  maxCandidateFailures?: number
  updatedAt?: number
}

interface CurrentFileLike {
  slotId?: string
  version?: string
  path?: string
  pid?: number
  role?: string
  startedAt?: number
  kernelCurrent?: string
  kernelStable?: string
  candidate?: string
  retryAt?: number
  awaitingUpdate?: boolean
}

function supervisorRootDefault(): string {
  try {
    const userData = app.getPath('userData')
    if (userData) return path.join(userData, 'supervisor')
  } catch {
    /* 测试或受限环境 */
  }
  return path.join(os.homedir(), 'Library', 'Application Support', '知了', 'supervisor')
}

/** 当前应用的监督者根目录；ZHILIAO_SUPERVISOR_ROOT 优先。 */
export function supervisorRoot(): string {
  const override = process.env['ZHILIAO_SUPERVISOR_ROOT']
  if (override && override.trim()) return path.resolve(override.trim())
  return supervisorRootDefault()
}

export function isSupervisorInstalled(root: string = supervisorRoot()): boolean {
  try {
    return (
      fs.existsSync(path.join(root, 'state.json')) || fs.existsSync(path.join(root, 'current.json'))
    )
  } catch {
    return false
  }
}

/**
 * 读取监督者版本槽信息（当前 / 上一稳定 / 候选 / 隔离 / 运行中进程）。
 * 没有监督者状态或无法解析时返回 undefined；界面应显示“未启用监督者”而不是报错。
 */
export function supervisorInfo(): SupervisorInfo | undefined {
  const root = supervisorRoot()
  const state = readJsonFile<KernelStateFile>(path.join(root, 'state.json'))
  const runningFile = readJsonFile<CurrentFileLike>(path.join(root, 'current.json'))
  if (!state && !runningFile) return undefined
  const slots = state?.slots ?? {}
  const view = (id?: string): SupervisorSlotView | undefined => {
    if (!id) return undefined
    const slot = slots[id]
    if (!slot || typeof slot.version !== 'string' || typeof slot.path !== 'string') return undefined
    return { id, version: slot.version, path: slot.path }
  }
  const candidateBase = view(state?.candidate)
  const candidateSlot = state?.candidate ? slots[state.candidate] : undefined
  const quarantined = Object.values(slots)
    .filter((slot) => slot.kind === 'quarantined' || slot.status === 'quarantined')
    .map((slot) => ({
      id: String(slot.id ?? ''),
      version: String(slot.version ?? ''),
      ...(slot.failureReason ? { reason: slot.failureReason } : {})
    }))
  let running: SupervisorRunningView | undefined
  if (runningFile && typeof runningFile.slotId === 'string') {
    running = {
      slotId: runningFile.slotId,
      ...(typeof runningFile.version === 'string' ? { version: runningFile.version } : {}),
      ...(typeof runningFile.path === 'string' ? { path: runningFile.path } : {}),
      ...(typeof runningFile.pid === 'number' ? { pid: runningFile.pid } : {}),
      ...(typeof runningFile.role === 'string' ? { role: runningFile.role } : {}),
      ...(typeof runningFile.startedAt === 'number' ? { startedAt: runningFile.startedAt } : {}),
      ...(typeof runningFile.kernelCurrent === 'string'
        ? { kernelCurrent: runningFile.kernelCurrent }
        : {}),
      ...(typeof runningFile.kernelStable === 'string'
        ? { kernelStable: runningFile.kernelStable }
        : {}),
      ...(typeof runningFile.candidate === 'string' ? { candidate: runningFile.candidate } : {}),
      ...(typeof runningFile.retryAt === 'number' ? { retryAt: runningFile.retryAt } : {}),
      ...(runningFile.awaitingUpdate === true ? { awaitingUpdate: true } : {})
    }
  }
  const handshake = running
    ? parseSupervisorHandshake(readJsonFile<unknown>(path.join(root, 'handshake', `${running.slotId}.json`)))
    : undefined
  return {
    root,
    installed: true,
    ...(view(state?.current) ? { current: view(state?.current) } : {}),
    ...(view(state?.stable) ? { stable: view(state?.stable) } : {}),
    ...(candidateBase && candidateSlot
      ? { candidate: { ...candidateBase, status: String(candidateSlot.status ?? 'unknown') } }
      : {}),
    quarantined,
    ...(state?.lastRollbackReason ? { lastRollbackReason: state.lastRollbackReason } : {}),
    ...(running ? { running } : {}),
    ...(handshake ? { handshake } : {}),
    ...(typeof state?.observationWindowMs === 'number'
      ? { observationWindowMs: state.observationWindowMs }
      : {}),
    ...(typeof state?.maxCandidateFailures === 'number'
      ? { maxCandidateFailures: state.maxCandidateFailures }
      : {}),
    ...(typeof state?.updatedAt === 'number' ? { updatedAt: state.updatedAt } : {})
  }
}

/** 始终有返回值，供 IPC / 设置页面直接列出版本槽状态（未启用时 installed=false）。 */
export function supervisorStatus(): SupervisorInfo {
  const info = supervisorInfo()
  return (
    info ?? {
      root: supervisorRoot(),
      installed: false,
      quarantined: []
    }
  )
}

export interface SupervisorBridgeOptions {
  root?: string
  env?: NodeJS.ProcessEnv
  clock?: () => number
  /** 测试 / 宿主传入的自检实现；默认异步加载 runDesktopStartupSelfCheck。 */
  selfCheck?: () => StartupSelfCheckResult | Promise<StartupSelfCheckResult>
  heartbeatMs?: number
  /** 是否自动监听 Electron before-quit；默认 true。 */
  registerAppEvents?: boolean
  logger?: (message: string) => void
}

export interface SupervisorBridge {
  active: boolean
  root?: string
  slot?: string
  /** 启动自检结果写出后完成；无监督者环境下立即完成。 */
  ready: Promise<void>
  stop(reason?: SupervisorStopReason): void
  handshake(): SupervisorHandshake | undefined
}

let activeBridge: SupervisorBridge | undefined
let pendingStopReason: SupervisorStopReason | undefined

/**
 * 预先声明本次退出的原因（例如内核版本槽切换需要监督者在原应用槽上重启）。
 * before-quit 会用这个原因覆盖默认的 shutdown；重启完成后由新进程自然重置。
 */
export function setPendingSupervisorStopReason(reason: SupervisorStopReason | undefined): void {
  pendingStopReason = reason
}

export function pendingSupervisorStopReason(): SupervisorStopReason | undefined {
  return pendingStopReason
}

/** 由宿主在更新 / 退出路径显式停止握手；未由监督者启动时是安全的 no-op。 */
export function stopSupervisorBridge(reason?: SupervisorStopReason): void {
  activeBridge?.stop(reason ?? pendingStopReason ?? 'shutdown')
}

function noopBridge(): SupervisorBridge {
  return {
    active: false,
    ready: Promise.resolve(),
    stop: () => undefined,
    handshake: () => undefined
  }
}

function appVersion(): string {
  try {
    return app.getVersion()
  } catch {
    return '0.0.0'
  }
}

/**
 * 由外部监督者启动时写启动握手：
 *   starting → 自检后 healthy / degraded（verdict 与 rollbackRecommended 来自内核自检）
 * 每 heartbeatMs（默认 15s，10~30s 内）更新 updatedAt / heartbeat；
 * before-quit 时写 phase=stopping 与 stopReason=user。
 *
 * 返回 { stop(reason) }：调用 stop('update' | 'shutdown') 可覆盖 before-quit 的默认原因。
 * 没有 ZHILIAO_VERSION_SLOT 时返回 active=false 的安全 no-op。
 */
export function startSupervisorBridge(options: SupervisorBridgeOptions = {}): SupervisorBridge {
  const env = options.env ?? process.env
  const slot = env['ZHILIAO_VERSION_SLOT']?.trim()
  if (!slot) return noopBridge()
  try {
    assertSafeSlotId(slot)
  } catch {
    options.logger?.(`忽略无效的 ZHILIAO_VERSION_SLOT：${slot}`)
    return noopBridge()
  }
  const rootOverride = options.root ?? env['ZHILIAO_SUPERVISOR_ROOT']?.trim()
  const root = path.resolve(rootOverride || supervisorRootDefault())
  const now = options.clock ?? (() => Date.now())
  const logger = options.logger ?? (() => undefined)
  const version = appVersion()
  const handshakeFile = path.join(root, 'handshake', `${slot}.json`)
  const envHeartbeat = Number(env['ZHILIAO_HANDSHAKE_HEARTBEAT_MS'])
  const heartbeatMs =
    options.heartbeatMs ?? (Number.isFinite(envHeartbeat) && envHeartbeat > 0 ? envHeartbeat : 15_000)

  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let current: SupervisorHandshake = {
    formatVersion: SUPERVISOR_PROTOCOL_VERSION,
    slot,
    pid: process.pid,
    version,
    phase: 'starting',
    verdict: 'pending',
    detail: '应用已启动，启动自检尚未完成',
    rollbackRecommended: false,
    versionFailures: [],
    externalFailures: [],
    degradedReasons: [],
    updatedAt: now(),
    heartbeat: now()
  }

  const write = (): void => {
    try {
      atomicWriteJson(handshakeFile, current)
    } catch (err) {
      logger(`写启动握手失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  write()

  const applySelfCheck = (result: StartupSelfCheckResult): void => {
    if (stopped) return
    current = {
      ...current,
      phase: result.verdict === 'healthy' ? 'healthy' : 'degraded',
      verdict: result.verdict,
      detail: result.detail,
      rollbackRecommended: result.rollbackRecommended,
      versionFailures: [...result.versionFailures],
      externalFailures: [...result.externalFailures],
      degradedReasons: [...result.degradedReasons],
      updatedAt: now(),
      heartbeat: now()
    }
    write()
  }

  const runSelfCheck = async (): Promise<void> => {
    try {
      let result: StartupSelfCheckResult
      if (options.selfCheck) {
        result = await options.selfCheck()
      } else {
        const mod = await import('./startup-check')
        result = mod.runDesktopStartupSelfCheck()
      }
      applySelfCheck(result)
    } catch (err) {
      if (stopped) return
      const detail = `启动自检不可用（只降级，不建议回退版本）：${
        err instanceof Error ? err.message : String(err)
      }`
      current = {
        ...current,
        phase: 'degraded',
        verdict: 'degraded',
        detail,
        rollbackRecommended: false,
        versionFailures: [],
        externalFailures: [detail],
        degradedReasons: [detail],
        updatedAt: now(),
        heartbeat: now()
      }
      write()
    }
  }

  const ready = runSelfCheck()
  // 心跳在 starting 阶段就开始：启动自检再慢，监督者也能看到进程仍在更新握手。
  timer = setInterval(() => {
    if (stopped) return
    const at = now()
    current = { ...current, updatedAt: at, heartbeat: at }
    write()
  }, Math.max(100, heartbeatMs))
  timer.unref?.()

  const stop = (reason: SupervisorStopReason = 'shutdown'): void => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    const at = now()
    current = {
      ...current,
      phase: 'stopping',
      stopReason: reason,
      updatedAt: at,
      heartbeat: at
    }
    write()
  }

  let appListener: (() => void) | undefined
  if (options.registerAppEvents !== false) {
    try {
      appListener = () => stop('user')
      app.on('before-quit', appListener)
    } catch {
      appListener = undefined
    }
  }

  const bridge: SupervisorBridge = {
    active: true,
    root,
    slot,
    ready,
    stop: (reason?: SupervisorStopReason) => {
      if (appListener) {
        try {
          if (typeof app.removeListener === 'function') app.removeListener('before-quit', appListener)
        } catch {
          /* ignore */
        }
        appListener = undefined
      }
      stop(reason)
    },
    handshake: () => structuredClone(current)
  }
  activeBridge = bridge
  return bridge
}

export interface SupervisorInstallResult {
  ok: boolean
  delegated: boolean
  error?: string
  reason?: string
  slotId?: string
  requestId?: string
  outcome?: string
  message?: string
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function updaterScriptPath(env: NodeJS.ProcessEnv): string | undefined {
  const candidates: string[] = []
  const override = env['ZHILIAO_SUPERVISOR_UPDATER_SCRIPT']
  if (override && override.trim()) candidates.push(path.resolve(override.trim()))
  try {
    if (app.isPackaged && process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'supervisor', 'updater.mjs'))
    }
  } catch {
    /* ignore */
  }
  try {
    candidates.push(path.join(app.getAppPath(), 'out', 'supervisor', 'updater.mjs'))
  } catch {
    /* ignore */
  }
  candidates.push(path.join(process.cwd(), 'out', 'supervisor', 'updater.mjs'))
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
}

interface UpdaterMarker {
  ok?: boolean
  slotId?: string
  requestId?: string
  outcome?: string
  message?: string
  error?: string
}

function parseUpdaterMarker(stdout: string): UpdaterMarker | undefined {
  const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith('ZHILIAO_UPDATER_RESULT '))
  const last = lines[lines.length - 1]
  if (!last) return undefined
  try {
    return JSON.parse(last.slice('ZHILIAO_UPDATER_RESULT '.length)) as UpdaterMarker
  } catch {
    return undefined
  }
}

/**
 * 把已下载的 DMG 交给独立更新器与监督者。
 *
 * - 仅 macOS 且监督者已安装（state.json 或 current.json 存在）时委托；
 * - 缺少更新器构建产物 / 监督者未安装时返回 delegated:false，让调用方回退
 *   到现有 openLatestDownloadedUpdate 打开安装包流程；
 * - 一旦委托，更新器失败会返回 delegated:true + ok:false（不回退到打开 DMG，
 *   避免用户误以为已经通过监督者安装）。
 *
 * 会等待独立更新器完成安装并写入候选请求（不等待观察期结束）。
 */
export async function prepareSupervisorInstall(
  dmgPath: string,
  version: string,
  digest?: string,
  options: { root?: string; logger?: (message: string) => void; timeoutMs?: number } = {}
): Promise<SupervisorInstallResult> {
  const env = process.env
  const logger = options.logger ?? (() => undefined)
  if (process.platform !== 'darwin') {
    return { ok: false, delegated: false, reason: '仅 macOS 支持监督者版本槽安装' }
  }
  const root = path.resolve(options.root ?? supervisorRoot())
  if (!isSupervisorInstalled(root)) {
    return {
      ok: false,
      delegated: false,
      reason: `监督者未安装或没有状态（${path.join(root, 'state.json')} / current.json 不存在）`
    }
  }
  if (!dmgPath || !fs.existsSync(dmgPath)) {
    return { ok: false, delegated: false, error: '安装包不存在，无法交给监督者安装' }
  }
  const updater = updaterScriptPath(env)
  if (!updater) {
    return {
      ok: false,
      delegated: false,
      reason: '未找到独立更新器 out/supervisor/updater.mjs（请先运行 npm run build:supervisor）'
    }
  }
  let sha256: string
  try {
    sha256 = digest ? normalizeSha256(digest) : await sha256File(dmgPath)
    if (!digest) logger('未提供远端 SHA-256 digest，使用本地计算的安装包摘要交给独立更新器')
  } catch (err) {
    return {
      ok: false,
      delegated: false,
      error: `无法计算安装包 SHA-256：${err instanceof Error ? err.message : String(err)}`
    }
  }
  const teamId = env['ZHILIAO_UPDATE_TEAM_ID']?.trim()
  if (env['ZHILIAO_UPDATE_REQUIRE_TEAM_ID'] === '1' && !teamId) {
    return {
      ok: false,
      delegated: true,
      error: 'ZHILIAO_UPDATE_REQUIRE_TEAM_ID=1 但没有设置 ZHILIAO_UPDATE_TEAM_ID'
    }
  }
  const args = [
    updater,
    '--dmg',
    path.resolve(dmgPath),
    '--version',
    version,
    '--sha256',
    sha256,
    '--root',
    root,
    '--wait-ms',
    String(Number(env['ZHILIAO_SUPERVISOR_UPDATE_WAIT_MS']) || 15_000)
  ]
  if (teamId) args.push('--team-id', teamId)
  if (env['ZHILIAO_UPDATE_REQUIRE_TEAM_ID'] === '1') args.push('--require-team-id')
  const spctl = env['ZHILIAO_UPDATE_SPCTL_POLICY']
  if (spctl === 'warn' || spctl === 'skip' || spctl === 'require') {
    args.push('--spctl-policy', spctl)
  }
  const timeoutMs = options.timeoutMs ?? (Number(env['ZHILIAO_UPDATE_TIMEOUT_MS']) || 10 * 60_000)
  return new Promise<SupervisorInstallResult>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timer: NodeJS.Timeout | undefined
    const finish = (result: SupervisorInstallResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(process.execPath, args, {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      resolve({
        ok: false,
        delegated: true,
        error: `无法启动独立更新器：${err instanceof Error ? err.message : String(err)}`
      })
      return
    }
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      finish({ ok: false, delegated: true, error: `独立更新器在 ${timeoutMs}ms 内没有完成` })
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 64 * 1024) stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += String(chunk)
    })
    child.once('error', (err) => {
      finish({ ok: false, delegated: true, error: `独立更新器启动失败：${err.message}` })
    })
    child.once('close', (code, signal) => {
      const marker = parseUpdaterMarker(stdout)
      if (marker?.ok) {
        finish({
          ok: true,
          delegated: true,
          ...(marker.slotId ? { slotId: marker.slotId } : {}),
          ...(marker.requestId ? { requestId: marker.requestId } : {}),
          ...(marker.outcome ? { outcome: marker.outcome } : {}),
          ...(marker.message ? { message: marker.message } : {})
        })
        return
      }
      const detail = marker?.error ?? (stderr.trim() || stdout.trim()).slice(-2000)
      finish({
        ok: false,
        delegated: true,
        error: detail || `独立更新器异常退出（code=${String(code)}，signal=${String(signal)}）`,
        ...(marker?.slotId ? { slotId: marker.slotId } : {})
      })
    })
  })
}

/** 供界面 / IPC 调用的别名：与 prepareSupervisorInstall 相同。 */
export const installUpdateWithSupervisor = prepareSupervisorInstall
