import fs from 'node:fs'
import { clipboard } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotification, Watch } from '../src/shared/agent'
import { NotificationManager, inNotifyWindow, notificationManager } from '../src/main/proactive/notify'
import { WatchManager, deriveLearned, effectiveNotifyWindow } from '../src/main/proactive/watches'
import { buildDailyBriefing, goalManager } from '../src/main/proactive/goals'
import { policyManager } from '../src/main/proactive/policy'
import { commitmentManager } from '../src/main/proactive/commitments'
import { computeProactiveMetrics } from '../src/main/proactive/metrics'
import { remoteTakeover } from '../src/main/proactive/remote'
import { buildNotificationTaskPrompt, startNotificationTask } from '../src/main/proactive/notification-task'
import { changedCalendarEvents, normalizeMailItems } from '../src/main/proactive/sources'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { agentRuntime } from '../src/main/agent/runtime'
import { dataPath, getSettings, readDataJson, setSettings } from '../src/main/store'

const QUIET_OFF = { from: '00:00', to: '00:00' }
const FILES = [
  'proactive.json',
  'proactive-goals.json',
  'proactive-watch-state.json',
  'proactive-state.json',
  'proactive-commitments.json',
  'proactive-policy.json',
  'proactive-remote-lease.json',
  'notifications.jsonl'
]

function reset(): void {
  for (const name of FILES) fs.rmSync(dataPath(name), { force: true })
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

const ctx = {
  taskId: 't1',
  goal: 'g',
  signal: new AbortController().signal,
  source: 'chat',
  hooks: {}
}

describe('proactive roadmap completion', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('adds a 让他去做 action and ignores queued / ask items in the daily budget', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 12, 0))
    const manager = new NotificationManager()
    const base = { watchId: 'w1', maxPerDay: 1, quietHours: QUIET_OFF }
    const ask = manager.notify({
      ...base,
      title: '确认',
      kind: 'ask',
      askType: 'confirm',
      dedupeKey: 'ask'
    })
    expect(ask.queued).toBeUndefined()
    const queued = manager.notify({
      ...base,
      title: '摘要里的一条',
      digestOnly: true,
      dedupeKey: 'q1'
    })
    expect(queued.queued).toBe(true)
    const real = manager.notify({ ...base, title: '真正提醒', dedupeKey: 'r1' })
    expect(real.queued).toBeUndefined()
    expect(real.notification?.actions?.[0]).toMatchObject({ kind: 'act', label: '让他去做' })
    expect(real.notification?.actions?.some((a) => a.kind === 'act')).toBe(true)
  })

  it('uses window and confidence thresholds and keeps global immediate budget honest', () => {
    const previous = getSettings().proactive
    setSettings({ proactive: { ...previous, dailyLimit: 1 } })
    try {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 0, 5, 12, 0))
      const manager = new NotificationManager()
      const queued = manager.notify({
        title: '安静项',
        source: 'watch',
        quietHours: QUIET_OFF,
        digestOnly: true,
        dedupeKey: 'quiet-only'
      })
      expect(queued.queued).toBe(true)
      const real = manager.notify({
        title: '立即提醒',
        source: 'watch',
        quietHours: QUIET_OFF,
        dedupeKey: 'real'
      })
      expect(real.queued).toBeUndefined()
      setSettings({ proactive: { ...previous, dailyLimit: 100 } })
      const outside = manager.notify({
        title: '窗外',
        quietHours: QUIET_OFF,
        notifyWindow: { from: '09:00', to: '10:00' },
        dedupeKey: 'window'
      })
      expect(outside.queued).toBe(true)
      expect(outside.reason).toBe('window')
      const low = manager.notify({
        title: '低把握',
        quietHours: QUIET_OFF,
        confidence: 0.2,
        minConfidence: 0.7,
        dedupeKey: 'threshold'
      })
      expect(low.queued).toBe(true)
      expect(low.reason).toBe('threshold')
      expect(inNotifyWindow(new Date(2026, 0, 5, 9, 30), { from: '09:00', to: '10:00' })).toBe(true)
      expect(inNotifyWindow(new Date(2026, 0, 5, 12, 0), { from: '09:00', to: '10:00' })).toBe(false)
    } finally {
      setSettings({ proactive: previous })
    }
  })

  it('injects the raise-threshold note after an auto-paused watch is re-enabled', async () => {
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '吵人任务',
      goal: '检查',
      trigger: { type: 'interval', everyMs: 600_000 }
    }).watch!
    wm.recordFeedback(watch.id, 'not-useful')
    wm.recordFeedback(watch.id, 'not-useful')
    expect(wm.recordFeedback(watch.id, 'not-useful').autoPaused).toBe(true)
    wm.setEnabled(watch.id, true)
    const pending = readDataJson<{ watches: Record<string, { raiseThresholdPending?: string }> }>(
      'proactive-watch-state.json',
      { watches: {} }
    ).watches[watch.id]
    expect(pending.raiseThresholdPending).toBeTruthy()
    const spy = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    await wm.runNow(watch.id, { force: true })
    expect(String(spy.mock.calls[0]?.[1]?.contextNote ?? '')).toContain('提高提醒门槛')
  })

  it('applies policy allowTrigger, autoAccept and effective runtime options', async () => {
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '规则任务',
      goal: '检查',
      trigger: { type: 'interval', everyMs: 600_000 }
    }).watch!
    const blocked = policyManager.upsert({
      name: '禁止触发',
      match: { watchId: watch.id },
      action: { allowTrigger: false }
    })
    expect(blocked.ok).toBe(true)
    expect(blocked.affected?.length).toBe(1)
    expect(notificationManager.list().some((n) => n.title.includes('主动规则已更新'))).toBe(true)
    const spy = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    const r = await wm.runNow(watch.id, { force: true })
    expect(r.ok).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    policyManager.delete(blocked.rule!.id)

    const effective = policyManager.upsert({
      name: '工作时段',
      match: { watchId: watch.id },
      action: {
        autonomy: 'notify',
        notify: 'digest',
        maxPerDay: 2,
        disturbHours: { from: '09:00', to: '10:00', days: [1, 2, 3, 4, 5] },
        requireApproval: true
      }
    })
    expect(effective.ok).toBe(true)
    const capture = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    await wm.runNow(watch.id, { force: true })
    const opts = capture.mock.calls[0]?.[1]
    expect(opts?.digestOnly).toBe(true)
    expect(opts?.notifyBudget).toBe(2)
    expect(opts?.requireConfirm).toBe(true)
    expect(opts?.notifyWindow).toMatchObject({ from: '09:00', to: '10:00' })
    expect(String(opts?.contextNote ?? '')).toContain('工作时段')

    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    expect(registry.has('manage_policy')).toBe(true)
    expect(registry.has('manage_commitment')).toBe(true)
    const auto = policyManager.upsert({
      name: '自动接受',
      priority: 100,
      match: { source: 'chat' },
      action: { autoAccept: true, autonomy: 'notify' }
    })
    expect(auto.ok).toBe(true)
    const due = Date.now() + 3 * 3600_000
    const recorded = await registry.execute(
      'record_commitment',
      { what: '回头回复李四', dueAt: new Date(due).toISOString() },
      ctx,
      'c1'
    )
    expect(recorded.ok).toBe(true)
    const autoWatch = wm.list().find((w) => w.kind === 'commitment' && w.name.includes('回复李四'))
    expect(autoWatch).toBeTruthy()
    expect(autoWatch?.autonomy).toBe('notify')
    const inferred = await registry.execute(
      'manage_watch',
      {
        action: 'create',
        name: '自动接受的任务',
        goal: '检查变化',
        trigger: { type: 'manual' }
      },
      ctx,
      'c2'
    )
    expect(inferred.ok).toBe(true)
    expect(wm.list().find((w) => w.name === '自动接受的任务')?.autonomy).toBe('notify')
  })

  it('derives learned time windows / thresholds and intersects them with policy windows', () => {
    const monday = new Date(2026, 0, 5, 10, 0).getTime()
    const saturday = new Date(2026, 0, 10, 10, 0).getTime()
    const notices = [
      { ts: monday, feedback: 'useful' as const },
      { ts: monday + 1000, feedback: 'useful' as const },
      { ts: saturday, feedback: 'not-useful' as const },
      { ts: saturday + 1000, feedback: 'not-useful' as const }
    ]
    const watch = { ...makeWatch({ type: 'interval', everyMs: 600_000 }), maxPerDay: 5 }
    const learned = deriveLearned({
      watch,
      stats: { useful: 2, notUseful: 2, consecutiveNotUseful: 2, notifications: 4 },
      notices
    })
    expect(learned?.allowedDays).toEqual([1, 2, 3, 4, 5])
    expect(learned?.minConfidence).toBe(0.5)
    expect(learned?.maxPerDay).toBe(2)
    const merged = effectiveNotifyWindow(
      { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] },
      learned
    )
    expect(merged).toMatchObject({ from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] })
  })

  it('supports richer goal states, reviews, progress writeback and briefing modes', () => {
    const goal = goalManager.upsert({ name: '发布', progress: 10 }).goal!
    expect(goal.progress).toBe(10)
    expect(goalManager.addReview(goal.id, '完成一半', 50).goal?.progress).toBe(50)
    expect(goalManager.setStatus(goal.id, 'waiting').ok).toBe(true)
    expect(goalManager.setStatus(goal.id, 'abandoned').ok).toBe(true)
    expect(goalManager.get(goal.id)?.reviews?.length).toBeGreaterThan(0)
    expect(goalManager.setStatus(goal.id, 'active').ok).toBe(true)
    expect(goalManager.recordCommitmentDone(goal.id, '承诺：回复', 1).goal?.progress).toBeGreaterThanOrEqual(50)
    expect(goalManager.setStatus(goal.id, 'done').ok).toBe(true)
    expect(goalManager.get(goal.id)?.progress).toBe(100)

    const now = 1_900_000_000_000
    const watch = { ...makeWatch({ type: 'manual' }), id: 'w1', name: '定时任务', goalId: goal.id }
    const rows: AppNotification[] = [{ id: 'n1', ts: now, title: '新岗位', watchId: 'w1' }]
    const byWatch = buildDailyBriefing({
      rows,
      watches: [watch],
      goals: [goalManager.get(goal.id)!],
      now,
      groupBy: 'watch',
      windowLabel: '晨报'
    })
    expect(byWatch?.title).toContain('晨报')
    expect(byWatch?.summary).toContain('【任务：定时任务】')
    const flat = buildDailyBriefing({ rows, watches: [watch], goals: [], now, groupBy: 'flat' })
    expect(flat?.summary).toContain('【事项】')
    const quiet = buildDailyBriefing({
      rows: [],
      watches: [],
      goals: [],
      now,
      windowLabel: '晚报',
      quietWhenEmpty: true
    })
    expect(quiet?.quiet).toBe(true)
    expect(quiet?.title).toContain('无新事项')
  })

  it('starts a notification work task with evidence, source ids and marks the notice done', async () => {
    const n = notificationManager.notify({
      title: '合同到期',
      summary: '合同周五到期',
      evidence: '附件第 3 页',
      reason: '需要你决定续约',
      source: 'watch',
      taskId: 'old-task',
      watchId: 'w1',
      agentId: 'agent-1',
      quietHours: QUIET_OFF
    }).notification!
    const prompt = buildNotificationTaskPrompt(n)
    expect(prompt.goal).toContain('附件第 3 页')
    expect(prompt.goal).toContain('old-task')
    expect(prompt.goal).toContain('w1')
    expect(prompt.contextNote).toContain(n.id)
    const runner = { startTask: vi.fn().mockResolvedValue({ taskId: 'new-task' }) }
    const r = await startNotificationTask(n, runner, 'desktop-1')
    expect(r).toMatchObject({ ok: true, taskId: 'new-task' })
    expect(runner.startTask.mock.calls[0]?.[1]).toMatchObject({
      source: 'notification',
      agentId: 'agent-1',
      background: true,
      taskLabel: '合同到期'
    })
    expect(notificationManager.get(n.id)).toMatchObject({
      status: 'done',
      startedTaskId: 'new-task'
    })
    expect((await startNotificationTask({ ...n, kind: 'ask' }, runner)).ok).toBe(false)
  })

  it('sends configurable digest windows once per day and supports quiet empty summaries', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 8, 0))
    const previous = getSettings().proactive
    setSettings({
      proactive: {
        ...previous,
        quietHours: QUIET_OFF,
        digestWindows: [
          { at: '08:00', label: '晨报', groupBy: 'watch' },
          { at: '18:00', label: '晚报', groupBy: 'flat' }
        ],
        digestWhenEmpty: 'quiet'
      }
    })
    try {
      const wm = new WatchManager()
      const watch = wm.upsert({ name: '晨间任务', goal: '检查', trigger: { type: 'manual' } }).watch!
      notificationManager.notify({
        title: '新消息',
        watchId: watch.id,
        quietHours: QUIET_OFF,
        dedupeKey: 'digest-row'
      })
      const check = (): void => {
        ;(wm as unknown as { checkDigest: () => void }).checkDigest()
      }
      check()
      const afterMorning = notificationManager.list().filter((n) => n.source === 'digest')
      expect(afterMorning).toHaveLength(1)
      expect(afterMorning[0].title).toContain('晨报')
      expect(afterMorning[0].summary).toContain('任务：晨间任务')
      check()
      expect(notificationManager.list().filter((n) => n.source === 'digest')).toHaveLength(1)
      vi.setSystemTime(new Date(2026, 0, 5, 18, 0))
      notificationManager.setStatus(
        notificationManager.list().find((n) => n.title === '新消息')!.id,
        'done'
      )
      check()
      const afterEvening = notificationManager.list().filter((n) => n.source === 'digest')
      expect(afterEvening).toHaveLength(2)
      const evening = afterEvening.find((n) => n.title.includes('晚报'))!
      expect(evening.title).toContain('无新事项')
      expect(evening.kind).toBe('system')
      expect(evening.silent).toBe(true)
    } finally {
      setSettings({ proactive: previous })
    }
  })

  it('aggregates metrics and adopts remote takeover results', async () => {
    const wm = new WatchManager()
    const watch = wm.upsert({ name: '指标任务', goal: '检查', trigger: { type: 'manual' } }).watch!
    const one = notificationManager.notify({
      title: '一',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      dedupeKey: 'm1'
    })
    const two = notificationManager.notify({
      title: '二',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      dedupeKey: 'm2'
    })
    const three = notificationManager.notify({
      title: '三',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      dedupeKey: 'm3'
    })
    notificationManager.feedback(one.notification!.id, 'useful')
    notificationManager.setStatus(two.notification!.id, 'done')
    notificationManager.setStatus(three.notification!.id, 'dismissed')
    notificationManager.notify({
      title: '四',
      watchId: watch.id,
      quietHours: QUIET_OFF,
      digestOnly: true,
      dedupeKey: 'm4'
    })
    const metrics = computeProactiveMetrics(Date.now(), 7)
    expect(metrics.notifications).toBe(4)
    expect(metrics.immediate).toBe(3)
    expect(metrics.queued).toBe(1)
    expect(metrics.usefulRate).toBe(1)
    expect(metrics.ignoreRate).toBe(0.5)
    expect(metrics.perWatch.find((m) => m.watchId === watch.id)?.immediatePerDay).toBeGreaterThan(0)

    const previous = getSettings().proactive
    setSettings({
      proactive: {
        ...previous,
        remote: {
          enabled: true,
          endpoint: 'https://executor.example/proactive',
          token: 'secret',
          notifyViaIm: false,
          leaseMs: 60_000
        }
      }
    })
    const fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? '{}') as { type?: string }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            body.type === 'takeover'
              ? { leaseId: 'lease-1' }
              : {
                  results: [
                    {
                      watchId: watch.id,
                      status: 'done',
                      summary: '远端完成',
                      at: Date.now()
                    }
                  ]
                }
          )
      }
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const handoff = await remoteTakeover.handoff('测试休眠')
      expect(handoff.ok).toBe(true)
      const takeoverCall = fetchMock.mock.calls[0]
      expect(JSON.parse(String(takeoverCall?.[1]?.body ?? '{}'))).toMatchObject({
        type: 'takeover',
        localAuthority: true
      })
      const reclaim = await remoteTakeover.reclaim('测试唤醒')
      expect(reclaim).toMatchObject({ ok: true, adopted: 1 })
      expect(wm.list().find((w) => w.id === watch.id)?.runs?.some((r) => r.trigger === '跨设备接管')).toBe(true)
    } finally {
      setSettings({ proactive: previous })
    }
  })

  it('polls clipboard changes and starts the watch only after the baseline', async () => {
    const read = vi.spyOn(clipboard, 'readText').mockResolvedValue('first')
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '剪贴板',
      goal: '看剪贴板',
      trigger: { type: 'clipboard', contains: '合同' }
    }).watch!
    const poll = (): Promise<void> =>
      (wm as unknown as { pollClipboard: (w: Watch) => Promise<void> }).pollClipboard(watch)
    await poll()
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValue('合同第二版')
    const start = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    await poll()
    expect(start).toHaveBeenCalled()
    expect(String(start.mock.calls[0]?.[0] ?? '')).toBe('看剪贴板')
    expect(String(start.mock.calls[0]?.[1]?.contextNote ?? '')).toContain('剪贴板内容发生变化')
  })

  it('normalizes calendar / mail / clipboard / window triggers and detects source changes', () => {
    const wm = new WatchManager()
    const calendar = wm.upsert({
      name: '日历',
      goal: '看日程',
      trigger: { type: 'calendar', calendar: '工作' }
    }).watch
    if (process.platform === 'darwin') {
      expect(calendar?.trigger).toMatchObject({ type: 'calendar', calendar: '工作' })
      expect(calendar?.trigger.type === 'calendar' && calendar.trigger.everyMs).toBeGreaterThanOrEqual(300_000)
    } else {
      expect(calendar).toBeUndefined()
    }
    const mail = wm.upsert({
      name: '邮件',
      goal: '看邮件',
      trigger: { type: 'mail', mailbox: 'INBOX', fromContains: 'boss' }
    }).watch
    if (process.platform === 'darwin') {
      expect(mail?.trigger).toMatchObject({ type: 'mail', mailbox: 'INBOX', fromContains: 'boss' })
    } else {
      expect(mail).toBeUndefined()
    }
    const clip = wm.upsert({
      name: '剪贴板',
      goal: '看剪贴板',
      trigger: { type: 'clipboard', contains: '合同' }
    }).watch
    expect(clip?.trigger).toMatchObject({ type: 'clipboard', contains: '合同' })
    const window = wm.upsert({
      name: '窗口',
      goal: '看窗口',
      trigger: { type: 'window', app: 'Safari' }
    }).watch
    expect(window?.trigger).toMatchObject({ type: 'window', app: 'Safari' })

    const first = changedCalendarEvents({}, [
      { id: 'e1', calendar: '工作', title: '周会', startAt: 100, endAt: 200, modifiedAt: 50 }
    ])
    expect(first.changed).toHaveLength(1)
    expect(
      changedCalendarEvents(first.versions, [
        { id: 'e1', calendar: '工作', title: '周会', startAt: 100, endAt: 200, modifiedAt: 50 }
      ]).changed
    ).toHaveLength(0)
    expect(
      changedCalendarEvents(first.versions, [
        { id: 'e1', calendar: '工作', title: '周会改时间', startAt: 100, endAt: 300, modifiedAt: 60 }
      ]).changed
    ).toHaveLength(1)

    const mails = normalizeMailItems(
      [
        { id: 'm1', mailbox: 'INBOX', subject: '季度报告', sender: 'Boss <boss@example.com>', receivedAt: 100 },
        { id: 'm2', mailbox: 'INBOX', subject: '广告', sender: 'spam@example.com', receivedAt: 101 }
      ],
      { type: 'mail', fromContains: 'boss', subjectContains: '报告' }
    )
    expect(mails).toHaveLength(1)
    expect(mails[0].id).toBe('m1')
  })
})
