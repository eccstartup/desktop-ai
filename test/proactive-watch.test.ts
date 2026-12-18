import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Watch } from '../src/shared/agent'
import {
  WatchManager,
  failureBackoff,
  nextRunAfter
} from '../src/main/proactive/watches'
import { notificationManager } from '../src/main/proactive/notify'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { dataPath, readDataJson, writeDataJson } from '../src/main/store'

function reset(): void {
  for (const name of [
    'proactive.json',
    'proactive-goals.json',
    'proactive-watch-state.json',
    'proactive-state.json',
    'notifications.jsonl'
  ]) {
    fs.rmSync(dataPath(name), { force: true })
  }
}

function makeWatch(trigger: Watch['trigger']): Watch {
  return {
    id: 'w1',
    name: '测试',
    enabled: true,
    goal: '检查一下',
    trigger,
    allowTools: [],
    notify: 'important-only',
    firstRun: 'silent-baseline',
    autonomy: 'notify'
  }
}

describe('watch scheduling helpers', () => {
  it('schedules interval runs after now and never in the past', () => {
    const now = 1_000_000
    expect(nextRunAfter(makeWatch({ type: 'interval', everyMs: 600_000 }), now)).toBe(1_600_000)
  })

  it('computes the next cron time after now', () => {
    const now = new Date(2026, 0, 5, 10, 30, 20).getTime()
    const next = nextRunAfter(makeWatch({ type: 'schedule', cron: '0 9 * * *' }), now)
    expect(next).not.toBeNull()
    expect(new Date(next!).getDate()).toBe(6)
    expect(new Date(next!).getHours()).toBe(9)
    expect(new Date(next!).getMinutes()).toBe(0)
  })

  it('has no schedule for event-driven watches', () => {
    expect(nextRunAfter(makeWatch({ type: 'app', app: 'Mail' }), Date.now())).toBeNull()
    expect(nextRunAfter(makeWatch({ type: 'file', path: '/tmp/a' }), Date.now())).toBeNull()
    expect(nextRunAfter(makeWatch({ type: 'manual' }), Date.now())).toBeNull()
  })

  it('backs off failures exponentially and caps at one hour', () => {
    expect(failureBackoff(1)).toBe(5 * 60_000)
    expect(failureBackoff(2)).toBe(10 * 60_000)
    expect(failureBackoff(3)).toBe(20 * 60_000)
    expect(failureBackoff(50)).toBe(60 * 60_000)
  })
})

describe('watch manager', () => {
  beforeEach(reset)

  it('creates a watch with defaults, a next run, and observe autonomy', () => {
    const wm = new WatchManager()
    const before = Date.now()
    const r = wm.upsert({
      name: '早报',
      goal: '看未读邮件',
      trigger: { type: 'interval', everyMs: 600_000 },
      autonomy: 'observe'
    })
    expect(r.ok).toBe(true)
    expect(r.watch?.autonomy).toBe('observe')
    expect(r.watch?.nextRunAt).toBeGreaterThanOrEqual(before + 600_000)
    expect(wm.list()[0].autonomy).toBe('observe')
    expect(wm.list()[0].nextRunAt).toBe(r.watch?.nextRunAt)
  })

  it('keeps legacy watches on notify autonomy', () => {
    const wm = new WatchManager()
    const r = wm.upsert({ name: '旧任务', goal: '检查', trigger: { type: 'manual' } })
    expect(r.watch?.autonomy).toBe('notify')
  })

  it('validates triggers and normalizes app and file sources', () => {
    const wm = new WatchManager()
    expect(wm.upsert({ name: 'x', goal: 'g', trigger: { type: 'schedule', cron: 'bad' } }).ok).toBe(false)
    expect(wm.upsert({ name: 'x', goal: 'g', trigger: { type: 'interval', everyMs: 1000 } }).ok).toBe(false)
    expect(wm.upsert({ name: 'x', goal: 'g', trigger: { type: 'app', app: '' } }).ok).toBe(false)
    expect(wm.upsert({ name: 'x', goal: 'g', trigger: { type: 'file', path: '' } }).ok).toBe(false)
    const app = wm.upsert({ name: 'a', goal: 'g', trigger: { type: 'app', app: 'Mail' } }).watch
    expect(app?.trigger).toEqual({ type: 'app', app: 'Mail', event: 'activate' })
    const fileInput = path.join(os.tmpdir(), 'zhiliao-watch-x')
    const file = wm.upsert({ name: 'b', goal: 'g', trigger: { type: 'file', path: fileInput } }).watch
    expect(file?.trigger).toEqual({ type: 'file', path: path.resolve(fileInput) })
  })

  it('merges scheduler state into the list for the UI', () => {
    writeDataJson('proactive.json', {
      watches: [{ ...makeWatch({ type: 'manual' }), autonomy: undefined }]
    })
    writeDataJson('proactive-watch-state.json', {
      watches: {
        w1: {
          nextRunAt: 123,
          stats: { useful: 2, notUseful: 1, consecutiveNotUseful: 0, notifications: 3 },
          runs: [{ ts: 1, status: 'done', outcome: 'notified' }]
        }
      }
    })
    const wm = new WatchManager()
    const [w] = wm.list()
    expect(w.autonomy).toBe('notify')
    expect(w.nextRunAt).toBe(123)
    expect(w.stats?.useful).toBe(2)
    expect(w.runs?.length).toBe(1)
  })

  it('migrates legacy scheduler state out of the shared notification file', () => {
    writeDataJson('proactive-state.json', {
      watches: { w1: { baseline: 'old', baselineTs: 1 } },
      pausedAll: true,
      lastDigest: '2026-01-01 09:00'
    })
    const wm = new WatchManager()
    expect(wm.pausedAll()).toBe(true)
    expect(fs.existsSync(dataPath('proactive-watch-state.json'))).toBe(true)
  })

  it('runs one catch-up pass for missed schedules without replaying every missed slot', () => {
    const wm = new WatchManager()
    const r = wm.upsert({
      name: '补跑',
      goal: '检查',
      trigger: { type: 'interval', everyMs: 600_000 }
    })
    const id = r.watch!.id
    const state = readDataJson<{ watches: Record<string, { nextRunAt?: number }> }>(
      'proactive-watch-state.json',
      { watches: {} }
    )
    state.watches[id].nextRunAt = Date.now() - 120_000
    writeDataJson('proactive-watch-state.json', state)
    const spy = vi.spyOn(wm, 'runNow').mockResolvedValue({ ok: true })
    wm.start()
    try {
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy.mock.calls[0][0]).toBe(id)
      expect(spy.mock.calls[0][1]).toMatchObject({ scheduled: true })
      const after = readDataJson<{ watches: Record<string, { missed?: number }> }>(
        'proactive-watch-state.json',
        { watches: {} }
      )
      expect(after.watches[id].missed).toBe(1)
    } finally {
      wm.stop()
    }
  })

  it('auto-pauses a watch after three consecutive not-useful marks and clears it on re-enable', () => {
    const wm = new WatchManager()
    const r = wm.upsert({
      name: '吵人的任务',
      goal: '检查',
      trigger: { type: 'interval', everyMs: 600_000 }
    })
    const id = r.watch!.id
    expect(wm.recordFeedback(id, 'not-useful').autoPaused).toBeUndefined()
    expect(wm.recordFeedback(id, 'not-useful').autoPaused).toBeUndefined()
    expect(wm.recordFeedback(id, 'not-useful').autoPaused).toBe(true)
    const paused = wm.list().find((w) => w.id === id)!
    expect(paused.enabled).toBe(false)
    expect(paused.health?.autoPausedAt).toBeDefined()
    expect(notificationManager.list().some((n) => n.title.includes('已自动暂停'))).toBe(true)

    wm.setEnabled(id, true)
    const resumed = wm.list().find((w) => w.id === id)!
    expect(resumed.enabled).toBe(true)
    expect(resumed.health?.autoPausedAt).toBeUndefined()
  })

  it('lets the chat agent create an observe watch through manage_watch', async () => {
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    expect(registry.has('manage_watch')).toBe(true)
    const r = await registry.execute(
      'manage_watch',
      {
        action: 'create',
        name: '跟进 PR',
        goal: '检查 PR 是否合并，有变化再提醒',
        trigger: { type: 'interval', everyMs: 3_600_000 }
      },
      {
        taskId: 't1',
        goal: 'g',
        signal: new AbortController().signal,
        source: 'chat',
        hooks: {}
      },
      'c1'
    )
    expect(r.ok).toBe(true)
    const created = new WatchManager().list().find((w) => w.name === '跟进 PR')
    expect(created).toBeTruthy()
    // 推断出来的关注默认只观察，不直接打扰用户
    expect(created?.autonomy).toBe('observe')
  })

  it('does not expose manage_watch to background watch runs', () => {
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'watch')
    expect(registry.has('manage_watch')).toBe(false)
  })

  it('resets the not-useful streak after a useful mark', () => {
    const wm = new WatchManager()
    const r = wm.upsert({
      name: '反馈',
      goal: '检查',
      trigger: { type: 'manual' }
    })
    const id = r.watch!.id
    wm.recordFeedback(id, 'not-useful')
    wm.recordFeedback(id, 'not-useful')
    wm.recordFeedback(id, 'useful')
    expect(wm.recordFeedback(id, 'not-useful').autoPaused).toBeUndefined()
    const w = wm.list().find((x) => x.id === id)!
    expect(w.stats?.consecutiveNotUseful).toBe(1)
    expect(w.stats?.useful).toBe(1)
  })
})
