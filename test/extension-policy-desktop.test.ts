import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import { desktopExtensionPolicyFor } from '../src/main/extensions/service'
import { dataPath } from '../src/main/store'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-extension-policy-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

const agentId = getMainAgent().id
const file = dataPath('extension-policy.json')

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
})

describe('desktop executable extension permission policy', () => {
  it('keeps the default policy narrow', () => {
    const { policy } = desktopExtensionPolicyFor(agentId)
    expect(policy.scopes.some((scope) => scope.kind === 'command')).toBe(false)
    expect(policy.scopes.some((scope) => scope.kind === 'network')).toBe(false)
    expect(policy.commandAllowlist).toBeUndefined()
    expect(policy.networkPolicy).toBeUndefined()
    expect(policy.autoActivate).toBe(false)
  })

  it('lets the host preauthorize command / network within an explicit allowlist', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        formatVersion: 1,
        preauthorize: { command: true, network: true },
        commandAllowlist: ['node', 'npm test', 'node'],
        networkPolicy: { domains: ['API.example.com', '*.internal.test'] }
      })
    )
    const { policy } = desktopExtensionPolicyFor(agentId)
    expect(policy.scopes.find((scope) => scope.kind === 'command')?.scope).toBe('*')
    expect(policy.scopes.find((scope) => scope.kind === 'network')?.scope).toBe('*')
    expect(policy.commandAllowlist).toEqual(['node', 'npm test'])
    expect(policy.networkPolicy).toEqual({
      domains: ['api.example.com', '*.internal.test']
    })
    // 预授权不改变「安装后默认停用」，用户仍需显式启用。
    expect(policy.autoActivate).toBe(false)
  })

  it('ignores malformed files instead of expanding permissions', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ formatVersion: 1, preauthorize: { command: true, network: true }, networkPolicy: { proxy: 'socks5://127.0.0.1:1080' } })
    )
    const { policy } = desktopExtensionPolicyFor(agentId)
    expect(policy.scopes.some((scope) => scope.kind === 'command')).toBe(false)
    expect(policy.scopes.some((scope) => scope.kind === 'network')).toBe(false)
    expect(policy.networkPolicy).toBeUndefined()
  })
})
