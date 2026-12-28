import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { dataPath } from '../src/main/store'
import { inboxFeedServer } from '../src/main/proactive/inbox-feed'
import { inboxPluginEnv } from '../src/main/proactive/inbox-access'
import { notificationManager } from '../src/main/proactive/notify'
import { inboxPendingCount } from '../src/shared/inbox'

const FILES = ['inbox-feed.json', 'notifications.jsonl', 'proactive-state.json']

function reset(): void {
  for (const name of FILES) fs.rmSync(dataPath(name), { force: true })
}

describe('inbox feed api', () => {
  let base = ''
  let token = ''

  beforeAll(async () => {
    reset()
    await inboxFeedServer.start()
    const info = inboxFeedServer.info()
    expect(info.running).toBe(true)
    expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(info.token.length).toBeGreaterThanOrEqual(24)
    base = info.url
    token = info.token
  })

  afterAll(async () => {
    await inboxFeedServer.stop()
  })

  beforeEach(() => {
    notificationManager.clear()
  })

  const post = (body: unknown, auth = true): Promise<Response> =>
    fetch(`${base}/v1/inbox`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(auth ? { authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    })

  it('requires the local token', async () => {
    const res = await post({ title: '没有令牌' }, false)
    expect(res.status).toBe(401)
    expect(notificationManager.list()).toHaveLength(0)
  })

  it('turns an activity / news item into a normal inbox reminder', async () => {
    const res = await post({
      title: '晨跑完成',
      summary: '5.2 公里 · 31 分钟',
      source: 'news',
      sourceName: 'AI 日报',
      url: 'https://example.com/news/1',
      priority: 'high'
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { ok: boolean; added: number; ids: string[] }
    expect(body.ok).toBe(true)
    expect(body.added).toBe(1)
    expect(body.ids[0]).toMatch(/^n_/)

    const note = notificationManager.list().find((n) => n.id === body.ids[0])!
    expect(note).toMatchObject({
      title: '晨跑完成',
      summary: '5.2 公里 · 31 分钟',
      source: 'news',
      sourceName: 'AI 日报',
      url: 'https://example.com/news/1',
      priority: 'high',
      kind: 'feed',
      status: 'new',
      silent: true
    })
    expect(note.actions?.some((a) => a.kind === 'act')).toBe(true)
    expect(inboxPendingCount(notificationManager.list(1000), [])).toBe(1)
  })

  it('accepts a batch and keeps duplicate deliveries out of the count', async () => {
    const res = await post({
      items: [
        { title: '新闻一', dedupeKey: 'news:1', source: 'news' },
        { title: '新闻一', dedupeKey: 'news:1', source: 'news' },
        { title: '活动二完成', source: 'activity', sourceName: '健身记录' }
      ]
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as {
      ok: boolean
      added: number
      duplicates: number
      ids: string[]
    }
    expect(body).toMatchObject({ ok: true, added: 2, duplicates: 1 })
    expect(notificationManager.list().map((n) => n.title).sort()).toEqual(
      ['新闻一', '活动二完成'].sort()
    )
  })

  it('rejects malformed items and unsafe links', async () => {
    const missing = await post({ summary: '没有标题' })
    expect(missing.status).toBe(400)
    const badUrl = await post({ title: '危险链接', url: 'javascript:alert(1)' })
    expect(badUrl.status).toBe(400)
    const notJson = await fetch(`${base}/v1/inbox`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{oops'
    })
    expect(notJson.status).toBe(400)
    expect(notificationManager.list()).toHaveLength(0)
  })


  it('accepts only the single user inbox and rejects per-agent targets', async () => {
    const shared = await post({ title: '给用户的', to: 'shared' })
    expect(shared.status).toBe(201)
    const agent = await post({ title: '目标不对', to: 'agent:zhiliao' })
    expect(agent.status).toBe(400)
    const arbitrary = await post({ title: '目标不对', to: 'some-agent' })
    expect(arbitrary.status).toBe(400)
    expect(notificationManager.list().map((n) => n.title)).toEqual(['给用户的'])
  })

  it('keeps dedupe for the user inbox and hides legacy agent-inbox rows', async () => {
    await post({ title: '同一件事', dedupeKey: 'same-key' })
    const dup = await post({ title: '同一件事', dedupeKey: 'same-key' })
    expect(dup.status).toBe(200)
    expect(notificationManager.list()).toHaveLength(1)
    // 模拟旧版本按智能体分收件箱留下的记录：读取时应隐藏。
    fs.appendFileSync(
      dataPath('notifications.jsonl'),
      `${JSON.stringify({
        id: 'n_legacy_agent',
        ts: Date.now(),
        title: '旧版智能体收件箱记录',
        recipient: 'agent:zhiliao',
        status: 'new'
      })}\n`
    )
    expect(notificationManager.list().map((n) => n.title)).toEqual(['同一件事'])
  })

  it('publishes the endpoint and token for plugin processes', () => {
    expect(inboxPluginEnv()).toEqual({
      ZHILIAO_INBOX_URL: `${base}/v1/inbox`,
      ZHILIAO_INBOX_TOKEN: token
    })
  })

  it('health endpoint answers without needing the token', async () => {
    const res = await fetch(`${base}/v1/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, service: 'zhiliao-inbox' })
  })
})
