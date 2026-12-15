import { describe, expect, it } from 'vitest'
import { streamModel } from '../src/main/agent/model'

function sseResponse(chunks: string[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`))
      }
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('model adapter', () => {
  it('parses streamed native tool calls', async () => {
    const body = sseResponse([
      { choices: [{ delta: { content: '先观察一下' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', function: { name: 'observe', arguments: '{"maxNodes":' } }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: ' 80}' } }]
            }
          }
        ]
      },
      { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 } }
    ])
    const res = await streamModel({
      apiKey: 'sk-test',
      baseUrl: 'http://mock',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'observe', description: 'observe', inputSchema: { type: 'object', properties: {} } }],
      signal: new AbortController().signal,
      fetchImpl: (async () => body) as typeof fetch
    })
    expect(res.text).toBe('先观察一下')
    expect(res.toolCalls).toHaveLength(1)
    expect(res.toolCalls[0]).toMatchObject({ id: 'call_1', name: 'observe', args: { maxNodes: 80 } })
    expect(res.usage?.promptTokens).toBe(100)
  })

  it('falls back to actions JSON when tools are rejected', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'tools unsupported' } }), { status: 400 })
      }
      return sseResponse([
        { choices: [{ delta: { content: '```actions\n[{"action":"wait","ms":100}]\n```' } }] }
      ])
    }) as typeof fetch
    const res = await streamModel({
      apiKey: 'sk-test',
      baseUrl: 'http://mock',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'wait', description: 'wait', inputSchema: { type: 'object', properties: {} } }],
      signal: new AbortController().signal,
      fetchImpl
    })
    expect(calls).toBe(2)
    expect(res.nativeFallback).toBe(true)
    expect(res.text).toContain('actions')
  })

  it('supports openai reasoning effort and omitting temperature', async () => {
    let body: Record<string, unknown> = {}
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return sseResponse([{ choices: [{ delta: { content: 'ok' } }] }])
    }) as typeof fetch

    const base = {
      apiKey: 'sk-test',
      baseUrl: 'http://mock',
      model: 'reasoner',
      messages: [{ role: 'user' as const, content: 'hi' }],
      signal: new AbortController().signal,
      thinkingStyle: 'openai' as const,
      omitTemperature: true,
      reasoningEffort: 'high',
      fetchImpl
    }
    const res = await streamModel({ ...base, thinking: true })
    expect(res.text).toBe('ok')
    expect(body['reasoning_effort']).toBe('high')
    expect(body['temperature']).toBeUndefined()

    await streamModel({ ...base, thinking: false })
    expect(body['reasoning_effort']).toBeUndefined()
    expect(body['temperature']).toBeUndefined()
  })
})
