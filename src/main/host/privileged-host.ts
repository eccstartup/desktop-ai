/**
 * 特权能力宿主（阶段 5）。
 *
 * 只负责“长会话 / 事件流”的通用生命周期、所有权、授权与取消：
 * - 领域服务（例如会议会话）注册一个 session 能力的 descriptor 与驱动；
 * - 宿主持有会话状态、AbortController、流缓冲与订阅者；
 * - 普通插件拿不到本模块（它在主进程内部），只能通过被授予的 descriptor 与能力计划看见；
 * - 不向 RuntimeHooks 或第三方插件暴露任何对象。
 *
 * 资源归属：
 * - 会话由发起者（默认必须是用户显式开始）拥有；
 * - 领域服务实现 start() 并在其中持有真实资源（如音频采集句柄）；
 * - 宿主只持有生命周期与事件流，并在 stop / 超时 / 失败时 abort，要求 driver 释放资源；
 * - 流默认只允许用户 / 系统读取；只有 allowedAgentIds 里且 stream.agentAccess !== false 的
 *   智能体才能读取。
 */

import crypto from 'node:crypto'
import type { CapabilityDescriptor } from '../../../vendor/zhiliao-core/src/capability/types'

export type HostCaller =
  | { kind: 'user'; id?: string }
  | { kind: 'agent'; agentId: string; taskId?: string }
  | { kind: 'system'; id?: string }

export type HostSessionState = 'starting' | 'live' | 'paused' | 'ended' | 'failed'

export interface HostSessionRecord {
  id: string
  capabilityId: string
  title: string
  owner: HostCaller
  state: HostSessionState
  createdAt: number
  updatedAt: number
  endedAt?: number
  /** 结束 / 失败原因码：user / timeout / provider-error / app-restart … */
  reason?: string
  error?: string
  /** 用户开始会话时显式允许读取事件流的智能体身份。 */
  allowedAgentIds: string[]
  metadata: Record<string, unknown>
}

export interface HostStreamSpec {
  name: string
  mediaType: 'text' | 'json'
  description: string
  /** false 时即使该智能体在 allowedAgentIds 里也不能读取（例如面向用户的派生流）。 */
  agentAccess?: boolean
}

export type HostStreamFrameKind = 'delta' | 'final' | 'status'

export interface HostStreamFrame {
  seq: number
  ts: number
  kind: HostStreamFrameKind
  /** 必须是可 JSON 序列化的纯数据；不接受 Buffer / Uint8Array / 原始音频。 */
  data: unknown
}

export interface HostStartInput {
  sessionId: string
  capabilityId: string
  title: string
  caller: HostCaller
  allowedAgentIds: string[]
  metadata: Record<string, unknown>
  signal: AbortSignal
}

export interface HostSessionDriver {
  pause?(): void | Promise<void>
  resume?(): void | Promise<void>
  stop?(reason: string): void | Promise<void>
  /** 可选的只读状态快照（例如会议当前时长 / 行数）。 */
  snapshot?(): Record<string, unknown>
}

export interface PrivilegedCapabilityProvider {
  descriptor: CapabilityDescriptor
  streams?: HostStreamSpec[]
  /** 单次会话最长存活时间；超时由宿主自动 stop('timeout')。 */
  maxDurationMs?: number
  /** 是否允许智能体自己发起（默认 false：必须由用户显式开始）。 */
  allowAgentStart?: boolean
  start(input: HostStartInput): HostSessionDriver | Promise<HostSessionDriver>
}

export interface HostChangeEvent {
  type: 'session' | 'frame'
  sessionId: string
  record?: HostSessionRecord
  stream?: string
  frame?: HostStreamFrame
}

export interface HostStreamSubscription {
  unsubscribe: () => void
  replay: HostStreamFrame[]
  dropped: number
  nextSeq: number
}

export interface HostOpenOptions {
  title?: string
  caller: HostCaller
  allowedAgentIds?: string[]
  metadata?: Record<string, unknown>
}

export interface PrivilegedHostOptions {
  maxFramesPerStream?: number
  now?: () => number
  newId?: () => string
}

interface StreamRuntime {
  spec: HostStreamSpec
  frames: HostStreamFrame[]
  nextSeq: number
  dropped: number
  subscribers: Set<(frame: HostStreamFrame) => void>
}

interface SessionRuntime {
  record: HostSessionRecord
  provider: PrivilegedCapabilityProvider
  driver?: HostSessionDriver
  abort: AbortController
  streams: Map<string, StreamRuntime>
  timer?: ReturnType<typeof setTimeout>
}

const DEFAULT_MAX_FRAMES = 500
const TERMINAL: ReadonlySet<HostSessionState> = new Set(['ended', 'failed'])

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 只接受可 JSON 序列化的数据；二进制 / Buffer 等原始数据直接拒绝。 */
export function assertHostFrameData(value: unknown, depth = 0): void {
  if (depth > 20) throw new Error('事件数据嵌套过深')
  if (value === null || value === undefined) return
  const t = typeof value
  if (t === 'string' || t === 'boolean') return
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error('事件数据只能是有限数值')
    return
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    throw new Error('事件流只接受可序列化的文本 / JSON，不接受二进制或原始音频')
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    throw new Error('事件流只接受可序列化的文本 / JSON，不接受二进制或原始音频')
  }
  if (Array.isArray(value)) {
    for (const item of value) assertHostFrameData(item, depth + 1)
    return
  }
  if (t === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      assertHostFrameData(item, depth + 1)
    }
    return
  }
  throw new Error('事件数据只能是可序列化的文本 / JSON')
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export class PrivilegedCapabilityHost {
  private readonly providers = new Map<string, PrivilegedCapabilityProvider>()
  private readonly sessions = new Map<string, SessionRuntime>()
  private readonly listeners = new Set<(event: HostChangeEvent) => void>()
  private readonly maxFramesPerStream: number
  private readonly now: () => number
  private readonly newId: () => string

  constructor(options: PrivilegedHostOptions = {}) {
    this.maxFramesPerStream = Math.max(1, options.maxFramesPerStream ?? DEFAULT_MAX_FRAMES)
    this.now = options.now ?? (() => Date.now())
    this.newId = options.newId ?? (() => `hs_${crypto.randomBytes(5).toString('hex')}`)
  }

  /** 注册一个特权能力（目前只接受 session 类）。重复 id 直接拒绝。 */
  register(provider: PrivilegedCapabilityProvider): void {
    const descriptor = provider.descriptor
    if (descriptor.kind !== 'session') {
      throw new Error(`特权能力宿主只接受 session 类能力（收到 ${descriptor.kind}）`)
    }
    if (!descriptor.id || this.providers.has(descriptor.id)) {
      throw new Error(`特权能力 id 缺失或重复：${descriptor.id}`)
    }
    const streamNames = new Set<string>()
    for (const stream of provider.streams ?? []) {
      if (!stream.name || streamNames.has(stream.name)) {
        throw new Error(`特权能力 ${descriptor.id} 的流名缺失或重复：${stream.name}`)
      }
      streamNames.add(stream.name)
    }
    this.providers.set(descriptor.id, provider)
  }

  /** 供 Capability Catalog 读取的 descriptor 列表（只读副本）。 */
  descriptors(): CapabilityDescriptor[] {
    return [...this.providers.values()].map((provider) => copy(provider.descriptor))
  }

  hasProvider(capabilityId: string): boolean {
    return this.providers.has(capabilityId)
  }

  onChange(listener: (event: HostChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: HostChangeEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        /* 观察者失败不影响会话 */
      }
    }
  }

  private snapshotRecord(record: HostSessionRecord): HostSessionRecord {
    return copy(record)
  }

  private requireSession(sessionId: string): SessionRuntime {
    const runtime = this.sessions.get(sessionId)
    if (!runtime) throw new Error(`没有这个特权会话：${sessionId}`)
    return runtime
  }

  private assertControl(runtime: SessionRuntime, caller: HostCaller): void {
    if (caller.kind === 'user' || caller.kind === 'system') return
    const owner = runtime.record.owner
    if (owner.kind === 'agent' && owner.agentId === caller.agentId) return
    throw new Error('这个调用者不能控制这个特权会话')
  }

  private assertRead(runtime: SessionRuntime, spec: HostStreamSpec, caller: HostCaller): void {
    if (caller.kind === 'user' || caller.kind === 'system') return
    if (spec.agentAccess === false) {
      throw new Error('这个事件流不对智能体开放')
    }
    if (!runtime.record.allowedAgentIds.includes(caller.agentId)) {
      throw new Error('这个智能体没有被授予读取这个特权会话事件的范围')
    }
  }

  /**
   * 开始一个长会话。默认只有用户 / 系统能发起；领域服务如需允许智能体发起，
   * 必须在注册时显式 allowAgentStart。
   */
  async open(capabilityId: string, options: HostOpenOptions): Promise<HostSessionRecord> {
    const provider = this.providers.get(capabilityId)
    if (!provider) throw new Error(`没有注册特权能力：${capabilityId}`)
    const descriptor = provider.descriptor
    if (!descriptor.enabled) throw new Error(descriptor.disabledReason ?? '这个特权能力未启用')
    if (descriptor.health !== 'ready') {
      throw new Error(descriptor.healthReason ?? '这个特权能力当前不可用')
    }
    if (options.caller.kind === 'agent' && !provider.allowAgentStart) {
      throw new Error('这个特权会话需要用户显式开始，智能体不能自行启动')
    }
    const now = this.now()
    const sessionId = this.newId()
    const record: HostSessionRecord = {
      id: sessionId,
      capabilityId,
      title: options.title?.trim() || descriptor.title || capabilityId,
      owner: copy(options.caller),
      state: 'starting',
      createdAt: now,
      updatedAt: now,
      allowedAgentIds: [...new Set(options.allowedAgentIds ?? [])],
      metadata: { ...(options.metadata ?? {}) }
    }
    const streams = new Map<string, StreamRuntime>()
    for (const spec of provider.streams ?? []) {
      streams.set(spec.name, {
        spec,
        frames: [],
        nextSeq: 1,
        dropped: 0,
        subscribers: new Set()
      })
    }
    const runtime: SessionRuntime = {
      record,
      provider,
      abort: new AbortController(),
      streams
    }
    this.sessions.set(sessionId, runtime)
    this.emit({ type: 'session', sessionId, record: this.snapshotRecord(record) })

    try {
      const driver = await provider.start({
        sessionId,
        capabilityId,
        title: record.title,
        caller: copy(options.caller),
        allowedAgentIds: [...record.allowedAgentIds],
        metadata: { ...record.metadata },
        signal: runtime.abort.signal
      })
      runtime.driver = driver
      if (runtime.record.state === 'starting') {
        runtime.record.state = 'live'
        runtime.record.updatedAt = this.now()
        this.emit({ type: 'session', sessionId, record: this.snapshotRecord(runtime.record) })
      } else if (TERMINAL.has(runtime.record.state)) {
        // 启动期间用户已经 stop：立即释放刚取得的驱动，不留下资源。
        try {
          await driver.stop?.(runtime.record.reason ?? 'aborted')
        } catch {
          /* 已结束的会话不再因驱动释放失败而复活 */
        }
      }
      if (
        provider.maxDurationMs &&
        provider.maxDurationMs > 0 &&
        !TERMINAL.has(runtime.record.state)
      ) {
        runtime.timer = setTimeout(() => {
          void this.stop(sessionId, { reason: 'timeout' }).catch(() => undefined)
        }, provider.maxDurationMs)
        runtime.timer.unref?.()
      }
      return this.snapshotRecord(runtime.record)
    } catch (err) {
      this.failRuntime(runtime, messageOf(err))
      throw new Error(messageOf(err))
    }
  }

  private failRuntime(runtime: SessionRuntime, error: string): void {
    if (TERMINAL.has(runtime.record.state)) return
    runtime.record.state = 'failed'
    runtime.record.error = error
    runtime.record.reason = runtime.record.reason ?? 'provider-error'
    runtime.record.updatedAt = this.now()
    runtime.record.endedAt = runtime.record.updatedAt
    runtime.abort.abort()
    if (runtime.timer) {
      clearTimeout(runtime.timer)
      delete runtime.timer
    }
    for (const stream of runtime.streams.values()) stream.subscribers.clear()
    // 失败也要让领域服务释放自持资源；失败只影响本会话。
    try {
      // driver.stop 可能是异步的；不接住拒绝会变成 unhandledRejection。
      void Promise.resolve(runtime.driver?.stop?.('failed')).catch(() => undefined)
    } catch {
      /* ignore */
    }
    this.emit({
      type: 'session',
      sessionId: runtime.record.id,
      record: this.snapshotRecord(runtime.record)
    })
  }

  /** 由领域服务报告运行期失败：会话进入 failed，abort 并清理流订阅。 */
  fail(sessionId: string, error: string): HostSessionRecord {
    const runtime = this.requireSession(sessionId)
    this.failRuntime(runtime, error)
    return this.snapshotRecord(runtime.record)
  }

  async pause(sessionId: string, caller: HostCaller = { kind: 'system' }): Promise<HostSessionRecord> {
    const runtime = this.requireSession(sessionId)
    this.assertControl(runtime, caller)
    if (runtime.record.state !== 'live') return this.snapshotRecord(runtime.record)
    try {
      await runtime.driver?.pause?.()
    } catch (err) {
      this.failRuntime(runtime, messageOf(err))
      throw new Error(messageOf(err))
    }
    // await 期间用户可能已经 stop / fail；终态不能被这次 pause 覆盖。
    if (runtime.record.state !== 'live') return this.snapshotRecord(runtime.record)
    runtime.record.state = 'paused'
    runtime.record.updatedAt = this.now()
    this.emit({ type: 'session', sessionId, record: this.snapshotRecord(runtime.record) })
    return this.snapshotRecord(runtime.record)
  }

  async resume(sessionId: string, caller: HostCaller = { kind: 'system' }): Promise<HostSessionRecord> {
    const runtime = this.requireSession(sessionId)
    this.assertControl(runtime, caller)
    if (runtime.record.state !== 'paused') return this.snapshotRecord(runtime.record)
    try {
      await runtime.driver?.resume?.()
    } catch (err) {
      this.failRuntime(runtime, messageOf(err))
      throw new Error(messageOf(err))
    }
    // 同 pause：await 之后按当前状态再决定，不能把已终结的会话写回 live。
    if (runtime.record.state !== 'paused') return this.snapshotRecord(runtime.record)
    runtime.record.state = 'live'
    runtime.record.updatedAt = this.now()
    this.emit({ type: 'session', sessionId, record: this.snapshotRecord(runtime.record) })
    return this.snapshotRecord(runtime.record)
  }

  /**
   * 结束会话：幂等；abort 驱动、调用 driver.stop 释放资源、清空订阅并写入审计。
   * 默认调用者是 system（领域服务 / 内部定时器）；用户也可以通过 caller=user 调用。
   */
  async stop(
    sessionId: string,
    options: { reason?: string; caller?: HostCaller } = {}
  ): Promise<HostSessionRecord> {
    const runtime = this.requireSession(sessionId)
    this.assertControl(runtime, options.caller ?? { kind: 'system' })
    if (TERMINAL.has(runtime.record.state)) return this.snapshotRecord(runtime.record)
    const reason = options.reason ?? 'user'
    runtime.record.state = 'ended'
    runtime.record.reason = reason
    runtime.record.endedAt = this.now()
    runtime.record.updatedAt = runtime.record.endedAt
    runtime.abort.abort()
    if (runtime.timer) {
      clearTimeout(runtime.timer)
      delete runtime.timer
    }
    for (const stream of runtime.streams.values()) stream.subscribers.clear()
    try {
      await runtime.driver?.stop?.(reason)
    } catch (err) {
      runtime.record.error = messageOf(err)
    }
    this.emit({ type: 'session', sessionId, record: this.snapshotRecord(runtime.record) })
    return this.snapshotRecord(runtime.record)
  }

  /** 领域服务把事件写进自己声明的流。未声明的流、终止后的会话、二进制数据都拒绝。 */
  publish(
    sessionId: string,
    streamName: string,
    frame: { kind?: HostStreamFrameKind; data: unknown }
  ): HostStreamFrame {
    const runtime = this.requireSession(sessionId)
    const stream = runtime.streams.get(streamName)
    if (!stream) throw new Error(`特权能力没有声明事件流：${streamName}`)
    if (runtime.record.state !== 'live' && runtime.record.state !== 'paused') {
      throw new Error('会话不在运行中，不能写入事件流')
    }
    assertHostFrameData(frame.data)
    const out: HostStreamFrame = {
      seq: stream.nextSeq++,
      ts: this.now(),
      kind: frame.kind ?? 'delta',
      data: copy(frame.data)
    }
    stream.frames.push(out)
    while (stream.frames.length > this.maxFramesPerStream) {
      stream.frames.shift()
      stream.dropped += 1
    }
    runtime.record.updatedAt = out.ts
    for (const subscriber of [...stream.subscribers]) {
      try {
        subscriber(out)
      } catch {
        /* 订阅者异常不影响其他订阅者 */
      }
    }
    this.emit({ type: 'frame', sessionId, stream: streamName, frame: out })
    return out
  }

  /** 读取事件流：用户 / 系统总是允许；智能体需要在 allowedAgentIds 且流对它开放。 */
  readStream(
    sessionId: string,
    streamName: string,
    caller: HostCaller,
    afterSeq = 0
  ): { frames: HostStreamFrame[]; dropped: number; nextSeq: number } {
    const runtime = this.requireSession(sessionId)
    const stream = runtime.streams.get(streamName)
    if (!stream) throw new Error(`特权能力没有声明事件流：${streamName}`)
    this.assertRead(runtime, stream.spec, caller)
    return {
      frames: stream.frames.filter((frame) => frame.seq > afterSeq).map((frame) => copy(frame)),
      dropped: stream.dropped,
      nextSeq: stream.nextSeq
    }
  }

  subscribeStream(
    sessionId: string,
    streamName: string,
    caller: HostCaller,
    onFrame: (frame: HostStreamFrame) => void,
    options: { afterSeq?: number } = {}
  ): HostStreamSubscription {
    const runtime = this.requireSession(sessionId)
    const stream = runtime.streams.get(streamName)
    if (!stream) throw new Error(`特权能力没有声明事件流：${streamName}`)
    this.assertRead(runtime, stream.spec, caller)
    const afterSeq = options.afterSeq ?? 0
    const replay = stream.frames
      .filter((frame) => frame.seq > afterSeq)
      .map((frame) => copy(frame))
    if (!TERMINAL.has(runtime.record.state)) stream.subscribers.add(onFrame)
    return {
      unsubscribe: () => stream.subscribers.delete(onFrame),
      replay,
      dropped: stream.dropped,
      nextSeq: stream.nextSeq
    }
  }

  getSession(sessionId: string): HostSessionRecord | undefined {
    const runtime = this.sessions.get(sessionId)
    return runtime ? this.snapshotRecord(runtime.record) : undefined
  }

  /** 领域服务可选的只读状态快照（driver.snapshot 优先）。 */
  getSessionMetadata(sessionId: string): Record<string, unknown> {
    const runtime = this.requireSession(sessionId)
    try {
      return { ...runtime.record.metadata, ...(runtime.driver?.snapshot?.() ?? {}) }
    } catch {
      return { ...runtime.record.metadata }
    }
  }

  listSessions(filter?: { state?: HostSessionState }): HostSessionRecord[] {
    return [...this.sessions.values()]
      .filter((runtime) => !filter?.state || runtime.record.state === filter.state)
      .map((runtime) => this.snapshotRecord(runtime.record))
  }

  /** 测试与诊断：清空所有会话（不用于正常运行路径）。 */
  async disposeAll(reason = 'dispose'): Promise<void> {
    for (const sessionId of [...this.sessions.keys()]) {
      try {
        await this.stop(sessionId, { reason, caller: { kind: 'system' } })
      } catch {
        /* ignore */
      }
    }
    this.sessions.clear()
  }
}
