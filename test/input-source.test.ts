import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dirs: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function fakeHelper(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-input-source-test-'))
  dirs.push(dir)
  const file = path.join(dir, 'zhiliao-input-source')
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`)
  fs.chmodSync(file, 0o755)
  return file
}

describe.skipIf(process.platform === 'win32')('Caps Lock 输入源切换 helper', () => {
  it('parses helper JSON and rejects malformed output', async () => {
    const { parseInputSourceHelperOutput } = await import('../src/main/input-source')
    expect(parseInputSourceHelperOutput('{"ok":true,"from":"abc","to":"pinyin"}\n')).toEqual({
      ok: true,
      from: 'abc',
      to: 'pinyin'
    })
    expect(parseInputSourceHelperOutput('{"ok":false,"reason":"caps-lock-switch-disabled"}')).toEqual({
      ok: false,
      reason: 'caps-lock-switch-disabled'
    })
    expect(parseInputSourceHelperOutput('not json')).toEqual({ ok: false, reason: 'bad-output' })
    expect(parseInputSourceHelperOutput('{"from":"abc"}')).toEqual({ ok: false, reason: 'bad-output' })
  })

  it('invokes the native helper and returns its switch result', async () => {
    const helper = fakeHelper('echo \'{"ok":true,"from":"com.apple.keylayout.ABC","to":"com.apple.inputmethod.SCIM.ITABC"}\'')
    vi.stubEnv('ZHILIAO_INPUT_SOURCE_HELPER', helper)
    const { toggleInputSource, inputSourceHelperPath } = await import('../src/main/input-source')
    expect(inputSourceHelperPath()).toBe(helper)
    await expect(toggleInputSource()).resolves.toEqual({
      ok: true,
      from: 'com.apple.keylayout.ABC',
      to: 'com.apple.inputmethod.SCIM.ITABC'
    })
  })

  it('passes through a helper refusal (e.g. Caps Lock switch turned off in System Settings)', async () => {
    const helper = fakeHelper('echo \'{"ok":false,"reason":"caps-lock-switch-disabled"}\'')
    vi.stubEnv('ZHILIAO_INPUT_SOURCE_HELPER', helper)
    const { toggleInputSource } = await import('../src/main/input-source')
    await expect(toggleInputSource()).resolves.toEqual({ ok: false, reason: 'caps-lock-switch-disabled' })
  })
})
