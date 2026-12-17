import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WatchManager } from '../src/main/proactive/watches'
import { setWebProviderFactory } from '../src/main/web/search'
import { mcpManager } from '../src/main/mcp/manager'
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

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('等待超时')
}

describe('proactive event sources', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('baselines a web page silently, then triggers when its content changes', async () => {
    let content = '第一版内容'
    setWebProviderFactory(() => ({
      search: async () => [],
      fetch: async () => ({ title: '测试页面', content })
    }))
    const wm = new WatchManager()
    const created = wm.upsert({
      name: '盯页面',
      goal: '看页面有没有更新',
      trigger: { type: 'web', url: 'https://example.com/page', everyMs: 300_000 },
      autonomy: 'observe',
      firstRun: 'notify'
    })
    const id = created.watch!.id
    const spy = vi.spyOn(wm, 'runNow').mockResolvedValue({ ok: true })
    wm.start()
    try {
      await waitFor(() => {
        const state = readDataJson<{ watches?: Record<string, { webHash?: string }> }>(
          'proactive-watch-state.json',
          {}
        )
        return Boolean(state.watches?.[id]?.webHash)
      })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      wm.stop()
    }

    content = '第二版内容'
    const state = readDataJson<{ watches: Record<string, { nextRunAt?: number }> }>(
      'proactive-watch-state.json',
      { watches: {} }
    )
    state.watches[id].nextRunAt = Date.now() - 1
    writeDataJson('proactive-watch-state.json', state)
    wm.start()
    try {
      await waitFor(() => spy.mock.calls.length > 0)
      expect(spy).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ reason: expect.stringContaining('网页内容发生变化') })
      )
    } finally {
      wm.stop()
    }
  })

  it('triggers an IM watch on matching group messages, batches them and deduplicates ids', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-05T10:00:00'))
    const wm = new WatchManager()
    wm.upsert({
      name: '盯群',
      goal: '群里有发布相关消息就告诉我',
      trigger: {
        type: 'im',
        chatType: 'group',
        channelId: 'telegram',
        chatId: '-100',
        contains: '发布'
      },
      autonomy: 'notify'
    })
    const spy = vi.spyOn(wm, 'runNow').mockResolvedValue({ ok: true })
    wm.start()
    try {
      const base = {
        channelId: 'telegram',
        chatId: '-100',
        userId: 'u1',
        ts: Date.now(),
        chatType: 'group' as const
      }
      wm.onChannelMessage({ ...base, messageId: 'm1', text: '明天发布' })
      wm.onChannelMessage({ ...base, messageId: 'm2', text: '发布计划更新' })
      vi.advanceTimersByTime(5_000)
      expect(spy).toHaveBeenCalledTimes(1)
      const reason = String(spy.mock.calls[0][1]?.reason ?? '')
      expect(reason).toContain('明天发布')
      expect(reason).toContain('发布计划更新')

      // 同一条消息重放不会重复触发
      wm.onChannelMessage({ ...base, messageId: 'm1', text: '明天发布' })
      vi.advanceTimersByTime(5_000)
      expect(spy).toHaveBeenCalledTimes(1)

      // 私聊不匹配群聊触发器；不包含关键词也不匹配
      wm.onChannelMessage({ ...base, messageId: 'm3', text: '明天发布', chatType: 'private' })
      wm.onChannelMessage({ ...base, messageId: 'm4', text: '无关消息' })
      vi.advanceTimersByTime(5_000)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      wm.stop()
    }
  })

  it('validates IM triggers to group by default', () => {
    const wm = new WatchManager()
    const w = wm.upsert({
      name: '群聊',
      goal: '检查',
      trigger: { type: 'im', channelId: 'telegram' }
    }).watch
    expect(w?.trigger).toEqual({
      type: 'im',
      chatType: 'group',
      channelId: 'telegram'
    })
  })

  it('baselines a read-only MCP tool and triggers when its output changes', async () => {
    const listSpy = vi.spyOn(mcpManager, 'list').mockReturnValue([
      {
        name: 'test',
        status: 'ready',
        tools: [
          { original: 'read', mapped: 'mcp__test__read', description: '读取', risk: 'safe' }
        ]
      }
    ])
    const callSpy = vi
      .spyOn(mcpManager, 'callTool')
      .mockResolvedValue({ ok: true, content: '第一份输出' })
    const wm = new WatchManager()
    const created = wm.upsert({
      name: '盯日程',
      goal: '检查日程变化',
      trigger: { type: 'mcp', tool: 'mcp__test__read', args: { limit: 5 }, everyMs: 300_000 },
      autonomy: 'observe',
      firstRun: 'notify'
    })
    const id = created.watch!.id
    const spy = vi.spyOn(wm, 'runNow').mockResolvedValue({ ok: true })
    wm.start()
    try {
      await waitFor(() => {
        const state = readDataJson<{ watches?: Record<string, { mcpHash?: string }> }>(
          'proactive-watch-state.json',
          {}
        )
        return Boolean(state.watches?.[id]?.mcpHash)
      })
      expect(callSpy).toHaveBeenCalledWith('mcp__test__read', { limit: 5 })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      wm.stop()
    }

    callSpy.mockResolvedValue({ ok: true, content: '第二份输出' })
    const state = readDataJson<{ watches: Record<string, { nextRunAt?: number }> }>(
      'proactive-watch-state.json',
      { watches: {} }
    )
    state.watches[id].nextRunAt = Date.now() - 1
    writeDataJson('proactive-watch-state.json', state)
    wm.start()
    try {
      await waitFor(() => spy.mock.calls.length > 0)
      expect(spy).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ reason: expect.stringContaining('MCP 工具') })
      )
      expect(listSpy).toHaveBeenCalled()
    } finally {
      wm.stop()
    }
  })

  it('refuses to poll an MCP tool that is not marked read-only', async () => {
    vi.spyOn(mcpManager, 'list').mockReturnValue([
      {
        name: 'test',
        status: 'ready',
        tools: [
          { original: 'send', mapped: 'mcp__test__send', description: '发送', risk: 'write' }
        ]
      }
    ])
    const callSpy = vi.spyOn(mcpManager, 'callTool')
    const wm = new WatchManager()
    const created = wm.upsert({
      name: '危险轮询',
      goal: '检查',
      trigger: { type: 'mcp', tool: 'mcp__test__send', everyMs: 300_000 }
    })
    const id = created.watch!.id
    const spy = vi.spyOn(wm, 'runNow').mockResolvedValue({ ok: true })
    wm.start()
    try {
      await waitFor(() => {
        const state = readDataJson<{ watches?: Record<string, { pollFailures?: number }> }>(
          'proactive-watch-state.json',
          {}
        )
        return (state.watches?.[id]?.pollFailures ?? 0) >= 1
      })
      expect(callSpy).not.toHaveBeenCalled()
      expect(spy).not.toHaveBeenCalled()
    } finally {
      wm.stop()
    }
  })
})
