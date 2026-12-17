import type { AgentStartOptions, AppNotification } from '../../shared/agent'
import { notificationManager } from './notify'

export interface NotificationTaskRunner {
  startTask(
    goal: string,
    opts?: AgentStartOptions
  ): Promise<{ taskId: string; error?: string }>
}

export function buildNotificationTaskPrompt(n: AppNotification): {
  goal: string
  contextNote: string
} {
  const lines = [
    `标题：${n.title}`,
    n.question ? `需要用户决定的问题：${n.question}` : '',
    n.summary ? `摘要：${n.summary.slice(0, 1800)}` : '',
    n.reason ? `为什么提醒：${n.reason.slice(0, 500)}` : '',
    n.evidence ? `原始依据：${n.evidence.slice(0, 1800)}` : '',
    n.url ? `链接：${n.url}` : '',
    `来源：${n.source ?? '未知'}；原提醒 id：${n.id}；来源任务 id：${n.taskId ?? '无'}；来源关注任务 id：${
      n.watchId ?? '无'
    }；原身份 id：${n.agentId ?? '无'}`
  ].filter(Boolean)
  const goal = `用户从注意力收件箱把这条提醒交给你处理。\n${lines.join(
    '\n'
  )}\n\n请先核实原始依据与来源，再决定下一步并完成；需要用户决定时只问一个具体问题，有副作用的动作仍按当前权限流程请求确认。`
  const contextNote = [
    '这是从注意力收件箱的「让他去做」启动的任务，不是新的独立请求；不要重复发送同一条提醒。',
    `原提醒：${n.id}（${n.kind ?? 'watch'}，来源 ${n.source ?? '未知'}）`,
    `来源任务：${n.taskId ?? '无'}；来源关注任务：${n.watchId ?? '无'}；原身份：${n.agentId ?? '无'}`,
    n.evidence ? `原始依据：${n.evidence.slice(0, 1200)}` : ''
  ]
    .filter(Boolean)
    .join('\n')
  return { goal, contextNote }
}

/** 从注意力项启动任务：带入原始证据、任务与来源，并把提醒标记为已处理 */
export async function startNotificationTask(
  n: AppNotification,
  runner: NotificationTaskRunner,
  originDesktopKey?: string
): Promise<{ ok: boolean; taskId?: string; error?: string }> {
  if (n.startedTaskId) return { ok: true, taskId: n.startedTaskId }
  if (n.kind === 'ask') return { ok: false, error: '需要先回答或确认这条提醒，再让它继续处理' }
  const { goal, contextNote } = buildNotificationTaskPrompt(n)
  const res = await runner.startTask(goal, {
    source: 'notification',
    agentId: n.agentId,
    originDesktopKey,
    background: true,
    taskLabel: n.title.slice(0, 60),
    contextNote
  })
  if (res.error || !res.taskId) return { ok: false, error: res.error ?? '任务启动失败' }
  notificationManager.patch(n.id, {
    status: 'done',
    read: true,
    startedTaskId: res.taskId,
    resolvedAt: Date.now()
  })
  return { ok: true, taskId: res.taskId }
}
