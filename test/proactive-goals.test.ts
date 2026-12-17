import fs from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AppNotification, Watch } from '../src/shared/agent'
import { buildDailyBriefing, goalManager } from '../src/main/proactive/goals'
import { WatchManager } from '../src/main/proactive/watches'
import { commitmentManager } from '../src/main/proactive/commitments'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { dataPath } from '../src/main/store'

function reset(): void {
  for (const name of [
    'proactive.json',
    'proactive-goals.json',
    'proactive-watch-state.json',
    'proactive-state.json',
    'proactive-commitments.json',
    'proactive-policy.json',
    'proactive-remote-lease.json',
    'notifications.jsonl'
  ]) {
    fs.rmSync(dataPath(name), { force: true })
  }
}

const ctx = {
  taskId: 't1',
  goal: 'g',
  signal: new AbortController().signal,
  source: 'chat',
  hooks: {}
}

describe('proactive goals', () => {
  beforeEach(reset)

  it('creates, updates, completes and deletes a goal', () => {
    const created = goalManager.upsert({ name: '准备发布', description: '周五上线', deadline: 1_900_000_000_000 })
    expect(created.ok).toBe(true)
    expect(created.goal?.status).toBe('active')
    expect(goalManager.list()).toHaveLength(1)
    expect(goalManager.contextFor(created.goal!.id)).toContain('准备发布')
    expect(goalManager.setStatus(created.goal!.id, 'done').ok).toBe(true)
    expect(goalManager.get(created.goal!.id)?.status).toBe('done')
    expect(goalManager.upsert({ name: '' }).ok).toBe(false)
    expect(goalManager.delete(created.goal!.id).ok).toBe(true)
    expect(goalManager.list()).toHaveLength(0)
  })

  it('groups the daily briefing by goal and includes commitments', () => {
    const now = 1_900_000_000_000
    const goals = [
      {
        id: 'g1',
        name: '找工作',
        status: 'active' as const,
        createdAt: now,
        updatedAt: now,
        deadline: now + 2 * 24 * 3600_000
      }
    ]
    const watches: Watch[] = [
      {
        id: 'w1',
        name: '盯招聘',
        enabled: true,
        goal: 'g',
        goalId: 'g1',
        trigger: { type: 'interval', everyMs: 3600_000 },
        allowTools: [],
        notify: 'important-only',
        firstRun: 'silent-baseline',
        autonomy: 'notify'
      },
      {
        id: 'w2',
        name: '承诺：回复张三',
        enabled: true,
        goal: 'g',
        kind: 'commitment',
        dueAt: now + 2 * 3600_000,
        trigger: { type: 'once', at: now + 3600_000 },
        allowTools: [],
        notify: 'important-only',
        firstRun: 'notify',
        autonomy: 'observe'
      }
    ]
    const rows: AppNotification[] = [
      {
        id: 'n1',
        ts: now,
        title: '新岗位',
        summary: '有一家公司在招人',
        watchId: 'w1',
        kind: 'watch'
      }
    ]
    const briefing = buildDailyBriefing({ rows, watches, goals, now })
    expect(briefing).toBeTruthy()
    expect(briefing?.summary).toContain('【目标：找工作】')
    expect(briefing?.summary).toContain('新岗位')
    expect(briefing?.summary).toContain('【承诺】')
    expect(briefing?.summary).toContain('回复张三')
    expect(briefing?.summary).toContain('【目标截止】')
    expect(buildDailyBriefing({ rows: [], watches: [], goals: [], now })).toBeNull()
  })

  it('completing a goal pauses its watches; deleting it only unlinks them', async () => {
    const goal = goalManager.upsert({ name: '搬家' }).goal!
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '看房',
      goal: '每周看新房源',
      trigger: { type: 'interval', everyMs: 3600_000 },
      goalId: goal.id
    }).watch!
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')

    const done = await registry.execute('manage_goal', { action: 'complete', id: goal.id }, ctx, 'c1')
    expect(done.ok).toBe(true)
    expect(wm.list().find((w) => w.id === watch.id)?.enabled).toBe(false)

    const secondGoal = goalManager.upsert({ name: '学英语' }).goal!
    const secondWatch = wm.upsert({
      name: '背单词',
      goal: '每天看单词进度',
      trigger: { type: 'manual' },
      goalId: secondGoal.id
    }).watch!
    await registry.execute('manage_goal', { action: 'delete', id: secondGoal.id }, ctx, 'c2')
    expect(wm.list().find((w) => w.id === secondWatch.id)?.goalId).toBeUndefined()
    expect(wm.list().find((w) => w.id === secondWatch.id)?.enabled).toBe(true)
  })

  it('records a commitment candidate and only creates a watch after confirmation', async () => {
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    const due = Date.now() + 3 * 3600_000
    const r = await registry.execute(
      'record_commitment',
      {
        what: '下周回复张三的报价',
        dueAt: new Date(due).toISOString(),
        checkBeforeMin: 30
      },
      ctx,
      'c1'
    )
    expect(r.ok).toBe(true)
    const candidate = commitmentManager.list('pending').find((c) => c.what.includes('回复张三'))
    expect(candidate).toBeTruthy()
    expect(new WatchManager().list().some((w) => w.kind === 'commitment')).toBe(false)
    const confirm = commitmentManager.confirm(candidate!.id)
    expect(confirm.ok).toBe(true)
    const watch = new WatchManager().list().find((w) => w.kind === 'commitment')
    expect(watch).toBeTruthy()
    expect(watch?.autonomy).toBe('observe')
    expect(watch?.firstRun).toBe('notify')
    expect(watch?.dueAt).toBe(due)
    expect(watch?.trigger.type).toBe('once')
    if (watch?.trigger.type === 'once') {
      expect(Math.abs(watch.trigger.at - (due - 30 * 60_000))).toBeLessThan(2_000)
    }
  })

  it('lets manage_watch attach a watch to a goal', async () => {
    const goal = goalManager.upsert({ name: '项目交付' }).goal!
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    const r = await registry.execute(
      'manage_watch',
      {
        action: 'create',
        name: '检查构建',
        goal: '每天检查构建是否通过',
        trigger: { type: 'interval', everyMs: 3_600_000 },
        goalId: goal.id
      },
      ctx,
      'c1'
    )
    expect(r.ok).toBe(true)
    expect(new WatchManager().list()[0].goalId).toBe(goal.id)
  })
})
