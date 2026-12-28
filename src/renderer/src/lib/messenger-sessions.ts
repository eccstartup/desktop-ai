import type { MessengerSessionSummary } from '../../../shared/agents'

export interface SessionGroup {
  label: string
  items: MessengerSessionSummary[]
}

/** 会话的选择器、搜索和分组都用同一套展示名，避免不同入口叫法不一致。 */
export function sessionLabel(session: MessengerSessionSummary): string {
  const title = (session.title ?? '').trim()
  if (title && title !== '新对话') return title
  if (session.kind === 'peer') return `第 ${session.sessionIndex ?? 1} 次会话`
  return session.messageCount > 0 ? '未命名会话' : '新会话'
}

export function sortSessionsByRecent(
  sessions: readonly MessengerSessionSummary[]
): MessengerSessionSummary[] {
  return sessions.slice().sort((a, b) => b.updatedAt - a.updatedAt)
}

export function filterSessions(
  sessions: readonly MessengerSessionSummary[],
  query: string
): MessengerSessionSummary[] {
  const q = query.trim().toLowerCase()
  const sorted = sortSessionsByRecent(sessions)
  if (!q) return sorted
  return sorted.filter((session) =>
    [sessionLabel(session), session.preview, session.title]
      .join(' ')
      .toLowerCase()
      .includes(q)
  )
}

function dayStart(ts: number): number {
  const date = new Date(ts)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** 纵向会话列表按自然日分组；今天 / 昨天 / 更早比一长排横向标签更容易扫读。 */
export function groupSessionsByDay(
  sessions: readonly MessengerSessionSummary[],
  now = Date.now()
): SessionGroup[] {
  const today = dayStart(now)
  const yesterdayDate = new Date(today)
  yesterdayDate.setDate(yesterdayDate.getDate() - 1)
  const yesterday = dayStart(yesterdayDate.getTime())
  const groups: SessionGroup[] = [
    { label: '今天', items: [] },
    { label: '昨天', items: [] },
    { label: '更早', items: [] }
  ]
  for (const session of sortSessionsByRecent(sessions)) {
    const day = dayStart(session.updatedAt)
    const index = day === today ? 0 : day === yesterday ? 1 : 2
    groups[index]?.items.push(session)
  }
  return groups.filter((group) => group.items.length > 0)
}
