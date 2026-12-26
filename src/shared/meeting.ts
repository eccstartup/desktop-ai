/**
 * 会议会话的共享只读视图类型（主进程 / 渲染层 / 测试共用）。
 *
 * 只包含可展示的会话元数据与转写文本；不包含原始音频、音频句柄或宿主内部对象。
 */

export type MeetingSessionState = 'starting' | 'live' | 'paused' | 'ended' | 'failed'

export interface MeetingTranscriptLine {
  /** 对应 transcript 事件流的 seq，可按 afterSeq 续读。 */
  seq: number
  id: string
  at: number
  text: string
  speaker?: string
}

export interface MeetingSessionView {
  id: string
  capabilityId: string
  title: string
  state: MeetingSessionState
  createdAt: number
  updatedAt: number
  endedAt?: number
  reason?: string
  error?: string
  allowedAgentIds: string[]
  metadata: Record<string, unknown>
  transcript: MeetingTranscriptLine[]
}

export interface MeetingStartRequest {
  title: string
  allowedAgentIds?: string[]
}

export interface MeetingResult<T> {
  ok: boolean
  error?: string
}
