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
          }
        }
      ],
      usage: { prompt_tokens: 4, completion_tokens: 2, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 4 }
    }
  ])
}

describe('foreground task queue', () => {
  it('queues a chat task behind a running task and reports the busy owner', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const starts: Record<string, number> = {}
    const prompts: Record<string, string> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const user = (body.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      const label = user.includes('第一件事') ? 'A' : user.includes('第二件事') ? 'B' : '?'
      starts[label] = Date.now()
      prompts[label] = (body.messages ?? [])
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      if (label === 'A') await new Promise((resolve) => setTimeout(resolve, 350))
      return finish(label)
    }) as typeof fetch
    const queuedEvents: Array<Record<string, unknown>> = []
    const offQueue = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:queued') queuedEvents.push(evt)
    })
    const common = {
      source: 'chat' as const,
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['finish']
    }
    try {
      const first = await agentRuntime.startTask('第一件事', common)
      expect(first.error).toBeUndefined()
      expect(first.queued).toBeUndefined()

      // 不带 delivery 时仍拒绝，并指出是谁占着这个身份。
      const busy = await agentRuntime.startTask('直接插队', common)
      expect(busy.taskId).toBe('')
      expect(busy.error).toContain('当前有任务正在执行')
      expect(busy.busy?.taskId).toBe(first.taskId)
      expect(busy.busy?.goal).toBe('第一件事')

      const second = await agentRuntime.startTask('第二件事', {
        ...common,
        delivery: 'queue'
      })
      expect(second.error).toBeUndefined()
      expect(second.taskId).toBeTruthy()
      expect(second.queued).toBe(true)
      expect(second.position).toBe(1)
      expect(
        queuedEvents.some(
          (evt) =>
            evt['taskId'] === second.taskId &&
            evt['delivery'] === 'queue' &&
            evt['source'] === 'chat'
        )
      ).toBe(true)

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('queue timeout')), 6000)
        let doneCount = 0
        const offDone = agentRuntime.onEvent((evt) => {
          if (
            evt['type'] === 'agent:done' &&
            (evt['taskId'] === first.taskId || evt['taskId'] === second.taskId)
          ) {
            doneCount += 1
            if (doneCount === 2) {
              clearTimeout(timer)
              offDone()
              resolve()
            }
          }
        })
      })
      expect(starts['A']).toBeTruthy()
      expect(starts['B']).toBeTruthy()
      // 排队的任务必须在第一个任务真正结束之后才开始。
      expect(starts['B'] - starts['A']).toBeGreaterThanOrEqual(300)
      // 排队的聊天任务能接着上一个任务的结论；目标本身仍作为用户消息存在。
      expect(prompts['B']).toContain('上一个任务已完成')
      expect(prompts['B']).toContain('第一件事')
    } finally {
      offQueue()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
