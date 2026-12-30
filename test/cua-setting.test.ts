import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AgentRuntime } from '../src/main/agent/runtime'
import type { DesktopEnvironment } from '../src/main/agent/environment'
import { getSettings, setSettings } from '../src/main/store'
import { AgentRuntimeSettings } from '../src/renderer/src/components/settings/RuntimeSections'
import { searchSettings } from '../src/shared/settings-registry'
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

function clickCall(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_click',
                function: { name: 'click', arguments: '{"rx":0.5,"ry":0.5}' }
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
  state: { captures: number; acts: number }
} {
  const state = { captures: 0, acts: 0 }
  return {
    state,
    env: {
      capture: async () => {
        state.captures += 1
        return capture
      },
      act: async (_token: string, _steps: AgentStep[]) => {
        state.acts += 1
        return { ok: true, done: 1, results: [{ index: 0, ok: true }] }
      }
    }
  }
}

async function runTask(runtime: AgentRuntime, goal: string): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
    const off = runtime.onEvent((event) => {
      if (event['type'] !== 'agent:done') return
      clearTimeout(timer)
      off()
      resolve()
    })
  })
  const start = await runtime.startTask(goal, {
    source: 'chat',
    silentDone: true,
    noMemory: true
  })
  expect(start.error).toBeUndefined()
  await done
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  const agent = getSettings().agent
  if (agent.cuaEnabled !== true) setSettings({ agent: { ...agent, cuaEnabled: true } })
})

describe('使用 CUA 设置', () => {
  it('defaults to on, persists the switch, and is searchable from settings', () => {
    const before = getSettings().agent
    try {
      expect(before.cuaEnabled).toBe(true)
      const next = setSettings({ agent: { ...before, cuaEnabled: false } })
      expect(next.agent.cuaEnabled).toBe(false)
      expect(getSettings().agent.cuaEnabled).toBe(false)
      expect(searchSettings('cua')[0]?.section.id).toBe('agents/runtime')
      expect(searchSettings('computer use')[0]?.section.id).toBe('agents/runtime')
      expect(searchSettings('桌面操作')[0]?.section.id).toBe('agents/runtime')
    } finally {
      setSettings({ agent: before })
    }
  })

  it('renders the desktop mode selector in Agent runtime settings', () => {
    const settings = getSettings()
    const html = renderToStaticMarkup(
      createElement(AgentRuntimeSettings, {
        settings: { ...settings, agent: { ...settings.agent, cuaEnabled: false } },
        patch: () => undefined,
        onNote: () => undefined
      })
    )
    expect(html).toContain('桌面操作模式')
    expect(html).toContain('aria-label="桌面操作模式"')
    expect(html).toContain('使用 CUA（逐步执行）')
    expect(html).toContain('旧版快速（JEV 判断）')
    expect(html).toContain('<option value="off" selected="">')
  })

  it('hides CUA tools, skips the initial screenshot, and rejects a forced click when off', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const before = getSettings().agent
    setSettings({ agent: { ...before, cuaEnabled: false } })
    const { env, state } = desktopEnvironment()
    const runtime = new AgentRuntime(env)
    const bodies: string[] = []
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      round += 1
      return round === 1 ? clickCall() : text('「使用 CUA」已关闭，无法操作桌面。')
    }) as typeof fetch
    try {
      await runTask(runtime, '帮我点一下按钮')
      expect(state.captures).toBe(0)
      expect(state.acts).toBe(0)
      expect(bodies).toHaveLength(2)
      const first = JSON.parse(bodies[0]) as {
        messages?: Array<{ role?: string; content?: unknown }>
        tools?: Array<{ function?: { name?: string } }>
      }
      const names = (first.tools ?? []).map((tool) => tool.function?.name)
      expect(names).toContain('finish')
      expect(names).not.toContain('observe')
      expect(names).not.toContain('click')
      expect(names).not.toContain('press')
      expect(names).not.toContain('type')
      expect(names).not.toContain('key')
      expect(bodies[0]).toContain('CUA 桌面操作已关闭')
      // CUA 关闭时不能抓屏；唯一允许的图片是独立的身份镜像（自我感知，不是桌面观察）。
      const imageMessages = (first.messages ?? []).filter(
        (m) => Array.isArray(m.content) && (m.content as Array<{ type?: string }>).some((p) => p.type === 'image_url')
      )
      expect(imageMessages).toHaveLength(1)
      expect(JSON.stringify(imageMessages[0]?.content)).toContain('身份镜像·仅供认识自己与同伴')
      expect(bodies[1]).toContain('工具 click 不可用或未被允许')
    } finally {
      await runtime.stopAll()
      setSettings({ agent: before })
    }
  })

  it('keeps CUA available and captures normally when on', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const before = getSettings().agent
    setSettings({ agent: { ...before, cuaEnabled: true } })
    const { env, state } = desktopEnvironment()
    const runtime = new AgentRuntime(env)
    let body = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      body = String(init?.body ?? '')
      return text('看到了。')
    }) as typeof fetch
    try {
      await runTask(runtime, '看看当前屏幕')
      expect(state.captures).toBe(1)
      expect(body).not.toContain('CUA 桌面操作已关闭')
      expect(body).toContain('"type":"image_url"')
      const tools = (JSON.parse(body).tools as Array<{ function?: { name?: string } }>).map(
        (tool) => tool.function?.name
      )
      expect(tools).toContain('observe')
      expect(tools).toContain('click')
    } finally {
      await runtime.stopAll()
      setSettings({ agent: before })
    }
  })
})
