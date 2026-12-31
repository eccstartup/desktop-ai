import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memoryManager, memoryRef, parseMemoryRef } from '../src/main/memory/manager'
import {
  ensureStateSchema,
  migrateLegacyMemory,
  migrateLegacySessions,
  stateDb
} from '../src/main/state/db'
import {
  clearSessions,
  commitSession,
  deleteSession,
  deleteSessionsByAgent,
  finishSessionTurn,
  getSession,
  listSessions,
  saveSession
} from '../src/main/state/sessions'
import type { ChatSession } from '../src/shared/types'

const A = 'zhiliao'
const B = 'test_memory_b'
const C = 'test_memory_c'

function write(
  agentId: string,
  content: string,
  extras: Partial<Parameters<typeof memoryManager.writeFor>[1]> = {}
): ReturnType<typeof memoryManager.writeFor> {
  return memoryManager.writeFor(
    memoryManager.principal(agentId),
    { kind: 'profile', content, source: 'user', ...extras }
  )
}

function session(id: string, agentId: string, text = 'hello'): ChatSession {
  return {
    id,
    agentId,
    title: `会话 ${id}`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    turns: [{ id: `${id}-t1`, role: 'user', text }]
  }
}

describe('agent environment state', () => {
  beforeEach(() => {
    memoryManager.clear()
  })

  afterEach(() => {
    memoryManager.clear()
    clearSessions(A)
    clearSessions(B)
    clearSessions(C)
  })

  it('parses and formats memory refs', () => {
    expect(memoryRef('小美', 'm_abc', 3)).toBe('mem://%E5%B0%8F%E7%BE%8E/m_abc@3')
    expect(parseMemoryRef('mem://%E5%B0%8F%E7%BE%8E/m_abc@3')).toEqual({
      agentId: '小美',
      id: 'm_abc',
      version: 3
    })
    expect(parseMemoryRef('mem://zhiliao/m_abc@1')).toEqual({ agentId: 'zhiliao', id: 'm_abc', version: 1 })
    expect(parseMemoryRef('not-a-ref')).toBeNull()
  })

  it('isolates search, read and delete by principal in the shared database', () => {
    const a = write(A, '甲的偏好是回答简洁')
    const b = write(B, '乙的偏好是尽量详细')
    expect(a.ok && b.ok).toBe(true)

    const bHits = memoryManager.searchFor(memoryManager.principal(B), '偏好', { topK: 10 })
    expect(bHits.some((r) => r.id === b.record!.id)).toBe(true)
    expect(bHits.some((r) => r.id === a.record!.id)).toBe(false)

    const forbidden = memoryManager.readFor(memoryManager.principal(B), { id: a.record!.id })
    expect(forbidden.ok).toBe(false)
    expect(memoryManager.deleteFor(memoryManager.principal(B), a.record!.id)).toBe(false)
    expect(memoryManager.get(a.record!.id)?.content).toBe('甲的偏好是回答简洁')

    // 管理入口（设置页/测试）仍能看全部身份，运行时入口不能。
    expect(memoryManager.search('偏好', { topK: 10 }).length).toBeGreaterThanOrEqual(2)
    const admin = memoryManager.principal('user', { kind: 'user' })
    expect(memoryManager.readFor(admin, { id: a.record!.id }).record?.content).toBe('甲的偏好是回答简洁')
  })

  it('shares a live link that follows edits and can be revoked', () => {
    const a = write(A, '用户喜欢先看结论')
    expect(a.ok).toBe(true)
    const memoryId = a.record!.id

    const share = memoryManager.shareFor(memoryManager.principal(A), {
      memoryId,
      granteeAgentId: B
    })
    expect(share.ok).toBe(true)

    const bPrincipal = memoryManager.principal(B)
    const hits = memoryManager.searchFor(bPrincipal, '先看结论', { topK: 10 })
    expect(hits.some((r) => r.id === memoryId && r.sharedFrom === A)).toBe(true)
    const firstRead = memoryManager.readFor(bPrincipal, { id: memoryId })
    expect(firstRead.ok).toBe(true)
    expect(firstRead.record?.content).toBe('用户喜欢先看结论')
    expect(firstRead.record?.sharedFrom).toBe(A)

    // 活链接：所有者更新后，接收方读到当前版本。
    expect(memoryManager.update(memoryId, { content: '用户喜欢先看结论，再看依据' })).not.toBeNull()
    const secondRead = memoryManager.readFor(bPrincipal, { id: memoryId })
    expect(secondRead.ok).toBe(true)
    expect(secondRead.record?.content).toBe('用户喜欢先看结论，再看依据')
    expect(secondRead.record?.version).toBe(2)
    // 共享方不能借此读取旧版本，只能读当前版本。
    expect(memoryManager.readFor(bPrincipal, { id: memoryId, version: 1 }).record?.version).toBe(2)

    expect(memoryManager.revokeShareFor(memoryManager.principal(A), { shareId: share.share!.id }).ok).toBe(true)
    expect(memoryManager.readFor(bPrincipal, { id: memoryId }).ok).toBe(false)
    expect(memoryManager.searchFor(bPrincipal, '先看结论', { topK: 10 }).some((r) => r.id === memoryId)).toBe(false)

    // 重新共享后删除记忆，链接也立即失效。
    const again = memoryManager.shareFor(memoryManager.principal(A), {
      memoryId,
      granteeAgentId: B
    })
    expect(again.ok).toBe(true)
    expect(memoryManager.delete(memoryId)).toBe(true)
    expect(memoryManager.readFor(bPrincipal, { id: memoryId }).ok).toBe(false)
    expect(memoryManager.listShares({ includeRevoked: true }).every((s) => s.memoryId !== memoryId)).toBe(true)
  })

  it('stages subagent writes as candidates until accepted', () => {
    const subagent = memoryManager.principal(B, {
      stagedWrites: true,
      taskId: 'task_child',
      parentTaskId: 'task_parent'
    })
    const staged = memoryManager.writeFor(subagent, {
      kind: 'episodic',
      content: '子智能体发现：这个项目使用 pnpm',
      source: 'agent',
      sourceTaskId: 'task_child'
    })
    expect(staged.ok).toBe(true)
    expect(staged.candidate?.status).toBe('pending')
    expect(memoryManager.searchFor(memoryManager.principal(B), 'pnpm', { topK: 10 })).toHaveLength(0)

    const pending = memoryManager.listCandidates({ agentId: B, status: 'pending' })
    expect(pending).toHaveLength(1)
    const accepted = memoryManager.acceptCandidate(pending[0].id, 'user')
    expect(accepted.ok).toBe(true)
    expect(memoryManager.searchFor(memoryManager.principal(B), 'pnpm', { topK: 10 })[0]?.content).toContain('pnpm')
    expect(memoryManager.listCandidates({ agentId: B, status: 'pending' })).toHaveLength(0)
    expect(memoryManager.listCandidates({ agentId: B, status: 'accepted' })[0].status).toBe('accepted')

    // dismiss 不会写入长期记忆
    const dismissed = memoryManager.writeFor(subagent, {
      kind: 'profile',
      content: '子智能体的临时推测',
      source: 'agent',
      sourceTaskId: 'task_child_2'
    })
    expect(dismissed.candidate?.id).toBeTruthy()
    expect(memoryManager.dismissCandidate(dismissed.candidate!.id, 'user').ok).toBe(true)
    expect(memoryManager.searchFor(memoryManager.principal(B), '临时推测', { topK: 10 })).toHaveLength(0)
  })

  it('versions old content and restores it as a new current version', () => {
    const created = write(B, '版本一的内容')
    const id = created.record!.id
    expect(memoryManager.update(id, { content: '版本二的内容' })).not.toBeNull()
    const principal = memoryManager.principal(B)
    const versions = memoryManager.listVersions(principal, id)
    expect(versions.ok).toBe(true)
    expect(versions.versions?.map((v) => v.version)).toEqual([2, 1])
    expect(versions.versions?.find((v) => v.version === 1)?.content).toBe('版本一的内容')

    expect(memoryManager.readFor(principal, { id, version: 1 }).record?.content).toBe('版本一的内容')
    const restored = memoryManager.restoreVersion(principal, id, 1)
    expect(restored.ok).toBe(true)
    expect(restored.record?.content).toBe('版本一的内容')
    expect(restored.record?.version).toBe(3)
    expect(memoryManager.get(id)?.content).toBe('版本一的内容')
    // 限制：共享方只能读当前版本，不能借 version 参数读旧内容。
    const other = memoryManager.principal(C)
    expect(memoryManager.readFor(other, { id }).ok).toBe(false)
  })

  it('proposes consolidation candidates without mutating until accepted', () => {
    const expired = write(B, '已经过期的旧偏好', { expiresAt: Date.now() - 1000 })
    const first = write(B, 'alpha beta gamma delta epsilon')
    const second = write(B, 'alpha beta gamma delta epsilon zeta')
    expect(expired.ok && first.ok && second.ok).toBe(true)
    const before = memoryManager.listFor(memoryManager.principal(B)).length

    const proposal = memoryManager.proposeConsolidation(B)
    expect(proposal.ok).toBe(true)
    expect(proposal.created).toBeGreaterThanOrEqual(2)
    // 只生成候选，不改动长期记忆。
    expect(memoryManager.get(expired.record!.id)).not.toBeNull()
    expect(memoryManager.listFor(memoryManager.principal(B))).toHaveLength(before)
    const pending = memoryManager.listCandidates({ agentId: B, status: 'pending' })
    expect(pending.some((c) => c.action === 'forget' && c.targetMemoryId === expired.record!.id)).toBe(true)
    const merge = pending.find((c) => c.action === 'merge')
    expect(merge?.targetMemoryId).toBeTruthy()
    expect(merge?.content).toContain('zeta')

    // 采纳失效候选 → 目标记忆被删除
    expect(memoryManager.acceptCandidate(pending.find((c) => c.action === 'forget')!.id, 'user').ok).toBe(true)
    expect(memoryManager.get(expired.record!.id)).toBeNull()
    // 采纳合并候选 → 目标记忆内容被更新
    expect(memoryManager.acceptCandidate(merge!.id, 'user').ok).toBe(true)
    expect(memoryManager.get(merge!.targetMemoryId!)?.content).toContain('zeta')
  })

  it('stores sessions in sqlite, isolated by agent, and enforces the per-agent cap', () => {
    clearSessions(B)
    clearSessions(C)
    saveSession(session('s_b', B, 'B 的会话'), B)
    saveSession(session('s_a', A, '主身份会话'), A)
    expect(getSession('s_b', B)?.title).toBe('会话 s_b')
    expect(getSession('s_b', A)).toBeNull()
    expect(listSessions(B).map((s) => s.id)).toEqual(['s_b'])
    expect(getSession('s_a', A)?.turns[0].text).toBe('主身份会话')

    for (let i = 0; i < 55; i++) saveSession(session(`s_c_${i}`, C), C)
    expect(listSessions(C)).toHaveLength(50)
    expect(deleteSessionsByAgent(C)).toBe(50)
    expect(listSessions(C)).toHaveLength(0)
  })

  it('merges independent writers and keeps late answers paired with their questions', () => {
    const id = 'shared'
    const first = session(id, B)
    saveSession(first, B)
    const question = { id: 'q2', role: 'user' as const, text: '第二问' }
    const answer = { id: 'a1', role: 'assistant' as const, text: '第一答' }
    commitSession({ id, changes: [{ after: question }] }, B)
    const reply = { after: answer, replyTo: first.turns[0].id }
    commitSession({ id, changes: [reply] }, B)
    commitSession({ id, changes: [reply] }, B)
    expect(getSession(id, B)?.turns).toEqual([first.turns[0], answer, question])
    expect(getSession(id, B)?.summary).toContain('第一答')
    expect(commitSession({ id, changes: [reply] }, C)).toBeNull()
  })

  it('does not roll a finished task back to waiting or recreate a deleted session', () => {
    const id = 'stale'
    const original = session(id, B)
    const pending = { id: 'task', role: 'assistant' as const, text: '等待中' }
    saveSession({ ...original, turns: [...original.turns, pending] }, B)
    const answer = { ...pending, text: '已完成', taskStatus: 'done' }
    finishSessionTurn(B, id, original.turns[0].id, answer)
    const stale = { before: pending, after: { ...pending, text: '仍在等待' } }
    expect(commitSession({ id, changes: [stale] }, B)?.turns.at(-1)).toEqual(answer)
    deleteSession(id, B)
    expect(commitSession({ id, changes: [{ after: answer }] }, B)).toBeNull()
    expect(finishSessionTurn(B, id, original.turns[0].id, answer)).toBeNull()
    expect(getSession(id, B)).toBeNull()
  })

  it('migrates legacy jsonl memory and session files once and keeps backups', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-state-migrate-'))
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'memory', 'semantic.jsonl'),
      [
        JSON.stringify({ id: 'm_legacy_1', agentId: '', kind: 'profile', content: '旧偏好一', tags: ['偏好'], source: 'user', createdAt: 1, updatedAt: 2 }),
        JSON.stringify({ id: 'm_legacy_2', agentId: C, kind: 'profile', content: '旧偏好二', tags: [], source: 'agent', createdAt: 1, updatedAt: 3, pinned: true })
      ].join('\n') + '\n'
    )
    fs.writeFileSync(
      path.join(dir, 'memory', 'episodes.jsonl'),
      JSON.stringify({ id: 'm_legacy_ep', kind: 'episodic', content: '旧经历', createdAt: 5, updatedAt: 6 }) + '\n'
    )
    fs.writeFileSync(
      path.join(dir, 'sessions.json'),
      JSON.stringify([{ id: 's_legacy_main', title: '旧会话', createdAt: 1, updatedAt: 2, turns: [] }])
    )
    fs.writeFileSync(
      path.join(dir, 'sessions.test_memory_c.json'),
      JSON.stringify([{ id: 's_legacy_c', title: 'C 的旧会话', createdAt: 1, updatedAt: 3, turns: [] }])
    )
    const db = new DatabaseSync(':memory:')
    try {
      ensureStateSchema(db)
      migrateLegacyMemory(db, dir)
      migrateLegacySessions(db, dir)

      const memories = db.prepare('SELECT id, agent_id, kind, content, pinned FROM memories ORDER BY id').all() as Array<{
        id: string
        agent_id: string
        kind: string
        content: string
        pinned: number
      }>
      expect(memories).toEqual([
        { id: 'm_legacy_1', agent_id: 'zhiliao', kind: 'profile', content: '旧偏好一', pinned: 0 },
        { id: 'm_legacy_2', agent_id: C, kind: 'profile', content: '旧偏好二', pinned: 1 },
        { id: 'm_legacy_ep', agent_id: 'zhiliao', kind: 'episodic', content: '旧经历', pinned: 0 }
      ])
      const ftsCount = db.prepare('SELECT count(*) AS n FROM memory_fts').get() as { n: number }
      expect(ftsCount.n).toBe(3)
      const sessions = db.prepare('SELECT agent_id, id FROM sessions ORDER BY id').all() as Array<{ agent_id: string; id: string }>
      expect(sessions).toEqual([
        { agent_id: C, id: 's_legacy_c' },
        { agent_id: 'zhiliao', id: 's_legacy_main' }
      ])
      expect(fs.existsSync(path.join(dir, 'memory', 'legacy', 'semantic.jsonl'))).toBe(true)
      expect(fs.existsSync(path.join(dir, 'legacy', 'sessions', 'sessions.json'))).toBe(true)
      expect(fs.existsSync(path.join(dir, 'sessions.json'))).toBe(false)

      // 第二次调用不重复导入
      migrateLegacyMemory(db, dir)
      migrateLegacySessions(db, dir)
      expect((db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n).toBe(3)
      expect((db.prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n).toBe(2)
    } finally {
      db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the real state database searchable after writes and deletes', () => {
    const created = write(B, '状态库中文检索 关键字：云吞')
    expect(created.ok).toBe(true)
    expect(memoryManager.searchFor(memoryManager.principal(B), '云吞', { topK: 5 })[0]?.id).toBe(created.record!.id)
    const deleted = memoryManager.delete(created.record!.id)
    expect(deleted).toBe(true)
    expect(memoryManager.searchFor(memoryManager.principal(B), '云吞', { topK: 5 })).toHaveLength(0)
    expect((stateDb().prepare('SELECT count(*) AS n FROM memory_fts WHERE memory_id = ?').get(created.record!.id) as { n: number }).n).toBe(0)
  })

  it('exports and imports memories', () => {
    write(B, '可导出的记忆')
    const exported = memoryManager.exportData(B)
    expect(exported.memories).toHaveLength(1)
    expect(exported.events.some((event) => event.action === 'memory.write')).toBe(true)
    memoryManager.clear()
    const imported = memoryManager.importData({ memories: exported.memories }, C)
    expect(imported.ok).toBe(true)
    expect(imported.imported).toBe(1)
    expect(memoryManager.searchFor(memoryManager.principal(C), '可导出的记忆', { topK: 5 })[0]?.content).toBe('可导出的记忆')
    expect(memoryManager.searchFor(memoryManager.principal(B), '可导出的记忆', { topK: 5 })).toHaveLength(0)
  })
})
