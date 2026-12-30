import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-extension-credentials-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

import {
  clearExtensionCredential,
  credentialValuesByExtensionForAgent,
  listExtensionCredentialStatus,
  setExtensionCredential
} from '../src/main/extensions/credentials'

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
})

describe('desktop extension credential storage', () => {
  it('stores only ciphertext, supports rotation / clear, and exposes only presence status', () => {
    const set = setExtensionCredential('xiaobai', 'ext:demo', 'token', 'sk-secret-value-1')
    expect(set.ok).toBe(true)
    const file = path.join(testData, 'userData', 'extension-credentials.json')
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).not.toContain('sk-secret-value-1')
    expect(raw).not.toContain('sk-secret-value-2')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(listExtensionCredentialStatus('xiaobai', 'ext:demo', ['token'])).toEqual([
      expect.objectContaining({ name: 'token', configured: true })
    ])
    // 状态 / 列表不包含值。
    expect(JSON.stringify(listExtensionCredentialStatus('xiaobai', 'ext:demo', ['token']))).not.toContain(
      'sk-secret-value-1'
    )
    expect(credentialValuesByExtensionForAgent('xiaobai')).toEqual({
      'ext:demo': { token: 'sk-secret-value-1' }
    })
    // 同名凭据按扩展隔离。
    setExtensionCredential('xiaobai', 'ext:other', 'token', 'other-value')
    expect(credentialValuesByExtensionForAgent('xiaobai')['ext:other'].token).toBe('other-value')
    expect(credentialValuesByExtensionForAgent('xiaobai')['ext:demo'].token).toBe('sk-secret-value-1')

    // 轮换覆盖旧密文，不保留旧值。
    expect(setExtensionCredential('xiaobai', 'ext:demo', 'token', 'sk-secret-value-2').ok).toBe(true)
    const rotated = fs.readFileSync(file, 'utf8')
    expect(rotated).not.toContain('sk-secret-value-1')
    expect(credentialValuesByExtensionForAgent('xiaobai')['ext:demo'].token).toBe('sk-secret-value-2')

    // 清除后状态显示未配置，明文映射里没有该扩展。
    expect(clearExtensionCredential('xiaobai', 'ext:demo', 'token').ok).toBe(true)
    expect(listExtensionCredentialStatus('xiaobai', 'ext:demo', ['token'])[0].configured).toBe(false)
    expect(credentialValuesByExtensionForAgent('xiaobai')['ext:demo']).toBeUndefined()
    expect(credentialValuesByExtensionForAgent('xiaobai')['ext:other'].token).toBe('other-value')
  })

  it('rejects empty values and missing names without writing anything', () => {
    expect(setExtensionCredential('xiaobai', 'ext:demo', 'token', '').ok).toBe(false)
    expect(setExtensionCredential('xiaobai', 'ext:demo', ' ', 'value').ok).toBe(false)
    expect(clearExtensionCredential('', 'ext:demo', 'token').ok).toBe(false)
  })
})
