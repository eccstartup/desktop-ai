import type { ChatSession, SessionMeta } from '../../shared/types'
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
  const turns = session.turns.slice(-200)
  const owner = ownerOf(agentId ?? session.agentId)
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
  withStateTransaction(() => {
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
           SELECT id FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC LIMIT ?
         )`
      )
      .run(owner, owner, MAX_SESSIONS)
  })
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
