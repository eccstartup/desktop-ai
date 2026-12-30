import type { ModelMessage } from './model'
import { isScreenObservationMessage } from './observation-context'

const TRANSIENT_SYSTEM_PREFIXES = [
  '# 当前任务状态（运行时生成',
  '# 对等智能体实时状态',
  '# 宿主长操作事件',
  '# 从任务检查点继续',
  '# 从后台操作等待中恢复'
]

const RUNTIME_USER_PREFIXES = [
  '工具执行结果：',
  '以下是外部智能体返回的对等任务结果',
  '[来自子代理 ',
  '（UI 动作后的自动观察',
  '（无法观察屏幕',
  '（恢复任务后的',
  '（恢复任务后无法观察屏幕',
  '（恢复的待确认请求',
  '（恢复的待回答问题'
]

export interface OperationContextCompactionInput {
  messages: ModelMessage[]
  goal: string
  /** 运行时从已确认事实生成的状态卡，不接受模型改写。 */
  stateCard: string
  /** 极端情况下没有保留系统指令时用于补回。 */
  fallbackSystemPrompt?: string
  /** 非原目标的用户补充最多保留多少字符（从最近的消息往前取）。 */
  maxUserChars?: number
}

export interface OperationContextCompactionResult {
  messages: ModelMessage[]
  omittedMessages: number
  keptSystemMessages: number
  keptUserMessages: number
}

function contentText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function isMainSystemPrompt(text: string): boolean {
  return text.includes('当前时间：') && text.length > 300
}

function isTransientSystemMessage(text: string): boolean {
  return TRANSIENT_SYSTEM_PREFIXES.some((prefix) => text.startsWith(prefix))
}

function isRuntimeUserEnvelope(text: string): boolean {
  return RUNTIME_USER_PREFIXES.some((prefix) => text.startsWith(prefix))
}

/** 身份镜像图片是开局自我感知，不是用户要求或屏幕观察；冷启动压缩后由自我上下文文字说明保留。 */
function isIdentityMirrorMessage(message: ModelMessage): boolean {
  return contentText(message).includes('身份镜像·仅供认识自己与同伴')
}

function messageKey(message: ModelMessage): string {
  return JSON.stringify([
    message.role,
    message.name ?? '',
    message.tool_call_id ?? '',
    message.content
  ])
}

function chatQuestion(args: unknown): { question: string; options: string[] } | null {
  if (!args || typeof args !== 'object') return null
  const record = args as Record<string, unknown>
  if (typeof record['question'] !== 'string' || !record['question'].trim()) return null
  return {
    question: record['question'].trim().slice(0, 1200),
    options: Array.isArray(record['options'])
      ? record['options'].filter((item): item is string => typeof item === 'string').slice(0, 8)
      : []
  }
}

/**
 * 把已经结束前的长对话压成一次冷启动所需的上下文：
 * 系统指令、原任务、仍有效的用户要求、历史明确回答，以及运行时状态卡。
 *
 * 不在这里加入本次操作事件；Runtime 会在真正唤醒时追加它。也不调用模型生成摘要。
 */
export function compactOperationContextForWake(
  input: OperationContextCompactionInput
): OperationContextCompactionResult {
  const messages = input.messages
  const goal = input.goal.trim()
  const maxUserChars = Math.max(1000, input.maxUserChars ?? 8000)

  // 记录工具回执里的 ask_user 追问，便于把真实用户回答从已丢弃的工具结果中捞出来。
  const asked = new Map<string, { question: string; options: string[] }>()
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.tool_calls) continue
    for (const call of message.tool_calls) {
      if (call.function.name !== 'ask_user') continue
      try {
        const parsed = chatQuestion(JSON.parse(call.function.arguments))
        if (parsed) asked.set(call.id, parsed)
      } catch {
        /* 旧记录参数损坏时不因此丢掉整个上下文 */
      }
    }
  }

  const systems: ModelMessage[] = []
  const seenSystems = new Set<string>()
  let primary: ModelMessage | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'system') continue
    const text = contentText(message).trim()
    if (!isMainSystemPrompt(text)) continue
    primary = message
    break
  }
  if (primary) {
    systems.push(primary)
    seenSystems.add(messageKey(primary))
  } else if (input.fallbackSystemPrompt) {
    const fallback: ModelMessage = { role: 'system', content: input.fallbackSystemPrompt }
    systems.push(fallback)
    seenSystems.add(messageKey(fallback))
  }
  for (const message of messages) {
    if (message.role !== 'system') continue
    const text = contentText(message).trim()
    if (!text || isTransientSystemMessage(text) || isMainSystemPrompt(text)) continue
    const key = messageKey(message)
    if (seenSystems.has(key)) continue
    seenSystems.add(key)
    systems.push(message)
  }

  let goalMessage: ModelMessage | undefined
  const userMessages: ModelMessage[] = []
  const answerMessages: string[] = []
  for (const message of messages) {
    if (message.role === 'tool' && message.name === 'ask_user') {
      const answer = contentText(message).trim()
      if (
        answer &&
        !answer.startsWith('（用户未回答）') &&
        !answer.startsWith('（任务已停止）') &&
        answer.length <= 2000
      ) {
        const item = asked.get(message.tool_call_id ?? '')
        answerMessages.push(
          item
            ? `问：${item.question}\n答：${answer}`
            : `答：${answer}`
        )
      }
      continue
    }
    if (message.role !== 'user' || isScreenObservationMessage(message) || isIdentityMirrorMessage(message)) continue
    const text = contentText(message).trim()
    if (!text) {
      // 纯图片的用户输入也要保留（运行时观察图片已被 isScreenObservationMessage 排除）。
      if (Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url')) {
        userMessages.push(message)
      }
      continue
    }
    if (isRuntimeUserEnvelope(text)) continue
    if (text === goal) {
      if (!goalMessage) goalMessage = message
      continue
    }
    userMessages.push(message)
  }

  // 用户补充比工具结果更有长期价值，但也设上限；优先保留最近的明确要求。
  const keptUserMessages: ModelMessage[] = []
  let userChars = 0
  for (let i = userMessages.length - 1; i >= 0; i--) {
    const message = userMessages[i]
    const length = contentText(message).length
    if (keptUserMessages.length && userChars + length > maxUserChars) break
    keptUserMessages.unshift(message)
    userChars += length
  }
  if (!goalMessage) goalMessage = { role: 'user', content: input.goal }

  const out: ModelMessage[] = [...systems, goalMessage, ...keptUserMessages]
  if (answerMessages.length) {
    const joined = answerMessages.slice(-6).join('\n')
    out.push({
      role: 'user',
      content:
        '# 用户此前的明确回答（从对话中保留，不是新的用户消息）\n' +
        joined.slice(-6000)
    })
  }
  out.push({
    role: 'system',
    content:
      input.stateCard +
      '\n\n# 上下文已压缩\n这是等待外部长任务后的冷启动上下文：旧工具结果、旧屏幕观察和旧对话已省略。不要假设被省略的细节；需要时重新检查；界面动作前先 observe。'
  })

  return {
    messages: out,
    omittedMessages: Math.max(0, messages.length - out.length),
    keptSystemMessages: systems.length,
    keptUserMessages: keptUserMessages.length
  }
}
