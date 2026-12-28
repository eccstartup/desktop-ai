import { describe, expect, it } from 'vitest'
import type { MessengerSessionSummary } from '../src/shared/agents'
import {
  filterSessions,
  groupSessionsByDay,
  sessionLabel,
  sortSessionsByRecent
} from '../src/renderer/src/lib/messenger-sessions'

function session(
  key: string,
  updatedAt: number,
  patch: Partial<MessengerSessionSummary> = {}
): MessengerSessionSummary {
  return {
    key,
    id: `id-${key}`,
    kind: 'chat',
    agentId: 'agent',
    title: '',
    preview: '',
    updatedAt,
    unread: 0,
    active: false,
    messageCount: 1,
    ...patch
  }
}

describe('消息中心的会话组织', () => {
  const now = new Date(2026, 11, 27, 12, 0, 0).getTime()
  const today = new Date(2026, 11, 27, 9, 0, 0).getTime()
  const yesterday = new Date(2026, 11, 26, 23, 30, 0).getTime()
  const older = new Date(2026, 11, 20, 8, 0, 0).getTime()

  it('按最近活动倒序，并把未命名会话显示成可读名称', () => {
    const sessions = [
      session('old', older, { title: '旧会话' }),
      session('new', today, { title: '新对话', messageCount: 0 }),
      session('peer', yesterday, { kind: 'peer', title: '新对话', sessionIndex: 3 })
    ]
    expect(sortSessionsByRecent(sessions).map((item) => item.key)).toEqual([
      'new',
      'peer',
      'old'
    ])
    expect(sessionLabel(sessions[1] as MessengerSessionSummary)).toBe('新会话')
    expect(sessionLabel(sessions[2] as MessengerSessionSummary)).toBe('第 3 次会话')
    expect(sessionLabel(session('untitled', today, { messageCount: 2 }))).toBe('未命名会话')
    expect(sessionLabel(session('named', today, { title: '项目复盘' }))).toBe('项目复盘')
  })

  it('搜索覆盖标题、预览，并且仍然按最近活动排序', () => {
    const sessions = [
      session('a', older, { title: '报价调研', preview: '已找到三家供应商' }),
      session('b', today, { title: '周报', preview: '本周没有新增风险' }),
      session('c', yesterday, { title: '发布计划', preview: '需要补一份报价单' })
    ]
    expect(filterSessions(sessions, '报价').map((item) => item.key)).toEqual(['c', 'a'])
    expect(filterSessions(sessions, '风险').map((item) => item.key)).toEqual(['b'])
    expect(filterSessions(sessions, '  ').map((item) => item.key)).toEqual(['b', 'c', 'a'])
    expect(filterSessions(sessions, '不存在')).toEqual([])
  })

  it('纵向选择器按今天 / 昨天 / 更早分组', () => {
    const groups = groupSessionsByDay(
      [
        session('a', today),
        session('b', yesterday),
        session('c', older),
        session('d', today - 60 * 60 * 1000, { title: '稍早' })
      ],
      now
    )
    expect(groups.map((group) => group.label)).toEqual(['今天', '昨天', '更早'])
    expect(groups[0]?.items.map((item) => item.key)).toEqual(['a', 'd'])
    expect(groups[1]?.items.map((item) => item.key)).toEqual(['b'])
    expect(groups[2]?.items.map((item) => item.key)).toEqual(['c'])
  })
})
