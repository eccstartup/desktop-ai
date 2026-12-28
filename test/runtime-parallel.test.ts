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

function textOfMessages(body: { messages?: Array<{ role?: string; content?: unknown }> }): string {
  return (body.messages ?? [])
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
}

describe('parallel subagents', () => {
  it('launches multiple spawn_subagent calls concurrently and aggregates usage', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const childStarts: Record<string, number> = {}
    const childTexts: string[] = []
    // Windows runner 的调度抖动更大；子任务内部等待 200ms，
    // 串行启动的间隔必然超过阈值，并行启动的间隔仍应明显小于阈值。
    const childDelayMs = process.platform === 'win32' ? 200 : 80
    const maxStartSpreadMs = process.platform === 'win32' ? 150 : 60
    let parentRound = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const text = textOfMessages(body)
      const hasTool = (body.messages ?? []).some((m) => m.role === 'tool')
      if (!hasTool && (text.includes('子任务A') || text.includes('子任务B'))) {
        childTexts.push(text)
        const label = text.includes('子任务A') ? 'A' : 'B'
        childStarts[label] = Date.now()
        await new Promise((r) => setTimeout(r, childDelayMs))
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: `call_finish_${label}`, function: { name: 'finish', arguments: `{"summary":"子任务${label}完成"}` } }
                  ]
                }
              }
            ],
            usage: { prompt_tokens: 5, completion_tokens: 2, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 5 }
          }
        ])
      }
      if (!hasTool) {
        parentRound++
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_a',
                      function: {
                        name: 'spawn_subagent',
                        arguments: JSON.stringify({ title: '调研A', taskLabel: '调研A', instructions: '子任务A', mode: 'research' })
                      }
                    },
                    {
                      index: 1,
                      id: 'call_b',
                      function: {
                        name: 'spawn_subagent',
                        arguments: JSON.stringify({ title: '调研B', taskLabel: '调研B', instructions: '子任务B', mode: 'research' })
                      }
                    }
                  ]
                }
              }
            ]
          }
        ])
      }
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_parent_finish', function: { name: 'finish', arguments: '{"summary":"父任务完成"}' } }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    const events: string[] = []
    const offProbe = agentRuntime.onEvent((evt) => { if (String(evt['type']).startsWith('agent:')) events.push(`${Date.now()} ${String(evt['type'])} ${String(evt['name'] ?? evt['subagentId'] ?? '')}`) })
    try {
      const start = await agentRuntime.startTask('父任务', {
        source: 'chat',
        observe: false,
        allowTools: ['spawn_subagent', 'finish'],
        history: [{ role: 'user', text: 'PARENT_PRIVATE_HISTORY_MARKER' }],
        contextNote: 'PARENT_PRIVATE_CONTEXT_MARKER'
      })
      expect(start.taskId).toBeTruthy()
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve(evt)
          }
        })
      })
      expect(done['status']).toBe('done')
      expect(childStarts['A']).toBeTruthy()
      expect(childStarts['B']).toBeTruthy()
      expect(Math.abs(childStarts['A'] - childStarts['B'])).toBeLessThan(maxStartSpreadMs)
      // 子代理只收到自己的 instructions；父任务的对话历史、contextNote 不进子上下文
      expect(childTexts.length).toBe(2)
      expect(childTexts.join('\n')).not.toContain('PARENT_PRIVATE_HISTORY_MARKER')
      expect(childTexts.join('\n')).not.toContain('PARENT_PRIVATE_CONTEXT_MARKER')
      expect(parentRound).toBe(1)
      const usage = done['usage'] as { rounds: number; toolCalls: number }
      // 父任务 2 轮 + 两个子代理各 1 轮
      expect(usage.rounds).toBeGreaterThanOrEqual(4)
      expect(usage.toolCalls).toBeGreaterThanOrEqual(3)
    } finally {
      offProbe()
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
