import { afterEach, describe, expect, it } from 'vitest'
import { AgentRuntime } from '../src/main/agent/runtime'
import type { DesktopEnvironment } from '../src/main/agent/environment'
import type { ModelMessage } from '../src/main/agent/model'
import {
  isScreenObservationMessage,
  omitScreenObservationsForWait,
  OMITTED_OBSERVATION_NOTE,
  pruneScreenObservationContext
} from '../src/main/agent/observation-context'
import { fitImageSize } from '../src/main/agent/visual'
import type { AgentCapture, AgentStep } from '../src/shared/types'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
const OBSERVATION_MARKER = '<<<EXTERNAL: 当前屏幕观察>>>'

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function toolCalls(calls: Array<{ id: string; name: string; args: Record<string, unknown> }>): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: calls.map((call, index) => ({
              index,
              id: call.id,
              function: { name: call.name, arguments: JSON.stringify(call.args) }
            }))
          }
        }
      ]
    }
  ])
}

function finish(): Response {
  return toolCalls([{ id: 'call_finish', name: 'finish', args: { summary: '已完成' } }])
}

function imageCount(body: string): number {
  const total = (body.match(/"type":"image_url"/g) ?? []).length
  // 身份镜像是独立的自我感知图片（每个任务一次），不计入桌面观察截图数量。
  return total - (body.includes('身份镜像·仅供认识自己与同伴') ? 1 : 0)
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('screen observation context', () => {
  it('does not mistake a failed observe or a legacy combined tool result for a fresh observation', () => {
    expect(
      isScreenObservationMessage({
        role: 'tool',
        name: 'observe',
        tool_call_id: 'call_failed',
        content: '失败：抓不到屏幕'
      })
    ).toBe(false)
    expect(
      isScreenObservationMessage({
        role: 'tool',
        name: 'observe',
        tool_call_id: 'call_ok',
        content: `${OBSERVATION_MARKER}\n成功读到的界面`
      })
    ).toBe(true)
    expect(
      isScreenObservationMessage({
        role: 'user',
        content: `工具执行结果：\nobserve: ${OBSERVATION_MARKER}\n界面\nread_file: 重要文件内容`
      })
    ).toBe(false)
  })

  it('keeps the last successful observation when a later observe fails', () => {
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: `${OBSERVATION_MARKER}\n有效界面` },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,VALID', detail: 'high' } }
        ]
      },
      {
        role: 'tool',
        name: 'observe',
        tool_call_id: 'call_failed',
        content: '失败：抓不到屏幕'
      }
    ]
    const result = pruneScreenObservationContext(messages)
    expect(result.omitted).toBe(0)
    expect(result.messages[0].content).not.toBe(OMITTED_OBSERVATION_NOTE)
    expect(result.messages[1].content).toContain('抓不到屏幕')
  })

  it('keeps the latest observation and the user-provided image, dropping stale screenshots', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: '系统提示' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '用户上传的参考图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,USER', detail: 'high' } }
        ]
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: `${OBSERVATION_MARKER}\n初始 AX 树` },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,OLD1', detail: 'high' } }
        ]
      },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_click', type: 'function', function: { name: 'click', arguments: '{}' } }
        ]
      },
      { role: 'tool', name: 'click', tool_call_id: 'call_click', content: '已点击' },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `（UI 动作后的自动观察）\n${OBSERVATION_MARKER}\n中间 AX 树`
          },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,OLD2', detail: 'high' } }
        ]
      },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_observe', type: 'function', function: { name: 'observe', arguments: '{}' } }
        ]
      },
      { role: 'tool', name: 'observe', tool_call_id: 'call_observe', content: `${OBSERVATION_MARKER}\n最新 AX 树` },
      {
        role: 'user',
        content: [
          { type: 'text', text: '当前屏幕截图（最近一次 observe）' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,LATEST', detail: 'high' } }
        ]
      }
    ]

    const result = pruneScreenObservationContext(messages)
    expect(result.omitted).toBe(2)
    expect(result.imagesDropped).toBe(2)
    expect(result.messages).toHaveLength(messages.length)
    expect(result.messages[1]).toBe(messages[1])
    expect(result.messages[2].content).toBe(OMITTED_OBSERVATION_NOTE)
    expect(result.messages[5].content).toBe(OMITTED_OBSERVATION_NOTE)
    expect(result.messages[7].content).toContain('最新 AX 树')
    expect(result.messages[8]).toBe(messages[8])
    const runtimeImages = result.messages
      .filter((_, index) => index > 1)
      .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .filter((part) => part.type === 'image_url')
    expect(runtimeImages).toHaveLength(1)
    expect(runtimeImages[0].type === 'image_url' && runtimeImages[0].image_url.url).toContain('LATEST')
    expect(pruneScreenObservationContext(result.messages).omitted).toBe(0)
  })

  it('drops an older screenshot when the newest observe has no image', () => {
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: `${OBSERVATION_MARKER}\n旧画面` },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,OLD', detail: 'high' } }
        ]
      },
      { role: 'assistant', content: '' },
      {
        role: 'tool',
        name: 'observe',
        tool_call_id: 'call_latest',
        content: `${OBSERVATION_MARKER}\n最新 AX 树`
      }
    ]
    const result = pruneScreenObservationContext(messages)
    expect(result.omitted).toBe(1)
    expect(result.imagesDropped).toBe(1)
    expect(result.messages[0].content).toBe(OMITTED_OBSERVATION_NOTE)
    expect(result.messages[2].content).toContain('最新 AX 树')
    expect(result.messages.some((message) => Array.isArray(message.content))).toBe(false)
  })

  it('limits model images by their longest side without changing aspect ratio', () => {
    expect(fitImageSize(3024, 1964)).toEqual({ width: 1600, height: 1039, scaled: true })
    expect(fitImageSize(1512, 982)).toEqual({ width: 1512, height: 982, scaled: false })
    expect(fitImageSize(900, 4000)).toEqual({ width: 360, height: 1600, scaled: true })
    expect(fitImageSize(0, 0)).toEqual({ width: 1, height: 1, scaled: false })
  })
})

function capture(title: string, nodeTitle: string): AgentCapture {
  return {
    token: `fake_${title}`,
    dataUrl: PNG,
    app: 'Notes',
    title,
    treeText: nodeTitle,
    nodes: [{ id: 1, role: 'AXButton', title: nodeTitle, value: '', actions: ['AXPress'] }],
    pixelWidth: 100,
    pixelHeight: 100,
    screenWidth: 100,
    screenHeight: 100,
    originX: 0,
    originY: 0
  }
}

function recordingEnvironment(captures: AgentCapture[]): {
  env: DesktopEnvironment
  state: { captures: number; acts: number }
} {
  const state = { captures: 0, acts: 0 }
  return {
    state,
    env: {
      capture: async () => {
        state.captures += 1
        return captures[Math.min(state.captures - 1, captures.length - 1)]
      },
      act: async (_token: string, _steps: AgentStep[]) => {
        state.acts += 1
        return { ok: true, done: 1, results: [{ index: 0, ok: true }] }
      }
    }
  }
}

async function runTask(runtime: AgentRuntime, goal: string, allowTools: string[]): Promise<void> {
  const done = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
    const off = runtime.onEvent((event) => {
      if (event['type'] === 'agent:done' || event['type'] === 'agent:failed') {
        clearTimeout(timer)
        off()
        if (event['type'] === 'agent:failed') reject(new Error(String(event['summary'] ?? 'failed')))
        else resolve(event)
      }
    })
  })
  const start = await runtime.startTask(goal, {
    source: 'chat',
    allowTools,
    silentDone: true,
    noMemory: true
  })
  expect(start.error).toBeUndefined()
  await done
}

describe('runtime observation requests', () => {
  it('does not re-send earlier screenshots after the next action', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const { env, state } = recordingEnvironment([
      capture('第一步', 'OLD_UNIQUE_NODE'),
      capture('第二步', 'LATEST_UNIQUE_NODE')
    ])
    const runtime = new AgentRuntime(env)
    const bodies: string[] = []
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      round += 1
      return round === 1
        ? toolCalls([{ id: 'call_click', name: 'click', args: { rx: 0.5, ry: 0.5 } }])
        : finish()
    }) as typeof fetch
    try {
      await runTask(runtime, '点一下按钮', ['click', 'finish'])
      expect(state.captures).toBe(2)
      expect(state.acts).toBe(1)
      expect(bodies).toHaveLength(2)
      expect(imageCount(bodies[0])).toBe(1)
      expect(imageCount(bodies[1])).toBe(1)
      expect(bodies[1]).not.toContain('OLD_UNIQUE_NODE')
      expect(bodies[1]).toContain('LATEST_UNIQUE_NODE')
      expect(bodies[1]).toContain('较早的屏幕观察已省略')
    } finally {
      await runtime.stopAll()
    }
  })

  it('still observes after an action when the same response observed before acting', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const { env, state } = recordingEnvironment([
      capture('初始', 'INITIAL_NODE'),
      capture('显式观察', 'EXPLICIT_NODE'),
      capture('动作之后', 'AFTER_ACTION_NODE')
    ])
    const runtime = new AgentRuntime(env)
    const bodies: string[] = []
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      round += 1
      return round === 1
        ? toolCalls([
            { id: 'call_observe', name: 'observe', args: {} },
            { id: 'call_click', name: 'click', args: { rx: 0.5, ry: 0.5 } }
          ])
        : finish()
    }) as typeof fetch
    try {
      await runTask(runtime, '观察后点一下', ['observe', 'click', 'finish'])
      expect(state.captures).toBe(3)
      expect(state.acts).toBe(1)
      expect(bodies).toHaveLength(2)
      expect(bodies[1]).toContain('AFTER_ACTION_NODE')
      expect(bodies[1]).not.toContain('EXPLICIT_NODE')
      expect(bodies[1]).not.toContain('INITIAL_NODE')
      expect(imageCount(bodies[1])).toBe(1)
    } finally {
      await runtime.stopAll()
    }
  })

  it('tells the model when the automatic observation fails', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const state = { captures: 0, acts: 0 }
    const env: DesktopEnvironment = {
      capture: async () => {
        state.captures += 1
        return state.captures === 1 ? capture('初始', 'STILL_VALID_NODE') : null
      },
      act: async () => {
        state.acts += 1
        return { ok: true, done: 1, results: [{ index: 0, ok: true }] }
      }
    }
    const runtime = new AgentRuntime(env)
    const bodies: string[] = []
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      round += 1
      return round === 1
        ? toolCalls([{ id: 'call_click', name: 'click', args: { rx: 0.5, ry: 0.5 } }])
        : finish()
    }) as typeof fetch
    try {
      await runTask(runtime, '点一下按钮', ['click', 'finish'])
      expect(state.acts).toBe(1)
      expect(state.captures).toBe(2)
      expect(bodies[1]).toContain('自动观察失败')
      expect(bodies[1]).toContain('STILL_VALID_NODE')
    } finally {
      await runtime.stopAll()
    }
  })

  it('defers the idle wait to the next action / observation instead of the action itself', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const order: string[] = []
    let captures = 0
    const env: DesktopEnvironment = {
      capture: async () => {
        captures += 1
        order.push('capture')
        return capture(`第${captures}次`, `NODE_${captures}`)
      },
      act: async (_token, _steps, _map, _signal, options) => {
        order.push(`act:${JSON.stringify(options)}`)
        return { ok: true, done: 1, results: [{ index: 0, ok: true }] }
      },
      settle: async () => {
        order.push('settle')
      }
    }
    const runtime = new AgentRuntime(env)
    let round = 0
    globalThis.fetch = (async () => {
      round += 1
      return round === 1
        ? toolCalls([
            { id: 'call_click1', name: 'click', args: { rx: 0.5, ry: 0.5 } },
            { id: 'call_click2', name: 'click', args: { rx: 0.5, ry: 0.5 } }
          ])
        : finish()
    }) as typeof fetch
    try {
      await runTask(runtime, '点两下', ['click', 'finish'])
      expect(order).toEqual([
        'capture',
        'act:{"waitAfter":false}',
        'settle',
        'act:{"waitAfter":false}',
        'settle',
        'capture'
      ])
    } finally {
      await runtime.stopAll()
    }
  })

  it('omits all runtime observations for a long wait but keeps user-provided images', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: [{ type: 'text', text: '用户原来的问题' }, { type: 'image_url', image_url: { url: PNG } }] },
      { role: 'tool', name: 'observe', tool_call_id: 'o1', content: `${OBSERVATION_MARKER}\n旧界面` },
      { role: 'user', content: [{ type: 'text', text: '当前屏幕截图（最近一次 observe）' }, { type: 'image_url', image_url: { url: PNG } }] }
    ]
    const result = omitScreenObservationsForWait(messages)
    expect(result.omitted).toBe(2)
    expect(result.imagesDropped).toBe(1)
    expect(result.messages[0]).toEqual(messages[0])
    expect(result.messages[1]?.content).toBe(OMITTED_OBSERVATION_NOTE)
    expect(result.messages[2]?.content).toBe(OMITTED_OBSERVATION_NOTE)
  })
})
