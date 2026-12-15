import { afterAll, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { getSettings, setSettings } from '../src/main/store'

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

function toolCall(id: string, name: string, args: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: args } }]
          }
        }
      ]
    }
  ])
}

async function run(deepPlan = false): Promise<void> {
  const start = await agentRuntime.startTask('查一下这个任务', {
    source: 'chat',
    observe: false,
    silentDone: true,
    noMemory: true,
    deepPlan,
    allowTools: ['update_plan', 'finish']
  })
  expect(start.error).toBeUndefined()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
        clearTimeout(timer)
        off()
        resolve()
      }
    })
  })
}

describe('agent thinking depth', () => {
  afterAll(() => {
    setSettings({ agent: { ...getSettings().agent, thinkingDepth: 'off' } })
  })

  it('maps off / plan / all to the expected per-round thinking flag', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let round = 0
    let thinkingTypes: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { thinking?: { type?: string } }
      thinkingTypes.push(body.thinking?.type ?? 'none')
      round += 1
      return round === 1
        ? toolCall('call_plan', 'update_plan', '{"steps":[{"title":"查资料"}]}')
        : toolCall('call_finish', 'finish', '{"summary":"完成"}')
    }) as typeof fetch
    try {
      for (const [depth, expected] of [
        ['off', ['disabled', 'disabled']],
        ['plan', ['enabled', 'disabled']],
        ['all', ['enabled', 'enabled']]
      ] as const) {
        round = 0
        thinkingTypes = []
        setSettings({ agent: { ...getSettings().agent, thinkingDepth: depth } })
        await run()
        expect(thinkingTypes).toEqual(expected)
      }

      round = 0
      thinkingTypes = []
      setSettings({ agent: { ...getSettings().agent, thinkingDepth: 'off' } })
      await run(true)
      expect(thinkingTypes).toEqual(['enabled', 'disabled'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
