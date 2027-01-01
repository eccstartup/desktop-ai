import fs from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { notificationManager } from '../src/main/proactive/notify'
import { commitmentManager } from '../src/main/proactive/commitments'
import { dataPath, writeDataJson } from '../src/main/store'
import { inboxPendingCount } from '../src/shared/inbox'

const QUIET_OFF = { from: '00:00', to: '00:00' }

function reset(): void {
  for (const name of [
    'notifications.jsonl',
    'proactive-state.json',
    'proactive-commitments.json'
  ]) {
    fs.rmSync(dataPath(name), { force: true })
  }
  writeDataJson('proactive-state.json', {})
}

describe('收件箱一键完成', () => {
  beforeEach(reset)

  it('把待处理的提醒全部标为完成，保留稍后 / 观察候选 / 每日简报指针', () => {
    const a = notificationManager.notify({
      title: '一条新提醒',
      dedupeKey: 'pending-a',
      quietHours: QUIET_OFF
    })
    const b = notificationManager.notify({
      title: '已经看过但还没处理',
      dedupeKey: 'pending-b',
      quietHours: QUIET_OFF
    })
    expect(a.notification).toBeDefined()
    expect(b.notification).toBeDefined()
    notificationManager.markRead(b.notification!.id)
    const snoozed = notificationManager.notify({
      title: '稍后再说',
      dedupeKey: 'snoozed',
      quietHours: QUIET_OFF
    })
    notificationManager.snooze(snoozed.notification!.id, 3600_000)
    notificationManager.notify({
      title: '观察候选',
      dedupeKey: 'observed',
      observe: true,
      quietHours: QUIET_OFF
    })
    notificationManager.notify({
      title: '每日简报指针',
      dedupeKey: 'digest-pointer',
      source: 'digest',
      quietHours: QUIET_OFF
    })

    expect(inboxPendingCount(notificationManager.list(), [])).toBe(2)
    expect(notificationManager.completePending()).toBe(2)
    expect(inboxPendingCount(notificationManager.list(), [])).toBe(0)

    const byId = new Map(notificationManager.list().map((n) => [n.id, n]))
    expect(byId.get(a.notification!.id)?.status).toBe('done')
    expect(byId.get(b.notification!.id)?.status).toBe('done')
    expect(byId.get(snoozed.notification!.id)?.status).toBe('snoozed')
    expect(
      notificationManager.list().find((n) => n.dedupeKey === 'observed')?.status
    ).toBe('candidate')
    expect(
      notificationManager.list().find((n) => n.dedupeKey === 'digest-pointer')?.status
    ).toBe('new')
  })

  it('待确认承诺按忽略收尾，不创建关注任务，也不重复计入完成提醒', () => {
    const now = Date.now()
    const created = commitmentManager.create(
      { what: '周五前给张三回电话', dueAt: now + 86400_000, checkAt: now + 3600_000, autonomy: 'notify' },
      {}
    )
    expect(created.ok).toBe(true)
    const candidateId = created.candidate!.id
    const reminder = notificationManager.notify({
      title: '普通提醒',
      dedupeKey: 'regular',
      quietHours: QUIET_OFF
    })

    const completed = notificationManager.completePending(new Set([candidateId]))
    expect(completed).toBe(1)
    expect(commitmentManager.rejectAllPending()).toBe(1)

    expect(commitmentManager.get(candidateId)?.status).toBe('rejected')
    expect(notificationManager.get(reminder.notification!.id)?.status).toBe('done')
    expect(
      notificationManager
        .list()
        .find((n) => n.commitmentId === candidateId)?.status
    ).toBe('dismissed')
    expect(commitmentManager.list('pending')).toHaveLength(0)
    expect(inboxPendingCount(notificationManager.list(), commitmentManager.list())).toBe(0)
  })
})

describe('聊天里看过的任务结果', () => {
  beforeEach(reset)

  it('只结清同一次对话任务完成时写入的提醒，不碰额外消息和别的任务', () => {
    const completion = notificationManager.notify({
      title: '任务完成：整理资料',
      source: 'chat',
      taskId: 'task-one',
      dedupeKey: 'task-completion-shared:task-one',
      quietHours: QUIET_OFF
    })
    const extra = notificationManager.notify({
      title: '任务外的补充消息',
      source: 'chat',
      taskId: 'task-one',
      dedupeKey: 'inbox-extra:task-one',
      quietHours: QUIET_OFF
    })
    const other = notificationManager.notify({
      title: '任务完成：另一个任务',
      source: 'chat',
      taskId: 'task-two',
      dedupeKey: 'task-completion-shared:task-two',
      quietHours: QUIET_OFF
    })

    expect(notificationManager.completeTasks(['task-one'])).toBe(1)
    expect(notificationManager.get(completion.notification!.id)?.status).toBe('done')
    expect(notificationManager.get(extra.notification!.id)?.status).toBe('new')
    expect(notificationManager.get(other.notification!.id)?.status).toBe('new')
    expect(notificationManager.completeTasks(['task-one'])).toBe(0)
    expect(notificationManager.completeTasks([])).toBe(0)
  })
})
