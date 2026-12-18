import { describe, expect, it, vi } from 'vitest'
import { streamChat } from '../src/main/deepseek'
import { streamModel } from '../src/main/agent/model'
import { toResponsesInput } from '../src/main/responses'

function sse(events: Array<Record<string, unknown>>): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          enc.encode(`event: ${String(event['type'] ?? 'message')}\ndata: ${JSON.stringify(event)}\n\n`)
        )
      }
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function completed(
  output: Array<Record<string, unknown>>,
  usage = { input_tokens: 100, output_tokens: 20 }
): Record<string, unknown> {
  return { type: 'response.completed', response: { output, usage } }
}

describe('Responses API transport', () => {
  it('streams plain chat through /responses and reads Responses usage', async () => {
    const deltas: string[] = []
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      expect(String(url)).toBe('http://mock/v1/responses')
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      expect(body['model']).toBe('gpt-6.3-astra')
      expect(body['stream']).toBe(true)
      expect(body['messages']).toBeUndefined()
      expect(Array.isArray(body['input'])).toBe(true)
      expect(body['temperature']).toBeUndefined()
      expect((init?.headers as Record<string, string>)['Authorization']).toBeUndefined()
      return sse([
        { type: 'response.output_text.delta', delta: '你' },
        { type: 'response.output_text.delta', delta: '好' },
        completed(
          [{ type: 'message', content: [{ type: 'output_text', text: '你好' }] }],
          { input_tokens: 12, output_tokens: 3, input_tokens_details: { cached_tokens: 5 } }
        )
      ])
    })
    const res = await streamChat({
      apiKey: '',
      baseUrl: 'http://mock/v1',
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
      headers: {},
      protocol: 'responses',
      chatPath: '/responses',
      thinkingStyle: 'openai',
      thinking: false,
      omitTemperature: true,
      onDelta: (text) => deltas.push(text),
      fetchImpl: fetchMock as typeof fetch
    })
    expect(deltas).toEqual(['你', '好'])
    expect(res.text).toBe('你好')
    expect(res.usage).toMatchObject({
      promptTokens: 12,
      completionTokens: 3,
      cacheHitTokens: 5
    })
  })

  it('falls back to Responses when the gateway rejects /chat/completions for the model', async () => {
    const urls: string[] = []
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url)
      urls.push(target)
      if (target.endsWith('/chat/completions')) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'model "gpt-6.3-astra" is not accessible via the /chat/completions endpoint',
              code: 'unsupported_api_for_model'
            }
          }),
          { status: 400 }
        )
      }
      return sse([
        { type: 'response.output_text.delta', delta: 'ok' },
        completed([{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }])
      ])
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const res = await streamChat({
        apiKey: 'sk-test',
        baseUrl: 'http://mock/v1',
        model: 'gpt-6.3-astra',
        messages: [{ role: 'user', content: 'hi' }],
        signal: new AbortController().signal,
        thinkingStyle: 'openai',
        omitTemperature: true
      })
      expect(urls).toEqual(['http://mock/v1/chat/completions', 'http://mock/v1/responses'])
      expect(res.text).toBe('ok')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('streams tool calls and converts tool history for Responses', async () => {
    let requestBody: Record<string, unknown> = {}
    let requestUrl = ''
    const fetchMock = (async (url: unknown, init?: RequestInit) => {
      requestUrl = String(url)
      requestBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return sse([
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'observe', arguments: '' }
        },
        {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          output_index: 0,
          delta: '{"maxNodes":'
        },
        {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          output_index: 0,
          delta: '80}'
        },
        {
          type: 'response.output_item.done',
          output_index: 0,
          item: {
            type: 'function_call',
            id: 'fc_1',
            call_id: 'call_1',
            name: 'observe',
            arguments: '{"maxNodes":80}'
          }
        },
        completed([
          {
            type: 'function_call',
            id: 'fc_1',
            call_id: 'call_1',
            name: 'observe',
            arguments: '{"maxNodes":80}'
          }
        ])
      ])
    }) as typeof fetch

    const res = await streamModel({
      apiKey: '',
      baseUrl: 'http://mock/v1',
      model: 'gpt-6.3-astra',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '看一下' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_prev',
              type: 'function',
              function: { name: 'observe', arguments: '{"maxNodes":10}' }
            }
          ]
        },
        { role: 'tool', tool_call_id: 'call_prev', name: 'observe', content: '页面内容' }
      ],
      tools: [
        { name: 'observe', description: 'observe', inputSchema: { type: 'object', properties: {} } }
      ],
      signal: new AbortController().signal,
      headers: {},
      protocol: 'responses',
      chatPath: '/responses',
      fetchImpl: fetchMock
    })

    expect(requestUrl).toBe('http://mock/v1/responses')
    expect(requestBody['messages']).toBeUndefined()
    expect(requestBody['tools']).toEqual([
      { type: 'function', name: 'observe', description: 'observe', parameters: { type: 'object', properties: {} } }
    ])
    expect(requestBody['tool_choice']).toBe('auto')
    const input = requestBody['input'] as Array<Record<string, unknown>>
    expect(input).toContainEqual({ role: 'system', content: 'sys' })
    expect(input).toContainEqual({
      type: 'function_call',
      call_id: 'call_prev',
      name: 'observe',
      arguments: '{"maxNodes":10}'
    })
    expect(input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call_prev',
      output: '页面内容'
    })
    expect(res.toolCalls).toEqual([{ id: 'call_1', name: 'observe', args: { maxNodes: 80 } }])
    expect(res.usage).toMatchObject({ promptTokens: 100, completionTokens: 20 })
  })

  it('retries Responses without temperature when the model rejects sampling params', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      bodies.push(body)
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'temperature is not supported with this model' } }),
          { status: 400 }
        )
      }
      return sse([
        { type: 'response.output_text.delta', delta: 'ok' },
        completed([{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }])
      ])
    })
    const res = await streamChat({
      apiKey: '',
      baseUrl: 'http://mock/v1',
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
      headers: {},
      protocol: 'responses',
      chatPath: '/responses',
      thinkingStyle: 'openai',
      thinking: false,
      fetchImpl: fetchMock as typeof fetch
    })
    expect(bodies).toHaveLength(2)
    expect(bodies[0]['temperature']).toBe(0.6)
    expect(bodies[1]['temperature']).toBeUndefined()
    expect(res.text).toBe('ok')
  })

  it('converts image content parts to Responses input parts', () => {
    expect(
      toResponsesInput([
        {
          role: 'user',
          content: [
            { type: 'text', text: '看图' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,xx' } }
          ]
        }
      ])
    ).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '看图' },
          { type: 'input_image', image_url: 'data:image/png;base64,xx' }
        ]
      }
    ])
  })
})
