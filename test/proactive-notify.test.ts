import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NotificationManager,
  inQuietHours,
  startOfDay
} from '../src/main/proactive/notify'
import { dataPath, getSettings, setSettings, writeDataJson } from '../src/main/store'

const QUIET_OFF = { from: '00:00', to: '00:00' }

function reset(): void {
  for (const name of ['notifications.jsonl', 'proactive-state.json']) {
    fs.rmSync(dataPath(name), { force: true })
  }
  writeDataJson('proactive-state.json', {})
}

describe('proactive notification inbox', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records an observed candidate without notifying the user', () => {
    const manager = new NotificationManager()
    const r = manager.notify({
      title: '新邮件',
      observe: true,
      watchId: 'w1',
      quietHours: QUIET_OFF
    })
    expect(r.ok).toBe(true)
    expect(r.observed).toBe(true)
    expect(r.queued).toBeUndefined()
    const [n] = manager.list()
    expect(n.status).toBe('candidate')
    expect(n.observed).toBe(true)
    expect(n.watchId).toBe('w1')
  })

  it('promotes a candidate to a real notification when the user asks', () => {
    const manager = new NotificationManager()
    manager.notify({ title: '值得看', observe: true, quietHours: QUIET_OFF })
    const [candidate] = manager.list()
    expect(manager.setStatus(candidate.id, 'new').ok).toBe(true)
    const [after] = manager.list()
    expect(after.status).toBe('new')
    expect(after.observed).toBe(false)
  })

  it('moves notifications over the daily budget into the digest queue', () => {
    const manager = new NotificationManager()
    const base = { watchId: 'w1', maxPerDay: 2, quietHours: QUIET_OFF }
    expect(manager.notify({ ...base, title: '一', dedupeKey: 'a' }).queued).toBeUndefined()
    expect(manager.notify({ ...base, title: '二', dedupeKey: 'b' }).queued).toBeUndefined()
    const third = manager.notify({ ...base, title: '三', dedupeKey: 'c' })
    expect(third.queued).toBe(true)
    expect(third.reason).toBe('budget')
    expect(third.notification?.queuedReason).toBe('budget')
    expect(manager.drainDigest()).toHaveLength(1)
  })

  it('does not count observed candidates against the daily budget', () => {
    const manager = new NotificationManager()
    const base = { watchId: 'w1', maxPerDay: 1, quietHours: QUIET_OFF }
    manager.notify({ ...base, title: '候选', dedupeKey: 'o1', observe: true })
    const real = manager.notify({ ...base, title: '真提醒', dedupeKey: 'r1' })
    expect(real.queued).toBeUndefined()
  })

  it('deduplicates the same key across observe and notify', () => {
    const manager = new NotificationManager()
    manager.notify({ title: '同一件事', dedupeKey: 'same', observe: true, quietHours: QUIET_OFF })
    const second = manager.notify({
      title: '同一件事',
      dedupeKey: 'same',
      quietHours: QUIET_OFF
    })
    expect(second.duplicate).toBe(true)
    expect(manager.list()).toHaveLength(1)
  })

  it('keeps only safe structured actions', () => {
    const manager = new NotificationManager()
    const r = manager.notify({
      title: '看看',
      quietHours: QUIET_OFF,
      actions: [
        { label: '打开', kind: 'open', url: 'https://example.com/a' },
        { label: '不安全', kind: 'open', url: 'javascript:alert(1)' },
        { label: '完成', kind: 'complete' },
        { label: '未知', kind: 'run' }
      ]
    })
    expect(r.notification?.actions?.map((a) => a.label)).toEqual(['让他去做', '打开', '完成'])
  })

  it('stores feedback and exposes it on the item', () => {
    const manager = new NotificationManager()
    const r = manager.notify({ title: '提醒', quietHours: QUIET_OFF })
    expect(manager.feedback(r.notification!.id, 'not-useful').ok).toBe(true)
    expect(manager.list()[0].feedback).toBe('not-useful')
  })

  it('reopens a snoozed notification once the snooze expires', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-05T10:00:00'))
    const manager = new NotificationManager()
    const r = manager.notify({ title: '下午再看', quietHours: QUIET_OFF })
    expect(manager.snooze(r.notification!.id, 60_001).ok).toBe(true)
    expect(manager.list()[0].status).toBe('snoozed')
    manager.start()
    vi.advanceTimersByTime(121_000)
    expect(manager.list()[0].status).toBe('new')
    manager.stop()
  })

  it('handles quiet hours across midnight', () => {
    expect(inQuietHours(new Date(2026, 0, 1, 23, 0), { from: '22:00', to: '08:00' })).toBe(true)
    expect(inQuietHours(new Date(2026, 0, 1, 7, 59), { from: '22:00', to: '08:00' })).toBe(true)
    expect(inQuietHours(new Date(2026, 0, 1, 12, 0), { from: '22:00', to: '08:00' })).toBe(false)
    expect(inQuietHours(new Date(2026, 0, 1, 12, 0), { from: '12:00', to: '12:00' })).toBe(false)
  })

  it('starts the daily window at local midnight', () => {
    const midnight = startOfDay(new Date(2026, 0, 5, 10, 30).getTime())
    expect(new Date(midnight).getHours()).toBe(0)
    expect(new Date(midnight).getMinutes()).toBe(0)
    expect(midnight).toBeLessThan(new Date(2026, 0, 5, 10, 30).getTime())
  })

  it('caps all immediate signals per day but lets asks and digests through', () => {
    const previous = getSettings().proactive
    setSettings({ proactive: { ...previous, dailyLimit: 2 } })
    try {
      const manager = new NotificationManager()
      const base = { quietHours: QUIET_OFF, source: 'watch' }
      expect(manager.notify({ ...base, title: '一', dedupeKey: 'g1' }).queued).toBeUndefined()
      expect(manager.notify({ ...base, title: '二', dedupeKey: 'g2' }).queued).toBeUndefined()
      const third = manager.notify({ ...base, title: '三', dedupeKey: 'g3' })
      expect(third.queued).toBe(true)
      expect(third.reason).toBe('budget')
      const ask = manager.notify({
        ...base,
        title: '需要你确认',
        kind: 'ask',
        askType: 'confirm',
        dedupeKey: 'g4'
      })
      expect(ask.queued).toBeUndefined()
      const digest = manager.notify({ ...base, title: '每日简报', source: 'digest', dedupeKey: 'g5' })
      expect(digest.queued).toBeUndefined()
      // 活动完成 / 抓到新闻这类收件箱投递不占每日提醒额度
      const feed = manager.notify({
        ...base,
        title: '活动完成',
        kind: 'feed',
        dedupeKey: 'g6'
      })
      expect(feed.queued).toBeUndefined()
    } finally {
      setSettings({ proactive: previous })
    }
  })
})
