import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  HelperError,
  isWindowsHelperRunning,
  requestWindowsHelper,
  stopWindowsHelper
} from '../src/main/platform/win/helper'

// Node 脚本带 shebang，只能在 POSIX 机器上直接作为可执行文件拉起；Windows CI 上跳过。
describe.skipIf(process.platform === 'win32')('Windows helper JSON Lines client', () => {
  let dir = ''

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-win-helper-test-'))
    const file = path.join(dir, 'fake-win-helper')
    fs.writeFileSync(
      file,
      `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.cmd === 'fail') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: { code: 'ELEVATED_TARGET', message: 'target is elevated' } }) + '\\n')
    return
  }
  const result = req.cmd === 'ping'
    ? { version: 1, os: 'Windows 11', elevated: false, dpiAware: true, uia: true, helperPath: __filename }
    : { cmd: req.cmd, args: req.args ?? {} }
  process.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\\n')
})
`,
      'utf8'
    )
    fs.chmodSync(file, 0o755)
    process.env['ZHILIAO_WIN_HELPER'] = file
  })

  afterAll(() => {
    stopWindowsHelper()
    delete process.env['ZHILIAO_WIN_HELPER']
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  it('matches responses by id and forwards args', async () => {
    const first = requestWindowsHelper('ping')
    const second = requestWindowsHelper('input.mouse', { x: 10, y: 20 })
    const [ping, mouse] = await Promise.all([
      first as Promise<Record<string, unknown>>,
      second as Promise<Record<string, unknown>>
    ])
    expect(ping.version).toBe(1)
    expect(ping.uia).toBe(true)
    expect(mouse.cmd).toBe('input.mouse')
    expect(mouse.args).toEqual({ x: 10, y: 20 })
    expect(isWindowsHelperRunning()).toBe(true)
  })

  it('turns helper errors into structured HelperError', async () => {
    await expect(requestWindowsHelper('fail')).rejects.toMatchObject<Partial<HelperError>>({
      code: 'ELEVATED_TARGET',
      message: 'target is elevated'
    })
  })
})
