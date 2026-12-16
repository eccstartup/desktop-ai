import type { GlobalConfig } from '../../shared/config'
import type { IdentityConfig } from '../../shared/config'
import type { AnswerMode, ShotIntent } from '../../shared/types'
import {
  DEFAULT_AGENT_PROMPT,
  DEFAULT_BASE_PROMPT,
  DEFAULT_INTENT_PROMPTS,
  DEFAULT_MODE_PROMPTS,
  DEFAULT_VISION_PROMPT
} from './defaults'
import { getConfig } from './index'

export interface PromptSet {
  name: string
  userName: string
  platform: string
  extraInstructions: string
  agentPrompt: string
  basePrompt: string
  modes: Record<AnswerMode, string>
  visionPrompt: string
  intents: Partial<Record<ShotIntent, string>>
}

export function renderTemplate(
  text: string,
  vars: { name: string; userName: string; platform: string }
): string {
  return text
    .replace(/\{\{\s*name\s*\}\}/g, vars.name)
    .replace(/\{\{\s*userName\s*\}\}/g, vars.userName)
    .replace(/\{\{\s*platform\s*\}\}/g, vars.platform)
    .replace(/\{\{\s*assistantName\s*\}\}/g, vars.name)
    .replace(/\{\{\s*user\s*\}\}/g, vars.userName)
}

function withExtra(prompt: string, extra: string): string {
  return extra.trim() ? `${prompt}\n\n${extra}` : prompt
}

/**
 * 生效提示词：默认值来自 defaults.ts，与改造前文案一致；
 * 用户在 config.json 里覆盖的字段优先生效，留空则回退默认。
 */
export function getPromptSetForIdentity(id: IdentityConfig): PromptSet {
  const name = id.name.trim() || '知了'
  const userName = id.userName.trim() || '用户'
  const platform = id.platform.trim() || 'macOS'
  const vars = { name, userName, platform }
  const extra = renderTemplate(id.extraInstructions ?? '', vars)
  const agentRaw = id.agentPrompt.trim() || DEFAULT_AGENT_PROMPT
  const baseRaw = id.basePrompt.trim() || DEFAULT_BASE_PROMPT
  const quickRaw = (id.modes?.quick ?? '').trim()
  const explainRaw = (id.modes?.explain ?? '').trim()
  const expandRaw = (id.modes?.expand ?? '').trim()
  const modes: Record<AnswerMode, string> = {
    quick: quickRaw ? renderTemplate(quickRaw, vars) : DEFAULT_MODE_PROMPTS.quick,
    explain: explainRaw ? renderTemplate(explainRaw, vars) : DEFAULT_MODE_PROMPTS.explain,
    expand: expandRaw ? renderTemplate(expandRaw, vars) : DEFAULT_MODE_PROMPTS.expand
  }
  const visionRaw = (id.visionPrompt ?? '').trim() || DEFAULT_VISION_PROMPT
  const intents: Partial<Record<ShotIntent, string>> = {}
  for (const key of Object.keys(DEFAULT_INTENT_PROMPTS) as ShotIntent[]) {
    const custom = id.intents?.[key]
    intents[key] = custom !== undefined && custom.trim() ? renderTemplate(custom, vars) : DEFAULT_INTENT_PROMPTS[key]
  }
  if (id.intents?.['ask'] !== undefined && id.intents['ask'].trim()) {
    intents.ask = renderTemplate(id.intents['ask'], vars)
  }
  return {
    name,
    userName,
    platform,
    extraInstructions: extra,
    agentPrompt: withExtra(renderTemplate(agentRaw, vars), extra),
    basePrompt: withExtra(renderTemplate(baseRaw, vars), extra),
    modes,
    visionPrompt: renderTemplate(visionRaw, vars),
    intents
  }
}

export function getPromptSet(config: GlobalConfig = getConfig()): PromptSet {
  return getPromptSetForIdentity(config.identity)
}
