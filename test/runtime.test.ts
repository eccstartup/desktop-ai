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

describe('agent runtime', () => {
  it('runs a tool-loop task to finish and emits done', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[] }
      if (body.tools) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_finish',
                      function: { name: 'finish', arguments: '{"summary":"任务完成，已验证"}' }
                    }
                  ]
                }
              }
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10 }
          }
        ])
      }
      return sse([{ choices: [{ delta: { content: 'ok' } }] }])
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('检查一下这个任务', {
        source: 'watch',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      expect(start.error).toBeUndefined()
      expect(start.taskId).toBeTruthy()
      const done = await new Promise<{ status: string; summary: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve({ status: String(evt['status']), summary: String(evt['summary'] ?? '') })
          }
        })
      })
      expect(done.status).toBe('done')
      expect(done.summary).toContain('任务完成')
      expect(calls).toBeGreaterThanOrEqual(1)
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.status).toBe('done')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
