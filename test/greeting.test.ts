import { describe, expect, it } from 'vitest'
import { CAPABILITY_SUGGESTIONS } from '../src/shared/capabilities'
import {
  buildGreetingContent,
  isNewContentNotification,
  timeGreeting
} from '../src/main/proactive/greeting'
import { getSettings } from '../src/main/store'

const suggestion = CAPABILITY_SUGGESTIONS[1]

describe('desktop greeting card', () => {
  it('keeps automatic greeting cards off by default', () => {
    expect(getSettings().greeting.enabled).toBe(false)
  })

  it('greets by local time of day', () => {
    expect(timeGreeting(new Date(2026, 0, 1, 7, 0))).toBe('早上好')
    expect(timeGreeting(new Date(2026, 0, 1, 13, 0))).toBe('中午好')
    expect(timeGreeting(new Date(2026, 0, 1, 15, 0))).toBe('下午好')
    expect(timeGreeting(new Date(2026, 0, 1, 20, 0))).toBe('晚上好')
    expect(timeGreeting(new Date(2026, 0, 1, 2, 0))).toBe('夜深了')
  })

  it('offers actionable suggestions when there is nothing new', () => {
    const content = buildGreetingContent({
      reason: 'new-info',
      now: new Date(2026, 11, 21, 15, 0),
      snapshot: {
        unreadNotifications: 0,
        unreadBriefings: 0,
        runningScripts: 0,
        suggestions: [suggestion]
      }
    })
    expect(content.greeting).toBe('下午好，我是知了')
    expect(content.title).toBe('今天想让我做点什么？')
    expect(content.suggestions).toEqual([suggestion])
    expect(content.actions.map((a) => a.kind)).toEqual(['chat'])
  })

  it('summarises new reminders, briefings and running scripts', () => {
    const content = buildGreetingContent({
      reason: 'new-info',
      now: new Date(2026, 11, 21, 10, 0),
      snapshot: {
        unreadNotifications: 2,
        unreadBriefings: 1,
        briefingId: 'b_1',
        runningScripts: 1,
        suggestions: []
      }
    })
    expect(content.title).toBe('有 2 条新提醒、1 份未读简报、1 个脚本在运行')
    expect(content.counts).toEqual({ inbox: 2, briefings: 1, scripts: 1 })
    expect(content.actions).toEqual([
      { id: 'briefing', label: '看简报', kind: 'briefing', briefingId: 'b_1' },
      { id: 'inbox', label: '看新提醒', kind: 'inbox' },
      { id: 'scripts', label: '看运行脚本', kind: 'scripts' },
      { id: 'chat', label: '问知了', kind: 'chat' }
    ])
  })

  it('does not claim there are new items when only the reason says so', () => {
    const content = buildGreetingContent({
      reason: 'new-info',
      now: new Date(2026, 11, 21, 10, 0),
      snapshot: {
        unreadNotifications: 0,
        unreadBriefings: 0,
        runningScripts: 0,
        suggestions: []
      }
    })
    expect(content.title).toBe('今天想让我做点什么？')
    expect(content.counts).toEqual({ inbox: 0, briefings: 0, scripts: 0 })
  })

  it('only treats incoming content, briefings and watch findings as greeting triggers', () => {
    const base = {
      id: 'n1',
      ts: 1,
      title: '新内容',
      read: false,
      status: 'new' as const
    }
    expect(isNewContentNotification({ ...base, kind: 'feed', source: 'inbox-api' })).toBe(true)
    expect(isNewContentNotification({ ...base, kind: 'watch', source: 'watch' })).toBe(true)
    expect(
      isNewContentNotification({ ...base, kind: 'system', source: 'digest', briefingId: 'b1' })
    ).toBe(true)
    expect(isNewContentNotification({ ...base, kind: 'task', source: 'chat' })).toBe(false)
    expect(isNewContentNotification({ ...base, kind: 'feed', source: 'chat' })).toBe(false)
    expect(isNewContentNotification({ ...base, kind: 'ask', source: 'watch' })).toBe(false)
    expect(isNewContentNotification({ ...base, kind: 'system', source: 'system' })).toBe(false)
  })
})
