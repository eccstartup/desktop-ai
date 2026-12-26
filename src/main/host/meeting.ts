/**
 * 会议会话领域服务（阶段 5 的首个特权能力验证者）。
 *
 * 这是“特权能力宿主”的第一个真实领域服务：
 * - 领域服务自己持有会议会话的资源与生命周期；
 * - 宿主只提供长会话 / 事件流 / 授权 / 取消的通用接口；
 * - 普通智能体 / 插件只能拿到转写文本事件（并且要用户在开始时显式授权）；
 *   原始系统音频不进入宿主事件流，也不暴露给普通插件；
 * - 状态持久化到 dataPath('meetings/sessions.json')，应用重启后遗留的 live 会话
 *   标记为中断，不假装还在运行。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dataPath } from '../store'
import {
  PrivilegedCapabilityHost,
  type HostCaller,
  type HostSessionDriver,
  type HostSessionRecord,
  type HostStreamFrame,
  type PrivilegedCapabilityProvider
} from './privileged-host'
import type {
  MeetingSessionView,
  MeetingTranscriptLine
} from '../../shared/meeting'

export type { MeetingSessionView, MeetingTranscriptLine } from '../../shared/meeting'

export const MEETING_CAPABILITY_ID = 'session:meeting'
export const MEETING_TRANSCRIPT_STREAM = 'transcript'

const MEETING_STORE_REL = path.join('meetings', 'sessions.json')
const MAX_TRANSCRIPT_LINES = 5000
const MAX_TRANSCRIPT_CHARS = 500_000
const MAX_LINE_CHARS = 4000

interface StoredMeeting {
  session: HostSessionRecord
  transcript: MeetingTranscriptLine[]
}

export interface MeetingStartOptions {
  /** 显式允许哪些智能体读取这个会议会话的转写事件。 */
  allowedAgentIds?: string[]
}

export interface MeetingServiceOptions {
  host?: PrivilegedCapabilityHost
  /** 测试可注入的文件路径；默认 dataPath('meetings/sessions.json')。 */
  dataFile?: string
}

export const MEETING_CAPABILITY_DESCRIPTOR: PrivilegedCapabilityProvider['descriptor'] = {
  id: MEETING_CAPABILITY_ID,
  kind: 'session',
  packageId: 'builtin:host:meeting',
  origin: 'builtin',
  version: '1',
  title: '会议会话',
  description:
    '宿主领域服务持有的会议记录长会话：只暴露转写文本事件；原始系统音频不进入事件流，也不暴露给普通插件。',
  provides: ['meeting'],
  requires: ['audio-capture'],
  health: 'ready',
  enabled: true,
  keywords: ['meeting', 'session', 'transcript'],
  source: '知了宿主 · 会议会话领域服务'
}

export class MeetingSessionService {
  readonly host: PrivilegedCapabilityHost
  private readonly dataFile: string
  private readonly meetings = new Map<string, StoredMeeting>()
  private readonly provider: PrivilegedCapabilityProvider

  constructor(options: MeetingServiceOptions = {}) {
    this.host = options.host ?? new PrivilegedCapabilityHost()
    this.dataFile = options.dataFile ?? dataPath(MEETING_STORE_REL)
    this.provider = {
      descriptor: MEETING_CAPABILITY_DESCRIPTOR,
      streams: [
        {
          name: MEETING_TRANSCRIPT_STREAM,
          mediaType: 'text',
          description: '会议转写文本（逐段，final）；不包含原始音频',
          agentAccess: true
        }
      ],
      maxDurationMs: 6 * 60 * 60 * 1000,
      allowAgentStart: false,
      start: (input) => this.startDriver(input.sessionId)
    }
    if (!this.host.hasProvider(MEETING_CAPABILITY_ID)) this.host.register(this.provider)
    this.host.onChange((event) => {
      if (event.type !== 'session' || !event.record) return
      const stored = this.meetings.get(event.record.id)
      if (!stored) return
      stored.session = event.record
      this.persist()
    })
    this.load()
  }

  private startDriver(sessionId: string): HostSessionDriver {
    // 这里不需要为会议额外持有真实音频；真正采集由音频领域服务负责，
    // 它只把转写文本通过 appendTranscript 写入本会话。
    // driver 持有 sessionId 便于未来接入采集句柄并响应 abort。
    let paused = false
    return {
      pause: () => {
        paused = true
        void sessionId
      },
      resume: () => {
        paused = false
      },
      stop: () => {
        paused = true
      },
      snapshot: () => ({
        transcriptLines: this.meetings.get(sessionId)?.transcript.length ?? 0,
        paused
      })
    }
  }

  private load(): void {
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'))
    } catch {
      return
    }
    const list =
      raw && typeof raw === 'object' && Array.isArray((raw as { sessions?: unknown }).sessions)
        ? ((raw as { sessions: unknown[] }).sessions)
        : []
    let changed = false
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as Partial<StoredMeeting>
      if (!candidate.session || typeof candidate.session.id !== 'string') continue
      const transcript = Array.isArray(candidate.transcript) ? candidate.transcript : []
      const stored: StoredMeeting = {
        session: candidate.session,
        transcript: transcript.filter(
          (line): line is MeetingTranscriptLine =>
            Boolean(line) && typeof line.text === 'string' && typeof line.seq === 'number'
        )
      }
      // 上次进程遗留的活跃会话：标记为中断，不假装还在运行。
      if (
        stored.session.state === 'live' ||
        stored.session.state === 'paused' ||
        stored.session.state === 'starting'
      ) {
        stored.session.state = 'failed'
        stored.session.reason = 'app-restarted'
        stored.session.error = '应用重启，会议会话已中断'
        stored.session.endedAt = stored.session.updatedAt = Date.now()
        changed = true
      }
      this.meetings.set(stored.session.id, stored)
    }
    if (changed) this.persist()
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true })
      const tmp = `${this.dataFile}.${process.pid}.tmp`
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: 1, sessions: [...this.meetings.values()] }, null, 2),
        { encoding: 'utf8', mode: 0o600 }
      )
      fs.renameSync(tmp, this.dataFile)
    } catch {
      /* 持久化失败不影响内存中的会话 */
    }
  }

  /** 用户开始一个会议会话。智能体不能自行开始（宿主 allowAgentStart=false）。 */
  async start(title: string, options: MeetingStartOptions = {}): Promise<MeetingSessionView> {
    const record = await this.host.open(MEETING_CAPABILITY_ID, {
      title,
      caller: { kind: 'user' },
      allowedAgentIds: options.allowedAgentIds ?? []
    })
    const stored: StoredMeeting = { session: record, transcript: [] }
    this.meetings.set(record.id, stored)
    this.persist()
    return this.view(stored)
  }

  private view(stored: StoredMeeting): MeetingSessionView {
    return { ...stored.session, transcript: stored.transcript.map((line) => ({ ...line })) }
  }

  get(sessionId: string): MeetingSessionView | undefined {
    const stored = this.meetings.get(sessionId)
    if (stored) return this.view(stored)
    const live = this.host.getSession(sessionId)
    return live ? { ...live, transcript: [] } : undefined
  }

  list(): MeetingSessionView[] {
    return [...this.meetings.values()]
      .map((stored) => this.view(stored))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async pause(sessionId: string, caller: HostCaller = { kind: 'user' }): Promise<MeetingSessionView> {
    const record = await this.host.pause(sessionId, caller)
    return this.withTranscript(record)
  }

  async resume(sessionId: string, caller: HostCaller = { kind: 'user' }): Promise<MeetingSessionView> {
    const record = await this.host.resume(sessionId, caller)
    return this.withTranscript(record)
  }

  async stop(
    sessionId: string,
    options: { reason?: string; caller?: HostCaller } = {}
  ): Promise<MeetingSessionView> {
    const record = await this.host.stop(sessionId, {
      reason: options.reason ?? 'user',
      caller: options.caller ?? { kind: 'user' }
    })
    return this.withTranscript(record)
  }

  private withTranscript(record: HostSessionRecord): MeetingSessionView {
    const stored = this.meetings.get(record.id)
    return { ...record, transcript: stored ? stored.transcript.map((line) => ({ ...line })) : [] }
  }

  /**
   * 追加一段会议转写文本（来自音频/ASR 领域服务或用户手工粘贴）。
   * 会话不存在 / 已结束 / 文本非法都会显式报错；不写入原始音频。
   */
  appendTranscript(
    sessionId: string,
    input: { text: string; speaker?: string; at?: number }
  ): MeetingTranscriptLine {
    const stored = this.meetings.get(sessionId)
    if (!stored) throw new Error('没有这个会议会话')
    const text = typeof input?.text === 'string' ? input.text.trim() : ''
    if (!text) throw new Error('转写文本不能为空')
    if (text.length > MAX_LINE_CHARS) throw new Error(`单段转写超过 ${MAX_LINE_CHARS} 字上限`)
    const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
    const speaker = typeof input.speaker === 'string' && input.speaker.trim()
      ? input.speaker.trim().slice(0, 80)
      : undefined
    const id = `ln_${crypto.randomBytes(4).toString('hex')}`
    const frame = this.host.publish(sessionId, MEETING_TRANSCRIPT_STREAM, {
      kind: 'final',
      data: { id, at, text, ...(speaker ? { speaker } : {}) }
    })
    const line: MeetingTranscriptLine = {
      seq: frame.seq,
      id,
      at,
      text,
      ...(speaker ? { speaker } : {})
    }
    stored.transcript.push(line)
    this.trimTranscript(stored)
    // host.publish 会更新会话的 updatedAt（本次转写时间）；把它同步回会议视图，
    // 否则 list()/get() 与持久化文件里的 updatedAt 会一直停在最后一次状态变化。
    const current = this.host.getSession(sessionId)
    if (current) stored.session = current
    this.persist()
    return { ...line }
  }

  private trimTranscript(stored: StoredMeeting): void {
    while (stored.transcript.length > MAX_TRANSCRIPT_LINES) stored.transcript.shift()
    let total = stored.transcript.reduce((sum, line) => sum + line.text.length, 0)
    while (total > MAX_TRANSCRIPT_CHARS && stored.transcript.length > 1) {
      const removed = stored.transcript.shift()
      total -= removed?.text.length ?? 0
    }
  }

  /** 订阅会议转写流（只返回文本事件）；会先重放 afterSeq 之后已有的段落。 */
  subscribeTranscript(
    sessionId: string,
    caller: HostCaller,
    onLine: (line: MeetingTranscriptLine) => void,
    options: { afterSeq?: number } = {}
  ): {
    unsubscribe: () => void
    replay: MeetingTranscriptLine[]
    dropped: number
    nextSeq: number
  } {
    const handle = this.host.subscribeStream(
      sessionId,
      MEETING_TRANSCRIPT_STREAM,
      caller,
      (frame: HostStreamFrame) => {
        const data = frame.data as { id?: string; at?: number; text?: string; speaker?: string }
        if (!data || typeof data.text !== 'string') return
        onLine({
          seq: frame.seq,
          id: data.id ?? `ln_${frame.seq}`,
          at: data.at ?? frame.ts,
          text: data.text,
          ...(data.speaker ? { speaker: data.speaker } : {})
        })
      },
      options
    )
    return {
      unsubscribe: handle.unsubscribe,
      replay: handle.replay
        .map((frame) => {
          const data = frame.data as { id?: string; at?: number; text?: string; speaker?: string }
          if (!data || typeof data.text !== 'string') return null
          return {
            seq: frame.seq,
            id: data.id ?? `ln_${frame.seq}`,
            at: data.at ?? frame.ts,
            text: data.text,
            ...(data.speaker ? { speaker: data.speaker } : {})
          } satisfies MeetingTranscriptLine
        })
        .filter((line): line is MeetingTranscriptLine => Boolean(line)),
      dropped: handle.dropped,
      nextSeq: handle.nextSeq
    }
  }

  /** 诊断 / 展示用的只读派生视图；不包含原始音频。 */
  diagnostics(): {
    capabilityId: string
    state: string
    sessions: Array<{ id: string; title: string; state: string; lines: number }>
  } {
    return {
      capabilityId: MEETING_CAPABILITY_ID,
      state: 'ready',
      sessions: this.list().map((session) => ({
        id: session.id,
        title: session.title,
        state: session.state,
        lines: session.transcript.length
      }))
    }
  }
}

/** 应用内的单例。测试通常 new 自己的实例并注入 dataFile。 */
export const meetingSessionService = new MeetingSessionService()
