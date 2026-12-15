import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'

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

function finishStream(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"完成"}' } }
            ]
          }
        }
      ]
    }
  ])
}

async function run(goal: string, allowTools: string[]): Promise<void> {
  const start = await agentRuntime.startTask(goal, {
    source: 'chat',
    observe: false,
    silentDone: true,
    noMemory: true,
    allowTools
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

describe('agent system prompt', () => {
  it('injects research and delegation guidance only when those tools are visible', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const systems: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const system = (body.messages ?? []).find((m) => m.role === 'system')
      systems.push(typeof system?.content === 'string' ? system.content : '')
      return finishStream()
    }) as typeof fetch
    try {
      await run('查一下今天的新闻', ['web_search', 'spawn_subagent', 'finish'])
      expect(systems[0]).toContain('联网查证')
      expect(systems[0]).toContain('并行委派')

      systems.length = 0
      await run('查一下今天的新闻', ['finish'])
      expect(systems[0]).not.toContain('联网查证')
      expect(systems[0]).not.toContain('并行委派')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
