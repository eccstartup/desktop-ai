import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRuntime } from '../src/main/agent/runtime'
import { ReplayDesktopEnvironment } from '../src/main/agent/environment'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { presenceManager } from '../src/main/agents/presence'
import { greetingManager } from '../src/main/proactive/greeting'
import {
  listScreenTexts,
  pruneScreenTexts,
  resetScreenTextsForTest,
  showScreenText
} from '../src/main/screenText'
import { getSettings, setSettings } from '../src/main/store'
import {
  MAX_SCREEN_TEXT_CHARS,
  defaultScreenTextDuration,
  normalizeScreenText,
  normalizeScreenTextDuration,
  screenTextDurationFromSetting
} from '../src/shared/screenText'
import type { AgentCapture } from '../src/shared/types'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function toolCall(name: string, args: unknown, id: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
          }
        }
      ]
    }
  ])
}

function capture(): AgentCapture {
  return {
    token: 'screen_text_token',
    dataUrl: PNG_1X1,
    app: 'Notes',
    title: '测试窗口',
    treeText: 'AXButton 提交',
    nodes: [
      {
        id: 1,
        role: 'AXButton',
        title: '提交',
        value: '',
        actions: ['AXPress']
      }
    ],
    pixelWidth: 100,
    pixelHeight: 100,
    screenWidth: 100,
    screenHeight: 100,
    originX: 0,
    originY: 0
  }
}

afterEach(() => {
  vi.useRealTimers()
  greetingManager.dismiss()
  resetScreenTextsForTest()
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
})

describe('screen text normalization', () => {
  it('keeps line breaks while stripping markdown decoration', () => {
    expect(
      normalizeScreenText('  ## 好了\n\n**已经**把 [网页](https://example.com) 填好了。\n- 你看一下 ')
    ).toBe('好了\n\n已经把 网页 填好了。\n你看一下')
    expect(normalizeScreenText('   \n\n  ')).toBe('')
  })

  it('cuts long text at a sentence boundary and otherwise ellipsizes', () => {
    const first = `${'一'.repeat(200)}。`
    expect(normalizeScreenText(`${first}${'二'.repeat(300)}`)).toBe(first)
    const noBoundary = normalizeScreenText('长'.repeat(500))
    expect(noBoundary.length).toBe(MAX_SCREEN_TEXT_CHARS)
    expect(noBoundary.endsWith('…')).toBe(true)
  })

  it('computes a readable default duration and respects explicit values', () => {
    expect(defaultScreenTextDuration('短句')).toBe(6_000)
    expect(defaultScreenTextDuration('字'.repeat(100))).toBe(12_000)
    expect(defaultScreenTextDuration('字'.repeat(500))).toBe(30_000)
    expect(normalizeScreenTextDuration(undefined, '短句')).toBe(6_000)
    expect(normalizeScreenTextDuration(0, '短句')).toBe(0)
    expect(normalizeScreenTextDuration(100, '短句')).toBe(1_500)
    expect(normalizeScreenTextDuration(999_999, '短句')).toBe(120_000)
  })

  it('maps the saved screen-text duration preference', () => {
    expect(screenTextDurationFromSetting(0, '短句')).toBe(6_000)
    expect(screenTextDurationFromSetting(-1, '短句')).toBe(0)
    expect(screenTextDurationFromSetting(12, '短句')).toBe(12_000)
    expect(screenTextDurationFromSetting(999, '短句')).toBe(120_000)
    expect(screenTextDurationFromSetting('oops', '短句')).toBe(6_000)
  })
})

describe('screen_text tool', () => {
  it('is available to direct chat tasks and forwards text and duration', async () => {
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    expect(registry.has('screen_text')).toBe(true)
    let shown: { text: string; durationMs?: number } | null = null
    const result = await registry.execute(
      'screen_text',
      { text: '已经帮你把页面填好了。', durationMs: 8_000 },
      {
        taskId: 'task_screen_text',
        goal: '填表',
        signal: new AbortController().signal,
        source: 'chat',
        hooks: {
          showScreenText: async (input: { text: string; durationMs?: number }) => {
            shown = input
            return { ok: true, content: '已显示' }
          }
        }
      },
      'call_screen_text'
    )
    expect(result.ok).toBe(true)
    expect(shown).toEqual({ text: '已经帮你把页面填好了。', durationMs: 8_000 })
  })

  it('is not registered for background or peer-internal tasks', () => {
    const watch = new ToolRegistry()
    registerExtraTools(watch, 'watch')
    expect(watch.has('screen_text')).toBe(false)
    const peer = new ToolRegistry()
    registerExtraTools(peer, 'peer')
    expect(peer.has('screen_text')).toBe(false)
  })
})

describe('screen text window state', () => {
  it('keeps only the latest message per desktop and clears it on demand', () => {
    expect(showScreenText('zhiliao', '第一行\n第二行').ok).toBe(true)
    expect(listScreenTexts()).toHaveLength(1)
    expect(listScreenTexts()[0]).toMatchObject({
      agentId: 'zhiliao',
      agentName: '知了',
      text: '第一行\n第二行',
      showAuthor: false
    })

    expect(showScreenText('zhiliao', '换成第二句。').ok).toBe(true)
    expect(listScreenTexts()).toHaveLength(1)
    expect(listScreenTexts()[0].text).toBe('换成第二句。')

    expect(showScreenText('zhiliao', '').ok).toBe(true)
    expect(listScreenTexts()).toHaveLength(0)
  })

  it('hides automatically after durationMs and is cleaned up when the agent is hidden', () => {
    vi.useFakeTimers()
    showScreenText('zhiliao', '一小会儿后消失', undefined, { durationMs: 2_000 })
    expect(listScreenTexts()).toHaveLength(1)
    vi.advanceTimersByTime(1_999)
    expect(listScreenTexts()).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(listScreenTexts()).toHaveLength(0)
    vi.useRealTimers()

    showScreenText('zhiliao', '隐藏后就看不到')
    expect(listScreenTexts()).toHaveLength(1)
    presenceManager.setSingleVisible(false)
    pruneScreenTexts()
    expect(listScreenTexts()).toHaveLength(0)
    expect(showScreenText('zhiliao', '现在不能显示').ok).toBe(false)
  })

  it('uses the saved duration unless the call passes an explicit one', () => {
    const before = getSettings().screenTextDurationSec
    try {
      setSettings({ screenTextDurationSec: 12 })
      showScreenText('zhiliao', '固定停留十二秒')
      expect(listScreenTexts()[0].durationMs).toBe(12_000)

      showScreenText('zhiliao', '显式时长优先', undefined, { durationMs: 2_000 })
      expect(listScreenTexts()[0].durationMs).toBe(2_000)

      setSettings({ screenTextDurationSec: -1 })
      showScreenText('zhiliao', '一直显示')
      expect(listScreenTexts()[0].durationMs).toBe(0)

      setSettings({ screenTextDurationSec: 0 })
      showScreenText('zhiliao', '短句')
      expect(listScreenTexts()[0].durationMs).toBe(6_000)
    } finally {
      setSettings({ screenTextDurationSec: before })
    }
  })

  it('answers on screen automatically after an agent chat task finishes', async () => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    const before = getSettings().screenTextReplies
    setSettings({ screenTextReplies: true })
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const runtime = new AgentRuntime(
      new ReplayDesktopEnvironment(
        [capture()],
        [{ ok: true, done: 1, results: [{ index: 0, ok: true, note: '点好了' }] }]
      )
    )
    let call = 0
    globalThis.fetch = (async () => {
      call += 1
      if (call === 1) return toolCall('click', { rx: 0.5, ry: 0.5 }, 'click_1')
      return toolCall('finish', { summary: '已经帮你在页面上点了提交。' }, 'finish_1')
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('screen text runtime timeout')), 8_000)
      const off = runtime.onEvent((e) => {
        if (e.type === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e as unknown as Record<string, unknown>)
        }
      })
    })
    try {
      const start = await runtime.startTask('点提交按钮', {
        source: 'chat',
        allowTools: ['click', 'finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const result = await done
      expect(result['status']).toBe('done')
      expect(listScreenTexts()).toHaveLength(1)
      expect(listScreenTexts()[0].text).toBe('已经帮你在页面上点了提交。')
      expect(listScreenTexts()[0].durationMs).toBeGreaterThan(0)
    } finally {
      globalThis.fetch = originalFetch
      setSettings({ screenTextReplies: before })
      await runtime.stopAll()
    }
  })

  it('answers on screen for an ordinary chat task without any UI action', async () => {
    const before = getSettings().screenTextReplies
    setSettings({ screenTextReplies: true })
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const runtime = new AgentRuntime(new ReplayDesktopEnvironment([capture()]))
    globalThis.fetch = (async () =>
      toolCall('finish', { summary: '你好，我是知了。' }, 'finish_1')) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('screen text runtime timeout')), 8_000)
      const off = runtime.onEvent((e) => {
        if (e.type === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e as unknown as Record<string, unknown>)
        }
      })
    })
    try {
      const start = await runtime.startTask('跟我打个招呼', {
        source: 'chat',
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await done
      expect(listScreenTexts()).toHaveLength(1)
      expect(listScreenTexts()[0].text).toBe('你好，我是知了。')
    } finally {
      globalThis.fetch = originalFetch
      setSettings({ screenTextReplies: before })
      await runtime.stopAll()
    }
  })

  it('can be invoked explicitly with a greeting, even when the automatic greeting is off', () => {
    const before = getSettings().greeting
    setSettings({ greeting: { ...before, enabled: false } })
    try {
      expect(greetingManager.show('manual')).toBe(true)
      const shown = listScreenTexts()
      expect(shown).toHaveLength(1)
      expect(shown[0].agentName).toBe('知了')
      expect(shown[0].text).toContain('我是知了')
    } finally {
      greetingManager.dismiss()
      setSettings({ greeting: before })
    }
  })

  it('does not duplicate a voiced answer on screen', async () => {
    const before = getSettings().screenTextReplies
    setSettings({ screenTextReplies: true })
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const runtime = new AgentRuntime(new ReplayDesktopEnvironment([capture()]))
    globalThis.fetch = (async () =>
      toolCall('finish', { summary: '已经帮你办好了。' }, 'finish_1')) as typeof fetch
    try {
      const result = await runtime.runVoiceTask('帮我办好', {
        observe: false,
        timeoutMs: 8_000
      })
      expect(result.ok).toBe(true)
      expect(result.summary).toBe('已经帮你办好了。')
      expect(listScreenTexts()).toHaveLength(0)
    } finally {
      globalThis.fetch = originalFetch
      setSettings({ screenTextReplies: before })
      await runtime.stopAll()
    }
  })
})
