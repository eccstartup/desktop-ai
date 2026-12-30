/**
 * 常驻外部进程监督者（out/supervisor/supervisor.mjs 的核心状态机）。
 *
 * 它位于被更新应用之外，持有版本状态机（内核 UpdateSupervisor）、进程托管、
 * 启动握手、观察期、激活 / 回退 / 隔离与用户主动停止语义。它不解释身份、
 * 目的或意图，只决定“当前哪个已验证版本在运行、何时回退”。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  UpdateSupervisor,
  type StartupSelfCheckResult,
  type SupervisorDecision,
  type SupervisorState
} from '../../vendor/zhiliao-core/src/self/handoff'
import type { SupervisorProcessHost } from './process-host'
import {
  parseSupervisorHandshake,
  parseSupervisorRequest,
  SUPERVISOR_PROTOCOL_VERSION,
  type SupervisorHandshake,
  type SupervisorRequest,
  type SupervisorRequestResult,
  type SupervisorStopReason
} from './protocol'
import { APP_BUNDLE_NAME } from './installer'
import {
  atomicWriteJson,
  ensureDir,
  readJsonFile,
  removeFile
} from './fs-utils'

export const SUPERVISOR_DEFAULTS = {
  handshakeStartTimeoutMs: 90_000,
  heartbeatStaleMs: 90_000,
  retryDelayMs: 60_000,
  stopTimeoutMs: 30_000,
  updateWaitMs: 5 * 60_000
} as const

export type SupervisorRunRole = 'candidate' | 'current' | 'rollback'

export interface RunningProcess {
  slotId: string
  pid: number
  role: SupervisorRunRole
  startedAt: number
  version: string
  path: string
}

export interface SwitchingState {
  requestId: string
  candidateId: string
  phase: 'stopping-current' | 'starting-candidate'
  startedAt: number
  currentPid?: number
  killSentAt?: number
  killHardSentAt?: number
}

export interface RetryState {
  slotId: string
  at: number
  reason?: string
}

export interface HaltState {
  slotId: string
  reason: string
  at: number
}

export interface SupervisorRuntimeState {
  formatVersion: number
  running?: RunningProcess
  switching?: SwitchingState
  retry?: RetryState
  awaitingUpdate?: { slotId: string; at: number }
  halt?: HaltState
  userStopped?: boolean
  userStoppedAt?: number
  userStoppedSlotId?: string
  /** 用户停止时的系统启动时间近似值；重启机器后停止标记自动失效。 */
  userStoppedBootAt?: number
  crashCounts?: Record<string, number>
  updatedAt?: number
}

export interface SupervisorDaemonOptions {
  root: string
  processes: SupervisorProcessHost
  clock?: () => number
  bootTime?: () => number
  appPath?: string
  appVersion?: string
  observationWindowMs?: number
  maxCandidateFailures?: number
  handshakeStartTimeoutMs?: number
  heartbeatStaleMs?: number
  retryDelayMs?: number
  stopTimeoutMs?: number
  updateWaitMs?: number
  kernelServiceRoot?: string
  forceStart?: boolean
  logger?: (message: string) => void
}

interface KernelServiceStatusLike {
  pid?: number
  stopReason?: string
  userStopped?: boolean
  updatedAt?: number
}

interface PublishedFile {
  text: string
}

function failureResult(message: string): StartupSelfCheckResult {
  return {
    verdict: 'failed',
    layers: {
      process: { ok: true },
      self: { ok: false, failures: [{ message, cause: 'version' }] },
      runtime: { ok: true },
      capabilities: { critical: { ok: true } }
    },
    rollbackRecommended: true,
    versionFailures: [message],
    externalFailures: [],
    degradedReasons: [],
    detail: message
  }
}

/** 把应用握手还原为内核的 StartupSelfCheckResult；只把显式版本故障标为建议回退。 */
function selfCheckFromHandshake(handshake: SupervisorHandshake): StartupSelfCheckResult {
  const pending = handshake.verdict === 'pending'
  const verdict: StartupSelfCheckResult['verdict'] = pending
    ? handshake.phase === 'degraded'
      ? 'degraded'
      : 'healthy'
    : (handshake.verdict as StartupSelfCheckResult['verdict'])
  return {
    verdict,
    layers: {
      process: { ok: true, detail: `supervisor handshake pid=${handshake.pid}` },
      self: {
        ok: verdict !== 'failed',
        ...(handshake.versionFailures.length
          ? {
              failures: handshake.versionFailures.map((message) => ({
                message,
                cause: 'version' as const
              }))
            }
          : {})
      },
      runtime: { ok: true },
      capabilities: { critical: { ok: true } }
    },
    rollbackRecommended: handshake.rollbackRecommended || handshake.versionFailures.length > 0,
    versionFailures: [...handshake.versionFailures],
    externalFailures: [...handshake.externalFailures],
    degradedReasons: [...handshake.degradedReasons],
    detail: handshake.detail
  }
}

/**
 * 同一个进程只上报一次版本故障。心跳会持续更新 handshake.updatedAt，
 * 不能用心跳去重；否则应用持续报告失败会在几个心跳内被误隔离。
 * 上报后监督者会终止该失败进程，下一次重启是新的 pid，可以重新计数。
 */
function failureKey(handshake: SupervisorHandshake): string {
  return `${handshake.pid}:rollback-reported`
}

export class SupervisorDaemon {
  readonly root: string
  readonly statePath: string
  readonly runtimePath: string
  readonly currentFile: string
  readonly stableFile: string
  readonly requestsDir: string
  readonly handshakeDir: string
  readonly logsDir: string

  private readonly processes: SupervisorProcessHost
  private readonly clock: () => number
  private readonly bootTime: () => number
  private readonly kernel: UpdateSupervisor
  private readonly logger: (message: string) => void
  private readonly handshakeStartTimeoutMs: number
  private readonly heartbeatStaleMs: number
  private readonly retryDelayMs: number
  private readonly stopTimeoutMs: number
  private readonly updateWaitMs: number
  private readonly kernelServiceRoot: string
  private readonly appPath?: string
  private readonly appVersion?: string
  private readonly forceStart: boolean
  private runtime: SupervisorRuntimeState
  private readonly lastHealthKeys = new Map<string, string>()
  private readonly published = new Map<string, PublishedFile>()

  constructor(options: SupervisorDaemonOptions) {
    this.root = path.resolve(options.root)
    this.processes = options.processes
    this.clock = options.clock ?? (() => Date.now())
    this.bootTime = options.bootTime ?? (() => Date.now() - os.uptime() * 1000)
    this.logger = options.logger ?? (() => undefined)
    this.handshakeStartTimeoutMs =
      options.handshakeStartTimeoutMs ?? SUPERVISOR_DEFAULTS.handshakeStartTimeoutMs
    this.heartbeatStaleMs = options.heartbeatStaleMs ?? SUPERVISOR_DEFAULTS.heartbeatStaleMs
    this.retryDelayMs = options.retryDelayMs ?? SUPERVISOR_DEFAULTS.retryDelayMs
    this.stopTimeoutMs = options.stopTimeoutMs ?? SUPERVISOR_DEFAULTS.stopTimeoutMs
    this.updateWaitMs = options.updateWaitMs ?? SUPERVISOR_DEFAULTS.updateWaitMs
    this.kernelServiceRoot = path.resolve(
      options.kernelServiceRoot ?? path.join(this.root, '..', 'kernel-service')
    )
    this.appPath = options.appPath ? path.resolve(options.appPath) : undefined
    this.appVersion = options.appVersion
    this.forceStart = options.forceStart === true

    this.statePath = path.join(this.root, 'state.json')
    this.runtimePath = path.join(this.root, 'runtime.json')
    this.currentFile = path.join(this.root, 'current.json')
    this.stableFile = path.join(this.root, 'stable.json')
    this.requestsDir = path.join(this.root, 'requests')
    this.handshakeDir = path.join(this.root, 'handshake')
    this.logsDir = path.join(this.root, 'logs')

    this.kernel = new UpdateSupervisor({
      statePath: this.statePath,
      clock: this.clock,
      ...(options.observationWindowMs !== undefined
        ? { observationWindowMs: options.observationWindowMs }
        : {}),
      ...(options.maxCandidateFailures !== undefined
        ? { maxCandidateFailures: options.maxCandidateFailures }
        : {})
    })
    this.runtime = this.loadRuntime()
  }

  get runtimeState(): SupervisorRuntimeState {
    return structuredClone(this.runtime)
  }

  get kernelState(): SupervisorState {
    return this.kernel.current
  }

  handshakeFile(slotId: string): string {
    return path.join(this.handshakeDir, `${slotId}.json`)
  }

  /**
   * 读取状态、接管仍然存活的进程、登记外部 --app（仅在没有当前 / 稳定槽时），
   * 然后立即执行一次 tick。调用方随后按 poll 间隔调用 tick。
   */
  init(): void {
    ensureDir(this.root)
    ensureDir(this.handshakeDir)
    ensureDir(this.logsDir)
    ensureDir(this.requestsDir)
    ensureDir(path.join(this.root, 'versions'))
    ensureDir(path.join(this.root, 'tmp'))
    ensureDir(path.join(this.requestsDir, 'done'))

    if (this.forceStart) {
      this.clearStopFlags()
      this.runtime.halt = undefined
      this.runtime.retry = undefined
    }
    if (
      this.runtime.userStopped &&
      this.runtime.userStoppedBootAt !== undefined &&
      Math.abs(this.bootTime() - this.runtime.userStoppedBootAt) > 120_000
    ) {
      this.logger('检测到系统已重启，清除上一启动周期的用户停止标记')
      this.clearStopFlags()
    }

    let state = this.kernel.current
    if (!state.current && state.stable && state.slots[state.stable]) {
      const stable = state.slots[state.stable]
      this.kernel.registerCurrent({
        id: stable.id,
        version: stable.version,
        path: stable.path,
        stable: true
      })
      this.logger(`状态缺少 current，已用稳定槽 ${stable.id} 恢复当前槽`)
      state = this.kernel.current
    } else if (!state.current && !state.stable) {
      if (this.appPath && this.appVersion) {
        const id = `external-${this.appVersion}-${crypto
          .createHash('sha256')
          .update(this.appPath)
          .digest('hex')
          .slice(0, 8)}`
        this.kernel.registerCurrent({
          id,
          version: this.appVersion,
          path: this.appPath,
          stable: true
        })
        this.logger(`首次登记外部应用为当前 / 稳定槽：${id}（${this.appVersion}）`)
        state = this.kernel.current
      }
    }

    this.reconcileRuntime()
    this.persist()
    this.tick()
  }

  /** 一次监督循环：处理请求队列、进程退出、握手 / 心跳、观察期与重试。 */
  tick(): void {
    this.processRequests()
    this.expireAwaitingUpdate()
    this.maybeBeginRetrySwitch()

    if (this.runtime.switching) {
      this.advanceSwitching()
      if (this.runtime.switching) {
        this.persist()
        this.publish()
        return
      }
    }

    const running = this.runtime.running
    if (running) {
      if (!this.processes.pidAlive(running.pid)) {
        this.runtime.running = undefined
        this.persist()
        if (running.role === 'candidate') this.handleCandidateExit(running)
        else this.handleActiveExit(running)
      } else {
        if (running.role === 'candidate') this.tickCandidate(running)
        else this.tickActive(running)
        if (
          this.runtime.running &&
          this.runtime.running.pid === running.pid &&
          running.role !== 'candidate'
        ) {
          this.maybeResetCrashCount(running)
        }
      }
    }

    if (
      !this.runtime.switching &&
      !this.runtime.running &&
      !this.runtime.userStopped &&
      !this.runtime.halt &&
      !this.runtime.awaitingUpdate
    ) {
      this.startTarget()
    }

    this.persist()
    this.publish()
  }

  // ---------------------------------------------------------------- 启动与进程托管

  private loadRuntime(): SupervisorRuntimeState {
    const raw = readJsonFile<SupervisorRuntimeState>(this.runtimePath)
    if (raw && typeof raw === 'object' && raw.formatVersion === SUPERVISOR_PROTOCOL_VERSION) {
      return { ...raw, formatVersion: SUPERVISOR_PROTOCOL_VERSION }
    }
    return { formatVersion: SUPERVISOR_PROTOCOL_VERSION }
  }

  private persist(): void {
    try {
      this.runtime.updatedAt = this.clock()
      atomicWriteJson(this.runtimePath, this.runtime)
    } catch (err) {
      this.logger(`写入 runtime.json 失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private launchEnv(slotId: string): Record<string, string> {
    return {
      ZHILIAO_VERSION_SLOT: slotId,
      ZHILIAO_SUPERVISOR_ROOT: this.root,
      ZHILIAO_HANDOFF_DIR: path.join(this.root, 'handoff'),
      ZHILIAO_SUPERVISOR_LOG_DIR: this.logsDir
    }
  }

  private appExecutable(appPath: string): string {
    return path.join(appPath, 'Contents', 'MacOS', '知了')
  }

  private clearStopFlags(): void {
    this.runtime.userStopped = false
    delete this.runtime.userStoppedAt
    delete this.runtime.userStoppedSlotId
    delete this.runtime.userStoppedBootAt
    delete this.runtime.awaitingUpdate
  }

  private reconcileRuntime(): void {
    const running = this.runtime.running
    if (running) {
      const state = this.kernel.current
      const slot = state.slots[running.slotId]
      if (!slot || !this.processes.pidAlive(running.pid)) {
        this.runtime.running = undefined
      } else {
        running.role =
          state.candidate === running.slotId
            ? 'candidate'
            : state.current === running.slotId
              ? 'current'
              : state.stable === running.slotId
                ? 'rollback'
                : running.role
        running.version = slot.version
        running.path = slot.path
        if (
          !this.runtime.switching &&
          state.candidate &&
          state.candidate !== running.slotId &&
          running.role !== 'candidate'
        ) {
          // 监督者在登记候选之后、切换之前崩溃过：继续完成切换。
          this.beginSwitchToCandidate(state.candidate, 'resume-pending-candidate')
        }
      }
    }
    if (this.runtime.retry && this.kernel.current.candidate !== this.runtime.retry.slotId) {
      this.runtime.retry = undefined
    }
    if (this.runtime.retry && this.kernel.current.candidate === undefined) {
      this.runtime.retry = undefined
    }
  }

  private startTarget(): boolean {
    this.runtime.awaitingUpdate = undefined
    const now = this.clock()
    const state = this.kernel.current
    if (state.candidate) {
      const retry = this.runtime.retry
      const waitForRetry = Boolean(retry && retry.slotId === state.candidate && now < retry.at)
      if (!waitForRetry) {
        if (retry && retry.slotId === state.candidate) this.runtime.retry = undefined
        if (this.startCandidate(state.candidate)) return true
        // 候选启动失败已由 failCandidate 记入状态机；继续尝试启动当前稳定版本。
      }
    }
    const after = this.kernel.current
    if (after.current) {
      const role: SupervisorRunRole = this.runtime.retry ? 'rollback' : 'current'
      if (this.startActive(after.current, role)) return true
      const rolled = this.kernel.current
      if (rolled.current && rolled.current !== after.current) {
        if (this.startActive(rolled.current, 'current')) return true
      }
      return false
    }
    if (after.stable) return this.startActive(after.stable, 'rollback')
    return false
  }

  private startCandidate(slotId: string): boolean {
    const now = this.clock()
    const state = this.kernel.current
    const slot = state.slots[slotId]
    if (!slot || state.candidate !== slotId) return false
    if (this.runtime.retry && this.runtime.retry.slotId === slotId && now < this.runtime.retry.at) {
      return false
    }
    const executable = this.appExecutable(slot.path)
    if (!fs.existsSync(slot.path) || !fs.existsSync(executable)) {
      this.failCandidate(slotId, `候选版本槽缺少应用或可执行文件：${slot.path}`, 'missing-candidate')
      return false
    }
    try {
      this.kernel.noteLaunch(slotId)
    } catch (err) {
      this.failCandidate(
        slotId,
        `登记候选启动失败：${err instanceof Error ? err.message : String(err)}`,
        'note-launch'
      )
      return false
    }
    removeFile(this.handshakeFile(slotId))
    let pid: number
    try {
      pid = this.processes.spawnApp(slot.path, this.launchEnv(slotId))
    } catch (err) {
      this.failCandidate(
        slotId,
        `无法启动候选进程：${err instanceof Error ? err.message : String(err)}`,
        'spawn-candidate'
      )
      return false
    }
    this.runtime.running = {
      slotId,
      pid,
      role: 'candidate',
      startedAt: now,
      version: slot.version,
      path: slot.path
    }
    this.lastHealthKeys.delete(slotId)
    this.logger(`已启动候选版本槽 ${slotId}（${slot.version}，pid ${pid}），等待启动握手`)
    this.persist()
    return true
  }

  private startActive(slotId: string, role: SupervisorRunRole): boolean {
    const now = this.clock()
    const state = this.kernel.current
    const slot = state.slots[slotId]
    if (!slot) {
      this.logger(`没有可启动的版本槽：${slotId}`)
      return false
    }
    const executable = this.appExecutable(slot.path)
    if (!fs.existsSync(slot.path) || !fs.existsSync(executable)) {
      const message = `版本槽缺少应用或可执行文件：${slot.path}`
      this.logger(message)
      if (state.current === slotId) this.handleActiveUnavailable(slotId, message)
      else this.runtime.halt = { slotId, reason: message, at: now }
      return false
    }
    removeFile(this.handshakeFile(slotId))
    let pid: number
    try {
      pid = this.processes.spawnApp(slot.path, this.launchEnv(slotId))
    } catch (err) {
      const message = `无法启动版本槽进程：${err instanceof Error ? err.message : String(err)}`
      this.logger(message)
      if (state.current === slotId) this.handleActiveUnavailable(slotId, message)
      else this.runtime.halt = { slotId, reason: message, at: now }
      return false
    }
    this.runtime.running = {
      slotId,
      pid,
      role,
      startedAt: now,
      version: slot.version,
      path: slot.path
    }
    this.runtime.awaitingUpdate = undefined
    this.lastHealthKeys.delete(slotId)
    this.logger(`已启动版本槽 ${slotId}（${slot.version}，${role}，pid ${pid}）`)
    this.persist()
    return true
  }

  /** 当前槽无法启动：有上一稳定版本则回退，否则停止并等待人工 / 更新。 */
  private handleActiveUnavailable(slotId: string, message: string): void {
    const decision = this.kernel.reportActiveHealth(slotId, failureResult(message))
    if (decision.action === 'rollback') {
      this.logger(`当前版本 ${slotId} 无法启动，回退到 ${decision.state.current}：${message}`)
      if (this.runtime.crashCounts) delete this.runtime.crashCounts[slotId]
      return
    }
    if (this.kernel.current.current === slotId) {
      this.runtime.halt = { slotId, reason: decision.reason, at: this.clock() }
      this.logger(`当前版本 ${slotId} 无法启动且没有可回退的稳定版本：${decision.reason}`)
    }
  }

  // ---------------------------------------------------------------- 活动进程

  private tickActive(running: RunningProcess): void {
    const now = this.clock()
    const handshake = this.readHandshake(running)
    if (!handshake) {
      // 旧版本 / 外部应用可能没有桥接握手；不能因此误判版本故障。
      return
    }
    if (handshake.phase === 'stopping') {
      if (handshake.stopReason === 'user' || handshake.stopReason === 'shutdown') {
        this.markIntentionalStop(running, handshake.stopReason)
      } else if (handshake.stopReason === 'update') {
        this.markAwaitingUpdate(running)
      } else if (handshake.stopReason === 'restart') {
        // 同一应用版本内的受控重启（例如内核版本槽切换）：等待进程退出后原槽重新拉起，
        // 不计入版本崩溃，也不等待外部更新器。
        this.runtime.awaitingUpdate = undefined
        this.runtime.retry = undefined
      }
      return
    }
    const rollbackRecommended = handshake.rollbackRecommended || handshake.versionFailures.length > 0
    if (handshake.phase !== 'starting' && rollbackRecommended) {
      const key = failureKey(handshake)
      if (this.lastHealthKeys.get(running.slotId) === key) return
      this.lastHealthKeys.set(running.slotId, key)
      const decision = this.kernel.reportActiveHealth(running.slotId, selfCheckFromHandshake(handshake))
      if (decision.action === 'rollback') {
        this.logger(
          `当前版本 ${running.slotId} 报告版本故障，回退到 ${decision.state.current}：${handshake.detail}`
        )
        this.terminate(running)
        this.clearRunning(running)
        if (this.runtime.crashCounts) delete this.runtime.crashCounts[running.slotId]
        this.runtime.retry = undefined
      } else if (this.kernel.current.current === running.slotId) {
        this.logger(
          `当前版本 ${running.slotId} 报告版本故障但没有可回退的上一稳定版本：${decision.reason}`
        )
        this.runtime.halt = { slotId: running.slotId, reason: decision.reason, at: now }
        this.terminate(running)
        this.clearRunning(running)
      } else {
        this.logger(`当前版本状态已变化，忽略 ${running.slotId} 的健康报告：${decision.reason}`)
      }
      return
    }
    if (handshake.phase === 'healthy' || handshake.phase === 'degraded') {
      if (this.runtime.crashCounts) delete this.runtime.crashCounts[running.slotId]
      const state = this.kernel.current
      const slot = state.slots[running.slotId]
      if (state.current === running.slotId && slot && slot.status !== 'healthy') {
        const decision = this.kernel.reportActiveHealth(running.slotId, selfCheckFromHandshake(handshake))
        this.logger(`当前版本 ${running.slotId} 恢复健康：${decision.reason}`)
      }
    }
  }

  private handleActiveExit(running: RunningProcess): void {
    if (this.runtime.userStopped) return
    const intent = this.stopIntent(running)
    if (intent === 'user' || intent === 'shutdown') {
      this.markIntentionalStop(running, intent)
      return
    }
    if (intent === 'update') {
      this.markAwaitingUpdate(running)
      return
    }
    if (intent === 'restart') {
      this.runtime.awaitingUpdate = undefined
      this.runtime.retry = undefined
      return
    }
    const now = this.clock()
    const state = this.kernel.current
    const slotId = running.slotId
    const count = (this.runtime.crashCounts?.[slotId] ?? 0) + 1
    this.runtime.crashCounts = { ...(this.runtime.crashCounts ?? {}), [slotId]: count }
    const max = state.maxCandidateFailures
    this.logger(`活动进程 ${slotId} 意外退出（pid ${running.pid}，连续 ${count}/${max}）`)
    if (state.current === slotId && count >= max) {
      const decision = this.kernel.reportActiveHealth(
        slotId,
        failureResult(`活动进程连续意外退出 ${count} 次`)
      )
      if (decision.action === 'rollback') {
        this.logger(`活动版本连续崩溃，回退到 ${decision.state.current}：${decision.reason}`)
        if (this.runtime.crashCounts) delete this.runtime.crashCounts[slotId]
      } else if (this.kernel.current.current === slotId) {
        this.runtime.halt = { slotId, reason: decision.reason, at: now }
        this.logger(`当前稳定版本连续崩溃且没有可回退版本，停止自动重启：${decision.reason}`)
      }
    }
  }

  private maybeResetCrashCount(running: RunningProcess): void {
    const count = this.runtime.crashCounts?.[running.slotId]
    if (!count) return
    const state = this.kernel.current
    if (this.clock() - running.startedAt >= state.observationWindowMs) {
      delete this.runtime.crashCounts?.[running.slotId]
    }
  }

  private terminate(running: RunningProcess): void {
    try {
      this.processes.kill(running.pid, 'SIGKILL')
    } catch (err) {
      this.logger(`终止进程 ${running.pid} 失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private clearRunning(running: RunningProcess): void {
    if (this.runtime.running && this.runtime.running.pid === running.pid) {
      this.runtime.running = undefined
      this.persist()
    }
  }

  // ---------------------------------------------------------------- 候选握手与观察期

  private tickCandidate(running: RunningProcess): void {
    const now = this.clock()
    const handshake = this.readHandshake(running)
    if (!handshake) {
      if (now - running.startedAt > this.handshakeStartTimeoutMs) {
        this.failCandidate(
          running.slotId,
          `候选版本在 ${this.handshakeStartTimeoutMs}ms 内没有写出有效启动握手（无法确认身份状态）`,
          'handshake-timeout',
          running
        )
      }
      return
    }
    if (handshake.phase === 'stopping') {
      if (handshake.stopReason === 'user' || handshake.stopReason === 'shutdown') {
        this.markIntentionalStop(running, handshake.stopReason)
      } else if (handshake.stopReason === 'update') {
        this.markAwaitingUpdate(running)
      } else if (handshake.stopReason === 'restart') {
        this.runtime.awaitingUpdate = undefined
        this.runtime.retry = undefined
      } else if (now - Math.max(handshake.heartbeat, handshake.updatedAt) > this.heartbeatStaleMs) {
        this.failCandidate(
          running.slotId,
          '候选版本进入 stopping 后长时间未退出',
          'stopping-timeout',
          running
        )
      }
      return
    }
    if (handshake.version !== running.version) {
      this.failCandidate(
        running.slotId,
        `候选握手版本 ${handshake.version} 与版本槽版本 ${running.version} 不一致（无法确认身份状态）`,
        'version-mismatch',
        running
      )
      return
    }
    const rollbackRecommended = handshake.rollbackRecommended || handshake.versionFailures.length > 0
    if (rollbackRecommended) {
      const key = failureKey(handshake)
      if (this.lastHealthKeys.get(running.slotId) === key) return
      this.lastHealthKeys.set(running.slotId, key)
      const decision = this.kernel.reportCandidateHealth(
        running.slotId,
        selfCheckFromHandshake(handshake)
      )
      this.onCandidateFailureDecision(
        decision,
        running,
        `候选启动自检要求回退：${handshake.detail}`
      )
      return
    }
    if (handshake.phase === 'starting') {
      if (now - running.startedAt > this.handshakeStartTimeoutMs) {
        this.failCandidate(
          running.slotId,
          `候选版本启动握手长时间停留在 starting（超过 ${this.handshakeStartTimeoutMs}ms）`,
          'handshake-starting-timeout',
          running
        )
      }
      return
    }

    let state = this.kernel.current
    if (state.candidate !== running.slotId) {
      if (state.current === running.slotId) {
        // 已被状态机提升为当前版本（例如监督者中途重启后接续观察）。
        running.role = 'current'
        this.lastHealthKeys.delete(running.slotId)
        this.tickActive(running)
      } else {
        this.logger(`候选槽 ${running.slotId} 已不再是候选，停止该进程`)
        this.terminate(running)
        this.clearRunning(running)
      }
      return
    }
    const slot = state.slots[running.slotId]
    if (!slot || slot.status !== 'observing' || slot.observationStartedAt === undefined) {
      const decision = this.kernel.reportCandidateHealth(
        running.slotId,
        selfCheckFromHandshake(handshake)
      )
      this.logger(
        `候选健康握手（${handshake.verdict}）：${decision.action} — ${decision.reason}`
      )
      if (decision.action !== 'observe') {
        this.onCandidateFailureDecision(decision, running, `候选握手状态异常：${decision.reason}`)
        return
      }
    }
    const slotNow = this.kernel.current.slots[running.slotId]
    const last = Math.max(handshake.heartbeat, handshake.updatedAt)
    if (now - last > this.heartbeatStaleMs) {
      this.failCandidate(
        running.slotId,
        `候选版本心跳超时：最后心跳 ${last}，超过 ${this.heartbeatStaleMs}ms`,
        'heartbeat-stale',
        running
      )
      return
    }
    if (
      slotNow?.status === 'observing' &&
      slotNow.observationStartedAt !== undefined &&
      now - slotNow.observationStartedAt >= this.kernel.current.observationWindowMs
    ) {
      const decision = this.kernel.promoteCandidate(running.slotId)
      if (decision.action === 'activate') {
        this.onPromoted(running)
      } else {
        this.logger(`暂未激活候选：${decision.reason}`)
      }
    }
  }

  private onPromoted(running: RunningProcess): void {
    this.runtime.running = { ...running, role: 'current' }
    this.lastHealthKeys.delete(running.slotId)
    if (this.runtime.crashCounts) delete this.runtime.crashCounts[running.slotId]
    this.runtime.retry = undefined
    this.runtime.awaitingUpdate = undefined
    this.logger(`候选 ${running.slotId} 通过启动握手与观察期，已激活为当前版本`)
    this.persist()
  }

  private handleCandidateExit(running: RunningProcess): void {
    if (this.runtime.userStopped) return
    const intent = this.stopIntent(running)
    if (intent === 'user' || intent === 'shutdown') {
      this.markIntentionalStop(running, intent)
      return
    }
    if (intent === 'update') {
      this.markAwaitingUpdate(running)
      return
    }
    this.failCandidate(
      running.slotId,
      `候选进程在启动握手 / 观察期退出（pid ${running.pid}）`,
      'candidate-exit'
    )
  }

  private failCandidate(
    slotId: string,
    message: string,
    kind: string,
    running?: RunningProcess
  ): void {
    const decision = this.kernel.reportCandidateHealth(slotId, failureResult(message))
    this.onCandidateFailureDecision(decision, running, `${kind}：${message}`)
    this.lastHealthKeys.delete(slotId)
  }

  private onCandidateFailureDecision(
    decision: SupervisorDecision,
    running: RunningProcess | undefined,
    message: string
  ): void {
    if (running) {
      this.terminate(running)
      this.clearRunning(running)
    }
    if (decision.action === 'rollback') {
      const at = this.clock() + this.retryDelayMs
      this.runtime.retry = { slotId: decision.state.candidate ?? running?.slotId ?? '', at, reason: message }
      this.logger(
        `候选失败，回退到当前版本 ${decision.state.current ?? '（无）'}：${message}；${this.retryDelayMs}ms 后重试`
      )
    } else if (decision.action === 'quarantine') {
      this.runtime.retry = undefined
      this.logger(`候选被隔离：${decision.reason}`)
    } else {
      this.runtime.retry = undefined
      this.logger(`候选失败但状态机未要求回退 / 隔离：${decision.reason}`)
    }
    if (running) this.lastHealthKeys.delete(running.slotId)
  }

  // ---------------------------------------------------------------- 回退、重试与切换

  private maybeBeginRetrySwitch(): void {
    const retry = this.runtime.retry
    if (!retry) return
    const state = this.kernel.current
    if (state.candidate !== retry.slotId) {
      this.runtime.retry = undefined
      return
    }
    if (this.runtime.userStopped || this.runtime.halt || this.runtime.switching) return
    if (this.clock() < retry.at) return
    const running = this.runtime.running
    if (running && running.slotId === retry.slotId && running.role === 'candidate') {
      this.runtime.retry = undefined
      return
    }
    this.runtime.retry = undefined
    this.beginSwitchToCandidate(retry.slotId, `retry-${retry.slotId}`)
  }

  private beginSwitchToCandidate(candidateId: string, requestId: string): boolean {
    const state = this.kernel.current
    if (state.candidate !== candidateId) {
      this.logger(`不能切换：${candidateId} 不是当前候选`)
      return false
    }
    const running = this.runtime.running
    if (running && running.slotId === candidateId && this.processes.pidAlive(running.pid)) {
      this.runtime.switching = undefined
      return true
    }
    const now = this.clock()
    if (running && this.processes.pidAlive(running.pid)) {
      this.runtime.switching = {
        requestId,
        candidateId,
        phase: 'stopping-current',
        startedAt: now,
        currentPid: running.pid,
        killSentAt: now
      }
      try {
        this.processes.kill(running.pid, 'SIGTERM')
      } catch (err) {
        this.logger(`向当前进程 ${running.pid} 发送 SIGTERM 失败：${err instanceof Error ? err.message : String(err)}`)
      }
      this.logger(`切换候选 ${candidateId}：请求当前进程 ${running.pid} 安全退出`)
      this.persist()
      return true
    }
    if (running) this.runtime.running = undefined
    this.runtime.switching = undefined
    this.persist()
    this.startCandidate(candidateId)
    return true
  }

  private advanceSwitching(): void {
    const switching = this.runtime.switching
    if (!switching) return
    const now = this.clock()
    if (switching.phase === 'stopping-current') {
      const pid = switching.currentPid
      if (!pid || !this.processes.pidAlive(pid)) {
        switching.phase = 'starting-candidate'
        delete switching.currentPid
        delete switching.killSentAt
        delete switching.killHardSentAt
        this.persist()
      } else {
        if (!switching.killSentAt) {
          try {
            this.processes.kill(pid, 'SIGTERM')
          } catch (err) {
            this.logger(`向进程 ${pid} 发送 SIGTERM 失败：${err instanceof Error ? err.message : String(err)}`)
          }
          switching.killSentAt = now
          this.persist()
        } else if (now - switching.killSentAt >= this.stopTimeoutMs) {
          if (!switching.killHardSentAt) {
            this.logger(`进程 ${pid} 在 ${this.stopTimeoutMs}ms 内未退出，发送 SIGKILL`)
            try {
              this.processes.kill(pid, 'SIGKILL')
            } catch (err) {
              this.logger(`向进程 ${pid} 发送 SIGKILL 失败：${err instanceof Error ? err.message : String(err)}`)
            }
            switching.killHardSentAt = now
            this.persist()
          } else if (now - switching.killHardSentAt >= this.stopTimeoutMs) {
            this.logger(`无法停止进程 ${pid}，放弃候选切换`)
            this.runtime.switching = undefined
            this.runtime.halt = {
              slotId: switching.candidateId,
              reason: '无法停止当前版本进程，放弃候选切换',
              at: now
            }
            this.persist()
            return
          }
        }
        if (this.runtime.switching?.phase === 'stopping-current') return
        if (!this.runtime.switching) return
      }
    }
    const next = this.runtime.switching
    if (!next || next.phase !== 'starting-candidate') return
    if (this.kernel.current.candidate !== next.candidateId) {
      this.logger(`候选 ${next.candidateId} 在切换前已不再是候选，取消切换`)
      this.runtime.switching = undefined
      this.persist()
      return
    }
    const running = this.runtime.running
    if (running) {
      if (running.slotId === next.candidateId && this.processes.pidAlive(running.pid)) {
        this.runtime.switching = undefined
        if (running.role !== 'candidate') running.role = 'candidate'
        this.persist()
        return
      }
      if (this.processes.pidAlive(running.pid)) return
      this.runtime.running = undefined
    }
    this.runtime.switching = undefined
    this.persist()
    this.startCandidate(next.candidateId)
    this.persist()
  }

  private expireAwaitingUpdate(): void {
    const awaiting = this.runtime.awaitingUpdate
    if (!awaiting || this.runtime.switching) return
    if (this.clock() - awaiting.at >= this.updateWaitMs) {
      this.logger(`应用为更新退出后 ${this.updateWaitMs}ms 内没有收到候选请求，恢复正常管理`)
      this.runtime.awaitingUpdate = undefined
    }
  }

  // ---------------------------------------------------------------- 用户主动停止 / 更新意图

  private readKernelServiceStatus(): KernelServiceStatusLike | undefined {
    return readJsonFile<KernelServiceStatusLike>(
      path.join(this.kernelServiceRoot, 'service-status.json')
    )
  }

  private stopIntent(running: RunningProcess): SupervisorStopReason | undefined {
    const handshake = this.readHandshake(running)
    if (handshake?.phase === 'stopping' && handshake.stopReason) return handshake.stopReason
    const status = this.readKernelServiceStatus()
    if (status && status.pid === running.pid) {
      if (status.stopReason === 'user' || status.stopReason === 'shutdown' || status.stopReason === 'update' || status.stopReason === 'restart') {
        return status.stopReason
      }
      if (status.userStopped === true) return 'user'
    }
    return undefined
  }

  private markIntentionalStop(running: RunningProcess, reason: 'user' | 'shutdown'): void {
    if (this.runtime.userStopped && this.runtime.userStoppedSlotId === running.slotId) return
    this.runtime.userStopped = true
    this.runtime.userStoppedAt = this.clock()
    this.runtime.userStoppedSlotId = running.slotId
    this.runtime.userStoppedBootAt = this.bootTime()
    this.runtime.retry = undefined
    this.runtime.awaitingUpdate = undefined
    this.logger(
      `应用主动停止（${reason}，槽 ${running.slotId}，pid ${running.pid}）；监督者不会自动拉起，直到收到新的启动 / 更新请求`
    )
  }

  private markAwaitingUpdate(running: RunningProcess): void {
    if (this.runtime.awaitingUpdate) return
    this.runtime.awaitingUpdate = { slotId: running.slotId, at: this.clock() }
    this.runtime.retry = undefined
    this.logger(`应用为更新停止（槽 ${running.slotId}）；等待独立更新器的候选请求`)
  }

  // ---------------------------------------------------------------- 请求队列

  private processRequests(): void {
    ensureDir(this.requestsDir)
    let names: string[]
    try {
      names = fs.readdirSync(this.requestsDir).filter((name) => name.endsWith('.json')).sort()
    } catch {
      return
    }
    for (const name of names) {
      const file = path.join(this.requestsDir, name)
      const raw = readJsonFile<unknown>(file)
      const request = parseSupervisorRequest(raw)
      if (!request) {
        this.moveInvalidRequest(file, name)
        continue
      }
      let result: SupervisorRequestResult
      try {
        result = this.applyRequest(request)
      } catch (err) {
        result = {
          formatVersion: SUPERVISOR_PROTOCOL_VERSION,
          id: request.id,
          action: request.action,
          outcome: 'rejected',
          reason: `处理请求失败：${err instanceof Error ? err.message : String(err)}`,
          slotId: request.slotId,
          processedAt: this.clock()
        }
      }
      try {
        ensureDir(path.join(this.requestsDir, 'done'))
        atomicWriteJson(path.join(this.requestsDir, 'done', name), { request, result })
        removeFile(file)
      } catch (err) {
        this.logger(`写入候选请求结果失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  private moveInvalidRequest(file: string, name: string): void {
    try {
      ensureDir(path.join(this.requestsDir, 'invalid'))
      fs.renameSync(file, path.join(this.requestsDir, 'invalid', name))
    } catch {
      removeFile(file)
    }
    this.logger(`忽略无法解析的监督者请求：${name}`)
  }

  private rejectRequest(request: SupervisorRequest, reason: string): SupervisorRequestResult {
    return {
      formatVersion: SUPERVISOR_PROTOCOL_VERSION,
      id: request.id,
      action: request.action,
      outcome: 'rejected',
      reason,
      ...(request.slotId ? { slotId: request.slotId } : {}),
      processedAt: this.clock()
    }
  }

  private acceptRequest(
    request: SupervisorRequest,
    reason: string,
    slotId?: string
  ): SupervisorRequestResult {
    return {
      formatVersion: SUPERVISOR_PROTOCOL_VERSION,
      id: request.id,
      action: request.action,
      outcome: 'accepted',
      reason,
      ...(slotId ? { slotId } : {}),
      processedAt: this.clock()
    }
  }

  private applyRequest(request: SupervisorRequest): SupervisorRequestResult {
    const now = this.clock()
    if (request.action === 'start') {
      this.clearStopFlags()
      this.runtime.halt = undefined
      if (!this.runtime.running && !this.runtime.switching) this.startTarget()
      this.logger('收到监督者启动请求：清除用户停止 / 停止标记并恢复自动管理')
      return this.acceptRequest(request, '已清除用户停止标记并恢复启动')
    }
    const slotId = request.slotId
    const version = request.version
    const requestedPath = request.path
    if (!slotId || !version || !requestedPath) {
      return this.rejectRequest(request, '候选请求缺少 slotId / version / path')
    }
    if (this.runtime.switching) {
      if (this.runtime.switching.candidateId === slotId) {
        return this.acceptRequest(request, '该候选正在切换中', slotId)
      }
      return this.rejectRequest(request, '已有版本切换进行中，请稍后重试')
    }
    const expectedPath = path.resolve(this.root, 'versions', slotId, APP_BUNDLE_NAME)
    if (path.resolve(requestedPath) !== expectedPath) {
      return this.rejectRequest(request, '候选路径不在监督者版本槽内')
    }
    if (!fs.existsSync(expectedPath) || !fs.existsSync(this.appExecutable(expectedPath))) {
      return this.rejectRequest(request, '候选版本槽中的应用不存在或缺少可执行文件')
    }
    let state = this.kernel.current
    if (state.current === slotId) {
      this.clearStopFlags()
      return this.acceptRequest(request, '该版本已经是当前运行版本，无需切换', slotId)
    }
    if (state.stable === slotId) {
      return this.rejectRequest(request, '该版本槽是上一稳定版本，不能作为候选重新激活')
    }
    const existing = state.slots[slotId]
    if (existing) {
      if (existing.kind === 'quarantined' || existing.status === 'quarantined') {
        return this.rejectRequest(request, '该候选版本已被隔离，拒绝重新激活')
      }
      if (path.resolve(existing.path) !== expectedPath) {
        return this.rejectRequest(request, '版本槽记录的路径与请求不一致')
      }
      if (existing.kind !== 'candidate') {
        return this.rejectRequest(request, `版本槽状态为 ${existing.kind}，不能作为候选激活`)
      }
    }
    if (state.candidate && state.candidate !== slotId) {
      const old = state.candidate
      this.kernel.quarantineCandidate(old, `被新的候选版本 ${slotId} 取代`)
      this.runtime.retry = undefined
      this.logger(`新候选 ${slotId} 取代旧候选 ${old}，旧候选进入隔离`)
      state = this.kernel.current
    }
    if (!state.slots[slotId]) {
      try {
        this.kernel.registerCandidate({ id: slotId, version, path: expectedPath })
      } catch (err) {
        return this.rejectRequest(
          request,
          `登记候选失败：${err instanceof Error ? err.message : String(err)}`
        )
      }
      this.logger(`登记候选版本槽 ${slotId}（${version}）`)
    } else if (this.kernel.current.candidate !== slotId) {
      return this.rejectRequest(request, '版本槽已存在但不是当前候选，拒绝激活')
    }
    this.clearStopFlags()
    this.runtime.retry = undefined
    this.runtime.halt = undefined
    const running = this.runtime.running
    if (running && running.slotId === slotId && this.processes.pidAlive(running.pid)) {
      if (running.role !== 'candidate') running.role = 'candidate'
      this.persist()
      return this.acceptRequest(request, '候选进程已在运行，继续其启动握手与观察期', slotId)
    }
    this.beginSwitchToCandidate(slotId, request.id)
    this.logger(`请求 ${request.id}（${now}）要求激活候选 ${slotId}`)
    return this.acceptRequest(
      request,
      '候选版本已登记，监督者将停止当前版本并启动候选；激活取决于启动握手与观察期',
      slotId
    )
  }

  // ---------------------------------------------------------------- 握手与发布文件

  private readHandshake(running: RunningProcess): SupervisorHandshake | undefined {
    const file = this.handshakeFile(running.slotId)
    const raw = readJsonFile<unknown>(file)
    const handshake = parseSupervisorHandshake(raw)
    if (!handshake) return undefined
    if (handshake.slot !== running.slotId) return undefined
    if (handshake.pid !== running.pid) return undefined
    return handshake
  }

  private writePublished(file: string, value: unknown | undefined): void {
    if (value === undefined) {
      if (this.published.has(file)) {
        removeFile(file)
        this.published.delete(file)
      }
      return
    }
    const text = `${JSON.stringify(value, null, 2)}\n`
    if (this.published.get(file)?.text === text) return
    atomicWriteJson(file, value)
    this.published.set(file, { text })
  }

  private publish(): void {
    try {
      const state = this.kernel.current
      const running = this.runtime.running
      if (running) {
        this.writePublished(this.currentFile, {
          formatVersion: SUPERVISOR_PROTOCOL_VERSION,
          slotId: running.slotId,
          slot: running.slotId,
          version: running.version,
          path: running.path,
          pid: running.pid,
          role: running.role,
          startedAt: running.startedAt,
          kernelCurrent: state.current,
          kernelStable: state.stable,
          ...(state.candidate ? { candidate: state.candidate } : {}),
          ...(this.runtime.retry ? { retryAt: this.runtime.retry.at } : {}),
          ...(this.runtime.awaitingUpdate ? { awaitingUpdate: true } : {}),
          stateUpdatedAt: state.updatedAt
        })
      } else {
        this.writePublished(this.currentFile, undefined)
      }
      const stable = state.stable ? state.slots[state.stable] : undefined
      this.writePublished(
        this.stableFile,
        stable
          ? {
              formatVersion: SUPERVISOR_PROTOCOL_VERSION,
              slotId: stable.id,
              slot: stable.id,
              version: stable.version,
              path: stable.path,
              kernelCurrent: state.current,
              isCurrent: state.current === stable.id,
              stateUpdatedAt: state.updatedAt
            }
          : undefined
      )
    } catch (err) {
      this.logger(`发布 current.json / stable.json 失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
