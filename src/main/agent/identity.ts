import { getPromptSet } from '../config/prompts'

/**
 * 读取当前生效的 Agent 身份提示。
 * 默认内容与旧版 AGENT_IDENTITY 一致；用户可在 config.json 的 identity.agentPrompt
 * 中覆盖，支持 {{name}} / {{userName}} / {{platform}} 占位符。
 */
export function agentIdentity(): string {
  return getPromptSet().agentPrompt
}
