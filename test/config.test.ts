import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getSettings } from '../src/main/store'
import { buildMessages } from '../src/main/prompts'
import { ensureConfigFile, getConfig, saveConfig, setProviderKey } from '../src/main/config'
import { resolveModelRole } from '../src/main/config/models'
import { getPromptSet } from '../src/main/config/prompts'
import { applyToolsConfig } from '../src/main/config/tools'
import { probeProviderModels } from '../src/main/config/probe'
import { PROVIDER_PRESETS } from '../src/shared/providerPresets'
import { ToolRegistry } from '../src/main/agent/tools/registry'

const configFile = path.join(os.tmpdir(), `zhiliao-config-${process.pid}-${Date.now()}.json`)
process.env['ZHILIAO_CONFIG_PATH'] = configFile
const originalMainKey = process.env['DEEPSEEK_API_KEY']
const originalCustomKey = process.env['ZHILIAO_TEST_MODEL_KEY']
const catalogFile = process.env['ROUTERPLUS_CONFIG_PATH']!

function clearConfig(): void {
  fs.rmSync(configFile, { force: true })
  fs.rmSync(catalogFile, { force: true })
}

function context() {
  return {
    taskId: 'task_test',
    goal: '测试',
    signal: new AbortController().signal,
    source: 'chat',
    hooks: {}
  }
}

describe('global configuration', () => {
  beforeEach(() => {
    clearConfig()
    process.env['DEEPSEEK_API_KEY'] = 'sk-main-test'
  })

  afterAll(() => {
    try {
      fs.rmSync(configFile, { force: true })
      fs.rmSync(catalogFile, { force: true })
    } catch {
      /* ignore */
    }
    if (originalMainKey === undefined) delete process.env['DEEPSEEK_API_KEY']
    else process.env['DEEPSEEK_API_KEY'] = originalMainKey
    if (originalCustomKey === undefined) delete process.env['ZHILIAO_TEST_MODEL_KEY']
    else process.env['ZHILIAO_TEST_MODEL_KEY'] = originalCustomKey
  })

  it('keeps the existing behavior when no config file exists', () => {
    const settings = getSettings()
    const config = getConfig()
    const platformName = process.platform === 'win32' ? 'Windows 11' : 'macOS'
    expect(config.identity.name).toBe('知了')
    expect(config.identity.platform).toBe(platformName)
    expect(config.models.roles.chat).toBe(`deepseek/${settings.model}`)
    expect(config.models.roles.agent).toBe(`deepseek/${settings.model}`)
    expect(config.models.roles.asr).toBe('deepseek')

    const model = resolveModelRole('chat')
    expect(model.providerId).toBe('deepseek')
    expect(model.modelId).toBe(settings.model)
    expect(model.baseUrl).toBe(settings.baseUrl)
    expect(model.apiKey).toBe('sk-main-test')
    expect(model.thinkingStyle).toBe('deepseek')
    expect(model.chatPath).toBe('/chat/completions')
    expect(model.capabilities).toEqual({ vision: true, tools: true, thinking: true })
    expect(model.pricing.cacheMissPerMillion).toBe(0.15)

    const prompts = getPromptSet()
    expect(prompts.agentPrompt).toContain(
      `你是「知了」的主进程 Agent，运行在用户自己的 ${platformName} 电脑上`
    )
    expect(prompts.basePrompt).toContain('一只停在用户屏幕顶端的 AI 助手')
    expect(prompts.modes.quick).toContain('这次要「秒懂」')

    const messages = buildMessages({ text: '你好', mode: 'quick', source: 'typed' })
    const system = messages[0].content as string
    expect(system).toContain('一只停在用户屏幕顶端的 AI 助手')
    expect(system).toContain('这次要「秒懂」')
  })

  it('uses spoken-style instructions for voice calls instead of the written outline modes', () => {
    const voice = buildMessages({ text: '你好', mode: 'explain', source: 'voice' })
    const voiceSystem = voice[0].content as string
    expect(voiceSystem).toContain('用户正在用语音和你通话')
    expect(voiceSystem).not.toContain('这次要「讲清楚」')

    const typed = buildMessages({ text: '你好', mode: 'explain', source: 'typed' })
    expect(typed[0].content as string).toContain('这次要「讲清楚」')
  })

  it('adds the end_call marker prompt only while actually in a voice call', () => {
    const inCall = buildMessages({
      text: '你退出吧',
      mode: 'explain',
      source: 'voice',
      voiceCall: true
    })
    expect(inCall[0].content as string).toContain('```end_call')

    const dictation = buildMessages({ text: '你好', mode: 'explain', source: 'voice' })
    expect(dictation[0].content as string).not.toContain('```end_call')
  })

  it('stores only Qwen realtime call params, not connection fields', () => {
    const defaults = getConfig().voiceRealtime
    expect(defaults.model).toBe('qwen-audio-3.1-realtime-flash')
    expect(defaults).toEqual({
      enabled: true,
      model: 'qwen-audio-3.1-realtime-flash',
      voice: '',
      turnDetection: 'smart_turn_v2',
      maxHistoryTurns: 20
    })

    const saved = saveConfig({
      voiceRealtime: {
        enabled: true,
        model: 'qwen-audio-3.1-realtime-plus',
        voice: 'longanqian_v3.1',
        turnDetection: 'server_vad',
        maxHistoryTurns: 30,
        // 旧字段仍然接受但不进 config.json：连接信息属于 routerplus Connection Catalog。
        region: 'singapore',
        workspaceId: 'ws-default'
      }
    })
    expect(saved.ok).toBe(true)
    expect(saved.config?.voiceRealtime).toEqual({
      enabled: true,
      model: 'qwen-audio-3.1-realtime-plus',
      voice: 'longanqian_v3.1',
      turnDetection: 'server_vad',
      maxHistoryTurns: 30
    })
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      voiceRealtime: Record<string, unknown>
    }
    expect(raw.voiceRealtime.region).toBeUndefined()
    expect(raw.voiceRealtime.workspaceId).toBeUndefined()
  })

  it('allows replacing providers and model roles', () => {
    process.env['ZHILIAO_TEST_MODEL_KEY'] = 'sk-custom'
    const saved = saveConfig({
      models: {
        providers: {
          custom: {
            name: 'Custom',
            baseUrl: 'https://example.test/v1/',
            apiKeyRef: 'env:ZHILIAO_TEST_MODEL_KEY',
            thinkingStyle: 'openai',
            paths: { chat: '/chat/completions' },
            models: [
              {
                id: 'my-model',
                tools: true,
                vision: false,
                thinking: true,
                pricing: { cacheHitPerMillion: 1, cacheMissPerMillion: 2, outputPerMillion: 3 }
              }
            ]
          }
        },
        roles: { chat: 'custom/my-model' }
      }
    })
    expect(saved.ok).toBe(true)

    const model = resolveModelRole('chat')
    expect(model.providerId).toBe('custom')
    expect(model.modelId).toBe('my-model')
    expect(model.baseUrl).toBe('https://example.test/v1')
    expect(model.apiKey).toBe('sk-custom')
    // Connection Catalog 的连接经 routerplus 解析协议，thinkingStyle 为自动。
    expect(model.thinkingStyle).toBe('auto')
    expect(model.pricing.outputPerMillion).toBe(3)
    expect(model.capabilities.vision).toBe(false)

    // 服务类角色可以单独换成别的供应商
    saveConfig({ models: { roles: { asr: 'custom' } } })
    const config = getConfig()
    expect(config.models.roles.asr).toBe('custom')
  })

  it('uses provider-scoped keys stored outside config.json', () => {
    const saved = saveConfig({
      models: {
        providers: {
          own: {
            baseUrl: 'https://own.test',
            models: [{ id: 'own-model', tools: true }]
          }
        },
        roles: { agent: 'own/own-model' }
      }
    })
    expect(saved.ok).toBe(true)
    setProviderKey('own', 'sk-own-secret')
    const model = resolveModelRole('agent')
    expect(model.apiKey).toBe('sk-own-secret')
    const raw = fs.readFileSync(configFile, 'utf8')
    expect(raw).not.toContain('sk-own-secret')
  })

  it('lets identity and prompts be overridden with placeholders', () => {
    const saved = saveConfig({
      identity: {
        name: '小知',
        userName: '小明',
        platform: '测试机',
        extraInstructions: '回答最后加一句「可以继续追问」。',
        agentPrompt: '我是{{name}}，运行在{{platform}}，服务{{userName}}。',
        modes: { quick: '两句话说完，叫{{userName}}。' }
      }
    })
    expect(saved.ok).toBe(true)
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Record<string, unknown>
    expect(raw['models']).toBeDefined()
    expect(raw['tools']).toBeDefined()
    expect(raw['params']).toBeDefined()
    expect((raw['identity'] as { name?: string }).name).toBe('小知')

    const prompts = getPromptSet()
    const baseAgentPrompt = '我是小知，运行在测试机，服务小明。\n\n回答最后加一句「可以继续追问」。'
    if (process.platform === 'win32') {
      expect(prompts.agentPrompt.startsWith(baseAgentPrompt)).toBe(true)
      expect(prompts.agentPrompt).toContain('当前是 Windows 平台')
    } else {
      expect(prompts.agentPrompt).toBe(baseAgentPrompt)
    }
    expect(prompts.basePrompt).toContain('你是「小知」')
    expect(prompts.basePrompt).toContain('回答最后加一句「可以继续追问」。')
    expect(prompts.modes.quick).toBe('两句话说完，叫小明。')
    expect(prompts.modes.explain).toContain('**一句话**')

    const messages = buildMessages({ text: '你好', mode: 'quick', source: 'typed' })
    expect(messages[0].content).toContain('两句话说完，叫小明。')
  })

  it('supports disabling, overriding and replacing tools from config', async () => {
    const tools = {
      disabled: ['keep'],
      overrides: { echo: { description: '被覆盖的描述', timeoutMs: 1234 } },
      custom: [
        {
          name: 'my_tool',
          description: '自定义工具',
          inputSchema: { type: 'object', properties: { x: { type: 'number' } } },
          risk: 'safe',
          run: {
            command: process.execPath,
            args: ['-e', 'console.log(JSON.stringify({ ok: true, content: process.env.ZHILIAO_TOOL_ARGS }))']
          }
        },
        {
          name: 'echo',
          description: '替换内置 echo',
          inputSchema: { type: 'object', properties: {} },
          risk: 'safe',
          run: {
            command: process.execPath,
            args: ['-e', 'console.log(JSON.stringify({ ok: true, content: "from custom" }))']
          }
        }
      ]
    }
    const saved = saveConfig({ tools })
    expect(saved.ok).toBe(true)

    const registry = new ToolRegistry()
    registry.register(
      { name: 'echo', title: 'Echo', description: '内置 echo', inputSchema: { type: 'object' }, source: 'builtin', risk: 'safe' },
      async () => ({ ok: true, content: 'from builtin' })
    )
    registry.register(
      { name: 'keep', description: '保留', inputSchema: { type: 'object' }, source: 'builtin', risk: 'safe' },
      async () => ({ ok: true, content: 'keep' })
    )
    applyToolsConfig(registry, getConfig())
    expect(registry.has('keep')).toBe(false)
    expect(registry.list().map((t) => t.name)).toContain('my_tool')
    expect(registry.getSpec('echo')?.description).toBe('替换内置 echo')

    const custom = await registry.execute('my_tool', { x: 1 }, context(), 'call_1')
    expect(custom.ok).toBe(true)
    expect(custom.content).toContain('"x":1')
    const replaced = await registry.execute('echo', {}, context(), 'call_2')
    expect(replaced.content).toBe('from custom')
  })

  it('rejects invalid config without overwriting the current one', () => {
    const before = getConfig()
    const badUrl = saveConfig({
      models: { providers: { bad: { baseUrl: 'ftp://example.test', models: [{ id: 'x' }] } } }
    })
    expect(badUrl.ok).toBe(false)
    expect(badUrl.error).toContain('baseUrl')

    const badRole = saveConfig({ models: { roles: { chat: 'missing/model' } } })
    expect(badRole.ok).toBe(false)
    expect(badRole.error).toContain('不存在的供应商')

    const badTool = saveConfig({
      tools: {
        custom: [
          { name: 'broken', description: 'x', inputSchema: {}, risk: 'safe', run: {} }
        ]
      }
    })
    expect(badTool.ok).toBe(false)
    expect(badTool.error).toContain('run.command')

    expect(getConfig()).toEqual(before)
  })

  it('supports adding providers with an API key directly in the config file', () => {
    const added = saveConfig({
      models: {
        providers: {
          custom: {
            name: 'Custom',
            baseUrl: 'https://custom.test/v1',
            apiKey: 'sk-inline-test',
            models: [{ id: 'm', tools: true }]
          }
        },
        roles: { chat: 'custom/m' }
      }
    })
    expect(added.ok).toBe(true)
    const model = resolveModelRole('chat')
    expect(model.baseUrl).toBe('https://custom.test/v1')
    expect(model.apiKey).toBe('sk-inline-test')

    const file = fs.readFileSync(configFile, 'utf8')
    expect(file).toContain('https://custom.test/v1')
    expect(file).not.toContain('sk-inline-test')
    expect(file).toContain('"providers"')
    expect(file).toContain('"params"')
    // Key / 连接信息在 routerplus Connection Catalog，不在知了 config.json。
    const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8')) as {
      connections: Array<Record<string, unknown>>
    }
    const entry = catalog.connections.find((item) => item.id === 'custom')
    expect(entry).toBeDefined()
    expect(entry?.api_key).toBe('sk-inline-test')
    expect(entry?.provider).toBeDefined()
    expect(entry?.model).toBeUndefined()

    const moved = saveConfig({
      models: { providers: { custom: { baseUrl: 'https://moved.test/v1' } } }
    })
    expect(moved.ok).toBe(true)
    expect(resolveModelRole('chat').baseUrl).toBe('https://moved.test/v1')
  })

  it('writes a full default config file on first run', () => {
    expect(fs.existsSync(configFile)).toBe(false)
    const file = ensureConfigFile()
    expect(file).toBe(configFile)
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      models?: { providers?: Record<string, unknown> }
      identity?: { name?: string }
      tools?: unknown
      params?: unknown
    }
    expect(raw.identity?.name).toBe('知了')
    expect(raw.models?.providers?.deepseek).toBeDefined()
    expect(raw.tools).toBeDefined()
    expect(raw.params).toBeDefined()
  })

  it('supports providers without an API key and model-specific request options', () => {
    const saved = saveConfig({
      models: {
        providers: {
          local: {
            baseUrl: 'http://localhost:11434/v1',
            auth: 'none',
            models: [{ id: 'llama-local', tools: true }]
          },
          reasoning: {
            baseUrl: 'https://reasoning.test/v1',
            apiKey: 'sk-reasoning',
            thinkingStyle: 'openai',
            reasoningEffort: 'high',
            models: [{ id: 'reasoner', tools: true, thinking: true, omitTemperature: true }]
          }
        },
        roles: { chat: 'local/llama-local', agent: 'reasoning/reasoner' }
      }
    })
    expect(saved.ok).toBe(true)

    const local = resolveModelRole('chat')
    expect(local.requiresApiKey).toBe(false)
    expect(local.apiKey).toBe('')
    expect(local.headers.Authorization).toBeUndefined()

    const reasoning = resolveModelRole('agent')
    expect(reasoning.requiresApiKey).toBe(true)
    expect(reasoning.reasoningEffort).toBe('high')
    expect(reasoning.omitTemperature).toBe(true)
  })

  it('lists remote models using the saved provider key without sending it to a new URL', async () => {
    saveConfig({
      models: {
        providers: {
          existing: {
            baseUrl: 'https://existing.test/v1',
            apiKey: 'sk-existing',
            models: [{ id: 'm', tools: true }]
          }
        },
        roles: { chat: 'existing/m' }
      }
    })
    const calls: Array<{ url: string; auth?: string }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url: String(url), auth: headers.Authorization })
      return new Response(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch
    try {
      const res = await probeProviderModels({ providerId: 'existing' })
      expect(res.ok).toBe(true)
      expect(res.models).toEqual(['a-model', 'z-model'])
      expect(calls[0].url).toBe('https://existing.test/v1/models')
      expect(calls[0].auth).toBe('Bearer sk-existing')

      // 即使传了别的 baseUrl，也不能把已保存的 Key 发过去
      const moved = await probeProviderModels({ providerId: 'existing', baseUrl: 'https://evil.test/v1' })
      expect(moved.ok).toBe(true)
      expect(calls[1].url).toBe('https://existing.test/v1/models')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('supports provider and model Responses API protocol overrides', () => {
    const saved = saveConfig({
      models: {
        providers: {
          copilot: {
            baseUrl: 'http://127.0.0.1:4141/v1',
            apiKeyRef: 'provider:copilot',
            auth: 'none',
            thinkingStyle: 'openai',
            protocol: 'responses',
            paths: { responses: '/custom/responses' },
            models: [
              { id: 'gpt-6.3-astra', vision: false, tools: true, thinking: false },
              { id: 'chat-only', protocol: 'chat' }
            ]
          }
        },
        roles: { chat: 'copilot/gpt-6.3-astra', agent: 'copilot/chat-only' }
      }
    })
    expect(saved.ok).toBe(true)

    const chat = resolveModelRole('chat')
    expect(chat.protocol).toBe('responses')
    expect(chat.chatPath).toBe('/chat/completions')
    expect(chat.responsesPath).toBe('/custom/responses')
    expect(chat.requiresApiKey).toBe(false)
    expect(chat.capabilities).toEqual({ vision: false, tools: true, thinking: false })

    const agent = resolveModelRole('agent')
    expect(agent.protocol).toBe('chat')
    expect(agent.chatPath).toBe('/chat/completions')
    expect(agent.responsesPath).toBe('/custom/responses')
  })

  it('ships valid guided provider presets', () => {
    const ids = new Set<string>()
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
      expect(ids.has(preset.id)).toBe(false)
      ids.add(preset.id)
      expect(() => new URL(preset.baseUrl)).not.toThrow()
      expect([...(preset.models.map((m) => m.id))].length).toBe(new Set(preset.models.map((m) => m.id)).size)
      for (const m of preset.models) expect(m.id.trim().length).toBeGreaterThan(0)
    }
    expect(ids.has('openai')).toBe(true)
    expect(ids.has('anthropic')).toBe(true)
    expect(ids.has('ollama')).toBe(true)
  })
})
