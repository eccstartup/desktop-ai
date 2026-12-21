import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getProvider, providerToJson } from 'routerplus'
import {
  ensureConfigFile,
  getConfig,
  getConfigWithSharedRouterplus,
  saveConfig
} from '../src/main/config'
import { resolveModelRole } from '../src/main/config/models'
import { getSettings } from '../src/main/store'

const configFile = path.join(os.tmpdir(), `zhiliao-shared-rp-config-${process.pid}-${Date.now()}.json`)
const sharedFile = path.join(os.tmpdir(), `zhiliao-shared-rp-${process.pid}-${Date.now()}.json`)

process.env['ZHILIAO_CONFIG_PATH'] = configFile
process.env['ROUTERPLUS_CONFIG_PATH'] = sharedFile
const originalMainKey = process.env['DEEPSEEK_API_KEY']

function writeShared(value: unknown): void {
  fs.writeFileSync(sharedFile, JSON.stringify(value), 'utf8')
}

function removeShared(): void {
  fs.rmSync(sharedFile, { force: true })
}

describe('shared routerplus connection config', () => {
  beforeEach(() => {
    fs.rmSync(configFile, { force: true })
    removeShared()
    process.env['DEEPSEEK_API_KEY'] = 'sk-main-test'
  })

  afterAll(() => {
    fs.rmSync(configFile, { force: true })
    removeShared()
    if (originalMainKey === undefined) delete process.env['DEEPSEEK_API_KEY']
    else process.env['DEEPSEEK_API_KEY'] = originalMainKey
  })

  it('does nothing when the shared file is missing', () => {
    const { config, sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({ path: sharedFile, exists: false, active: false })
    expect(config.models.roles.chat).toBe(`deepseek/${getSettings().model}`)
    expect(resolveModelRole('chat').apiKey).toBe('sk-main-test')
  })

  it('overrides the same-id provider, API key, endpoint and chat/agent roles', () => {
    writeShared({
      provider: 'deepseek',
      api_key: 'sk-shared-test',
      model: 'deepseek-v4-pro',
      endpoint: 'anthropic_endpoint',
      extra_headers: { 'X-Shared': 'yes' }
    })

    const { config, sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({
      path: sharedFile,
      exists: true,
      active: true,
      provider: 'deepseek',
      model: 'deepseek-v4-pro'
    })

    const provider = config.models.providers.deepseek
    expect(provider.apiKey).toBe('sk-shared-test')
    expect(provider.routerplus).toMatchObject({
      provider: 'deepseek',
      endpoint: 'anthropic_endpoint',
      extraHeaders: { 'X-Shared': 'yes' }
    })
    expect(config.models.roles.chat).toBe('deepseek/deepseek-v4-pro')
    expect(config.models.roles.agent).toBe('deepseek/deepseek-v4-pro')
    expect(config.models.roles.judge).toMatch(/^typesafe\//)
    expect(provider.models.some((m) => m.id === 'deepseek-v4-pro')).toBe(true)

    const chat = resolveModelRole('chat')
    expect(chat.providerId).toBe('deepseek')
    expect(chat.modelId).toBe('deepseek-v4-pro')
    expect(chat.apiKey).toBe('sk-shared-test')
    expect(chat.connection.baseUrl).toBe('https://api.deepseek.com/anthropic')
    expect(chat.connection.messagesPath).toBe('/v1/messages')
    expect(chat.thinkingStyle).toBe('auto')

    // The app's own judge role is untouched.
    const judge = resolveModelRole('judge')
    expect(judge.providerId).toBe('typesafe')
  })

  it('adds a provider that only exists in the shared file', () => {
    writeShared({ provider: 'anthropic', api_key: 'sk-ant-shared', model: 'claude-sonnet-4-6' })

    const { config, sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({ active: true, provider: 'anthropic', model: 'claude-sonnet-4-6' })
    expect(config.models.providers.anthropic.routerplus).toMatchObject({ provider: 'anthropic' })
    expect(config.models.providers.anthropic.apiKey).toBe('sk-ant-shared')
    expect(config.models.providers.anthropic.models.map((m) => m.id)).toContain('claude-sonnet-4-6')
    expect(config.models.roles.chat).toBe('anthropic/claude-sonnet-4-6')

    const chat = resolveModelRole('chat')
    expect(chat.providerId).toBe('anthropic')
    expect(chat.connection.baseUrl).toBe('https://api.anthropic.com')
    expect(chat.apiKey).toBe('sk-ant-shared')

    // The original providers stay available for service roles and the judge.
    expect(config.models.providers.deepseek).toBeDefined()
    expect(resolveModelRole('judge').providerId).toBe('typesafe')
  })

  it('supports an inline provider preset in the shared file', () => {
    const preset = providerToJson(getProvider('deepseek')!)
    writeShared({
      provider: preset,
      api_key: 'sk-inline-shared',
      model: 'deepseek-v4-pro',
      endpoint: 'anthropic_endpoint'
    })

    const { config, sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({ active: true, provider: 'deepseek' })
    expect(config.models.providers.deepseek.routerplus?.provider).toMatchObject({ id: 'deepseek' })
    expect(config.models.providers.deepseek.apiKey).toBe('sk-inline-shared')
    expect(resolveModelRole('chat').apiKey).toBe('sk-inline-shared')
  })

  it('keeps the declared model profile when the shared model already exists', () => {
    const model = getSettings().model
    writeShared({ provider: 'deepseek', api_key: 'sk-shared-test', model })

    const provider = getConfig().models.providers.deepseek
    const profiles = provider.models.filter((m) => m.id === model)
    expect(profiles).toHaveLength(1)
    expect(profiles[0].vision).toBe(true)
  })

  it('ignores an invalid shared file and reports why', () => {
    writeShared({ provider: 'deepseek' }) // api_key is required
    const { config, sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({ exists: true, active: false })
    expect(sharedRouterplus.error).toBeTruthy()
    expect(config.models.roles.chat).toBe(`deepseek/${getSettings().model}`)
    expect(resolveModelRole('chat').apiKey).toBe('sk-main-test')
  })

  it('ignores an unknown provider in the shared file', () => {
    writeShared({ provider: 'not-a-provider', api_key: 'sk-x', model: 'm' })
    const { sharedRouterplus } = getConfigWithSharedRouterplus()
    expect(sharedRouterplus).toMatchObject({ exists: true, active: false })
    expect(sharedRouterplus.error).toContain('not-a-provider')
  })

  it('reads the path from ROUTERPLUS_CONFIG_PATH', () => {
    const other = `${sharedFile}.other.json`
    writeShared({ provider: 'deepseek', api_key: 'sk-shared-test', model: 'deepseek-v4-pro' })
    fs.writeFileSync(
      other,
      JSON.stringify({ provider: 'anthropic', api_key: 'sk-other', model: 'claude-sonnet-4-6' }),
      'utf8'
    )
    const previous = process.env['ROUTERPLUS_CONFIG_PATH']
    process.env['ROUTERPLUS_CONFIG_PATH'] = other
    try {
      const { sharedRouterplus } = getConfigWithSharedRouterplus()
      expect(sharedRouterplus.path).toBe(other)
      expect(sharedRouterplus.provider).toBe('anthropic')
    } finally {
      process.env['ROUTERPLUS_CONFIG_PATH'] = previous
      fs.rmSync(other, { force: true })
    }
  })

  it('never writes shared connection fields into config.json', () => {
    writeShared({ provider: 'deepseek', api_key: 'sk-shared-test', model: 'deepseek-v4-pro' })
    expect(getConfig().models.roles.chat).toBe('deepseek/deepseek-v4-pro')

    const saved = saveConfig({ identity: { name: '测试' } })
    expect(saved.ok).toBe(true)
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      models: { providers: Record<string, Record<string, unknown>>; roles: Record<string, string> }
    }
    expect(raw.models.providers.deepseek.apiKey).toBe('')
    expect(raw.models.providers.deepseek.routerplus).toBeUndefined()
    expect(raw.models.roles.chat).toBe(`deepseek/${getSettings().model}`)
    // The overlay is applied again on read.
    expect(getConfig().models.roles.chat).toBe('deepseek/deepseek-v4-pro')

    fs.rmSync(configFile, { force: true })
    ensureConfigFile()
    const ensured = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
      models: { providers: Record<string, Record<string, unknown>> }
    }
    expect(ensured.models.providers.deepseek.apiKey).toBe('')
    expect(ensured.models.providers.deepseek.routerplus).toBeUndefined()
  })
})
