import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { memoryManager } from '../src/main/memory/manager'
import { acceptReviewCandidate, addReviewCandidate } from '../src/main/agent/review'
import { peerThreadsForAgent } from '../src/main/agent/runtime-peer-awareness'
import { agentCanAccessTask, agentStartIdentityError } from '../src/main/agents/task-access'

const cleanupMemory: string[] = []

afterEach(() => {
  for (const id of cleanupMemory.splice(0)) memoryManager.delete(id)
})

describe('multi-agent context isolation audit', () => {
  it('scopes memory_forget by identity for both query and id deletion', () => {
    const stamp = Math.random().toString(36).slice(2, 8)
    const ownerA = `iso_a_${stamp}`
    const ownerB = `iso_b_${stamp}`
    const token = `isolationtoken${stamp}`
    const a = memoryManager.write({
      kind: 'episodic',
      agentId: ownerA,
      content: `${token} alpha 属于 A`,
      importance: 0.9,
      confidence: 0.9
    })
    const b = memoryManager.write({
      kind: 'episodic',
      agentId: ownerB,
      content: `${token} beta 属于 B`,
      importance: 0.9,
      confidence: 0.9
    })
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    cleanupMemory.push(a.record!.id, b.record!.id)

    // 按 query 删除时只看得到自己的记忆
    expect(memoryManager.forget({ query: token, agentId: ownerA }).removed).toBe(1)
    expect(memoryManager.get(a.record!.id)).toBeNull()
    expect(memoryManager.get(b.record!.id)).not.toBeNull()

    // 拿到别人的记忆 id 也不能删
    expect(memoryManager.forget({ id: b.record!.id, agentId: ownerA }).removed).toBe(0)
    expect(memoryManager.get(b.record!.id)).not.toBeNull()
  })

  it('writes an accepted review lesson into the owning identity memory, not the main identity', () => {
    const stamp = Math.random().toString(36).slice(2, 8)
    const owner = `iso_review_owner_${stamp}`
    const taskId = `iso_review_task_${stamp}`
    const candidate = addReviewCandidate({
      taskId,
      agentId: owner,
      goal: '隔离测试目标',
      lesson: `只属于该身份的教训 ${stamp}`,
      evidence: '证据'
    })
    const accepted = acceptReviewCandidate(candidate.id)
    expect(accepted.ok).toBe(true)
    const record = memoryManager.list().find((item) => item.sourceTaskId === taskId)
    expect(record).toBeTruthy()
    if (record) cleanupMemory.push(record.id)
    expect(record?.agentId).toBe(owner)
    expect(memoryManager.search(`只属于该身份的教训 ${stamp}`, { agentId: owner }).length).toBeGreaterThan(0)
    expect(
      memoryManager.search(`只属于该身份的教训 ${stamp}`, { agentId: MAIN_AGENT_ID }).length
    ).toBe(0)
  })

  it('only exposes peer threads that involve the reading identity', () => {
    const threads = [
      { id: 'a', callerAgentId: 'zhiliao', targetAgentId: 'xiaomei' },
      { id: 'b', callerAgentId: 'xiaogong', targetAgentId: 'xiaomei' },
      { id: 'c', callerAgentId: 'zhiliao', targetAgentId: 'xiaogong' }
    ]
    expect(peerThreadsForAgent(threads, 'zhiliao').map((thread) => thread.id)).toEqual(['a', 'c'])
    expect(peerThreadsForAgent(threads, 'xiaomei').map((thread) => thread.id)).toEqual(['a', 'b'])
    expect(peerThreadsForAgent(threads, 'nobody')).toEqual([])
  })

  it('rejects identity-window requests for another identity task or task start', () => {
    expect(agentCanAccessTask(null, { agentId: 'other' })).toBe(true)
    expect(agentCanAccessTask(undefined, null)).toBe(true)
    expect(agentCanAccessTask('me', { agentId: 'me' })).toBe(true)
    expect(agentCanAccessTask('me', { agentId: 'other' })).toBe(false)
    // 旧任务没有 agentId，按主身份兼容
    expect(agentCanAccessTask('me', {})).toBe(MAIN_AGENT_ID === 'me')
    expect(agentCanAccessTask(MAIN_AGENT_ID, {})).toBe(true)

    expect(agentStartIdentityError(undefined, 'other')).toBeNull()
    expect(agentStartIdentityError('me', 'me')).toBeNull()
    expect(agentStartIdentityError('me', undefined)).toBeNull()
    expect(agentStartIdentityError('me', 'other')).toContain('只能为所属智能体')
  })
})
