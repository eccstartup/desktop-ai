import path from 'node:path'
import type { AgentTask, TaskCompletionReport, TaskDeliverableReport } from '../../shared/agent'
import { inspectDeliverables } from './verifiers'

export function buildCompletionReport(
  task: AgentTask,
  workspaceRoot: string,
  status: AgentTask['status'],
  summary: string
): TaskCompletionReport {
  const brief = task.brief
  const delivered: TaskDeliverableReport[] = brief
    ? inspectDeliverables(brief.deliverables, workspaceRoot)
    : []
  const knownPaths = new Set(delivered.map((d) => d.path).filter(Boolean))
  const extraArtifacts = (task.artifacts ?? [])
    .filter((item) => !knownPaths.has(path.resolve(item)))
    .slice(0, 20)
  if (extraArtifacts.length) {
    delivered.push(
      ...inspectDeliverables(
        extraArtifacts.map((item, i) => ({
          id: `artifact_${i + 1}`,
          name: path.basename(item),
          path: item,
          required: false
        })),
        workspaceRoot
      )
    )
  }
  const missing: string[] = []
  for (const item of delivered) {
    if (item.required && (!item.exists || (item.detail === '文件为空'))) {
      missing.push(`缺交付物「${item.name}」${item.path ? `：${item.detail ?? '不存在或为空'}` : '（没有落点）'}`)
    }
  }
  const acceptance = task.acceptanceResults ?? []
  for (const item of acceptance) {
    if (item.required && item.status === 'failed') {
      missing.push(`验收未通过「${item.description}」：${item.detail ?? item.status}`)
    }
  }
  const checks = task.verification?.checks ?? []
  for (const check of checks) {
    if (check.ok || check.required === false) continue
    const detail = `${check.type}${check.detail ? `：${check.detail}` : ''}`
    if (!missing.some((line) => line.includes(check.detail ?? '\u0000'))) {
      missing.push(`必需检查未通过：${detail}`)
    }
  }
  const verified: string[] = []
  for (const item of delivered) {
    if (item.exists && item.detail !== '文件为空') {
      verified.push(`交付物已核对：${item.name}${item.path ? ` → ${item.path}` : ''}${item.size !== undefined ? `（${item.size} 字节）` : ''}`)
    }
  }
  for (const item of acceptance) {
    if (item.status === 'passed') verified.push(`验收通过：${item.description}${item.detail ? `（${item.detail.slice(0, 200)}）` : ''}`)
  }
  for (const check of checks) {
    if (check.ok && !verified.some((line) => line.includes(check.type))) {
      verified.push(`${check.type}：${check.detail ?? '通过'}`)
    }
  }
  if (task.verification?.status === 'verified') verified.push(`宿主验证：${task.verification.summary ?? '已验证'}`)
  const unverified: string[] = []
  for (const item of acceptance) {
    if (item.required && (item.status === 'pending' || item.status === 'unverified')) {
      unverified.push(`未确认验收「${item.description}」：${item.detail ?? item.status}`)
    }
  }
  for (const check of checks) {
    if (!check.ok && check.required === false) {
      unverified.push(`可选检查未通过：${check.type}${check.detail ? `（${check.detail}）` : ''}`)
    }
  }
  if (task.verification?.status !== 'verified') {
    unverified.push(task.verification?.summary ?? '没有可机检的完成条件，完成状态未验证')
  }
  const unresolved: string[] = []
  for (const pending of task.pendingInteractions ?? []) {
    unresolved.push(
      pending.kind === 'ask'
        ? `等待用户回答：${pending.question ?? pending.id}`
        : `等待用户确认：${pending.title ?? pending.tool ?? pending.id}`
    )
  }
  if (task.waitingReason && task.waitingReason !== 'user') {
    unresolved.push(`任务在等待（${task.waitingReason}）${task.waitingMessage ? `：${task.waitingMessage.slice(0, 300)}` : ''}`)
  }
  for (const recovery of task.recovery?.unresolvedToolCalls ?? []) {
    if (recovery.outcome === 'unknown') {
      unresolved.push(`副作用结果未知（${recovery.tool}/${recovery.callId}）：${recovery.detail}`)
    }
  }
  for (const review of task.reviews ?? []) {
    if (review.error) unresolved.push(`独立复核未完成：${review.error}`)
    for (const finding of review.findings) {
      unresolved.push(
        `独立复核（${finding.severity}）${finding.claim}${finding.evidence ? `；依据：${finding.evidence}` : ''}${review.acceptedByUser ? '（用户已接受并保留分歧）' : ''}`
      )
    }
  }
  if (unverified.length) unresolved.push(`尚未验证：${unverified.join('；')}`)
  const nextSteps: string[] = []
  if (missing.length) nextSteps.push(`修复未通过项：${missing.slice(0, 5).join('；')}`)
  if (unverified.length) nextSteps.push('补充可重复的检查或由用户确认未验证项')
  if (status === 'failed' || status === 'stopped') {
    nextSteps.push('保留已完成部分；从同一任务恢复时先核对未决项和范围再继续，不重复有副作用的动作')
  }
  if (status === 'done' && task.verification?.status !== 'verified') {
    nextSteps.push('当前交付未完全验证；可继续同一任务补充检查')
  }
  const reportStatus: TaskCompletionReport['status'] =
    status === 'failed'
      ? 'failed'
      : status === 'stopped'
        ? 'stopped'
        : brief && task.verification?.status !== 'verified'
          ? 'partial'
          : 'complete'
  return {
    generatedAt: Date.now(),
    status: reportStatus,
    summary: summary.slice(0, 4000),
    delivered,
    missing: [...new Set(missing)].slice(0, 30),
    verified: [...new Set(verified)].slice(0, 50),
    unverified: [...new Set(unverified)].slice(0, 40),
    assumptions: (brief?.assumptions ?? []).slice(0, 20),
    unresolved: [...new Set(unresolved)].slice(0, 40),
    nextSteps: [...new Set(nextSteps)].slice(0, 10)
  }
}
