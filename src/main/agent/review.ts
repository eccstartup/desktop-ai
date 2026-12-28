import crypto from 'node:crypto'
import type { ReviewCandidate } from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'
import { memoryManager } from '../memory/manager'
import { addPreferenceRule } from './preferences'

const FILE = 'review-candidates.json'

export function listReviewCandidates(): ReviewCandidate[] {
  return readDataJson<ReviewCandidate[]>(FILE, []).sort((a, b) => b.createdAt - a.createdAt)
}

export function addReviewCandidate(input: {
  taskId: string
  agentId?: string
  goal: string
  lesson: string
  evidence?: string
  kind?: ReviewCandidate['kind']
  failureLayer?: ReviewCandidate['failureLayer']
  scope?: ReviewCandidate['scope']
}): ReviewCandidate {
  const candidate: ReviewCandidate = {
    id: `rc_${crypto.randomBytes(4).toString('hex')}`,
    taskId: input.taskId,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    goal: input.goal.slice(0, 300),
    lesson: input.lesson.slice(0, 1200),
    evidence: input.evidence?.slice(0, 1000),
    kind: input.kind ?? 'failure',
    ...(input.failureLayer ? { failureLayer: input.failureLayer } : {}),
    ...(input.scope ? { scope: input.scope } : {}),
    createdAt: Date.now()
  }
  const list = listReviewCandidates()
  list.unshift(candidate)
  writeDataJson(FILE, list.slice(0, 100))
  return candidate
}

export function acceptReviewCandidate(id: string): { ok: boolean; recordId?: string; error?: string } {
  const list = listReviewCandidates()
  const c = list.find((x) => x.id === id)
  if (!c) return { ok: false, error: '候选不存在' }
  if (c.kind === 'preference') {
    const rule = addPreferenceRule({
      text: c.lesson,
      ...(c.scope === 'agent' && c.agentId ? { agentId: c.agentId, scope: 'agent' as const } : { scope: 'global' as const }),
      sourceTaskIds: [c.taskId],
      ...(c.evidence ? { reason: c.evidence.slice(0, 400) } : {})
    })
    writeDataJson(FILE, list.filter((x) => x.id !== id))
    return { ok: true, recordId: rule.id }
  }
  const r = memoryManager.write({
    kind: 'episodic',
    ...(c.agentId ? { agentId: c.agentId } : {}),
    content: `教训：${c.lesson}`,
    tags: ['lesson', 'review'],
    importance: 0.7,
    confidence: 0.85,
    source: 'agent',
    sourceTaskId: c.taskId
  })
  if (!r.ok) return { ok: false, error: r.error }
  writeDataJson(FILE, list.filter((x) => x.id !== id))
  return { ok: true, recordId: r.record?.id }
}

export function dismissReviewCandidate(id: string): { ok: boolean } {
  writeDataJson(FILE, listReviewCandidates().filter((x) => x.id !== id))
  return { ok: true }
}
