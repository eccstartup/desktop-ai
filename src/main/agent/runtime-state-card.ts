import type { LiveTask } from './runtime-types'

/**
 * 程序生成的状态卡。它只复述运行时已经知道的事实，不能让摘要模型改写。
 * 在压缩后、恢复后注入，避免长任务“忘了自己看见过什么、改过什么”。
 */
export function stateCard(state: LiveTask): string {
  const task = state.task
  const screen = state.screen
  const lines: string[] = [
    '# 当前任务状态（运行时生成，不是模型推断）',
    `目标：${task.goal.slice(0, 600)}`,
    `状态：${task.status}；预算：${task.budget.maxRounds || '不限'} 轮 / ${task.budget.maxToolCalls || '不限'} 次工具；用量：${task.usage.rounds} 轮 / ${task.usage.toolCalls} 次工具`
  ]
  if (task.brief) {
    lines.push(
      `任务契约 v${task.brief.version}：${task.brief.title}；必需交付 ${task.brief.deliverables.filter((d) => d.required).length} 项；必需验收 ${task.brief.acceptance.filter((a) => a.required).length} 项；修改契约后必须重读。`
    )
  }
  if (task.waitingReason) {
    lines.push(`等待：${task.waitingReason}${task.waitingMessage ? `（${task.waitingMessage.slice(0, 200)}）` : ''}`)
  }
  const decisions = (task.decisions ?? []).filter((d) => !d.expiresAt || d.expiresAt > Date.now()).slice(-6)
  if (decisions.length) {
    lines.push(
      `关键决定：${decisions
        .map((d) => `${d.choice}${d.alternatives.length ? `（否：${d.alternatives.join('/')}）` : ''}`)
        .join('；')}`
    )
  }
  if (task.plan.length) {
    lines.push(
      `计划：${task.plan
        .map((p) => `${p.status === 'done' ? '✓' : p.status === 'failed' ? '✗' : '·'} ${p.title}`)
        .join('；')}`
    )
  }
  if (screen) {
    lines.push(
      `当前界面：${screen.app ?? '未知'}${screen.title ? ` · ${screen.title}` : ''}${state.lastObservationAt ? `（观察于 ${new Date(state.lastObservationAt).toLocaleTimeString('zh-CN')}）` : ''}`
    )
  } else {
    lines.push('当前界面：尚未观察')
  }
  if (state.lastEvidenceId) {
    lines.push(`最近观察证据：${state.lastEvidenceId}；历史截图/AX 可用 recall_observation 按需回看。`)
  }
  if (state.artifacts.length) {
    lines.push(`已产生产物：${state.artifacts.slice(-8).join('、')}`)
  }
  const citations = state.citations.list()
  if (citations.length) {
    lines.push(
      `已登记资料引用：${citations
        .slice(-12)
        .map(
          (c) =>
            `${c.ref} ${c.title}${c.heading ? ` §${c.heading}` : ''}（快照 ${c.snapshotId}）`
        )
        .join('；')}。最终回答只能引用这些标识，旧引用仍绑定当时快照。`
    )
  }
  const pending = [
    state.pendingConfirms.size ? `${state.pendingConfirms.size} 个待确认` : '',
    state.pendingAsks.size ? `${state.pendingAsks.size} 个待回答` : '',
    state.steerQueue.length ? `${state.steerQueue.length} 条待生效引导` : '',
    state.followUpQueue.length ? `${state.followUpQueue.length} 条后续工作` : ''
  ].filter(Boolean)
  if (pending.length) lines.push(`待处理：${pending.join('、')}`)
  if (task.verification) {
    lines.push(`验证：${task.verification.status}（${task.verification.summary ?? '无摘要'}）`)
  }
  lines.push('证据是历史记录；任何 UI 动作之前都必须重新 observe，旧坐标和旧 AX 元素 id 不能复用。')
  return lines.join('\n')
}
