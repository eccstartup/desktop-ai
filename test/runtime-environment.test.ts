import { describe, expect, it } from 'vitest'
import { AgentRuntime } from '../src/main/agent/runtime'
import { ReplayDesktopEnvironment } from '../src/main/agent/environment'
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

describe('desktop environment seam', () => {
  it('runs the task loop against an injected capture implementation', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const capture: AgentCapture = {
      token: 'fake_token',
      dataUrl: PNG_1X1,
      app: 'Notes',
      title: '测试窗口',
      treeText: 'AXButton 提交订单',
      nodes: [
        {
          id: 1,
          role: 'AXButton',
          title: '提交订单',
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
    const env = new ReplayDesktopEnvironment([capture])
    const runtime = new AgentRuntime(env)
    const original = globalThis.fetch
    let body = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      body = String(init?.body ?? '')
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_finish',
                    function: {
                      name: 'finish',
                      arguments: JSON.stringify({
                        summary: '看到了提交订单',
                        checks: [{ type: 'screen_text', text: '提交订单' }]
                      })
                    }
                  }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('environment seam timeout')), 6000)
      const off = runtime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const start = await runtime.startTask('读取当前窗口', {
        source: 'chat',
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const result = await done
      expect(result['status']).toBe('done')
      expect((result['verification'] as { status?: string } | undefined)?.status).toBe('verified')
      expect(body).toContain('Notes')
      expect(body).toContain('提交订单')
    } finally {
      globalThis.fetch = original
      await runtime.stopAll()
    }
  })
})
