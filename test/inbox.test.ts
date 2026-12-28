import { describe, expect, it } from 'vitest'
import type { AppNotification, CommitmentCandidate } from '../src/shared/agent'
import {
  askTypeOf,
  inboxBuckets,
  inboxPendingCount,
  inboxSourceName,
  notificationStatus
} from '../src/shared/inbox'

function note(overrides: Partial<AppNotification> = {}): AppNotification {
  return {
    id: 'n1',
    ts: 1000,
    title: '有一件事',
    status: 'new',
    kind: 'watch',
    ...overrides
  }
}

function commitment(overrides: Partial<CommitmentCandidate> = {}): CommitmentCandidate {
  return {
    id: 'cm1',
    what: '下周给张三回电话',
    dueAt: 5000,
    checkAt: 4000,
    autonomy: 'notify',
    status: 'pending',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

describe('inboxBuckets', () => {
  it('splits answers, reminders, snoozed, observed and archived into separate groups', () => {
    const rows: AppNotification[] = [
      note({ id: 'ask', kind: 'ask', askType: 'question', question: '选哪个？', priority: 'high', ts: 5000 }),
      note({ id: 'confirm', kind: 'ask', askType: 'confirm', callId: 'c1', priority: 'high', ts: 4000 }),
      note({ id: 'normal', title: '普通提醒', ts: 3000 }),
      note({ id: 'later', status: 'snoozed', snoozedUntil: 9000, ts: 2500 }),
      note({ id: 'candidate', status: 'candidate', ts: 2000 }),
      note({ id: 'done', status: 'done', ts: 1500 }),
      note({ id: 'dismissed', status: 'dismissed', ts: 1200 })
    ]
    const buckets = inboxBuckets(rows, [])
    expect(buckets.asks.map((n) => n.id)).toEqual(['ask', 'confirm'])
    expect(buckets.reminders.map((n) => n.id)).toEqual(['normal'])
    expect(buckets.snoozed.map((n) => n.id)).toEqual(['later'])
    expect(buckets.observed.map((n) => n.id)).toEqual(['candidate'])
    expect(buckets.archived.map((n) => n.id)).toEqual(['done', 'dismissed'])
    expect(inboxPendingCount(rows, [])).toBe(3)
  })

  it('counts a pending commitment once and hides its duplicate notification', () => {
    const rows = [
      note({ id: 'n-commit', kind: 'commitment', commitmentId: 'cm1', priority: 'low' }),
      note({ id: 'n-other', title: '另一条提醒', ts: 2000 })
    ]
    const commits = [commitment({ id: 'cm1' })]
    const buckets = inboxBuckets(rows, commits)
    expect(buckets.reminders.map((n) => n.id)).toEqual(['n-other'])
    expect(buckets.pendingCommitments.map((c) => c.id)).toEqual(['cm1'])
    // 1 条提醒 + 1 条承诺，不是 3
    expect(inboxPendingCount(rows, commits)).toBe(2)
  })

  it('keeps a commitment notification visible when its candidate is gone', () => {
    const rows = [note({ id: 'n-commit', kind: 'commitment', commitmentId: 'missing' })]
    expect(inboxBuckets(rows, []).reminders.map((n) => n.id)).toEqual(['n-commit'])
  })

  it('leaves messages addressed to an agent out of the shared inbox and count', () => {
    const rows = [
      note({ id: 'shared', ts: 3000 }),
      note({ id: 'agent', ts: 2000, recipient: 'agent:zhiliao' })
    ]
    const buckets = inboxBuckets(rows, [])
    expect(buckets.reminders.map((n) => n.id)).toEqual(['shared'])
    expect(inboxPendingCount(rows, [])).toBe(1)
  })

  it('leaves the daily briefing pointer out of the inbox and its count', () => {
    const rows = [
      note({ id: 'digest', source: 'digest', briefingId: 'b1', status: 'new' }),
      note({ id: 'normal', ts: 2000 })
    ]
    const buckets = inboxBuckets(rows, [])
    expect(buckets.reminders.map((n) => n.id)).toEqual(['normal'])
    expect(buckets.archived).toHaveLength(0)
    expect(inboxPendingCount(rows, [])).toBe(1)
  })

  it('does not count snoozed or observed reminders, but seen / legacy-read ones still need handling', () => {
    const rows = [
      note({ id: 'snoozed', status: 'snoozed' }),
      note({ id: 'candidate', status: 'candidate' }),
      note({ id: 'seen', status: 'seen' }),
      note({ id: 'legacy-read', status: undefined, read: true }),
      note({ id: 'legacy-new', status: undefined, read: false })
    ]
    expect(inboxPendingCount(rows, [])).toBe(3)
  })
})

describe('notification helpers', () => {
  it('normalizes legacy status from read / observed', () => {
    expect(notificationStatus(note({ status: undefined, read: true }))).toBe('seen')
    expect(notificationStatus(note({ status: undefined, read: false }))).toBe('new')
    expect(notificationStatus(note({ status: undefined, observed: true }))).toBe('candidate')
  })

  it('only treats ask notifications as waiting for an answer', () => {
    expect(askTypeOf(note({ kind: 'watch', question: '要不要看看？' }))).toBeUndefined()
    expect(askTypeOf(note({ kind: 'ask', questionId: 'q1' }))).toBe('question')
    expect(askTypeOf(note({ kind: 'ask', callId: 'c1' }))).toBe('confirm')
  })

  it('prefers the human sourceName and maps external feed sources', () => {
    expect(inboxSourceName({ source: 'news', sourceName: 'AI 日报' })).toBe('AI 日报')
    expect(inboxSourceName({ source: 'news' })).toBe('新闻')
    expect(inboxSourceName({ source: 'activity' })).toBe('活动')
    expect(inboxSourceName({ source: 'inbox-api' })).toBe('外部消息')
    expect(inboxSourceName({ source: 'custom' })).toBe('custom')
    expect(inboxSourceName({})).toBeUndefined()
  })
})
