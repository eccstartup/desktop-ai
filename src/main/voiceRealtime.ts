import { WebSocket } from 'ws'
import { MAIN_AGENT_ID, type WindowContext } from '../shared/agents'
import type {
  VoiceRealtimeConfig,
  RealtimeVoiceEvent,
  RealtimeVoiceInfo,
  RealtimeVoicePhase
} from '../shared/realtime'
import { REALTIME_PROVIDER_ID, realtimeUrl, validWorkspaceId } from '../shared/realtime'
import { RealtimeTurnTracker } from '../shared/realtimeTurns'
import { getConfig, getProviderKey } from './config'
import { getPromptSetForIdentity } from './config/prompts'
import { DEFAULT_VOICE_PROMPT } from './config/defaults'
import { emitChat } from './windows'
import { stopSpeaking } from './tts'
import { getAgentIdentityConfig } from './agents/identity-registry'
import { getSettings } from './store'
import { agentRuntime } from './agent/runtime'

/** 实时语音模型用来把需要实际动手的事交给同一身份桌面智能体的函数名 */
export const REALTIME_AGENT_TOOL = 'run_agent_task'

export interface RealtimeFunctionTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

interface RealtimeToolCall {
  callId: string
  name: string
  arguments: string
}

interface RealtimeSession {
  ws: WebSocket
  context: WindowContext | null
  /** 这次通话属于哪个身份；提示词、工具任务和结果都按它走 */
  agentId: string
  config: VoiceRealtimeConfig
  tracker: RealtimeTurnTracker
  /** 最近几轮通话内容，交给后台智能体任务当上下文参考 */
  history: Array<{ role: 'user' | 'assistant'; text: string }>
  /** 已收完参数、等 response.done 后执行的函数调用（按 response_id 分组） */
  toolCalls: Map<string, RealtimeToolCall[]>
  /** 正在执行的后台任务；开口打断 / 挂断时 abort 会停止运行时里的对应任务 */
  toolRuns: Set<AbortController>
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

/**
 * 实时语音模型的提示词。必须按窗口所属身份取提示词，不能固定读主身份：
 * 否则小美 / 小工打电话时都会自称「知了」。
 */
export function buildRealtimeInstructions(agentId?: string | null): string {
  const prompts = getPromptSetForIdentity(getAgentIdentityConfig(agentId))
  const extra = prompts.extraInstructions.trim()
  const toolsEnabled = getSettings().agent.enabled !== false
  return [
    `你是「${prompts.name}」，用户的桌面 AI 助手，现在正在和用户语音通话。`,
    `你就是「${prompts.name}」，保持这个身份，不要自称别的助手。`,
    '默认用简体中文回答；用户用其他语言时，跟着用那种语言。',
    DEFAULT_VOICE_PROMPT,
    toolsEnabled
      ? [
          `你有一个 ${REALTIME_AGENT_TOOL} 工具：需要看屏幕或操作界面、读写文件、运行命令、联网查资料、使用记忆 / 资料库 / Skills / MCP，或者联系其他智能体（例如「让小美帮我查一下」）时，调用它，把用户的完整要求写进 task。`,
          '不要说自己无法联系其他智能体或无法操作电脑；这些事可以交给同一身份的桌面智能体去办。纯闲聊、常识问答或你能直接回答的问题不用调用。',
          '工具返回结果后，用简短口语把结果告诉用户；返回 ok=false 时如实说哪里没办成，不要编造成功。'
        ].join('\n')
      : '',
    extra
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 实时语音会话可以调用的函数。当前只有一个入口，真正的工具执行和权限判断仍交给 Agent Runtime。 */
export function buildRealtimeTools(): RealtimeFunctionTool[] {
  if (getSettings().agent.enabled === false) return []
  return [
    {
      type: 'function',
      function: {
        name: REALTIME_AGENT_TOOL,
        description:
          '把需要实际动手的事交给同一身份的桌面智能体执行：观察/操作屏幕和界面、读写文件、运行命令、联网查资料、使用记忆/资料库/Skills/MCP，以及联系其他智能体。纯常识问答不要调用。',
        parameters: {
          type: 'object',
          properties: {
            task: {
              type: 'string',
              description:
                '要交给桌面智能体去办的完整请求，保留用户的要求和必要上下文，写成一句自包含的话。'
            }
          },
          required: ['task']
        }
      }
    }
  ]
}

export function buildRealtimeSessionUpdate(
  agentId: string | null | undefined,
  config: VoiceRealtimeConfig
): Record<string, unknown> {
  const tools = buildRealtimeTools()
  const session: Record<string, unknown> = {
    modalities: ['text', 'audio'],
    input_audio_format: 'pcm',
    output_audio_format: 'pcm',
    instructions: buildRealtimeInstructions(agentId),
    turn_detection: { type: config.turnDetection },
    max_history_turns: config.maxHistoryTurns,
    ...(tools.length ? { tools } : {})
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

const VOICE_TASK_NOTE = [
  '用户正在通过语音通话和你说话，你的最终答复会被直接念出来。',
  '请先给结论，用口语短句，不要 Markdown 标题、长列表或代码块；需要展开时先问用户要不要听。',
  '需要看屏幕或操作界面、读写文件、运行命令、查资料或记忆、联系其他智能体时，按正常工具流程办。'
].join('\n')

/** 用户开口 / 手动打断 / 挂断时：丢掉还没执行的函数调用，并停止已经在跑的后台任务。 */
function cancelSessionTools(session: RealtimeSession): void {
  session.toolCalls.clear()
  for (const controller of session.toolRuns) controller.abort()
}

async function runRealtimeToolCall(
  session: RealtimeSession,
  call: RealtimeToolCall,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  if (call.name !== REALTIME_AGENT_TOOL) {
    return { ok: false, status: 'error', error: `没有这个工具：${call.name}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(call.arguments || '{}')
  } catch {
    return { ok: false, status: 'error', error: 'run_agent_task 的参数不是合法 JSON' }
  }
  const args = asRecord(parsed)
  const task = args && typeof args['task'] === 'string' ? args['task'].trim() : ''
  if (!task) return { ok: false, status: 'error', error: 'run_agent_task 需要非空的 task' }
  const result = await agentRuntime.runVoiceTask(task, {
    agentId: session.agentId,
    originDesktopKey: session.context?.desktopKey,
    history: session.history.slice(-8),
    signal,
    timeoutMs: 5 * 60_000,
    contextNote: VOICE_TASK_NOTE
  })
  return {
    ok: result.ok,
    status: result.status,
    ...(result.taskId ? { taskId: result.taskId } : {}),
    ...(result.summary ? { summary: result.summary } : {}),
    ...(result.error ? { error: result.error } : {})
  }
}

/**
 * 执行一轮 response 里的函数调用，把结果写回实时语音会话并触发下一轮回答。
 * 这些任务都在 Agent Runtime 里跑：和文字聊天使用同一个身份、权限、工具与对等协作。
 */
async function runRealtimeToolCalls(
  session: RealtimeSession,
  calls: RealtimeToolCall[]
): Promise<void> {
  const controller = new AbortController()
  session.toolRuns.add(controller)
  try {
    for (const call of calls) {
      if (session.closed) return
      const output = controller.signal.aborted
        ? { ok: false, status: 'cancelled', error: '用户打断了，这个任务没有执行' }
        : await runRealtimeToolCall(session, call, controller.signal)
      if (session.closed) return
      sendJson(session, {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: call.callId,
          output: JSON.stringify(output)
        }
      })
    }
    // 用户已经开口 / 手动打断时，新的用户语音会自己触发 response；不要再抢着创建一轮
    if (!session.closed && !controller.signal.aborted) {
      sendJson(session, { type: 'response.create' })
    }
  } finally {
    session.toolRuns.delete(controller)
  }
}

function closeSession(
  session: RealtimeSession,
  options: { notify: boolean; reason?: string; error?: string }
): void {
  if (session.closed) return
  session.closed = true
  cancelSessionTools(session)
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
  for (const event of session.tracker.push(raw)) {
    if (event.kind === 'turn') {
      if (event.user.trim()) {
        session.history.push({ role: 'user', text: event.user.slice(0, 2000) })
      }
      if (event.assistant.trim()) {
        session.history.push({ role: 'assistant', text: event.assistant.slice(0, 2000) })
      }
      if (session.history.length > 16) session.history.splice(0, session.history.length - 16)
    }
    emit(session, event)
  }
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
      cancelSessionTools(session)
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
    case 'response.function_call_arguments.done': {
      const responseId = str(raw['response_id'])
      const callId = str(raw['call_id'])
      const name = str(raw['name'])
      if (!responseId || !callId || !name) break
      const list = session.toolCalls.get(responseId) ?? []
      list.push({
        callId,
        name,
        arguments: str(raw['arguments'])
      })
      session.toolCalls.set(responseId, list)
      setPhase(session, 'thinking')
      break
    }
    case 'response.done': {
      const response = asRecord(raw['response'])
      const responseId = str(response?.['id'])
      const status = str(response?.['status'])
      const calls = responseId ? session.toolCalls.get(responseId) : undefined
      if (responseId) session.toolCalls.delete(responseId)
      if (!responseId || responseId === session.responseActive) {
        session.responseActive = null
        if (status === 'completed' && calls?.length) {
          setPhase(session, 'thinking')
          void runRealtimeToolCalls(session, calls)
        } else {
          setPhase(session, 'listening')
        }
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
      agentId: context?.agentId ?? MAIN_AGENT_ID,
      config,
      tracker: new RealtimeTurnTracker(),
      history: [],
      toolCalls: new Map(),
      toolRuns: new Set(),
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
      sendJson(session, {
        type: 'session.update',
        session: buildRealtimeSessionUpdate(session.agentId, config)
      })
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
  cancelSessionTools(session)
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
