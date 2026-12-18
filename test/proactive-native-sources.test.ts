import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/proactive/sources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/proactive/sources')>()
  return {
    ...actual,
    fetchCalendarEvents: vi.fn(),
    fetchMailMessages: vi.fn()
  }
})

import { fetchCalendarEvents, fetchMailMessages } from '../src/main/proactive/sources'
import { WatchManager } from '../src/main/proactive/watches'
import { agentRuntime } from '../src/main/agent/runtime'
import { dataPath } from '../src/main/store'

const files = [
  'proactive.json',
  'proactive-goals.json',
  'proactive-watch-state.json',
  'proactive-state.json',
  'proactive-commitments.json',
  'proactive-policy.json',
  'notifications.jsonl'
]

function reset(): void {
  for (const name of files) fs.rmSync(dataPath(name), { force: true })
}

describe.skipIf(process.platform !== 'darwin')('native calendar / mail sources', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('baselines calendar once and later triggers on an event version change', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 10, 0))
    const event = {
      id: 'e1',
      calendar: '工作',
      title: '周会',
      startAt: Date.now() + 3600_000,
      endAt: Date.now() + 5000_000,
      modifiedAt: Date.now(),
      location: '会议室'
    }
    const fetchCalendar = vi.mocked(fetchCalendarEvents)
    fetchCalendar.mockResolvedValueOnce([event])
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '日历任务',
      goal: '看日程',
      trigger: { type: 'calendar', calendar: '工作' }
    }).watch!
    const poll = (): Promise<void> =>
      (wm as unknown as { pollCalendar: (w: typeof watch) => Promise<void> }).pollCalendar(watch)
    const start = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    await poll()
    expect(start).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    fetchCalendar.mockResolvedValueOnce([{ ...event, title: '周会改期', endAt: event.endAt + 60_000 }])
    await poll()
    expect(start).toHaveBeenCalledTimes(1)
    expect(String(start.mock.calls[0]?.[1]?.contextNote ?? '')).toContain('日历发生变化')
  })

  it('baselines mail once and later triggers only for new messages', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 10, 0))
    const fetchMail = vi.mocked(fetchMailMessages)
    fetchMail.mockResolvedValueOnce([])
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '邮件任务',
      goal: '看邮件',
      trigger: { type: 'mail', mailbox: 'INBOX' }
    }).watch!
    const poll = (): Promise<void> =>
      (wm as unknown as { pollMail: (w: typeof watch) => Promise<void> }).pollMail(watch)
    const start = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })
    await poll()
    expect(start).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    fetchMail.mockResolvedValueOnce([
      {
        id: 'm1',
        mailbox: 'INBOX',
        subject: '季度报告',
        sender: 'boss@example.com',
        receivedAt: Date.now() - 1000,
        snippet: '请查收'
      }
    ])
    await poll()
    expect(start).toHaveBeenCalledTimes(1)
    expect(String(start.mock.calls[0]?.[1]?.contextNote ?? '')).toContain('收到新邮件')
  })
})
