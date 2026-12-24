import type { GlobalConfig, IdentityConfig } from '../shared/config'
import type { AnswerMode, AskContext, ShotIntent, Turn } from '../shared/types'
import { getConfig } from './config'
import { getPromptSet, getPromptSetForIdentity } from './config/prompts'
import { DEFAULT_VOICE_PROMPT } from './config/defaults'
import { LEGACY_VOICE_HANGUP_NOTE } from '../shared/voiceHangup'

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'high' | 'low' | 'auto' | 'original' } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentPart[]
}

export interface BuildOpts {
  text: string
  mode: AnswerMode
  source: 'selection' | 'typed' | 'image' | 'voice'
  imageDataUrl?: string
  context?: AskContext
  history?: Turn[]
  intent?: ShotIntent
  /** 普通语音链路：允许模型用 end_call 标记主动结束通话 */
  voiceCall?: boolean
  /** 当前宠物所属身份的人设 / 提示词；不传用全局身份 */
  identity?: IdentityConfig
}

export function buildMessages(opts: BuildOpts, config: GlobalConfig = getConfig()): ChatMessage[] {
  const { text, mode, source, imageDataUrl, context, history, intent, identity } = opts
  const prompts = identity ? getPromptSetForIdentity(identity) : getPromptSet(config)
  const intentPrompt = intent ? prompts.intents[intent] : undefined
  let system = intentPrompt
    ? [prompts.basePrompt, intentPrompt].filter(Boolean).join('\n\n')
    : [
        prompts.basePrompt,
        // 语音回答不走标题/列表那套排版，换成口语化的要求
        source === 'voice' ? DEFAULT_VOICE_PROMPT : prompts.modes[mode],
        imageDataUrl ? prompts.visionPrompt : ''
      ]
        .filter(Boolean)
        .join('\n\n')
  if (opts.voiceCall) system = [system, LEGACY_VOICE_HANGUP_NOTE].filter(Boolean).join('\n\n')

  const messages: ChatMessage[] = [{ role: 'system', content: system }]

  for (const turn of (history ?? []).slice(-config.params.chatHistoryTurns)) {
    messages.push({
      role: turn.role,
      content: turn.text.slice(0, config.params.chatHistoryChars)
    })
  }

  const app = context?.appName ? `（来自 ${context.appName}）` : ''
  if (imageDataUrl) {
    const question = text.trim() || '这块区域里有什么我需要弄明白的？'
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: `这是我框选的一块屏幕区域${app}。我的问题：${question}` },
        { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } }
      ]
    })
  } else if (source === 'selection') {
    messages.push({
      role: 'user',
      content: `以下是我刚选中的内容${app}：\n\n"""\n${text.trim()}\n"""\n\n请按上面的要求解释它。`
    })
  } else {
    messages.push({ role: 'user', content: `${text.trim()}${app ? `\n\n${app}` : ''}` })
  }

  return messages
}
