import { describe, expect, it } from 'vitest'
import { isChatModelReady, type ConfigInfo } from '../src/shared/config'

function info(provider: string, requiresKey: boolean, hasKey: boolean): ConfigInfo {
  return {
    config: { models: { roles: { chat: `${provider}/model` } } },
    providerKeys: [{ provider, requiresKey, hasKey }]
  } as unknown as ConfigInfo
}

describe('first-run setup entry', () => {
  it('is shown until the configured chat provider has a usable key', () => {
    expect(isChatModelReady(info('deepseek', true, false), true)).toBe(false)
    expect(isChatModelReady(info('deepseek', true, true))).toBe(true)
  })

  it('does not use the legacy main key for another provider', () => {
    expect(isChatModelReady(info('custom', true, false), true)).toBe(false)
  })

  it('treats a provider without a key requirement as ready', () => {
    expect(isChatModelReady(info('ollama', false, false))).toBe(true)
  })

  it('falls back to the legacy DeepSeek key when no provider status is available', () => {
    expect(isChatModelReady(undefined, false)).toBe(false)
    expect(isChatModelReady(undefined, true)).toBe(true)
  })
})
