import { WebSocket } from 'ws'
import { MAIN_AGENT_ID, type WindowContext } from '../shared/agents'
import type {
  VoiceRealtimeConfig,
  RealtimeEndpointOption,
  RealtimeVoiceEvent,
  RealtimeVoiceInfo,
  RealtimeVoicePhase
} from '../shared/realtime'
import {
  REALTIME_CATALOG_PROVIDER,
  REALTIME_CONNECTION_ID,
  canCreateRealtimeResponse
} from '../shared/realtime'
import { RealtimeTurnTracker } from '../shared/realtimeTurns'
import { getProvider, localizedText } from 'routerplus'
import type { Connection } from 'routerplus'
import { getConfig } from './config'
import { resolveRouterPlusConnection } from './config/routerplus'
import { getPromptSetForIdentity } from './config/prompts'
import { DEFAULT_VOICE_PROMPT } from './config/defaults'
import { emitChat } from './windows'
import { stopSpeaking } from './tts'
import { getAgentIdentityConfig } from './agents/identity-registry'
import { getSettings } from './store'
import { agentRuntime } from './agent/runtime'
import { SKYDIVE_TASK_NOTE } from '../shared/skydive'

/** 实时语音模型用来把需要实际动手的事交给同一身份桌面智能体的函数名 */
export const REALTIME_AGENT_TOOL = 'run_agent_task'
/** 实时语音模型用来主动结束当前通话的函数名 */
export const REALTIME_END_CALL_TOOL = 'end_call'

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
  /** Skydive：语音驱动的 Agent 执行；用户中途开口会 steer 当前任务而不是取消 */
  skydive: boolean
  /** Skydive 当前正在跑的语音任务，用来承接中途插话的引导 */
  skydiveTaskId: string | null
  /** 模型已经调用 end_call，等告别这一轮结束后通知渲染端挂断 */
  hangupPending: boolean
  /** 已经通知渲染端等音频播完再挂断，期间不再接收麦克风 */
  hangupNotified: boolean
  /** 防止告别回复丢失 / 渲染端没有收尾时通话一直挂着 */
  hangupTimer?: NodeJS.Timeout
  ready: boolean
  closed: boolean
  phase: RealtimeVoicePhase
  /** 正在生成/播放的 response id */
  responseActive: string | null
  /** 服务端 VAD 认为用户正在说话。此时 response.create 会被拒绝，要等这轮说完。 */
  speechActive: boolean
  /** 工具结果已经写回会话，需要一个响应来接着回答。 */
  responseRequested: boolean
  /** 已经发过 response.create，等服务端 response.created 确认。 */
  responseRequestInFlight: boolean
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
export function buildRealtimeInstructions(agentId?: string | null, skydive = false): string {
  const prompts = getPromptSetForIdentity(getAgentIdentityConfig(agentId))
  const extra = prompts.extraInstructions.trim()
  const toolsEnabled = getSettings().agent.enabled !== false
  const toolInstructions = toolsEnabled
    ? skydive
      ? [
          '现在处于 Skydive（边做边说）模式：用户在用语音实时指挥你操作电脑。',
          `用户每次说完要求，都要调用 ${REALTIME_AGENT_TOOL}，把用户原话（补上必要上下文）完整写进 task，交给同一身份的桌面智能体执行；不要自己直接作答或说做不到。`,
          '调用前先用一句简短口语告诉用户你准备做什么；任务执行期间用户可以继续开口补充，新要求也用 run_agent_task 交出去，它会作为当前任务的引导并保留已完成的工作。',
          `如果用户明确要结束通话（说「拜拜」「退出」「挂断」等），不要交给 ${REALTIME_AGENT_TOOL}，改为调用 ${REALTIME_END_CALL_TOOL}，然后用一句简短告别结束。`,
          '工具返回结果后，用简短口语告诉用户结果；ok=false 时如实说哪里没办成，不要编造成功。'
        ].join('\n')
      : [
          `你有一个 ${REALTIME_AGENT_TOOL} 工具：需要看屏幕或操作界面、读写文件、运行命令、联网查资料、使用记忆 / 资料库 / Skills / MCP，或者联系其他智能体（例如「让小美帮我查一下」）时，调用它，把用户的完整要求写进 task。`,
          '不要说自己无法联系其他智能体或无法操作电脑；这些事可以交给同一身份的桌面智能体去办。纯闲聊、常识问答或你能直接回答的问题不用调用。',
          '工具返回结果后，用简短口语把结果告诉用户；返回 ok=false 时如实说哪里没办成，不要编造成功。'
        ].join('\n')
    : ''
  const hangupInstructions = [
    `结束通话：当用户明确要结束这通电话（比如「拜拜」「再见」「退出」「挂断」「先这样」），或让你退出通话时，调用 ${REALTIME_END_CALL_TOOL} 工具。`,
    `调用后按工具结果用一句简短自然的话告别，系统随后会自动挂断。不要只口头说「我退出了」「好的，挂了」却不调用工具。`,
    `只有用户确实要结束当前通话时才调用；普通话题结束或用户只说「好的」「知道了」时不要挂断。`
  ].join('\n')
  return [
    `你是「${prompts.name}」，用户的桌面 AI 助手，现在正在和用户语音通话。`,
    `你就是「${prompts.name}」，保持这个身份，不要自称别的助手。`,
    '默认用简体中文回答；用户用其他语言时，跟着用那种语言。',
    DEFAULT_VOICE_PROMPT,
    toolInstructions,
    hangupInstructions,
    extra
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 实时语音会话可以调用的函数：交给 Agent Runtime 办事，以及主动结束通话。 */
export function buildRealtimeTools(): RealtimeFunctionTool[] {
  const tools: RealtimeFunctionTool[] = []
  if (getSettings().agent.enabled !== false) {
    tools.push({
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
    })
  }
  tools.push({
    type: 'function',
    function: {
      name: REALTIME_END_CALL_TOOL,
      description:
        '用户明确要求结束这次语音通话，或明确说「拜拜」「再见」「退出」「挂断」时调用。调用后系统会等你用一句简短告别，再自动结束通话；不要只口头声称已经退出。普通话题结束、用户只是说「好的」「知道了」时不要调用。',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  })
  return tools
}

export function buildRealtimeSessionUpdate(
  agentId: string | null | undefined,
  config: VoiceRealtimeConfig,
  skydive = false
): Record<string, unknown> {
  const tools = buildRealtimeTools()
  const session: Record<string, unknown> = {
    modalities: ['text', 'audio'],
    input_audio_format: 'pcm',
    output_audio_format: 'pcm',
    instructions: buildRealtimeInstructions(agentId, skydive),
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

/**
 * 工具结果写回会话后请求下一轮回答。
 *
 * 千问实时语音会在用户说话期间拒绝 response.create
 *（「Cannot create response while user is speaking.」），
 * 已有 response 或已发过 create 时再发也会重复。此时先只记下「还欠一个回答」，
 * 等服务端 VAD 在 speech_stopped 后自动起一轮（response.created 会清掉这个标记），
 * 或在当前 response.done 后再补发，避免把正常的语音并发变成红色报错。
 */
function createResponseWhenReady(session: RealtimeSession): void {
  if (!canCreateRealtimeResponse(session)) return
  if (sendJson(session, { type: 'response.create' })) {
    session.responseRequested = false
    session.responseRequestInFlight = true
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
  if (/404/.test(message)) return '模型或接口地址不存在，检查模型名和 routerplus 的 qwen-realtime 端点'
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
  session.skydiveTaskId = null
  // 用户主动打断 / 非 Skydive 的一轮开口：不再补答旧工具结果。
  session.responseRequested = false
}

/** 告别的后续回复万一丢了，别让这通电话一直占着麦克风。 */
function armHangupFallback(session: RealtimeSession): void {
  if (session.hangupTimer) clearTimeout(session.hangupTimer)
  session.hangupTimer = setTimeout(() => {
    session.hangupTimer = undefined
    if (!session.closed) closeSession(session, { notify: true, reason: 'assistant_hangup' })
  }, 30_000)
  session.hangupTimer.unref?.()
}

async function runRealtimeToolCall(
  session: RealtimeSession,
  call: RealtimeToolCall,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  if (call.name === REALTIME_END_CALL_TOOL) {
    if (signal.aborted) {
      return { ok: false, status: 'cancelled', error: '用户打断了，没有结束通话' }
    }
    session.hangupPending = true
    armHangupFallback(session)
    return {
      ok: true,
      status: 'ending',
      message:
        '已确认结束通话。现在只回复一句简短自然的告别（例如「好的，拜拜」），不要调用其他工具，也不要再提问；说完系统会自动挂断。'
    }
  }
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
  // Skydive：任务还没结束时的下一句语音是「调整当前任务」，不是另起一个任务。
  if (session.skydive && session.skydiveTaskId) {
    const activeTask = agentRuntime.getTask(session.skydiveTaskId)
    if (activeTask && ['running', 'queued', 'waiting', 'paused'].includes(activeTask.status)) {
      const steered = await agentRuntime.steerTask(session.skydiveTaskId, task, 'steer')
      return steered.ok
        ? { ok: true, status: 'steered', message: '已作为当前任务的引导，保留已完成的工作继续执行' }
        : { ok: false, status: 'error', error: steered.error ?? '当前任务无法接收引导' }
    }
  }
  const result = await agentRuntime.runVoiceTask(task, {
    agentId: session.agentId,
    originDesktopKey: session.context?.desktopKey,
    history: session.history.slice(-8),
    signal,
    timeoutMs: 5 * 60_000,
    contextNote: session.skydive ? SKYDIVE_TASK_NOTE : VOICE_TASK_NOTE,
    ...(session.skydive
      ? {
          onTaskId: (taskId: string) => {
            session.skydiveTaskId = taskId
          }
        }
      : {})
  })
  if (session.skydive && session.skydiveTaskId === result.taskId) session.skydiveTaskId = null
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
      session.responseRequested = true
      createResponseWhenReady(session)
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
  if (session.hangupTimer) {
    clearTimeout(session.hangupTimer)
    session.hangupTimer = undefined
  }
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
  const type = str(raw['type'])
  // 模型已经调用 end_call：忽略告别期间的服务端 VAD，避免把已经结束的通话重新拉回一轮，
  // 也避免 cancelSessionTools 把 end_call 的后续 response.create 打断。
  if (
    (session.hangupPending || session.hangupNotified) &&
    (type === 'input_audio_buffer.speech_started' || type === 'input_audio_buffer.speech_stopped')
  ) {
    return
  }
  // 轮次归并先跑，让 live/turn 事件比状态变化更早到渲染进程
  handleTurnEvents(session, raw)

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
      session.speechActive = true
      session.suppressAudio = true
      // Skydive 里边做边听：不要取消正在执行的任务，等新的话语跟进 steer。
      if (!session.skydive) cancelSessionTools(session)
      emit(session, { kind: 'clear' })
      setPhase(session, 'listening')
      break
    }
    case 'input_audio_buffer.speech_stopped': {
      session.speechActive = false
      setPhase(session, raw['reason'] === 'turn_invalid' ? 'listening' : 'thinking')
      // 正常说完会由服务端 VAD 自动起一轮；无效轮（嗯/啊/噪音）不会自动起，
      // 如果还欠着工具结果的回答，这时补发。
      if (raw['reason'] === 'turn_invalid') createResponseWhenReady(session)
      break
    }
    case 'response.created': {
      const response = asRecord(raw['response'])
      const responseId = str(response?.['id'])
      if (responseId) session.responseActive = responseId
      session.responseRequestInFlight = false
      session.responseRequested = false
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
        session.responseRequestInFlight = false
        if (session.hangupPending) {
          // 这就是调用 end_call 之后的那句告别：让渲染端等音频播完再关闭，
          // 否则最后一句「拜拜」会被立刻掐断。
          session.hangupPending = false
          session.hangupNotified = true
          emit(session, { kind: 'hangup' })
        } else if (status === 'completed' && calls?.length) {
          setPhase(session, 'thinking')
          void runRealtimeToolCalls(session, calls)
        } else {
          setPhase(session, 'listening')
        }
        if (!session.hangupNotified && !(status === 'completed' && calls?.length)) {
          createResponseWhenReady(session)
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
      session.responseRequestInFlight = false
      if (/cannot create response while user is speaking/i.test(message)) {
        // 客户端状态和 VAD 差了半步：这次 create 被拒绝，但不是故障。
        // 保留「还欠一个回答」，等服务端 speech_stopped 后的自动 response 接手，
        // 不弹一条看起来像功能坏了的报错。
        session.responseRequested = true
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

export interface RealtimeVoiceResolution {
  config: VoiceRealtimeConfig
  connection?: Connection
  ready: boolean
  hasKey: boolean
  error?: string
  providerLabel: string
  endpointId: string
  endpointLabel: string
  models: string[]
  endpoints: RealtimeEndpointOption[]
  workspaceId: string
}

function qwenRealtimeEndpointOptions(provider: Connection['provider'] | undefined): RealtimeEndpointOption[] {
  if (!provider) return []
  return provider.endpoints
    .filter(
      (endpoint) =>
        endpoint.family === 'realtime' &&
        endpoint.transport === 'websocket' &&
        endpoint.apiStyle === 'qwen_realtime'
    )
    .map((endpoint) => ({
      id: endpoint.id,
      label: localizedText(endpoint.label, 'zh') || endpoint.id
    }))
}

function workspaceFromHeaders(headers: Readonly<Record<string, string>>): string {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'x-dashscope-workspace') return value.trim()
  }
  return ''
}

/**
 * 解析 `qwen-realtime` connection：routerplus 负责 provider / endpoint / URL /
 * 认证头 / 业务空间 extra_headers，知了只提供模型名和通话参数。
 */
export function resolveRealtimeVoice(): RealtimeVoiceResolution {
  const full = getConfig()
  const config = full.voiceRealtime
  const providerConfig = full.models.providers[REALTIME_CONNECTION_ID]
  const fallbackEndpoints = qwenRealtimeEndpointOptions(getProvider(REALTIME_CATALOG_PROVIDER))
  const base = {
    config,
    ready: false,
    hasKey: false,
    providerLabel: '',
    endpointId: providerConfig?.routerplus?.endpoint ?? '',
    endpointLabel: '',
    models: [],
    endpoints: fallbackEndpoints,
    workspaceId: ''
  }
  if (!providerConfig) {
    return {
      ...base,
      error: 'routerplus Connection Catalog 里还没有 qwen-realtime 连接'
    }
  }

  const apiKey = (providerConfig.apiKey ?? '').trim()
  let resolved: ReturnType<typeof resolveRouterPlusConnection>
  try {
    resolved = resolveRouterPlusConnection(providerConfig, apiKey, config.model)
  } catch (err) {
    return {
      ...base,
      hasKey: apiKey.length > 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
  const connection = resolved.connection
  const endpoints = qwenRealtimeEndpointOptions(connection.provider)
  const info: RealtimeVoiceResolution = {
    ...base,
    connection,
    hasKey: apiKey.length > 0,
    providerLabel: localizedText(connection.providerName, 'zh') || connection.providerId,
    endpointId: connection.endpointId,
    endpointLabel: localizedText(connection.endpoint.label, 'zh') || connection.endpointId,
    models: [...connection.exampleModels],
    endpoints: endpoints.length ? endpoints : base.endpoints,
    workspaceId: workspaceFromHeaders(connection.headers)
  }

  let error: string | undefined
  if (
    connection.family !== 'realtime' ||
    connection.transport !== 'websocket' ||
    connection.apiStyle !== 'qwen_realtime'
  ) {
    error = `qwen-realtime 连接的端点「${connection.endpointId}」不是 Qwen-Audio-Realtime 端点`
  } else if (resolved.missingApiKey || !apiKey) {
    error = '还没有设置千问实时语音 API Key'
  }
  return { ...info, ready: !error, ...(error ? { error } : {}) }
}

export function realtimeInfo(): RealtimeVoiceInfo {
  const resolved = resolveRealtimeVoice()
  return {
    config: resolved.config,
    connectionId: REALTIME_CONNECTION_ID,
    ready: resolved.ready,
    hasKey: resolved.hasKey,
    url: resolved.connection?.url ?? '',
    ...(resolved.error ? { error: resolved.error } : {}),
    providerLabel: resolved.providerLabel,
    endpointId: resolved.endpointId,
    endpointLabel: resolved.endpointLabel,
    models: resolved.models,
    endpoints: resolved.endpoints,
    workspaceId: resolved.workspaceId
  }
}

export function startRealtimeVoice(
  context: WindowContext | null,
  opts?: { skydive?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const resolved = resolveRealtimeVoice()
  const config = resolved.config
  if (!config.enabled) return Promise.resolve({ ok: false, error: '实时语音未启用' })
  if (!config.model.trim()) return Promise.resolve({ ok: false, error: '没有填写实时语音模型' })
  if (!resolved.ready || !resolved.connection) {
    return Promise.resolve({ ok: false, error: resolved.error ?? '实时语音连接还没有配置好' })
  }
  const connection = resolved.connection

  // 同一个应用同时只保持一条语音通话
  if (active) closeSession(active, { notify: true, reason: 'replaced' })
  stopSpeaking()

  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(connection.headers)) {
    if (key.toLowerCase() === 'content-type') continue
    headers[key] = value
  }
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'user-agent')) {
    headers['User-Agent'] = 'zhiliao-desktop'
  }

  return new Promise((resolve) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(connection.url, {
        headers,
        perMessageDeflate: false,
        handshakeTimeout: 10_000
      })
    } catch (err) {
      resolve({ ok: false, error: friendlySocketError(err as Error) })
      return
    }

    const skydive = opts?.skydive === true
    const session: RealtimeSession = {
      ws,
      context,
      agentId: context?.agentId ?? MAIN_AGENT_ID,
      config,
      tracker: new RealtimeTurnTracker(),
      history: [],
      toolCalls: new Map(),
      toolRuns: new Set(),
      skydive,
      skydiveTaskId: null,
      hangupPending: false,
      hangupNotified: false,
      ready: false,
      closed: false,
      phase: 'connecting',
      responseActive: null,
      speechActive: false,
      responseRequested: false,
      responseRequestInFlight: false,
      suppressAudio: false,
      startSettled: false,
      resolveStart: resolve
    }
    active = session
    setPhase(session, 'connecting')

    session.startTimer = setTimeout(() => {
      if (session.startSettled) return
      const message = '实时语音连接超时，请检查网络和 routerplus 里的 qwen-realtime 连接（端点 / 业务空间）'
      settleStart(session, false, message)
      closeSession(session, { notify: true, error: message, reason: 'connect_timeout' })
    }, 12_000)

    ws.on('open', () => {
      sendJson(session, {
        type: 'session.update',
        session: buildRealtimeSessionUpdate(session.agentId, config, skydive)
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
  // 模型已经决定挂断，麦克风不再上行，避免告别时又被环境噪声打断。
  if (session.hangupPending || session.hangupNotified) return { ok: true }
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
  // 已经在告别挂断的收尾阶段：手动打断等于直接挂断，别让缺少 response.create 的会话干等兜底计时器。
  if (session.hangupPending || session.hangupNotified) {
    closeSession(session, { notify: true, reason: 'hangup' })
    return { ok: true }
  }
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
