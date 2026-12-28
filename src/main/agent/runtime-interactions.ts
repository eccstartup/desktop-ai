import type {
  AgentTask,
  AskRequest,
  ConfirmRequest,
  PendingInteraction,
  ToolRisk,
  ToolSource
} from '../../shared/agent'
import { SAVE_SKILL_TOOL } from '../../shared/agent'
import { redactArgs } from './audit'
import { appendTaskEvent, unresolvedInteractions } from './tasklog'
import type { LiveTask } from './runtime-types'
import { callSignature } from './runtime-utils'

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * 从追加式任务日志（必要时辅以任务上保存的完整请求）还原仍未完成的问答/确认。
 * 事件日志是事实源：只有没有 user_answer / user_confirm 的交互才会被恢复。
 */
export function derivePendingInteractions(
  taskId: string,
  task?: Pick<AgentTask, 'pendingInteractions'> | null
): PendingInteraction[] {
  const saved = new Map<string, PendingInteraction>()
  for (const p of task?.pendingInteractions ?? []) {
    if (p && typeof p.id === 'string') saved.set(p.id, p)
  }
  const out: PendingInteraction[] = []
  for (const e of unresolvedInteractions(taskId)) {
    const ts = typeof e['ts'] === 'number' ? e['ts'] : Date.now()
    if (e.type === 'awaiting_answer') {
      const id = asString(e['questionId'])
      if (!id) continue
      const rich = saved.get(id)
      const options = Array.isArray(e['options'])
        ? (e['options'] as unknown[]).map(String)
        : rich?.options
      out.push({
        kind: 'ask',
        id,
        createdAt: rich?.createdAt ?? ts,
        question: asString(e['question']) ?? rich?.question ?? '（旧问题内容缺失，请重新向用户提问）',
        ...(options?.length ? { options } : {}),
        allowFreeText:
          typeof e['allowFreeText'] === 'boolean'
            ? e['allowFreeText']
            : (rich?.allowFreeText ?? true)
      })
    } else if (e.type === 'awaiting_confirm') {
      const id = asString(e['callId'])
      if (!id) continue
      const rich = saved.get(id)
      const source = asString(e['source']) ?? rich?.source
      const risk = asString(e['risk']) ?? rich?.risk
      out.push({
        kind: 'confirm',
        id,
        createdAt: rich?.createdAt ?? ts,
        tool: asString(e['tool']) ?? rich?.tool ?? 'tool',
        title: asString(e['title']) ?? rich?.title ?? asString(e['tool']) ?? '工具调用',
        ...(source ? { source: source as ToolSource } : {}),
        ...(risk ? { risk: risk as ToolRisk } : {}),
        // 持久任务里的请求是完整形状（尤其是范围授权）；日志里可能是脱敏/截断版本。
        ...(rich?.args !== undefined ? { args: rich.args } : e['args'] !== undefined ? { args: e['args'] } : {}),
        ...(rich?.effect
          ? { effect: rich.effect }
          : e['effect'] && typeof e['effect'] === 'object'
            ? { effect: e['effect'] as import('../../shared/agent').TaskEffectBinding }
            : {}),
        ...(rich?.purpose ? { purpose: rich.purpose } : {})
      })
    }
  }
  return out
}

export function upsertPendingInteraction(task: AgentTask, pending: PendingInteraction): void {
  const next = (task.pendingInteractions ?? []).filter((p) => p.id !== pending.id)
  next.push(pending)
  task.pendingInteractions = next
}

export function removePendingInteraction(task: AgentTask, id: string): void {
  if (!task.pendingInteractions?.length) return
  const next = task.pendingInteractions.filter((p) => p.id !== id)
  task.pendingInteractions = next.length ? next : undefined
}

export interface InteractionHost {
  emit(evt: Record<string, unknown>): void
  persist(): void
  notifyAsk?(request: AskRequest): void
  notifyConfirm?(request: ConfirmRequest): void
  settleNotice?(kind: 'ask' | 'confirm', id: string, allowed?: boolean): void
  restoredGrantApproved?(pending: PendingInteraction): { ok: boolean; error?: string } | void
}

/**
 * 重启并恢复任务时，把上次未回答/未确认的交互重新显示成原来的界面，
 * 等用户给出真实回答后才继续模型循环；不伪造回答，也不自动重放副作用。
 */
export async function restorePendingInteractions(
  state: LiveTask,
  host: InteractionHost
): Promise<void> {
  while (state.pendingRestore.length) {
    if (state.abort.signal.aborted || state.pauseRequested) return
    const pending = state.pendingRestore[0]
    upsertPendingInteraction(state.task, pending)
    host.persist()
    if (pending.kind === 'ask') {
      const request: AskRequest = {
        questionId: pending.id,
        taskId: state.task.id,
        question: pending.question ?? '（旧问题内容缺失，请重新向用户提问）',
        ...(pending.options?.length ? { options: pending.options } : {}),
        allowFreeText: pending.allowFreeText !== false
      }
      appendTaskEvent(state.task.id, 'awaiting_answer', {
        questionId: request.questionId,
        question: request.question,
        options: request.options,
        allowFreeText: request.allowFreeText,
        restored: true
      })
      state.task.status = 'waiting'
      state.task.waitingReason = 'answer'
      state.task.waitingMessage = request.question
      host.persist()
      const answer = await new Promise<string>((resolve) => {
        // 等待用户不是失败：没有超时，窗口关闭或重启后仍保留原卡片。
        state.pendingAsks.set(request.questionId, { request, resolve })
        host.notifyAsk?.(request)
        host.emit({ type: 'agent:ask', taskId: state.task.id, request })
      })
      state.pendingRestore.shift()
      removePendingInteraction(state.task, pending.id)
      host.settleNotice?.('ask', pending.id)
      if (state.abort.signal.aborted) return
      if (state.pauseRequested) {
        state.task.status = 'paused'
        state.task.waitingReason = 'user'
        state.task.waitingMessage = undefined
        host.persist()
        return
      }
      state.task.status = 'running'
      state.task.waitingReason = undefined
      state.task.waitingMessage = undefined
      state.context.messages.push({
        role: 'user',
        content: `[恢复的待回答问题] 上次任务在等你回答：${request.question}\n用户回答：${answer}`
      })
      host.persist()
    } else {
      const tool = pending.tool ?? 'tool'
      const request: ConfirmRequest = {
        callId: pending.id,
        taskId: state.task.id,
        tool,
        title: pending.title ?? tool,
        source: (pending.source ?? 'builtin') as ToolSource,
        risk: (pending.risk ?? 'safe') as ToolRisk,
        args: pending.args ?? {},
        ...(pending.effect ? { effect: pending.effect } : {}),
        ...(pending.purpose ? { purpose: pending.purpose } : {})
      }
      appendTaskEvent(state.task.id, 'awaiting_confirm', {
        callId: request.callId,
        tool: request.tool,
        title: request.title,
        source: request.source,
        risk: request.risk,
        args: request.args,
        restored: true
      })
      state.task.status = 'waiting'
      state.task.waitingReason = 'approval'
      state.task.waitingMessage = request.title
      host.persist()
      const allowed = await new Promise<boolean>((resolve) => {
        // 没有人点不是拒绝：没有超时，批准卡一直保留到用户回来处理。
        state.pendingConfirms.set(request.callId, {
          request,
          resolve: (allow) => {
            resolve(allow)
          }
        })
        host.notifyConfirm?.(request)
        host.emit({ type: 'agent:confirm-request', taskId: state.task.id, request })
      })
      state.pendingRestore.shift()
      removePendingInteraction(state.task, pending.id)
      host.settleNotice?.('confirm', pending.id, allowed)
      if (state.abort.signal.aborted) return
      if (allowed) {
        if (pending.effect) state.approvedEffects.push(pending.effect)
        else if (request.risk === 'safe' || request.tool === SAVE_SKILL_TOOL) {
          state.approvedCalls.set(callSignature(request.tool, request.args), null)
        }
      }
      if (state.pauseRequested) {
        state.task.status = 'paused'
        state.task.waitingReason = 'user'
        state.task.waitingMessage = undefined
        host.persist()
        return
      }
      state.task.status = 'running'
      state.task.waitingReason = undefined
      state.task.waitingMessage = undefined
      const restoredGrant =
        allowed && pending.purpose === 'task_grant'
          ? host.restoredGrantApproved?.(pending)
          : undefined
      const grantFailed = restoredGrant && restoredGrant.ok === false
      state.context.messages.push({
        role: 'user',
        content: allowed
          ? grantFailed
            ? `[恢复的待确认请求] 用户允许了 ${request.tool}，但授权无法生效：${restoredGrant?.error ?? '目标已变化'}。请重新确认范围，不要假设已获得权限。`
            : `[恢复的待确认请求] 用户允许了上次等待确认的 ${request.tool}（${request.title}），参数：${JSON.stringify(tool === SAVE_SKILL_TOOL ? request.args ?? {} : redactArgs(request.args ?? {}))}。这次批准只对相同工具与参数有效一次；界面可能已变化，任何 UI 动作前仍必须重新 observe，不要自动重放旧调用。`
          : `[恢复的待确认请求] 用户拒绝了上次等待确认的 ${request.tool}（${request.title}）。请换方案或收尾。`
      })
      host.persist()
    }
  }
}
