import type {
  AgentTask,
  TaskEffectBinding,
  TaskRecovery
} from '../../shared/agent'
import { hashFile, makeEffectBinding } from './task-policy'
import { readTaskEvents, unresolvedToolIntents } from './tasklog'

export interface ReconcileOutcome {
  callId: string
  tool: string
  risk: string
  outcome: 'applied' | 'not_applied' | 'unknown'
  detail: string
}

function optionValue(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

/**
 * 对“有意图、没有结果”的本地写入，用真实文件内容核对结果。
 * 外部发送 / UI / 网络始终视为未知：只能查或问，不能自动重放。
 */
export function reconcileUnresolvedEffects(
  taskId: string,
  workspaceRoot?: string
): ReconcileOutcome[] {
  const outcomes: ReconcileOutcome[] = []
  for (const event of unresolvedToolIntents(taskId)) {
    const callId = String(event['callId'] ?? '')
    const tool = String(event['tool'] ?? 'tool')
    const risk = String(event['risk'] ?? '')
    const rawArgs = event['args']
    const args =
      rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {}
    let binding =
      event['effect'] && typeof event['effect'] === 'object'
        ? (event['effect'] as import('../../shared/agent').TaskEffectBinding)
        : undefined
    if (!binding) {
      // 旧版本没有记录 effect。只对能确定目标路径的写工具重建前像绑定；
      // 注意这里不能把当前状态当成“原始前像”，因此旧事件只做未知处理。
      binding = undefined
    }
    if (!binding && (tool === 'fs_write' || tool === 'fs_append' || tool === 'fs_delete' || tool === 'fs_move')) {
      const target = optionValue(args, ['path', 'to', 'from'])
      if (target) {
        try {
          const rebuilt = makeEffectBinding({
            taskId,
            tool,
            args,
            workspaceRoot
          })
          // rebuilt 的 beforeHash 是“当前”状态，不能可靠判断当时的落盘结果。
          outcomes.push({
            callId,
            tool,
            risk,
            outcome: 'unknown',
            detail: `旧任务缺少写前效果绑定，无法确认 ${rebuilt.target ?? target} 是否已写入`
          })
        } catch {
          outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: '旧任务缺少效果绑定' })
        }
      } else {
        outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: '缺少效果绑定和目标路径' })
      }
      continue
    }
    if (!binding || binding.kind === 'exec' || binding.kind === 'external') {
      outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: '外部副作用无法由文件状态确认' })
      continue
    }
    const target = binding.target
    if (!target) {
      outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: '缺少目标路径' })
      continue
    }
    const current = hashFile(target)
    if (binding.kind === 'write') {
      if (binding.afterHash && current === binding.afterHash) {
        outcomes.push({ callId, tool, risk, outcome: 'applied', detail: `目标已是预期后像：${target}` })
      } else if (current === binding.beforeHash) {
        outcomes.push({ callId, tool, risk, outcome: 'not_applied', detail: `目标仍是前像：${target}` })
      } else if (current === undefined) {
        outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: `无法读取目标当前状态：${target}` })
      } else {
        outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: `目标内容与前后像都不同：${target}` })
      }
      continue
    }
    if (binding.kind === 'delete') {
      if (current === null) {
        outcomes.push({ callId, tool, risk, outcome: 'applied', detail: `目标已不存在：${target}` })
      } else if (current === binding.beforeHash) {
        outcomes.push({ callId, tool, risk, outcome: 'not_applied', detail: `目标仍存在：${target}` })
      } else {
        outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: `目标状态不明：${target}` })
      }
      continue
    }
    if (binding.kind === 'move') {
      const source = binding.targets?.[0]
      const dest = binding.targets?.[1]
      const sourceNow = source ? hashFile(source) : undefined
      const destNow = dest ? hashFile(dest) : undefined
      if (sourceNow === null && destNow !== null && destNow !== undefined) {
        outcomes.push({ callId, tool, risk, outcome: 'applied', detail: `源已不存在、目标已出现：${dest}` })
      } else if (sourceNow === binding.beforeHash && destNow === null) {
        outcomes.push({ callId, tool, risk, outcome: 'not_applied', detail: `源仍在：${source}` })
      } else {
        outcomes.push({ callId, tool, risk, outcome: 'unknown', detail: '移动前后状态无法确认' })
      }
    }
  }
  return outcomes
}

/**
 * 启动恢复策略：安全可续跑的自动恢复；有未知副作用的不自动重放；
 * 用户手动暂停/预算等待等保持手动。待回答/审批的任务恢复原卡片。
 */
export function classifyTaskRecovery(
  task: AgentTask,
  pendingCount: number,
  unresolvedCount: number,
  unresolvedOutcomes?: ReconcileOutcome[],
  now = Date.now()
): TaskRecovery | null {
  if (task.status === 'done' || task.status === 'failed' || task.status === 'stopped') {
    return {
      scannedAt: now,
      previousStatus: task.status,
      action: 'skip'
    }
  }
  const previousStatus = task.status
  const unknown =
    unresolvedOutcomes?.some((o) => o.outcome === 'unknown') === true ||
    (unresolvedCount > 0 && !unresolvedOutcomes)
  if (unknown) {
    return {
      scannedAt: now,
      previousStatus,
      action: 'unknown_effect',
      reason: '上次有副作用工具调用只留下意图、没有结果，先核对真实状态；不会自动重放。',
      ...(unresolvedOutcomes ? { unresolvedToolCalls: unresolvedOutcomes } : {}),
      autoResume: false
    }
  }
  if (pendingCount > 0) {
    return {
      scannedAt: now,
      previousStatus,
      action: 'resume_pending',
      reason: '恢复原来的等待卡片，用户回答/确认前不继续模型调用。',
      ...(unresolvedOutcomes ? { unresolvedToolCalls: unresolvedOutcomes } : {}),
      autoResume: true
    }
  }
  if ((previousStatus === 'running' || previousStatus === 'queued') && unresolvedCount === 0) {
    return {
      scannedAt: now,
      previousStatus,
      action: 'auto_resume',
      reason: '上次在安全边界中断，没有未决副作用，自动沿用原契约、范围、预算继续。',
      ...(unresolvedOutcomes ? { unresolvedToolCalls: unresolvedOutcomes } : {}),
      autoResume: true
    }
  }
  if (
    previousStatus === 'paused' &&
    (task.waitingReason === 'budget' ||
      task.waitingReason === 'context' ||
      task.waitingReason === 'user' ||
      task.waitingReason === 'ui' ||
      task.waitingReason === 'peer')
  ) {
    return {
      scannedAt: now,
      previousStatus,
      action: 'manual',
      reason: '上次是用户暂停、预算或界面等待，重启后不自动扩大权限/预算。',
      autoResume: false
    }
  }
  if (previousStatus === 'waiting' && task.waitingOperationIds?.length) {
    return {
      scannedAt: now,
      previousStatus,
      action: 'manual',
      reason: '外部操作等待跨重启保留，由宿主核对或用户恢复。',
      autoResume: false
    }
  }
  return {
    scannedAt: now,
    previousStatus,
    action: 'manual',
    autoResume: false
  }
}

export function unresolvedWriteBindings(taskId: string): TaskEffectBinding[] {
  return unresolvedToolIntents(taskId).map((event) => {
    const effect = event['effect']
    if (effect && typeof effect === 'object') return effect as TaskEffectBinding
    return makeEffectBinding({
      taskId,
      tool: String(event['tool'] ?? 'tool'),
      args:
        event['args'] && typeof event['args'] === 'object'
          ? (event['args'] as Record<string, unknown>)
          : {}
    })
  })
}

export function readRecoveryOutcomes(taskId: string): ReconcileOutcome[] {
  return readTaskEvents(taskId)
    .filter((e) => e.type === 'tool_recovery')
    .map((e) => ({
      callId: String(e['callId'] ?? ''),
      tool: String(e['tool'] ?? ''),
      risk: String(e['risk'] ?? ''),
      outcome:
        e['outcome'] === 'applied' || e['outcome'] === 'not_applied' ? e['outcome'] : 'unknown',
      detail: String(e['detail'] ?? '')
    }))
}

/** 把重启核对结果交给模型：已确认落盘的不要重做，未落盘的可以按计划重做，未知的只能核对/问。 */
export function formatRecoveryOutcomes(
  outcomes: Array<{
    callId: string
    tool: string
    outcome: 'applied' | 'not_applied' | 'unknown'
    detail?: string
  }>
): string {
  if (!outcomes.length) return ''
  return [
    '# 重启恢复：本地效果核对结果（宿主记录，不是模型猜测）',
    ...outcomes.map((item) => {
      const verdict =
        item.outcome === 'applied'
          ? '已落盘/已发生，不要重复执行'
          : item.outcome === 'not_applied'
            ? '未落盘/未发生；如果任务仍需要且权限未变，可以继续'
            : '结果未知；先核对或询问用户，不要自动重放'
      return `- ${item.tool} ${item.callId}：${verdict}${item.detail ? `（${item.detail}）` : ''}`
    }),
    '这些结论只针对本地可核对的效果；外部发送、网络和 UI 动作仍是未知，不能自动重放。'
  ].join('\n')
}
