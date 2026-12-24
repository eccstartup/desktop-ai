import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveConfig } from '../src/main/config'
import { resolveModelRole } from '../src/main/config/models'
import { probeProviderModels } from '../src/main/config/probe'
import { streamModel } from '../src/main/agent/model'
import { jevDecide } from '../src/main/judge'
import { getProviderPreset } from '../src/shared/providerPresets'
import { updateConnectionInCatalogFile } from '../vendor/zhiliao-core/src/routerplus/typescript/src/config-file'

const configFile = path.join(os.tmpdir(), `zhiliao-routerplus-${process.pid}-${Date.now()}.json`)
process.env['ZHILIAO_CONFIG_PATH'] = configFile

const catalogFile = process.env['ROUTERPLUS_CONFIG_PATH']!
const savedEnv = {
  main: process.env['DEEPSEEK_API_KEY'],
  anthropic: process.env['ZHILIAO_TEST_ANTHROPIC_KEY'],
  cloudflare: process.env['ZHILIAO_TEST_CLOUDFLARE_KEY'],
  inline: process.env['ZHILIAO_TEST_INLINE_KEY']
}

beforeEach(() => {
  fs.rmSync(configFile, { force: true })
  fs.rmSync(catalogFile, { force: true })
  process.env['DEEPSEEK_API_KEY'] = 'sk-main-test'
  process.env['ZHILIAO_TEST_ANTHROPIC_KEY'] = 'sk-ant-test'
  process.env['ZHILIAO_TEST_CLOUDFLARE_KEY'] = 'cf-test-key'
  process.env['ZHILIAO_TEST_INLINE_KEY'] = 'sk-inline-test'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(() => {
  fs.rmSync(configFile, { force: true })
  fs.rmSync(catalogFile, { force: true })
  const restore = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  restore('DEEPSEEK_API_KEY', savedEnv.main)
  restore('ZHILIAO_TEST_ANTHROPIC_KEY', savedEnv.anthropic)
  restore('ZHILIAO_TEST_CLOUDFLARE_KEY', savedEnv.cloudflare)
  restore('ZHILIAO_TEST_INLINE_KEY', savedEnv.inline)
})

function addProvider(
  id: string,
  provider: Record<string, unknown>,
  role: 'chat' | 'judge',
  model: string
): void {
  const saved = saveConfig({
    models: {
      providers: { [id]: provider },
      roles: { [role]: `${id}/${model}` }
    }
  })
  if (!saved.ok) throw new Error(saved.error)
}

const anthropicSse = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"先看看"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"observe","input":{}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"maxNodes\\": 80}"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n'
].join('')

describe('routerplus model configuration', () => {
  it('adapts the legacy default provider to a routerplus connection at runtime', () => {
    const model = resolveModelRole('chat')
    expect(model.connection.apiStyle).toBe('openai_chat_completions')
    expect(model.connection.url).toBe('https://api.deepseek.com/chat/completions')
    expect(model.apiKey).toBe('sk-main-test')
  })

  it('normalizes a catalog connection without baseUrl and rejects missing URL params', () => {
    addProvider(
      'ant',
      {
        name: 'Anthropic',
        routerplus: { provider: 'anthropic', endpoint: 'api_paygo' },
        apiKeyRef: 'env:ZHILIAO_TEST_ANTHROPIC_KEY',
        models: [{ id: 'claude-sonnet-4-5', tools: true, thinking: true }]
      },
      'chat',
      'claude-sonnet-4-5'
    )
    const model = resolveModelRole('chat')
    expect(model.connection.apiStyle).toBe('anthropic_messages')
    expect(model.connection.endpointId).toBe('api_paygo')
    expect(model.baseUrl).toBe('https://api.anthropic.com')
    expect(model.chatPath).toBe('/v1/messages')
    expect(model.headers['x-api-key']).toBe('sk-ant-test')
    expect(model.thinkingStyle).toBe('auto')

    // Key 已经写进 routerplus Connection Catalog，环境变量变化不再影响它。
    delete process.env['ZHILIAO_TEST_ANTHROPIC_KEY']
    expect(resolveModelRole('chat').apiKey).toBe('sk-ant-test')
    // 把 Catalog 里这条 connection 的 api_key 清空后才会按未配置 Key 处理。
    updateConnectionInCatalogFile(catalogFile, 'ant', { api_key: '' })
    const missingKey = resolveModelRole('chat')
    expect(missingKey.apiKey).toBe('')
    expect(missingKey.headers['x-api-key']).toBeUndefined()
    expect(missingKey.requiresApiKey).toBe(true)
    process.env['ZHILIAO_TEST_ANTHROPIC_KEY'] = 'sk-ant-test'

    const missing = saveConfig({
      models: {
        providers: {
          cf: {
            routerplus: { provider: 'cloudflare' },
            models: []
          }
        }
      }
    })
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('routerplus')
  })

  it('accepts an inline routerplus provider preset as a normalized custom endpoint', () => {
    const inlineProvider = {
      id: 'inline_test',
      display_name: 'Inline Test',
      endpoints: [
        {
          id: 'main',
          base_url: 'https://inline.example.test',
          messages_path: '/v1/chat/completions'
        }
      ],
      auth: {
        type: 'openai_chat_completions_api_key',
        header_name: 'Authorization',
        header_format: 'bearer'
      }
    }
    addProvider(
      'inner',
      {
        routerplus: { provider: inlineProvider },
        apiKeyRef: 'env:ZHILIAO_TEST_INLINE_KEY',
        models: [{ id: 'inner-model', tools: true }]
      },
      'chat',
      'inner-model'
    )
    const model = resolveModelRole('chat')
    expect(model.connection.providerId).toBe('inline_test')
    expect(model.connection.apiStyle).toBe('openai_chat_completions')
    expect(model.baseUrl).toBe('https://inline.example.test')
    expect(model.chatPath).toBe('/v1/chat/completions')
  })

  it('streams Anthropic Messages through routerplus and maps tools, thinking, headers and usage', async () => {
    addProvider(
      'ant',
      {
        routerplus: { provider: 'anthropic' },
        apiKeyRef: 'env:ZHILIAO_TEST_ANTHROPIC_KEY',
        reasoningEffort: 'high',
        models: [
          {
            id: 'claude-sonnet-4-5',
            tools: true,
            thinking: true,
            omitTemperature: true
          }
        ]
      },
      'chat',
      'claude-sonnet-4-5'
    )
    const model = resolveModelRole('chat')
    let captured: { url: string; init: RequestInit } | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        captured = { url: String(url), init: init ?? {} }
        return new Response(anthropicSse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
      })
    )
    const res = await streamModel({
      apiKey: model.apiKey,
      baseUrl: model.baseUrl,
      model: model.modelId,
      messages: [
        { role: 'system', content: '系统提示' },
        { role: 'user', content: '帮我看看' }
      ],
      tools: [
        {
          name: 'observe',
          description: '看一眼屏幕',
          inputSchema: { type: 'object', properties: { maxNodes: { type: 'number' } } }
        }
      ],
      signal: new AbortController().signal,
      connection: model.connection,
      thinking: true,
      thinkingStyle: model.thinkingStyle,
      reasoningEffort: model.reasoningEffort,
      omitTemperature: model.omitTemperature
    })
    expect(res.text).toBe('先看看')
    expect(res.toolCalls).toEqual([{ id: 'toolu_1', name: 'observe', args: { maxNodes: 80 } }])
    expect(res.usage?.promptTokens).toBe(10)
    expect(res.usage?.completionTokens).toBe(20)

    expect(captured?.url).toBe('https://api.anthropic.com/v1/messages')
    const headers = captured?.init.headers as Record<string, string>
    expect(headers['x-api-key']).toBe('sk-ant-test')
    expect(headers['anthropic-version']).toBe('2023-06-01')
    const body = JSON.parse(String(captured?.init.body)) as Record<string, any>
    expect(body.model).toBe('claude-sonnet-4-5')
    expect(body.system).toBe('系统提示')
    expect(body.messages).toEqual([{ role: 'user', content: '帮我看看' }])
    expect(body.tools[0]).toMatchObject({
      name: 'observe',
      description: '看一眼屏幕'
    })
    expect(body.tool_choice).toEqual({ type: 'auto' })
    expect(body.max_tokens).toBe(8192)
    expect(body.stream).toBe(true)
    expect(body.output_config).toEqual({ effort: 'high' })
    expect(body.temperature).toBeUndefined()
  })

  it('uses routerplus discovery with endpoint params and Cloudflare envelope', async () => {
    addProvider(
      'cf',
      {
        routerplus: {
          provider: 'cloudflare',
          endpoint: 'direct',
          params: { account_id: '0123456789abcdef0123456789abcdef' }
        },
        apiKeyRef: 'env:ZHILIAO_TEST_CLOUDFLARE_KEY',
        models: []
      },
      'chat',
      '@cf/openai/gpt-oss-120b'
    )
    let capturedUrl = ''
    let capturedInit: RequestInit | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedInit = init
        return new Response(
          JSON.stringify({
            result: [
              { name: '@cf/openai/gpt-oss-120b', task: { name: 'Text Generation' } },
              { name: '@cf/cloudflare/clef-flash', task: { name: 'Text Generation' } },
              { name: 'embeddings', task: { name: 'Text Embeddings' } }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      })
    )
    const res = await probeProviderModels({ providerId: 'cf' })
    expect(res).toEqual({ ok: true, models: ['@cf/openai/gpt-oss-120b'] })
    expect(capturedUrl).toContain('/accounts/0123456789abcdef0123456789abcdef/ai/')
    expect(capturedUrl).toContain('task=Text%20Generation')
    expect((capturedInit?.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer cf-test-key'
    )
  })

  it('routes non-streaming judge requests through the selected protocol', async () => {
    addProvider(
      'ant',
      {
        routerplus: { provider: 'anthropic' },
        apiKeyRef: 'env:ZHILIAO_TEST_ANTHROPIC_KEY',
        models: [{ id: 'claude-sonnet-4-5', tools: true }]
      },
      'judge',
      'claude-sonnet-4-5'
    )
    let capturedBody: Record<string, unknown> = {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return new Response(
          JSON.stringify({
            id: 'msg_judge',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            content: [
              {
                type: 'text',
                text: '{"answers":{"completed":{"type":"noul","noul":0.9},"state":{"type":"choice","choice":"done","confidence":0.8}}}'
              }
            ],
            stop_reason: 'end_turn',
            usage: { input_tokens: 12, output_tokens: 8 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      })
    )
    const result = await jevDecide('状态', {
      completed: { type: 'noul' },
      state: { type: 'choice', criteria: { done: '完成', loading: '加载中' } }
    })
    expect(result.ok).toBe(true)
    expect(result.answers?.['completed']?.noul).toBe(0.9)
    expect(result.answers?.['state']?.choice).toBe('done')
    expect(result.tokens).toBe(20)
    expect(capturedBody['stream']).toBe(false)
    expect(Array.isArray(capturedBody['messages'])).toBe(true)
  })

  it('ships routerplus catalog presets with endpoint metadata', () => {
    const anthropic = getProviderPreset('anthropic')
    expect(anthropic?.source).toBe('routerplus')
    expect(anthropic?.routerplus?.provider).toBe('anthropic')
    expect(anthropic?.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'claude-opus-5-5' })]))
    const cloudflare = getProviderPreset('cloudflare')
    expect(cloudflare?.routerplus?.endpoints.length).toBeGreaterThan(0)
    expect(cloudflare?.routerplus?.urlParams.map((p) => p.id)).toContain('account_id')
    expect(cloudflare?.routerplus?.urlParams.map((p) => p.id)).toContain('gateway_id')
  })
})
