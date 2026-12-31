import { isDeepStrictEqual } from 'node:util'
import type { ChatSession, SessionMeta, SessionPatch, StoredTurn } from '../../shared/types'
import type { AgentStartOptions, AgentTask } from '../../shared/agent'
import { MAIN_AGENT_ID } from '../../shared/agents'
import { stateDb, withStateTransaction } from './db'

const MAX_SESSIONS = 50

function ownerOf(agentId?: string): string {
  return (agentId ?? MAIN_AGENT_ID).trim() || MAIN_AGENT_ID
}

function parseSession(data: string): ChatSession | null {
  try {
    const value = JSON.parse(data) as ChatSession
    return value && typeof value.id === 'string' ? value : null
  } catch {
    return null
  }
}

function recordsFor(agentId?: string): ChatSession[] {
  const rows = stateDb()
    .prepare('SELECT data FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC')
    .all(ownerOf(agentId)) as unknown as Array<{ data: string }>
  return rows.map((row) => parseSession(row.data)).filter((s): s is ChatSession => Boolean(s))
}

export function listSessions(agentId?: string): SessionMeta[] {
  return recordsFor(agentId).map((s) => ({
    id: s.id,
    title: s.title,
    updatedAt: s.updatedAt,
    count: s.turns.length,
    ...(s.agentId ? { agentId: s.agentId } : {})
  }))
}

/** 消息中心需要预览与最后发送者，直接拿完整 session；调用方不要修改返回值。 */
export function listSessionRecords(agentId?: string): ChatSession[] {
  return recordsFor(agentId)
}

export function getSession(id: string, agentId?: string): ChatSession | null {
  const row = stateDb()
    .prepare('SELECT data FROM sessions WHERE agent_id = ? AND id = ?')
    .get(ownerOf(agentId), id) as unknown as { data?: string } | undefined
  return row?.data ? parseSession(row.data) : null
}

export function saveSession(session: ChatSession, agentId?: string): void {
  if (!session?.id) return
  withStateTransaction(() => writeSession(session, ownerOf(agentId ?? session.agentId)))
}

function writeSession(session: ChatSession, owner: string): ChatSession {
  const turns = session.turns.slice(-200)
  const derivedSummary =
    session.summary ||
    turns
      .slice(-6)
      .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.text.slice(0, 120)}`)
      .join('\n')
      .slice(0, 1200)
  const topics =
    session.topics ??
    [...new Set(turns.filter((t) => t.role === 'user').flatMap((t) => t.text.split(/[\s，。,.!?]+/)).filter((w) => w.length >= 2 && w.length <= 12))].slice(0, 8)
  const saved: ChatSession = {
    ...session,
    agentId: owner,
    title: (session.title || '新对话').slice(0, 60),
    updatedAt: Date.now(),
    turns,
    summary: derivedSummary,
    topics
  }
  stateDb()
    .prepare(
      `INSERT INTO sessions(agent_id, id, data, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id, id) DO UPDATE SET
         data = excluded.data, title = excluded.title,
         created_at = excluded.created_at, updated_at = excluded.updated_at`
    )
    .run(
      owner,
      saved.id,
      JSON.stringify(saved),
      saved.title,
      saved.createdAt,
      saved.updatedAt
    )
  stateDb()
    .prepare(
      `DELETE FROM sessions
       WHERE agent_id = ? AND id NOT IN (
         SELECT id FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?
       )`
    )
    .run(owner, owner, MAX_SESSIONS)
  return saved
}

/** 在同一写事务内读、合并、裁剪。迟到的回复只能落在仍存在的原问题下。 */
export function commitSession(patch: SessionPatch, agentId: string): ChatSession | null {
  return applySessionPatch(patch, agentId, false)
}

function applySessionPatch(patch: SessionPatch, agentId: string, finishingTask: boolean): ChatSession | null {
  const owner = ownerOf(agentId)
  return withStateTransaction(() => {
    const current = getSession(patch.id, owner)
    const metadata = current ?? patch.create
    if (!metadata) return null
    const turns = current?.turns.slice() ?? []
    let changed = false
    for (const { before, after, replyTo } of patch.changes) {
      const id = before?.id ?? after?.id
      if (!id) continue
      if (finishingTask && !turns.some((turn) => turn.role === 'user' && turn.id === replyTo)) {
        return null
      }
      const index = turns.findIndex((turn) => turn.id === id)
      if (before) {
        // 另一个窗口已修改或删除同一回合时，旧窗口不能回滚新版本。
        if (index < 0 || !isDeepStrictEqual(turns[index], JSON.parse(JSON.stringify(before)))) continue
        if (after) turns[index] = after
        else turns.splice(index, 1)
      } else if (finishingTask && after && index >= 0 && turns[index].role === 'assistant') {
        turns[index] = after
      } else if (after && index < 0) {
        const parent = replyTo
          ? turns.findIndex((turn) => turn.role === 'user' && turn.id === replyTo)
          : turns.length - 1
        if (replyTo && parent < 0) continue
        turns.splice(parent + 1, 0, after)
      } else {
        continue
      }
      changed = true
    }
    if (!changed) return current
    const title = metadata.title || '新对话'
    return writeSession({
      ...current,
      id: patch.id,
      title: title === '新对话' ? turns.find((turn) => turn.role === 'user')?.text.slice(0, 40) || title : title,
      createdAt: metadata.createdAt,
      updatedAt: Date.now(),
      turns,
      summary: undefined,
      topics: undefined
    }, owner)
  })
}

export function beginSessionTask(task: AgentTask, opts: AgentStartOptions): string | null {
  const { createdAt, userTurnId } = opts.chatSession ?? {}
  if (userTurnId) {
    const session = getSession(task.sessionId, task.agentId)
    return session?.turns.some((turn) => turn.id === userTurnId && turn.role === 'user')
      ? userTurnId
      : null
  }
  const question: StoredTurn = {
    id: `${task.id}-q`,
    role: 'user',
    text: opts.displayText ?? task.goal,
    ts: task.createdAt,
    references: opts.references,
    fromVoice: opts.fromVoice,
    hasImage: Boolean(opts.imageDataUrl)
  }
  const session = commitSession({
    id: task.sessionId,
    ...(createdAt !== undefined ? { create: { createdAt, title: question.text.slice(0, 40) } } : {}),
    changes: [{ after: question }]
  }, task.agentId)
  return session ? question.id : null
}

/** 最终结果可以替换同一任务先前的等待卡片。 */
export function finishSessionTurn(
  agentId: string,
  sessionId: string,
  userTurnId: string,
  answer: StoredTurn
): ChatSession | null {
  return applySessionPatch({
    id: sessionId,
    changes: [{ after: answer, replyTo: userTurnId }]
  }, agentId, true)
}

export function deleteSession(id: string, agentId?: string): void {
  stateDb().prepare('DELETE FROM sessions WHERE agent_id = ? AND id = ?').run(ownerOf(agentId), id)
}

export function clearSessions(agentId?: string): void {
  stateDb().prepare('DELETE FROM sessions WHERE agent_id = ?').run(ownerOf(agentId))
}

/** 删除某个身份的全部会话；删除身份时调用，主身份的会话不会被误删。 */
export function deleteSessionsByAgent(agentId: string): number {
  const owner = ownerOf(agentId)
  if (owner === MAIN_AGENT_ID) return 0
  const result = stateDb().prepare('DELETE FROM sessions WHERE agent_id = ?').run(owner)
  return Number(result.changes)
}
