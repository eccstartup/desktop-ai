import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureConfigFile,
  getConfig,
  getConfigWithConnectionCatalog,
  saveConfig,
  setProviderKey
} from '../src/main/config'
import { resolveModelRole } from '../src/main/config/models'
import {
  configureRealtimeConnection,
  connectionCatalogPath,
  loadConnectionCatalog,
  setConnectionCatalogApiKey,
  syncConnectionCatalogFromTemplate
} from '../src/main/config/connectionCatalog'
import { realtimeInfo } from '../src/main/voiceRealtime'
import { writeConnectionCatalogFile } from '../vendor/zhiliao-core/src/routerplus/typescript/src/config-file'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-connection-catalog-'))
const configFile = path.join(dir, 'zhiliao-config.json')
const catalogFile = path.join(dir, 'routerplus', 'config.json')
const legacyFile = path.join(dir, 'routerplus', 'connection.json')

process.env['ZHILIAO_CONFIG_PATH'] = configFile
process.env['ROUTERPLUS_CONFIG_PATH'] = catalogFile
const originalMainKey = process.env['DEEPSEEK_API_KEY']
const originalJevKey = process.env['JEVMODEL_API_KEY']

function writeCatalog(entries: unknown[]): void {
  fs.mkdirSync(path.dirname(catalogFile), { recursive: true })
  writeConnectionCatalogFile(catalogFile, entries)
}

function writeRawConfig(
  models: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): void {
  fs.mkdirSync(path.dirname(configFile), { recursive: true })
  fs.writeFileSync(
    configFile,
    JSON.stringify({ version: 1, identity: {}, models, tools: {}, params: {}, ...extra }),
    'utf8'
  )
}

describe('routerplus Connection Catalog integration', () => {
  beforeEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    process.env['DEEPSEEK_API_KEY'] = 'sk-main-test'
    process.env['JEVMODEL_API_KEY'] = 'sk-jev-test'
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    if (originalMainKey === undefined) delete process.env['DEEPSEEK_API_KEY']
    else process.env['DEEPSEEK_API_KEY'] = originalMainKey
    if (originalJevKey === undefined) delete process.env['JEVMODEL_API_KEY']
    else process.env['JEVMODEL_API_KEY'] = originalJevKey
  })

  it('loads every connection and lets roles pick different keys for the same provider', () => {
    writeCatalog([
      { id: 'deepseek-personal', provider: 'deepseek', endpoint: 'anthropic_endpoint', api_key: 'sk-a' },
      { id: 'deepseek-work', provider: 'deepseek', endpoint: 'anthropic_endpoint', api_key: 'sk-b' },
      { id: 'anthropic', provider: 'anthropic', api_key: '' }
    ])
    writeRawConfig({
      providers: {},
      roles: {
        chat: 'deepseek-personal/deepseek-flash',
        agent: 'deepseek-work/deepseek-flash'
      }
    })

    const { config, connectionCatalog } = getConfigWithConnectionCatalog()
    expect(connectionCatalog).toMatchObject({ path: catalogFile, exists: true, active: true, count: 3 })
    expect(config.models.providers['deepseek-personal'].apiKey).toBe('sk-a')
    expect(config.models.providers['deepseek-work'].apiKey).toBe('sk-b')
    expect(config.models.providers['deepseek-personal'].apiKeyRef).toBe('catalog')
    expect(config.models.providers.anthropic.apiKey).toBe('')
    // 没有模型清单 metadata 的连接也能被 roles 直接引用。
    expect(config.models.roles.chat).toBe('deepseek-personal/deepseek-flash')

    const chat = resolveModelRole('chat')
    expect(chat.providerId).toBe('deepseek-personal')
    expect(chat.apiKey).toBe('sk-a')
    expect(chat.connection.baseUrl).toBe('https://api.deepseek.com/anthropic')

    const agent = resolveModelRole('agent')
    expect(agent.providerId).toBe('deepseek-work')
    expect(agent.apiKey).toBe('sk-b')
    expect(agent.modelId).toBe('deepseek-flash')
  })

  it('treats an empty catalog key as missing instead of falling back to the old encrypted key', () => {
    writeCatalog([{ id: 'deepseek', provider: 'deepseek', api_key: '' }])

    const model = resolveModelRole('chat')
    expect(model.apiKey).toBe('')
    expect(model.requiresApiKey).toBe(true)
    expect(model.providerId).toBe('deepseek')

    expect(setConnectionCatalogApiKey('deepseek', 'sk-catalog-test')).toBe(true)
    expect(resolveModelRole('chat').apiKey).toBe('sk-catalog-test')
  })

  it('writes provider connection edits into the catalog and keeps keys out of config.json', () => {
    const saved = saveConfig({
      models: {
        providers: {
          custom: {
            name: 'Custom',
            baseUrl: 'https://custom.test/v1',
            apiKey: 'sk-inline-test',
            thinkingStyle: 'openai',
            models: [{ id: 'custom-model', tools: true }]
          }
        },
        roles: { chat: 'custom/custom-model' }
      }
    })
    expect(saved.ok).toBe(true)

    const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8')) as {
      connections: Array<Record<string, unknown>>
    }
    const entry = catalog.connections.find((item) => item.id === 'custom')
    expect(entry).toBeDefined()
    expect(entry?.api_key).toBe('sk-inline-test')
    expect(entry?.provider).toEqual(expect.any(Object))
    expect(entry?.model).toBeUndefined()

    const rawConfig = fs.readFileSync(configFile, 'utf8')
    expect(rawConfig).not.toContain('sk-inline-test')
    expect(rawConfig).not.toContain('"routerplus"')

    expect(resolveModelRole('chat').apiKey).toBe('sk-inline-test')
    expect(resolveModelRole('chat').baseUrl).toBe('https://custom.test/v1')

    // 供应商密钥编辑走 Connection Catalog。
    expect(setProviderKey('custom', 'sk-rotated').ok).toBe(true)
    const rotated = JSON.parse(fs.readFileSync(catalogFile, 'utf8')) as {
      connections: Array<Record<string, unknown>>
    }
    expect(rotated.connections.find((item) => item.id === 'custom')?.api_key).toBe('sk-rotated')
    expect(resolveModelRole('chat').apiKey).toBe('sk-rotated')
    expect(fs.readFileSync(configFile, 'utf8')).not.toContain('sk-rotated')
  })

  it('migrates the old config.json + single connection.json into a Connection Catalog', () => {
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true })
    fs.writeFileSync(
      legacyFile,
      JSON.stringify({ provider: 'deepseek', api_key: 'sk-shared-test', model: 'deepseek-flash' }),
      'utf8'
    )
    writeRawConfig({
      providers: {
        deepseek: {
          id: 'deepseek',
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com',
          apiKeyRef: 'main',
          thinkingStyle: 'deepseek',
          paths: { chat: '/chat/completions' },
          models: [{ id: 'deepseek-flash', tools: true, vision: true, thinking: true }]
        },
        typesafe: {
          id: 'typesafe',
          name: 'TypeSafe Jev',
          baseUrl: 'https://api.typesafe.ai',
          apiKeyRef: 'jev',
          paths: { judge: '/v1/systemone' },
          models: [{ id: 'jev-latest' }]
        }
      },
      roles: {
        chat: 'deepseek/deepseek-flash',
        agent: 'deepseek/deepseek-flash',
        judge: 'typesafe/jev-latest',
        asr: 'deepseek'
      }
    })

    ensureConfigFile()

    const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8')) as {
      connections: Array<Record<string, unknown>>
    }
    expect(catalog.connections.map((item) => item.id).sort()).toEqual([
      'deepseek',
      'qwen-realtime',
      'typesafe'
    ])
    const deepseek = catalog.connections.find((item) => item.id === 'deepseek')
    expect(deepseek?.api_key).toBe('sk-shared-test')
    expect(deepseek?.provider).toBe('deepseek')
    expect(deepseek?.model).toBeUndefined()
    const typesafe = catalog.connections.find((item) => item.id === 'typesafe')
    expect(typesafe?.api_key).toBe('sk-jev-test')

    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      models: { providers: Record<string, Record<string, unknown>> }
    }
    expect(raw.models.providers.deepseek.apiKey).toBeUndefined()
    expect(raw.models.providers.deepseek.apiKeyRef).toBeUndefined()
    expect(raw.models.providers.deepseek.routerplus).toBeUndefined()
    expect(raw.models.providers.deepseek.models).toBeDefined()

    const chat = resolveModelRole('chat')
    expect(chat.providerId).toBe('deepseek')
    expect(chat.modelId).toBe('deepseek-flash')
    expect(chat.apiKey).toBe('sk-shared-test')
    expect(chat.connection.baseUrl).toBe('https://api.deepseek.com/anthropic')
    expect(resolveModelRole('judge').apiKey).toBe('sk-jev-test')
    expect(fs.existsSync(legacyFile)).toBe(false)
    expect(fs.existsSync(`${legacyFile}.bak`)).toBe(true)
  })

  it('can append the built-in common model API template without overwriting existing connections', () => {
    writeCatalog([{ id: 'deepseek', provider: 'deepseek', api_key: 'sk-mine' }])
    const added = syncConnectionCatalogFromTemplate()
    expect(added).toBeGreaterThan(20)
    const entries = loadConnectionCatalog().entries ?? []
    expect(entries.length).toBe(added + 1)
    expect(entries.find((entry) => entry.id === 'deepseek')?.apiKey).toBe('sk-mine')
    expect(entries.some((entry) => entry.id === 'deepseek-anthropic_endpoint')).toBe(true)
    expect(entries.every((entry) => entry.id === 'deepseek' || entry.apiKey === '')).toBe(true)
    expect(syncConnectionCatalogFromTemplate()).toBe(0)
    expect(connectionCatalogPath()).toBe(catalogFile)
  })

  it('migrates legacy voiceRealtime region / workspace / key into the qwen-realtime connection', () => {
    writeRawConfig(
      { providers: {}, roles: {} },
      {
        voiceRealtime: {
          enabled: true,
          model: 'qwen-audio-3.1-realtime-plus',
          region: 'singapore',
          workspaceId: 'ws-legacy',
          voice: 'longanqian_v3.1',
          turnDetection: 'server_vad',
          maxHistoryTurns: 30
        }
      }
    )
    // 旧版把 qwen-realtime 的 API Key 存在加密的 provider 密钥表里。
    expect(setProviderKey('qwen-realtime', 'sk-realtime-test').ok).toBe(true)
    ensureConfigFile()

    const entry = loadConnectionCatalog().entries?.find((item) => item.id === 'qwen-realtime')
    expect(entry?.provider).toBe('qianwen')
    expect(entry?.endpoint).toBe('realtime_singapore')
    expect(entry?.apiKey).toBe('sk-realtime-test')
    expect(entry?.extraHeaders?.['X-DashScope-WorkSpace']).toBe('ws-legacy')

    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      voiceRealtime: Record<string, unknown>
    }
    expect(raw.voiceRealtime).toMatchObject({
      enabled: true,
      model: 'qwen-audio-3.1-realtime-plus',
      voice: 'longanqian_v3.1',
      turnDetection: 'server_vad',
      maxHistoryTurns: 30
    })
    expect(raw.voiceRealtime.region).toBeUndefined()
    expect(raw.voiceRealtime.workspaceId).toBeUndefined()

    const info = realtimeInfo()
    expect(info).toMatchObject({
      connectionId: 'qwen-realtime',
      ready: true,
      hasKey: true,
      endpointId: 'realtime_singapore',
      workspaceId: 'ws-legacy'
    })
    expect(info.url).toBe(
      'wss://ap-southeast-1.maas.qianwenaiapi.com/api-ws/v1/realtime?model=qwen-audio-3.1-realtime-plus'
    )
    expect(info.models).toContain('qwen-audio-3.1-realtime-flash')
  })

  it('updates the qwen-realtime connection endpoint and workspace in routerplus, not config.json', () => {
    writeCatalog([
      {
        id: 'qwen-realtime',
        label: 'Qwen 实时语音',
        provider: 'qianwen',
        endpoint: 'realtime_beijing',
        api_key: 'sk-realtime-test',
        extra_headers: {}
      }
    ])
    writeRawConfig({ providers: {}, roles: {} })

    expect(configureRealtimeConnection({ endpoint: 'realtime_singapore', workspaceId: 'ws-9' })).toEqual({
      ok: true
    })
    const entry = loadConnectionCatalog().entries?.find((item) => item.id === 'qwen-realtime')
    expect(entry?.endpoint).toBe('realtime_singapore')
    expect(entry?.extraHeaders?.['X-DashScope-WorkSpace']).toBe('ws-9')

    const info = realtimeInfo()
    expect(info.ready).toBe(true)
    expect(info.endpointId).toBe('realtime_singapore')
    expect(info.endpointLabel).toContain('新加坡')
    expect(info.url).toContain('wss://ap-southeast-1.maas.qianwenaiapi.com/api-ws/v1/realtime')
    expect(info.models).toContain('qwen-audio-3.1-realtime-flash')
    expect(info.endpoints.map((item) => item.id)).toEqual([
      'realtime_beijing',
      'realtime_singapore'
    ])

    expect(configureRealtimeConnection({ workspaceId: '' }).ok).toBe(true)
    const cleared = loadConnectionCatalog().entries?.find((item) => item.id === 'qwen-realtime')
    expect(Object.keys(cleared?.extraHeaders ?? {})).toEqual([])

    // 只有 qwen_realtime 的 WebSocket 端点可以选，对话端点会被拒绝。
    const bad = configureRealtimeConnection({ endpoint: 'chat_beijing' })
    expect(bad.ok).toBe(false)
    expect(
      loadConnectionCatalog().entries?.find((item) => item.id === 'qwen-realtime')?.endpoint
    ).toBe('realtime_singapore')
    expect(fs.readFileSync(configFile, 'utf8')).not.toContain('X-DashScope-WorkSpace')
  })

  it('reports a missing key / missing connection without using legacy plaintext paths', () => {
    writeCatalog([
      {
        id: 'qwen-realtime',
        provider: 'qianwen',
        endpoint: 'realtime_beijing',
        api_key: ''
      }
    ])
    writeRawConfig({ providers: {}, roles: {} })
    const noKey = realtimeInfo()
    expect(noKey.ready).toBe(false)
    expect(noKey.hasKey).toBe(false)
    expect(noKey.error).toBe('还没有设置千问实时语音 API Key')
    expect(noKey.url).toBe(
      'wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/realtime?model=qwen-audio-3.1-realtime-flash'
    )

    fs.rmSync(catalogFile, { force: true })
    const missing = realtimeInfo()
    expect(missing.ready).toBe(false)
    expect(missing.error).toContain('qwen-realtime')
  })

  it('reports an invalid catalog without breaking config.json resolution', () => {
    fs.mkdirSync(path.dirname(catalogFile), { recursive: true })
    fs.writeFileSync(catalogFile, '{ not json', 'utf8')
    const { config, connectionCatalog } = getConfigWithConnectionCatalog()
    expect(connectionCatalog).toMatchObject({ exists: true, active: false })
    expect(connectionCatalog.error).toBeTruthy()
    // 没有 Catalog 时继续用 old config.json 的默认值（含 apiKeyRef main）。
    expect(getConfig().models.roles.chat).toBe('deepseek/deepseek-flash')
    expect(config.models.providers.deepseek.apiKeyRef).toBe('main')
  })
})
