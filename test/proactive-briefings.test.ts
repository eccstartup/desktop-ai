import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotification, Watch } from '../src/shared/agent'
import { buildDailyBriefing } from '../src/main/proactive/goals'
import { briefingManager } from '../src/main/proactive/briefings'
import { notificationManager } from '../src/main/proactive/notify'
import { WatchManager } from '../src/main/proactive/watches'
import { dataPath, getSettings, setSettings } from '../src/main/store'

const QUIET_OFF = { from: '00:00', to: '00:00' }
const FILES = [
  'proactive.json',
  'proactive-goals.json',
  'proactive-watch-state.json',
  'proactive-state.json',
  'proactive-commitments.json',
  'proactive-policy.json',
  'notifications.jsonl',
  'briefings.json'
]

function reset(): void {
  for (const name of FILES) fs.rmSync(dataPath(name), { force: true })
}

function makeWatch(overrides: Partial<Watch> = {}): Watch {
  return {
    id: 'w1',
    name: '测试任务',
    enabled: true,
    goal: '检查',
    trigger: { type: 'manual' },
    allowTools: [],
    notify: 'important-only',
    firstRun: 'silent-baseline',
    autonomy: 'notify',
    ...overrides
  }
}

describe('daily briefings', () => {
  let previous: ReturnType<typeof getSettings>['proactive']

  beforeEach(() => {
    reset()
    previous = getSettings().proactive
  })

  afterEach(() => {
    setSettings({ proactive: previous })
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps structured groups and items alongside the text summary', () => {
    const now = new Date(2026, 0, 5, 9, 0).getTime()
    const watch = makeWatch({ id: 'w2', name: '合同到期', kind: 'commitment', dueAt: now + 3600_000 })
    const row: AppNotification = {
      id: 'n1',
      ts: now - 60_000,
      title: '新消息',
      summary: '合同下周一到期',
      watchId: watch.id,
      status: 'new',
      priority: 'high',
      kind: 'watch',
      source: 'watch'
    }
    const built = buildDailyBriefing({
      rows: [row],
      watches: [watch],
      goals: [],
      now,
      groupBy: 'watch',
      windowLabel: '晨报'
    })!
    expect(built.title).toContain('晨报')
    expect(built.groups.map((g) => g.heading)).toEqual(['任务：合同到期', '承诺'])
    expect(built.groups[0].items[0]).toMatchObject({
      kind: 'notification',
      notificationId: 'n1',
      title: '新消息',
      watchId: 'w2',
      watchName: '合同到期'
    })
    expect(built.groups[1].items[0]).toMatchObject({
      kind: 'commitment',
      title: '合同到期',
      overdue: false
    })
  })

  it('stores a structured briefing and links the inbox digest notification', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 9, 30))
    setSettings({
      proactive: {
        ...previous,
        enabled: true,
        digestAt: '09:00',
        digestWindows: [],
        digestWhenEmpty: 'skip',
        quietHours: QUIET_OFF
      }
    })
    const wm = new WatchManager()
    const watch = wm.upsert({ name: '晨间任务', goal: '检查', trigger: { type: 'manual' } }).watch!
    notificationManager.notify({
      title: '新消息',
      summary: '需要看一下',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      dedupeKey: 'briefing-row'
    })
    const check = (): void => {
      ;(wm as unknown as { checkDigest: () => void }).checkDigest()
    }
    check()
    const latest = briefingManager.latest()!
    expect(latest).toBeTruthy()
    expect(latest.windowLabel).toBe('每日简报')
    expect(latest.catchUp).toBe(true)
    expect(latest.read).toBe(false)
    expect(
      latest.groups.flatMap((g) => g.items).some((i) => i.title === '新消息')
    ).toBe(true)
    const digest = notificationManager.list().find((n) => n.source === 'digest')!
    expect(digest.briefingId).toBe(latest.id)
    expect(briefingManager.unreadCount()).toBe(1)

    // 同一窗口同一天不重复生成
    check()
    expect(notificationManager.list().filter((n) => n.source === 'digest')).toHaveLength(1)
    expect(briefingManager.list()).toHaveLength(1)

    const read = briefingManager.markRead(latest.id)!
    expect(read.read).toBe(true)
    expect(briefingManager.unreadCount()).toBe(0)
    expect(briefingManager.latestToday('2026-01-05')?.id).toBe(latest.id)
    // 打开简报后，对应的「简报已生成」提醒也标为已处理，不再在收件箱里催办
    expect(notificationManager.completeBriefingNotice(read.id)).toBe(1)
    expect(notificationManager.get(digest.id)?.status).toBe('done')
  })

  it('catches up only the latest missed window after the host was asleep', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 10, 0))
    setSettings({
      proactive: {
        ...previous,
        enabled: true,
        digestWindows: [
          { at: '08:00', label: '晨报' },
          { at: '09:00', label: '晚报', groupBy: 'flat' }
        ],
        digestWhenEmpty: 'skip',
        quietHours: QUIET_OFF
      }
    })
    const wm = new WatchManager()
    const watch = wm.upsert({ name: '晨间任务', goal: '检查', trigger: { type: 'manual' } }).watch!
    notificationManager.notify({
      title: '新消息',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      dedupeKey: 'missed-window'
    })
    const check = (): void => {
      ;(wm as unknown as { checkDigest: () => void }).checkDigest()
    }
    check()
    const digests = notificationManager.list().filter((n) => n.source === 'digest')
    expect(digests).toHaveLength(1)
    expect(digests[0].title).toContain('晚报')
    const record = briefingManager.latest()!
    expect(record.windowAt).toBe('09:00')
    expect(record.windowLabel).toBe('晚报')
    expect(record.catchUp).toBe(true)
    check()
    expect(notificationManager.list().filter((n) => n.source === 'digest')).toHaveLength(1)
  })

  it('supports a quiet empty briefing when the window has nothing to report', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 9, 0))
    setSettings({
      proactive: {
        ...previous,
        enabled: true,
        digestAt: '09:00',
        digestWindows: [],
        digestWhenEmpty: 'quiet',
        quietHours: QUIET_OFF
      }
    })
    const wm = new WatchManager()
    ;(wm as unknown as { checkDigest: () => void }).checkDigest()
    const record = briefingManager.latest()!
    expect(record.quiet).toBe(true)
    expect(record.groups).toHaveLength(0)
    const note = notificationManager.list().find((n) => n.source === 'digest')!
    expect(note.silent).toBe(true)
    expect(note.kind).toBe('system')
    expect(note.briefingId).toBe(record.id)
    // 安静空摘要不算未读徽标
    expect(briefingManager.unreadCount()).toBe(0)
  })
})
