import crypto from 'node:crypto'
import { readDataJson, writeDataJson } from '../../store'
import { scriptManager } from '../../processes'
import type {
  ExternalOperation,
  ExternalOperationInput,
  OperationObservation,
  OperationResult,
  OperationStatus,
  OperationWake
} from '../../../shared/operations'

export interface OperationAdapter {
  kind: string
  /** 仅在操作仍在运行时由宿主调度；这里不调用模型。 */
  check?: (
    operation: ExternalOperation
  ) => OperationObservation | null | undefined | Promise<OperationObservation | null | undefined>
  cancel?: (operation: ExternalOperation) => { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>
}

interface OperationStore {
  schemaVersion: 1
  operations: ExternalOperation[]
}

interface OperationManagerOptions {
  pollIntervalMs?: number
  /** null 用于单测：不落盘。 */
  storeFile?: string | null
}

const TERMINAL: OperationStatus[] = ['succeeded', 'failed', 'cancelled']
const VALID_STATUS: OperationStatus[] = ['running', 'succeeded', 'failed', 'cancelled', 'unknown']

function isTerminal(status: OperationStatus): boolean {
  return TERMINAL.includes(status)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return undefined
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function validDuration(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.max(min, Math.min(max, Math.floor(value)))
}

/**
 * 长操作的内核记录与宿主监控。
 *
 * 它不做模型请求：定时检查只经过适配器和本地状态。只有完成、异常或到达
 * 停滞 / 截止条件时，才生成一次候选唤醒。真正启动模型循环由 AgentRuntime 决定。
 */
export class OperationManager {
  private operations = new Map<string, ExternalOperation>()
  private adapters = new Map<string, OperationAdapter>()
  private wakeListeners = new Set<(wake: OperationWake) => void>()
  private updateListeners = new Set<(operation: ExternalOperation) => void>()
  /** 同一候选只在内存里通知一次；真正的已处理状态由 Runtime 确认。 */
  private signalled = new Set<string>()
  private checking = new Set<string>()
  private timer: NodeJS.Timeout
  private readonly storeFile: string | null

  constructor(options: OperationManagerOptions = {}) {
    this.storeFile = options.storeFile === undefined ? 'operations.json' : options.storeFile
    this.load()
    this.registerAdapter(scriptOperationAdapter())
    this.timer = setInterval(() => this.tick(), options.pollIntervalMs ?? 500)
    this.timer.unref?.()
  }

  private load(): void {
    if (!this.storeFile) return
    try {
      const data = readDataJson<OperationStore | null>(this.storeFile, null)
      const rows = Array.isArray(data?.operations)
        ? data!.operations
        : Array.isArray(data)
          ? (data as unknown as ExternalOperation[])
          : []
      for (const row of rows) {
        if (!row || typeof row.id !== 'string' || typeof row.taskId !== 'string') continue
        this.operations.set(row.id, this.normalize(row))
      }
    } catch {
      /* 损坏的记录文件不能阻止应用启动 */
    }
  }

  private normalize(row: ExternalOperation): ExternalOperation {
    return {
      ...row,
      label: String(row.label ?? '外部操作').slice(0, 120),
      kind: String(row.kind ?? 'manual'),
      status: VALID_STATUS.includes(row.status) ? row.status : 'unknown',
      checkCount: Number.isFinite(row.checkCount) ? row.checkCount : 0,
      consecutiveCheckFailures: Number.isFinite(row.consecutiveCheckFailures)
        ? row.consecutiveCheckFailures
        : 0,
      checkIntervalMs: Number.isFinite(row.checkIntervalMs)
        ? Math.max(50, row.checkIntervalMs)
        : 30_000,
      maxCheckIntervalMs: Number.isFinite(row.maxCheckIntervalMs)
        ? Math.max(row.checkIntervalMs ?? 30_000, row.maxCheckIntervalMs)
        : 30 * 60_000,
      version: Number.isFinite(row.version) ? row.version : 1,
      maxWakeups: Number.isFinite(row.maxWakeups) ? Math.max(0, row.maxWakeups) : 4,
      wakeCount: Number.isFinite(row.wakeCount) ? Math.max(0, row.wakeCount) : 0,
      lastProgressAt: Number.isFinite(row.lastProgressAt) ? row.lastProgressAt : row.updatedAt ?? Date.now()
    }
  }

  private save(): void {
    if (!this.storeFile) return
    const store: OperationStore = {
      schemaVersion: 1,
      operations: [...this.operations.values()].map(clone)
    }
    writeDataJson(this.storeFile, store)
  }

  registerAdapter(adapter: OperationAdapter): void {
    this.adapters.set(adapter.kind, adapter)
  }

  onWake(listener: (wake: OperationWake) => void): () => void {
    this.wakeListeners.add(listener)
    return () => this.wakeListeners.delete(listener)
  }

  onUpdate(listener: (operation: ExternalOperation) => void): () => void {
    this.updateListeners.add(listener)
    return () => this.updateListeners.delete(listener)
  }

  private notifyUpdate(op: ExternalOperation): void {
    const copy = clone(op)
    for (const listener of this.updateListeners) {
      try {
        listener(copy)
      } catch {
        /* 一个观察者失败不影响记录 */
      }
    }
  }

  private emitWakeIfNeeded(op: ExternalOperation): void {
    const wake = this.wakeFor(op, Date.now())
    if (!wake || !this.wakeListeners.size) return
    const key = this.wakeKey(op, wake)
    if (this.signalled.has(key)) return
    this.signalled.add(key)
    for (const listener of this.wakeListeners) {
      try {
        listener(wake)
      } catch {
        /* 由 Runtime 重新拉取候选；通知失败不丢事实 */
      }
    }
  }

  private wakeKey(op: ExternalOperation, wake: OperationWake): string {
    if (wake.reason === 'stalled') return `${op.id}:stalled:${op.stalledAt ?? wake.version}`
    if (wake.reason === 'deadline') return `${op.id}:deadline:${op.deadlineAt ?? wake.version}`
    return `${op.id}:${wake.reason}:${wake.version}`
  }

  create(input: ExternalOperationInput): ExternalOperation {
    const now = Date.now()
    const checkIntervalMs = validDuration(input.checkIntervalMs, 50, 60 * 60_000) ?? 30_000
    const maxCheckIntervalMs = Math.max(
      checkIntervalMs,
      validDuration(input.maxCheckIntervalMs, 50, 24 * 60 * 60_000) ?? 30 * 60_000
    )
    const expectedDurationMs = validDuration(input.expectedDurationMs, 1, 31 * 24 * 60 * 60_000)
    const stallAfterMs = validDuration(input.stallAfterMs, 1, 31 * 24 * 60 * 60_000)
    const op: ExternalOperation = {
      id: `op_${crypto.randomBytes(5).toString('hex')}`,
      taskId: input.taskId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      kind: input.kind.trim().slice(0, 60) || 'manual',
      ...(input.provider ? { provider: input.provider.slice(0, 100) } : {}),
      label: input.label.trim().slice(0, 120) || '外部操作',
      ...(input.completionContract
        ? { completionContract: boundedText(input.completionContract, 1000) }
        : {}),
      ...(input.sourceRef ? { sourceRef: clone(input.sourceRef) } : {}),
      status: 'running',
      createdAt: now,
      startedAt: now,
      updatedAt: now,
      ...(expectedDurationMs ? { expectedDurationMs } : {}),
      ...(input.deadlineAt && Number.isFinite(input.deadlineAt)
        ? { deadlineAt: Math.floor(input.deadlineAt) }
        : {}),
      ...(stallAfterMs ? { stallAfterMs } : {}),
      lastProgressAt: now,
      checkCount: 0,
      consecutiveCheckFailures: 0,
      checkIntervalMs,
      maxCheckIntervalMs,
      nextCheckDelayMs: checkIntervalMs,
      ...(this.adapters.get(input.kind)?.check ? { nextCheckAt: now + checkIntervalMs } : {}),
      version: 1,
      maxWakeups: Number.isFinite(input.maxWakeups)
        ? Math.max(0, Math.min(20, Math.floor(input.maxWakeups!)))
        : 4,
      wakeCount: 0
    }
    this.operations.set(op.id, op)
    this.save()
    this.notifyUpdate(op)
    return clone(op)
  }

  get(id: string): ExternalOperation | null {
    const op = this.operations.get(id)
    return op ? clone(op) : null
  }

  listForTask(taskId: string): ExternalOperation[] {
    return [...this.operations.values()]
      .filter((op) => op.taskId === taskId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(clone)
  }

  listAll(): ExternalOperation[] {
    return [...this.operations.values()].sort((a, b) => b.startedAt - a.startedAt).map(clone)
  }

  /**
   * 观察一次操作事实。调用方可以是适配器的检查结果，也可以是提供方回调。
   * 返回 null 表示操作不存在；否则返回更新后的副本。
   */
  report(id: string, observation: OperationObservation): ExternalOperation | null {
    const changed = this.applyObservation(id, observation)
    return changed ? clone(changed) : this.get(id)
  }

  private applyObservation(id: string, observation: OperationObservation): ExternalOperation | null {
    const op = this.operations.get(id)
    if (!op) return null
    const before = {
      status: op.status,
      progress: op.progress,
      message: op.message,
      result: op.result,
      error: op.error
    }
    const now = Date.now()
    const previousStatus = op.status
    const previousProgress = op.progress
    const previousMessage = op.message
    if (observation.status && VALID_STATUS.includes(observation.status)) {
      // 终态具有粘性：迟到的 running 回执不能把已完成的操作重新激活。
      if (!isTerminal(op.status) || observation.status === op.status) op.status = observation.status
    }
    if (typeof observation.progress === 'number' && Number.isFinite(observation.progress)) {
      op.progress = Math.max(0, Math.min(100, Math.round(observation.progress * 10) / 10))
    }
    if (observation.message !== undefined) op.message = boundedText(observation.message, 1000)
    if (observation.result !== undefined) {
      const result: OperationResult = {}
      if (observation.result.summary !== undefined) {
        result.summary = boundedText(observation.result.summary, 2000)
      }
      if (observation.result.output !== undefined) {
        result.output = boundedText(observation.result.output, 8000)
      }
      if (Array.isArray(observation.result.artifacts)) {
        result.artifacts = observation.result.artifacts
          .filter((v): v is string => typeof v === 'string')
          .slice(0, 50)
          .map((v) => v.slice(0, 1000))
      }
      if (observation.result.url !== undefined) result.url = boundedText(observation.result.url, 2000)
      op.result = Object.keys(result).length ? result : undefined
    }
    if (observation.error !== undefined) op.error = boundedText(observation.error, 2000)

    const terminal = isTerminal(op.status)
    if (terminal) {
      op.completedAt = op.completedAt ?? now
      op.nextCheckAt = undefined
      op.nextCheckDelayMs = undefined
      op.stalledAt = undefined
    } else if (previousStatus !== op.status) {
      op.completedAt = undefined
    }

    const progressChanged =
      op.progress !== previousProgress ||
      op.message !== previousMessage ||
      !sameJson(before.result, op.result) ||
      (!terminal && previousStatus !== op.status)
    if (progressChanged) {
      op.lastProgressAt = now
      if (!terminal) {
        op.stalledAt = undefined
        op.stallHandled = false
      }
    }
    const changed =
      previousStatus !== op.status ||
      before.progress !== op.progress ||
      before.message !== op.message ||
      !sameJson(before.result, op.result) ||
      before.error !== op.error
    if (!changed) {
      this.save()
      return op
    }
    op.version += 1
    op.updatedAt = now
    this.save()
    this.notifyUpdate(op)
    this.emitWakeIfNeeded(op)
    return op
  }

  private scheduleNext(op: ExternalOperation, progressed: boolean): void {
    if (!this.adapters.get(op.kind)?.check || isTerminal(op.status)) {
      op.nextCheckAt = undefined
      return
    }
    const base = op.checkIntervalMs
    const max = op.maxCheckIntervalMs
    const previous = op.nextCheckDelayMs ?? base
    op.nextCheckDelayMs = progressed ? base : Math.min(max, Math.max(base, previous * 2))
    op.nextCheckAt = Date.now() + op.nextCheckDelayMs
  }

  private wakeFor(op: ExternalOperation, now: number): OperationWake | null {
    let reason: OperationWake['reason'] | undefined
    if (isTerminal(op.status) && op.terminalHandledVersion !== op.version) {
      reason = op.status === 'succeeded' ? 'completed' : op.status === 'failed' ? 'failed' : 'cancelled'
    } else if (op.status === 'unknown' && op.attentionHandledVersion !== op.version) {
      reason = 'attention'
    } else if (op.status === 'running' && op.stalledAt && !op.stallHandled) {
      reason = 'stalled'
    } else if (
      op.status === 'running' &&
      op.deadlineAt !== undefined &&
      now >= op.deadlineAt &&
      !op.deadlineHandled
    ) {
      reason = 'deadline'
    }
    if (!reason) return null
    return { operationId: op.id, taskId: op.taskId, reason, version: op.version, createdAt: now }
  }

  pendingWakesForTask(taskId: string, onlyOperationIds?: Set<string>): OperationWake[] {
    const now = Date.now()
    const wakes: OperationWake[] = []
    for (const op of this.operations.values()) {
      if (op.taskId !== taskId) continue
      if (onlyOperationIds && !onlyOperationIds.has(op.id)) continue
      const wake = this.wakeFor(op, now)
      if (wake) wakes.push(wake)
    }
    return wakes
  }

  pendingTaskIds(): string[] {
    const ids = new Set<string>()
    const now = Date.now()
    for (const op of this.operations.values()) {
      if (this.wakeFor(op, now)) ids.add(op.taskId)
    }
    return [...ids]
  }

  /** Runtime 真正接住这次唤醒后调用；counted=false 用于预算拒绝对话。 */
  markWakeHandled(wake: OperationWake, counted = true): boolean {
    const op = this.operations.get(wake.operationId)
    if (!op || op.taskId !== wake.taskId) return false
    if (wake.reason === 'completed' || wake.reason === 'failed' || wake.reason === 'cancelled') {
      op.terminalHandledVersion = Math.max(op.terminalHandledVersion ?? 0, wake.version)
    } else if (wake.reason === 'attention') {
      op.attentionHandledVersion = Math.max(op.attentionHandledVersion ?? 0, wake.version)
    } else if (wake.reason === 'stalled') {
      op.stallHandled = true
    } else if (wake.reason === 'deadline') {
      op.deadlineHandled = true
    }
    if (counted) {
      op.wakeCount += 1
      op.lastWakeAt = Date.now()
    }
    this.save()
    return true
  }

  /**
   * Runtime 这次没能接管 wake（重启恢复时前台被占等）时调用：
   * 只释放内存中的“已通知”去重，不消费 wakeCount，下一次 tick 会重新通知。
   */
  releaseWake(wake: OperationWake): void {
    const op = this.operations.get(wake.operationId)
    if (!op) return
    this.signalled.delete(this.wakeKey(op, wake))
  }

  private async checkOperation(op: ExternalOperation): Promise<void> {
    const adapter = this.adapters.get(op.kind)
    if (!adapter?.check || this.checking.has(op.id) || op.status !== 'running') return
    this.checking.add(op.id)
    const beforeProgressAt = op.lastProgressAt
    try {
      const observation = await adapter.check(clone(op))
      const current = this.operations.get(op.id)
      if (!current) return
      let progressed = false
      if (observation) {
        this.applyObservation(op.id, observation)
        progressed = (this.operations.get(op.id)?.lastProgressAt ?? 0) > beforeProgressAt
      }
      const after = this.operations.get(op.id)
      if (!after) return
      after.checkCount += 1
      after.lastCheckedAt = Date.now()
      after.consecutiveCheckFailures = 0
      after.lastCheckError = undefined
      after.updatedAt = Date.now()
      if (after.status === 'running') this.scheduleNext(after, progressed)
      this.save()
      this.emitWakeIfNeeded(after)
    } catch (err) {
      const current = this.operations.get(op.id)
      if (!current) return
      const message = err instanceof Error ? err.message : String(err)
      current.checkCount += 1
      current.lastCheckedAt = Date.now()
      current.consecutiveCheckFailures += 1
      current.lastCheckError = message.slice(0, 600)
      current.updatedAt = Date.now()
      if (current.status === 'running') {
        if (current.consecutiveCheckFailures >= 3) {
          this.applyObservation(op.id, {
            status: 'unknown',
            message: `状态检查连续失败：${current.lastCheckError}`
          })
        } else {
          this.scheduleNext(current, false)
        }
      }
      this.save()
      const after = this.operations.get(op.id)
      if (after) this.emitWakeIfNeeded(after)
    } finally {
      this.checking.delete(op.id)
    }
  }

  private tick(): void {
    const now = Date.now()
    for (const op of [...this.operations.values()]) {
      if (op.status === 'running' && op.stallAfterMs && !op.stalledAt) {
        const stallAfter = op.stallAfterMs
        if (now - op.lastProgressAt >= stallAfter) {
          const checker = Boolean(this.adapters.get(op.kind)?.check)
          // 有检查器的操作不能只看旧的 lastProgressAt：先让检查器在到达停滞阈值后
          // 真正看一次（例如脚本的 outputTail），确认没进展后才算 stalled。
          const probeStale = (op.lastCheckedAt ?? 0) < op.lastProgressAt + stallAfter
          if (checker && (this.checking.has(op.id) || probeStale)) {
            if (probeStale && !this.checking.has(op.id)) void this.checkOperation(op)
            this.emitWakeIfNeeded(op)
            continue
          }
          op.stalledAt = now
          op.updatedAt = now
          this.save()
          this.notifyUpdate(op)
        }
      }
      if (op.status === 'running' && op.nextCheckAt && op.nextCheckAt <= now) {
        this.emitWakeIfNeeded(op)
        void this.checkOperation(op)
      } else {
        this.emitWakeIfNeeded(op)
      }
    }
  }

  async cancelForTask(taskId: string): Promise<string[]> {
    const cancelled: string[] = []
    for (const op of [...this.operations.values()]) {
      if (op.taskId !== taskId || op.status !== 'running') continue
      const adapter = this.adapters.get(op.kind)
      if (!adapter?.cancel) continue
      try {
        const result = await adapter.cancel(clone(op))
        if (result.ok) cancelled.push(op.id)
        else if (result.error) {
          this.applyObservation(op.id, { message: result.error })
        }
      } catch (err) {
        this.applyObservation(op.id, {
          message: err instanceof Error ? err.message : String(err)
        })
      }
    }
    return cancelled
  }

  stop(): void {
    clearInterval(this.timer)
  }
}

/** 第一个真实适配器：后台脚本 / 命令由 ScriptManager 管理，退出即事实。 */
function scriptOperationAdapter(): OperationAdapter {
  return {
    kind: 'script',
    check(op) {
      const scriptId = op.sourceRef?.scriptId
      const script = scriptId ? scriptManager.get(scriptId) : null
      if (!script) {
        return {
          status: 'unknown',
          message: '应用重启或脚本记录已清理，无法确认这个本地操作的结果；不要重新提交，先核实。'
        }
      }
      if (script.status === 'running') {
        // 输出尾部有变化就算有进展；stallAfterMs 应该看“多久没有新输出”，
        // 而不是从创建起固定计时。只更新 result.output，不改状态。
        const tail = script.outputTail?.trim() ?? ''
        if (!tail || tail === op.result?.output) return null
        return { result: { ...(op.result ?? {}), output: tail } }
      }
      if (script.status === 'exited') {
        return {
          status: 'succeeded',
          progress: 100,
          message: '脚本已正常结束',
          result: {
            summary: script.label ? `「${script.label}」已正常结束` : '后台脚本已正常结束',
            ...(script.outputTail?.trim() ? { output: script.outputTail.trim() } : {})
          }
        }
      }
      if (script.status === 'stopped') {
        return { status: 'cancelled', message: '脚本已被停止' }
      }
      return {
        status: 'failed',
        error: script.error ?? '脚本执行失败',
        result: {
          summary: script.label ? `「${script.label}」执行失败` : '后台脚本执行失败',
          ...(script.outputTail?.trim() ? { output: script.outputTail.trim() } : {})
        }
      }
    },
    cancel(op) {
      const scriptId = op.sourceRef?.scriptId
      if (!scriptId) return { ok: false, error: '缺少脚本句柄' }
      return scriptManager.stop(scriptId)
    }
  }
}

export const operationManager = new OperationManager()
