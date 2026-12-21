import { WebSocket } from 'ws'
import type { WindowContext } from '../shared/agents'
import type {
  VoiceRealtimeConfig,
  RealtimeVoiceEvent,
  RealtimeVoiceInfo,
  RealtimeVoicePhase
} from '../shared/realtime'
import { REALTIME_PROVIDER_ID, realtimeUrl, validWorkspaceId } from '../shared/realtime'
import { RealtimeTurnTracker } from '../shared/realtimeTurns'
import { getConfig, getProviderKey } from './config'
import { getPromptSet } from './config/prompts'
import { DEFAULT_VOICE_PROMPT } from './config/defaults'
import { emitChat } from './windows'
import { stopSpeaking } from './tts'

interface RealtimeSession {
  ws: WebSocket
  context: WindowContext | null
  config: VoiceRealtimeConfig
  tracker: RealtimeTurnTracker
  ready: boolean
  closed: boolean
  phase: RealtimeVoicePhase
  /** 正在生成/播放的 response id */
  responseActive: string | null
  /** 用户开口后，先不播放旧 response 的残余音频，等新的 response.created */
  suppressAudio: boolean
  startSettled: boolean
  resolveStart?: (result: { ok: boolean; error?: string }) => void
  startTimer?: NodeJS.Timeout
}

let active: RealtimeSession | null = null

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function buildInstructions(): string {
  const prompts = getPromptSet()
  const extra = prompts.extraInstructions.trim()
  return [
    `你是「${prompts.name}」，用户的桌面 AI 助手，现在正在和用户语音通话。`,
    '默认用简体中文回答；用户用其他语言时，跟着用那种语言。',
    DEFAULT_VOICE_PROMPT,
    extra
  ]
    .filter(Boolean)
    .join('\n\n')
}

function buildSessionUpdate(config: VoiceRealtimeConfig): Record<string, unknown> {
  const session: Record<string, unknown> = {
    modalities: ['text', 'audio'],
    input_audio_format: 'pcm',
    output_audio_format: 'pcm',
    instructions: buildInstructions(),
    turn_detection: { type: config.turnDetection },
    max_history_turns: config.maxHistoryTurns
  }
  if (config.voice.trim()) session.voice = config.voice.trim()
  return session
}

function emit(session: RealtimeSession, event: RealtimeVoiceEvent): void {
  emitChat({ type: 'realtime:event', event }, session.context)
}

function setPhase(session: RealtimeSession, phase: RealtimeVoicePhase, error?: string): void {
  if (session.phase === phase && !error) return
  session.phase = phase
  emit(session, { kind: 'state', state: phase, ...(error ? { error } : {}) })
}

function sendJson(session: RealtimeSession, payload: Record<string, unknown>): boolean {
  if (session.closed || session.ws.readyState !== WebSocket.OPEN) return false
  try {
    session.ws.send(JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

function settleStart(session: RealtimeSession, ok: boolean, error?: string): void {
  if (session.startSettled) return
  session.startSettled = true
  if (session.startTimer) {
    clearTimeout(session.startTimer)
    session.startTimer = undefined
  }
  const resolve = session.resolveStart
  session.resolveStart = undefined
  resolve?.(ok ? { ok: true } : { ok: false, error: error ?? '实时语音连接失败' })
}

function friendlySocketError(err: Error): string {
  const message = err.message || String(err)
  if (/401|403/.test(message)) return 'API Key 无效，或没有这个模型的权限'
  if (/404/.test(message)) return '模型或接口地址不存在，检查模型名和地域'
  if (/ENOTFOUND|getaddrinfo|EAI_AGAIN/i.test(message)) return '连不上千问AI平台，检查网络和地域'
  if (/timeout/i.test(message)) return message
  return `实时语音连接失败：${message}`
}

function closeSession(
  session: RealtimeSession,
  options: { notify: boolean; reason?: string; error?: string }
): void {
  if (session.closed) return
  session.closed = true
  settleStart(session, false, options.error ?? options.reason)
  // 把还没结算的轮次收尾，渲染进程会把它们放进聊天记录
  for (const event of session.tracker.finish()) emit(session, event)
  if (options.notify && session.ready) {
    if (options.error) {
      emit(session, { kind: 'error', message: options.error, fatal: true })
      setPhase(session, 'off', options.error)
    } else {
      setPhase(session, 'off')
    }
    emit(session, { kind: 'closed', reason: options.reason })
  }
  if (active === session) active = null
  try {
    session.ws.close(1000, options.reason || 'client closing')
  } catch {
    /* ignore */
  }
}

function handleTurnEvents(session: RealtimeSession, raw: Record<string, unknown>): void {
  for (const event of session.tracker.push(raw)) emit(session, event)
}

function handleServerEvent(session: RealtimeSession, raw: Record<string, unknown>): void {
  if (session.closed) return
  // 轮次归并先跑，让 live/turn 事件比状态变化更早到渲染进程
  handleTurnEvents(session, raw)
  const type = str(raw['type'])

  switch (type) {
    case 'session.created':
      break
    case 'session.updated': {
      session.ready = true
      setPhase(session, 'listening')
      settleStart(session, true)
      break
    }
    case 'input_audio_buffer.speech_started': {
      session.suppressAudio = true
      emit(session, { kind: 'clear' })
      setPhase(session, 'listening')
      break
    }
    case 'input_audio_buffer.speech_stopped': {
      setPhase(session, raw['reason'] === 'turn_invalid' ? 'listening' : 'thinking')
      break
    }
    case 'response.created': {
      const response = asRecord(raw['response'])
      const responseId = str(response?.['id'])
      if (responseId) session.responseActive = responseId
      session.suppressAudio = false
      setPhase(session, 'thinking')
      break
    }
    case 'response.audio.delta': {
      if (session.suppressAudio) break
      const responseId = str(raw['response_id'])
      if (!session.responseActive || responseId !== session.responseActive) break
      const delta = str(raw['delta'])
      if (!delta) break
      emit(session, { kind: 'audio', audio: delta })
      setPhase(session, 'speaking')
      break
    }
    case 'response.audio_transcript.delta':
    case 'response.audio_transcript.done':
    case 'response.text.delta':
    case 'response.text.done': {
      const responseId = str(raw['response_id'])
      if (session.responseActive && responseId === session.responseActive) {
        setPhase(session, 'speaking')
      }
      break
    }
    case 'response.done': {
      const response = asRecord(raw['response'])
      const responseId = str(response?.['id'])
      if (!responseId || responseId === session.responseActive) {
        session.responseActive = null
        setPhase(session, 'listening')
      }
      break
    }
    case 'error': {
      const error = asRecord(raw['error'])
      const kind = str(error?.['type'])
      const message = str(error?.['message']) || '实时语音服务报错'
      const fatal = kind === 'server_error'
      if (!session.startSettled) {
        // 建连阶段 session.update 被拒：立即失败，别让渲染进程干等超时
        settleStart(session, false, message)
        closeSession(session, { notify: false, error: message, reason: 'protocol_error' })
        break
      }
      if (fatal) {
        closeSession(session, { notify: true, error: message, reason: 'server_error' })
      } else {
        emit(session, { kind: 'error', message, fatal: false })
      }
      break
    }
    case 'conversation.item.input_audio_transcription.failed': {
      emit(session, { kind: 'error', message: '这句没听清，可以再说一遍', fatal: false })
      break
    }
    default:
      break
  }
}

function parseMessage(data: unknown): Record<string, unknown> | null {
  let text = ''
  if (typeof data === 'string') text = data
  else if (Buffer.isBuffer(data)) text = data.toString('utf8')
  else if (Array.isArray(data)) text = Buffer.concat(data as Buffer[]).toString('utf8')
  else if (data instanceof ArrayBuffer) text = Buffer.from(data).toString('utf8')
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as unknown
    return asRecord(parsed)
  } catch {
    return null
  }
}

export function realtimeInfo(): RealtimeVoiceInfo {
  const config = getConfig().voiceRealtime
  const key = getProviderKey(REALTIME_PROVIDER_ID).trim()
  return {
    config,
    hasKey: key.length > 0,
    url: realtimeUrl(config, key)
  }
}

export function startRealtimeVoice(
  context: WindowContext | null
): Promise<{ ok: boolean; error?: string }> {
  const config = getConfig().voiceRealtime
  if (!config.enabled) return Promise.resolve({ ok: false, error: '实时语音未启用' })
  if (!config.model.trim()) return Promise.resolve({ ok: false, error: '没有填写实时语音模型' })
  if (!validWorkspaceId(config.workspaceId)) {
    return Promise.resolve({ ok: false, error: '业务空间 ID 格式不对' })
  }
  const apiKey = getProviderKey(REALTIME_PROVIDER_ID).trim()
  if (!apiKey) {
    return Promise.resolve({
      ok: false,
      error: '还没有设置千问实时语音 API Key'
    })
  }

  // 同一个应用同时只保持一条语音通话
  if (active) closeSession(active, { notify: true, reason: 'replaced' })
  stopSpeaking()

  return new Promise((resolve) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(realtimeUrl(config, apiKey), {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(config.workspaceId.trim()
            ? { 'X-DashScope-WorkSpace': config.workspaceId.trim() }
            : {}),
          'User-Agent': 'zhiliao-desktop'
        },
        perMessageDeflate: false,
        handshakeTimeout: 10_000
      })
    } catch (err) {
      resolve({ ok: false, error: friendlySocketError(err as Error) })
      return
    }

    const session: RealtimeSession = {
      ws,
      context,
      config,
      tracker: new RealtimeTurnTracker(),
      ready: false,
      closed: false,
      phase: 'connecting',
      responseActive: null,
      suppressAudio: false,
      startSettled: false,
      resolveStart: resolve
    }
    active = session
    setPhase(session, 'connecting')

    session.startTimer = setTimeout(() => {
      if (session.startSettled) return
      const message = '实时语音连接超时，请检查网络、地域和业务空间 ID'
      settleStart(session, false, message)
      closeSession(session, { notify: true, error: message, reason: 'connect_timeout' })
    }, 12_000)

    ws.on('open', () => {
      sendJson(session, { type: 'session.update', session: buildSessionUpdate(config) })
    })
    ws.on('message', (data) => {
      const raw = parseMessage(data)
      if (!raw) return
      handleServerEvent(session, raw)
    })
    ws.on('error', (err) => {
      const message = friendlySocketError(err)
      if (!session.startSettled) {
        settleStart(session, false, message)
        closeSession(session, { notify: false, error: message, reason: 'connect_error' })
      } else if (!session.closed) {
        closeSession(session, { notify: true, error: message, reason: 'socket_error' })
      }
    })
    ws.on('close', (code, reason) => {
      if (session.closed) return
      const text = reason.toString()
      if (!session.startSettled) {
        const message =
          code === 1000 ? '实时语音连接被关闭' : `实时语音连接失败（${code}${text ? ` ${text}` : ''}）`
        settleStart(session, false, message)
        closeSession(session, { notify: false, error: message, reason: 'closed_before_ready' })
      } else {
        const message =
          code === 1000 ? undefined : `实时语音连接已断开（${code}${text ? ` ${text}` : ''}）`
        closeSession(session, {
          notify: true,
          ...(message ? { error: message } : {}),
          reason: 'socket_closed'
        })
      }
    })
  })
}

/** 渲染进程持续送入的 16kHz / 16bit / 单声道 PCM */
export function realtimeAppendAudio(chunk: ArrayBuffer | Uint8Array): { ok: boolean } {
  const session = active
  if (!session || !session.ready || session.closed) return { ok: false }
  const bytes =
    chunk instanceof Uint8Array
      ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : Buffer.from(chunk)
  if (!bytes.length) return { ok: true }
  const ok = sendJson(session, {
    type: 'input_audio_buffer.append',
    audio: bytes.toString('base64')
  })
  return { ok }
}

export function realtimeCancelResponse(): { ok: boolean } {
  const session = active
  if (!session || session.closed) return { ok: false }
  emit(session, { kind: 'clear' })
  session.suppressAudio = true
  setPhase(session, 'listening')
  if (!session.responseActive) return { ok: true }
  const ok = sendJson(session, { type: 'response.cancel' })
  return { ok }
}

export function stopRealtimeVoice(): { ok: boolean } {
  const session = active
  if (!session) return { ok: true }
  closeSession(session, { notify: true, reason: 'hangup' })
  return { ok: true }
}

export function isRealtimeActive(): boolean {
  return Boolean(active && active.ready && !active.closed)
}
