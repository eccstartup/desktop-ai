import { afterEach, describe, expect, it } from 'vitest'
import { MAX_SPEECH_BUBBLE_CHARS, normalizeSpeechBubbleText } from '../src/shared/speech'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { presenceManager } from '../src/main/agents/presence'
import { agentRuntime } from '../src/main/agent/runtime'
import {
  listSpeechBubbles,
  pruneSpeechBubbles,
  resetSpeechBubblesForTest,
  showSpeechBubble
} from '../src/main/speech'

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

describe('speech bubble text', () => {
  it('collapses whitespace and keeps two short sentences', () => {
    expect(normalizeSpeechBubbleText('  我去查一下。\n 等我回来！ ')).toBe('我去查一下。 等我回来！')
  })

  it('cuts at a sentence boundary when possible and otherwise ellipsizes', () => {
    const first = `${'一'.repeat(49)}。`
    const atBoundary = normalizeSpeechBubbleText(`${first}${'二'.repeat(200)}`)
    expect(atBoundary).toBe(first)
    const noBoundary = normalizeSpeechBubbleText('长'.repeat(300))
    expect(noBoundary.length).toBe(MAX_SPEECH_BUBBLE_CHARS)
    expect(noBoundary.endsWith('…')).toBe(true)
  })
})

describe('speech bubble tool', () => {
  it('is available to direct chat tasks and forwards the text to the hook', async () => {
    const registry = new ToolRegistry()
    registerExtraTools(registry, 'chat')
    expect(registry.has('speech_bubble')).toBe(true)
    let shown = ''
    const result = await registry.execute(
      'speech_bubble',
      { text: '我先看一下，马上回来。' },
      {
        taskId: 'task_speech',
        goal: '看看桌面',
        signal: new AbortController().signal,
        source: 'chat',
        hooks: {
          showSpeechBubble: async (input: { text: string }) => {
            shown = input.text
            return { ok: true, content: '已显示' }
          }
        }
      },
      'call_speech'
    )
    expect(result.ok).toBe(true)
    expect(shown).toBe('我先看一下，马上回来。')
  })

  it('is not registered for background or peer-internal tasks', () => {
    const watch = new ToolRegistry()
    registerExtraTools(watch, 'watch')
    expect(watch.has('speech_bubble')).toBe(false)
    const peer = new ToolRegistry()
    registerExtraTools(peer, 'peer')
    expect(peer.has('speech_bubble')).toBe(false)
  })
})

describe('speech bubble window state', () => {
  afterEach(() => {
    resetSpeechBubblesForTest()
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
  })

  it('keeps one latest bubble per agent and removes it when the agent is hidden', () => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    expect(showSpeechBubble('zhiliao', '第一句。').ok).toBe(true)
    expect(listSpeechBubbles()).toHaveLength(1)
    expect(listSpeechBubbles()[0]).toMatchObject({
      agentId: 'zhiliao',
      agentName: '知了',
      text: '第一句。'
    })
    expect(showSpeechBubble('zhiliao', '替换成第二句。').ok).toBe(true)
    expect(listSpeechBubbles()).toHaveLength(1)
    expect(listSpeechBubbles()[0].text).toBe('替换成第二句。')

    presenceManager.setSingleVisible(false)
    pruneSpeechBubbles()
    expect(listSpeechBubbles()).toHaveLength(0)
    expect(showSpeechBubble('zhiliao', '现在不能显示').ok).toBe(false)
  })

  it('can be called by a real chat Runtime task and shows the quote', async () => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call += 1
      if (call === 1) return toolCall('speech_bubble', { text: '我先去看看，马上回来。' }, 'speech_1')
      return toolCall('finish', { summary: '看完了。' }, 'finish_1')
    }) as typeof fetch
    try {
      const result = await agentRuntime.runVoiceTask('看看情况', {
        observe: false,
        timeoutMs: 5_000
      })
      expect(result.ok).toBe(true)
      expect(listSpeechBubbles()).toHaveLength(1)
      expect(listSpeechBubbles()[0].text).toBe('我先去看看，马上回来。')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
