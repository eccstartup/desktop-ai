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

function finish(summary: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${summary}`,
                function: { name: 'finish', arguments: JSON.stringify({ summary: `${summary} 完成` }) }
              }
            ]
          },
          usage: { prompt_tokens: 4, completion_tokens: 2, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 4 }
        }
      ]
    }
  ])
}

function textOfMessages(body: { messages?: Array<{ role?: string; content?: unknown }> }): string {
  return (body.messages ?? [])
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await delay(20)
  }
  throw new Error('waitFor timeout')
}

describe('lane scheduling for agent tasks', () => {
  it('runs multiple chat sessions and collaboration tasks of one identity at the same time', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const starts: Record<string, number> = {}
    const labels = ['CHAT-LANE-A', 'CHAT-LANE-B', 'MISSION-LANE-A', 'MISSION-LANE-B']
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const text = textOfMessages(body)
      const label = labels.find((item) => text.includes(item)) ?? 'unknown'
      starts[label] = Date.now()
      await delay(1200)
      return finish(label)
    }) as typeof fetch
    const done = new Set<string>()
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => {
      events.push(event)
      if (event['type'] === 'agent:done') done.add(String(event['taskId']))
    })
    const common = {
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['finish']
    }
    try {
      const chatA = await agentRuntime.startTask('CHAT-LANE-A', {
        ...common,
        source: 'chat',
        sessionId: 'lane-chat-a'
      })
      const chatB = await agentRuntime.startTask('CHAT-LANE-B', {
        ...common,
        source: 'chat',
        sessionId: 'lane-chat-b'
      })
      const missionA = await agentRuntime.startTask('MISSION-LANE-A', {
        ...common,
        source: 'mission',
        originDesktopKey: 'system'
      })
      const missionB = await agentRuntime.startTask('MISSION-LANE-B', {
        ...common,
        source: 'mission',
        originDesktopKey: 'system'
      })
      const started = [chatA, chatB, missionA, missionB]
      for (const result of started) {
        expect(result.error).toBeUndefined()
        expect(result.queued).toBeUndefined()
        expect(result.taskId).toBeTruthy()
      }
      // 四个任务全部启动完毕时，任何一个都还没有结束。
      expect(done.size).toBe(0)
      await waitFor(() => started.every((result) => done.has(result.taskId)))
      expect(labels.every((label) => starts[label])).toBe(true)
      for (const result of started) {
        expect(events.some((event) => event['type'] === 'agent:start' && event['taskId'] === result.taskId)).toBe(true)
      }
    } finally {
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('keeps a collaboration thread ordered while other threads and chat sessions run in parallel', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const starts: Record<string, number> = {}
    const labels = ['CHAT-LANE-X', 'THREAD-ONE-FIRST', 'THREAD-ONE-SECOND', 'THREAD-TWO']
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const text = textOfMessages(body)
      const label = labels.find((item) => text.includes(item)) ?? 'unknown'
      starts[label] = Date.now()
      await delay(label === 'THREAD-ONE-SECOND' ? 30 : 1200)
      return finish(label)
    }) as typeof fetch
    const done = new Set<string>()
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => {
      events.push(event)
      if (event['type'] === 'agent:done') done.add(String(event['taskId']))
    })
    const common = {
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['finish']
    }
    try {
      const chat = await agentRuntime.startTask('CHAT-LANE-X', {
        ...common,
        source: 'chat',
        sessionId: 'lane-chat-x'
      })
      const threadOneFirst = await agentRuntime.startTask('THREAD-ONE-FIRST', {
        ...common,
        source: 'peer',
        threadId: 'lane-thread-one'
      })
      const threadTwo = await agentRuntime.startTask('THREAD-TWO', {
        ...common,
        source: 'peer',
        threadId: 'lane-thread-two'
      })
      // 同一协作线程的第二条消息排到第一条之后；它不能挤占其它线程或聊天会话。
      const threadOneSecond = await agentRuntime.startTask('THREAD-ONE-SECOND', {
        ...common,
        source: 'peer',
        threadId: 'lane-thread-one',
        delivery: 'queue'
      })
      for (const result of [chat, threadOneFirst, threadTwo]) {
        expect(result.error).toBeUndefined()
        expect(result.queued).toBeUndefined()
      }
      expect(threadOneSecond.error).toBeUndefined()
      expect(threadOneSecond.taskId).toBeTruthy()

      await waitFor(() =>
        [chat, threadOneFirst, threadTwo, threadOneSecond].every((result) => done.has(result.taskId))
      )
      expect(labels.every((label) => starts[label])).toBe(true)
      expect(starts['THREAD-ONE-SECOND'] - starts['THREAD-ONE-FIRST']).toBeGreaterThanOrEqual(1000)
      expect(
        events.some(
          (event) =>
            event['type'] === 'agent:queued' &&
            event['taskId'] === threadOneSecond.taskId &&
            event['delivery'] === 'queue'
        )
      ).toBe(true)
    } finally {
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
