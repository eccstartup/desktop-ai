import { MAIN_AGENT_ID } from '../../shared/agents'

/**
 * 身份窗口只能操作自己的任务；没有身份上下文的全局窗口（设置等）仍可管理全部任务。
 * 旧任务没有 agentId 时视为主身份（与存储层兼容规则一致）。
 */
export function agentCanAccessTask(
  senderAgentId: string | null | undefined,
  task: { agentId?: string } | null | undefined
): boolean {
  if (!senderAgentId) return true
  if (!task) return true
  return (task.agentId ?? MAIN_AGENT_ID) === senderAgentId
}

/**
 * 身份窗口启动任务时只能把 agentId 设成自己；不接受渲染层通过 opts 指向别的身份。
 */
export function agentStartIdentityError(
  senderAgentId: string | undefined,
  requestedAgentId: string | undefined
): string | null {
  if (!senderAgentId) return null
  if (requestedAgentId && requestedAgentId !== senderAgentId) {
    return '当前窗口只能为所属智能体启动任务'
  }
  return null
}
