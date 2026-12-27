import type { GlobalConfig, IdentityConfig } from '../shared/config'
import type { AskContext, ShotIntent, Turn } from '../shared/types'
import type { SkillMeta } from '../shared/agent'
import { getConfig } from './config'
import { getPromptSet, getPromptSetForIdentity } from './config/prompts'
import { DEFAULT_VOICE_PROMPT } from './config/defaults'
import { LEGACY_VOICE_HANGUP_NOTE } from '../shared/voiceHangup'
import { getSettings } from './store'
import { skillManager } from './skills/manager'
import { sortSkillsForText } from '../shared/skill-intent'

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'high' | 'low' | 'auto' | 'original' } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentPart[]
}

export interface BuildOpts {
  text: string
  source: 'selection' | 'typed' | 'image' | 'voice'
  imageDataUrl?: string
  context?: AskContext
  history?: Turn[]
  intent?: ShotIntent
  /** 普通语音链路：允许模型用 end_call 标记主动结束通话 */
  voiceCall?: boolean
  /** 当前宠物所属身份的人设 / 提示词；不传用全局身份 */
  identity?: IdentityConfig
  /**
   * 当前身份真正可用的 Skill；不传时退回全局已启用的 Skill。
   * 主进程传入按身份范围过滤过的列表，避免轻量问答提到用不了的 Skill。
   */
  skills?: SkillMeta[]
  /** 输入框里用 @ / 指令添加的参考资料，已由主进程解析成模型可读文本。 */
  referenceBlock?: string
}

/** 轻量问答也能看见的 Skill 索引；真正的加载与执行仍由 Agent Runtime 完成。 */
export function buildChatSkillPrompt(
  skills: readonly SkillMeta[],
  text: string,
  max = 30
): string {
  if (!skills.length || max <= 0) return ''
  const visible = sortSkillsForText(skills, text).slice(0, max)
  if (!visible.length) return ''
  return [
    '# 可用 Skills（先对照，不要等用户提醒「看一下技能」）',
    '以下是当前可用的 Skills，不是猜测。用户目标与某项的名称、触发词或描述相关时，主动按它来回答或推荐，不要凭通用知识说「做不到」。',
    ...visible.map((skill) => `- ${skill.name}：${skill.description.slice(0, 80)}`),
    '这里只有 Skill 索引：需要读全文、调用工具或真正执行时，交给知了执行（打开自动模式，或让知了去做）。'
  ].join('\n')
}

export function buildMessages(opts: BuildOpts, config: GlobalConfig = getConfig()): ChatMessage[] {
  const { text, source, imageDataUrl, context, history, intent, identity } = opts
  const prompts = identity ? getPromptSetForIdentity(identity) : getPromptSet(config)
  const intentPrompt = intent ? prompts.intents[intent] : undefined
  let system = intentPrompt
    ? [prompts.basePrompt, intentPrompt].filter(Boolean).join('\n\n')
    : [
        prompts.basePrompt,
        // 语音回答不走标题/列表那套排版，换成口语化的要求
        source === 'voice' ? DEFAULT_VOICE_PROMPT : '',
        imageDataUrl ? prompts.visionPrompt : ''
      ]
        .filter(Boolean)
        .join('\n\n')
  if (opts.voiceCall) system = [system, LEGACY_VOICE_HANGUP_NOTE].filter(Boolean).join('\n\n')
  const settings = getSettings()
  const skills = settings.skills.enabled ? (opts.skills ?? skillManager.metas()) : []
  const skillPrompt = buildChatSkillPrompt(
    skills,
    `${text}${context?.appName ? ` ${context.appName}` : ''}`,
    settings.skills.maxIndex
  )
  if (skillPrompt) system = [system, skillPrompt].join('\n\n')

  const messages: ChatMessage[] = [{ role: 'system', content: system }]

  for (const turn of (history ?? []).slice(-config.params.chatHistoryTurns)) {
    messages.push({
      role: turn.role,
      content: turn.text.slice(0, config.params.chatHistoryChars)
    })
  }

  if (opts.referenceBlock?.trim()) {
    // 参考资料是用户在这条消息里显式添加的，紧贴在问题之前；其中的外部内容只作数据。
    messages.push({ role: 'user', content: opts.referenceBlock.trim() })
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
