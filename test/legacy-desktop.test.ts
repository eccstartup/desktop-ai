import { afterEach, describe, expect, it } from 'vitest'
import { AgentRuntime } from '../src/main/agent/runtime'
import type { DesktopEnvironment } from '../src/main/agent/environment'
import { getSettings, setSettings } from '../src/main/store'
import type { AgentCapture, AgentStep } from '../src/shared/types'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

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

function text(value: string): Response {
  return sse([{ choices: [{ delta: { content: value } }] }])
}

function toolCall(name: string, args: Record<string, unknown>, id = `call_${name}`): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    }
  ])
}

const capture: AgentCapture = {
  token: 'fake_token',
  dataUrl: PNG,
  app: 'Notes',
  title: '测试窗口',
  treeText: 'AXButton 测试按钮',
  nodes: [{ id: 1, role: 'AXButton', title: '测试按钮', value: '', actions: ['AXPress'] }],
  pixelWidth: 100,
  pixelHeight: 100,
  screenWidth: 100,
  screenHeight: 100,
  originX: 0,
  originY: 0
}

function desktopEnvironment(): {
  env: DesktopEnvironment
  state: { captures: number; acts: number; lastSteps: AgentStep[] }
} {
  const state = { captures: 0, acts: 0, lastSteps: [] as AgentStep[] }
  return {
    state,
    env: {
      capture: async () => {
        state.captures += 1
        return capture
      },
      act: async (_token: string, steps: AgentStep[]) => {
        state.acts += 1
        state.lastSteps = steps
        return {
          ok: true,
          done: steps.length,
          results: steps.map((step, index) => ({ index, ok: true, note: step.action }))
        }
      }
    }
  }
}

async function runTask(
  runtime: AgentRuntime,
  goal: string
): Promise<{
  status: string
  summary: string
  toolNames: string[]
}> {
  const toolNames: string[] = []
  const result = new Promise<{ status: string; summary: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
    const off = runtime.onEvent((event) => {
      if (event['type'] === 'agent:tool-start' && typeof event['name'] === 'string') {
        toolNames.push(event['name'])
      }
      if (event['type'] !== 'agent:done') return
      clearTimeout(timer)
      off()
      resolve({
        status: String(event['status'] ?? ''),
        summary: String(event['summary'] ?? '')
      })
    })
  })
  const start = await runtime.startTask(goal, {
    source: 'chat',
    silentDone: true,
    noMemory: true
  })
  expect(start.error).toBeUndefined()
  return { ...(await result), toolNames }
}

const originalFetch = globalThis.fetch
const originalDeepseekKey = process.env['DEEPSEEK_API_KEY']
const originalJevKey = process.env['JEVMODEL_API_KEY']

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalDeepseekKey === undefined) delete process.env['DEEPSEEK_API_KEY']
  else process.env['DEEPSEEK_API_KEY'] = originalDeepseekKey
  if (originalJevKey === undefined) delete process.env['JEVMODEL_API_KEY']
  else process.env['JEVMODEL_API_KEY'] = originalJevKey
})

describe('旧版快速桌面执行器', () => {
  it('restores CUA tools off but still operates through legacy_desktop with batched actions', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const before = getSettings()
    setSettings({
      roundDelay: 0,
      jevEnabled: false,
      agent: { ...before.agent, desktopMode: 'legacy', cuaEnabled: false }
    })
    const { env, state } = desktopEnvironment()
    const runtime = new AgentRuntime(env)
    const bodies: Array<Record<string, unknown>> = []
    let request = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      request += 1
      if (request === 1) {
        return toolCall('legacy_desktop', { goal: '点击页面中央的按钮' }, 'call_legacy')
      }
      if (request === 2) {
        return text(
          '我来点击按钮。\n```actions\n[{"action":"click","rx":0.5,"ry":0.5}]\n```'
        )
      }
      if (request === 3) return text('已经点击好了。')
      if (request === 4) return text('已点击完成。')
      return text('unexpected request')
    }) as typeof fetch

    try {
      const result = await runTask(runtime, '帮我点击页面中央的按钮')
      expect(result.status).toBe('done')
      expect(result.summary).toContain('已点击完成')
      expect(state.captures).toBe(2)
      expect(state.acts).toBe(1)
      expect(state.lastSteps).toHaveLength(1)
      expect(state.lastSteps[0]?.action).toBe('click')
      expect(result.toolNames).toContain('legacy_desktop')
      expect(result.toolNames).toContain('click')
      expect(bodies).toHaveLength(4)

      const first = bodies[0] as {
        tools?: Array<{ function?: { name?: string } }>
        messages?: Array<{ content?: unknown }>
      }
      const firstTools = (first.tools ?? []).map((tool) => tool.function?.name)
      expect(firstTools).toContain('legacy_desktop')
      expect(firstTools).not.toContain('observe')
      expect(firstTools).not.toContain('click')
      expect(String(first.messages?.[0]?.content ?? '')).toContain('旧版快速桌面模式')
      expect(String(first.messages?.[0]?.content ?? '')).not.toContain('CUA 桌面操作已关闭')

      // 旧版执行器自带抓屏 + 无障碍树 + 图像，不再让主模型每轮重新规划点击。
      const legacyRound = bodies[1] as {
        messages?: Array<{ role?: string; content?: unknown }>
        tools?: unknown
      }
      expect(legacyRound.tools).toBeUndefined()
      expect(JSON.stringify(legacyRound.messages)).toContain('image_url')
      expect(JSON.stringify(legacyRound.messages)).toContain('旧版快速自动模式')
    } finally {
      await runtime.stopAll()
      setSettings({
        roundDelay: before.roundDelay,
        jevEnabled: before.jevEnabled,
        agent: before.agent
      })
    }
  })

  it('uses JEV inside CUA mode to finish without another main-model round', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    process.env['JEVMODEL_API_KEY'] = 'sk-mock-jev-key'
    const before = getSettings()
    setSettings({
      jevEnabled: true,
      agent: { ...before.agent, desktopMode: 'cua', cuaEnabled: true }
    })
    const { env, state } = desktopEnvironment()
    const runtime = new AgentRuntime(env)
    let mainCalls = 0
    let jevCalls = 0
    let jevBody = ''
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('systemone') || href.includes('typesafe')) {
        jevCalls += 1
        jevBody = String(init?.body ?? '')
        return new Response(
          JSON.stringify({
            answers: {
              completed: { noul: 0.96 },
              state: { choice: 'done', confidence: 0.94 }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      mainCalls += 1
      return toolCall('click', { rx: 0.5, ry: 0.5 }, 'call_click')
    }) as typeof fetch

    try {
      const result = await runTask(runtime, '帮我点一下页面中央的按钮')
      expect(result.status).toBe('done')
      expect(result.summary).toContain('JEV')
      expect(state.captures).toBe(2)
      expect(state.acts).toBe(1)
      expect(mainCalls).toBe(1)
      expect(jevCalls).toBe(1)
      expect(jevBody).toContain('click')
      expect(result.toolNames).toContain('click')
    } finally {
      await runtime.stopAll()
      setSettings({
        jevEnabled: before.jevEnabled,
        agent: before.agent
      })
    }
  })

  it('waits and reobserves when JEV says the UI is still loading', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    process.env['JEVMODEL_API_KEY'] = 'sk-mock-jev-key'
    const before = getSettings()
    setSettings({
      jevEnabled: true,
      agent: { ...before.agent, desktopMode: 'cua', cuaEnabled: true }
    })
    const { env, state } = desktopEnvironment()
    const runtime = new AgentRuntime(env)
    let mainCalls = 0
    let jevCalls = 0
    globalThis.fetch = (async (url: unknown) => {
      const href = String(url)
      if (href.includes('systemone') || href.includes('typesafe')) {
        jevCalls += 1
        return new Response(
          JSON.stringify({
            answers: {
              completed: { noul: jevCalls === 1 ? 0.1 : 0.97 },
              state: {
                choice: jevCalls === 1 ? 'loading' : 'done',
                confidence: 0.95
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      mainCalls += 1
      return toolCall('click', { rx: 0.5, ry: 0.5 }, 'call_click_loading')
    }) as typeof fetch

    try {
      const result = await runTask(runtime, '打开页面后等它加载完')
      expect(result.status).toBe('done')
      expect(mainCalls).toBe(1)
      expect(jevCalls).toBe(2)
      expect(state.captures).toBe(3)
      expect(state.acts).toBe(1)
    } finally {
      await runtime.stopAll()
      setSettings({
        jevEnabled: before.jevEnabled,
        agent: before.agent
      })
    }
  })
})
