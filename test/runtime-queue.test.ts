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

describe('background queue', () => {
  it('runs one background task at a time and queues the next', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const starts: Record<string, number> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const user = (body.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      const label = user.includes('任务A') ? 'A' : user.includes('任务B') ? 'B' : '?'
      starts[label] = Date.now()
      if (label === 'A') await new Promise((r) => setTimeout(r, 80))
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: `call_${label}`, function: { name: 'finish', arguments: `{"summary":"${label} 完成"}` } }
                ]
              }
            }
          ],
          usage: { prompt_tokens: 4, completion_tokens: 2, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 4 }
        }
      ])
    }) as typeof fetch
    try {
      const queued: string[] = []
      const off = agentRuntime.onEvent((evt) => {
        if (evt['type'] === 'agent:queued') queued.push(String(evt['taskId']))
      })
      const a = await agentRuntime.startTask('任务A', {
        source: 'watch',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      const b = await agentRuntime.startTask('任务B', {
        source: 'watch',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      expect(a.error).toBeUndefined()
      expect(b.error).toBeUndefined()
      expect(queued).toContain(b.taskId)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('queue timeout')), 6000)
        let doneCount = 0
        const offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && (evt['taskId'] === a.taskId || evt['taskId'] === b.taskId)) {
            doneCount++
            if (doneCount === 2) {
              clearTimeout(timer)
              offDone()
              resolve()
            }
          }
        })
      })
      off()
      expect(starts['A']).toBeTruthy()
      expect(starts['B']).toBeTruthy()
      expect(starts['B'] - starts['A']).toBeGreaterThanOrEqual(70)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
