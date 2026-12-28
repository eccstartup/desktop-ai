import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

export interface InputSourceSwitchResult {
  ok: boolean
  from?: string
  to?: string
  reason?: string
}

const BINARY = 'zhiliao-input-source'
let resolved = false
let binaryPath = ''

function appPath(): string {
  try {
    const anyApp = app as unknown as { getAppPath?: () => string }
    if (typeof anyApp.getAppPath === 'function') return anyApp.getAppPath()
  } catch {
    /* ignore */
  }
  return ''
}

function resolveBinary(): string {
  if (resolved) return binaryPath
  resolved = true
  const candidates: string[] = []
  const env = process.env['ZHILIAO_INPUT_SOURCE_HELPER']
  if (env) candidates.push(env)
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, BINARY))
  const base = appPath()
  if (base) {
    candidates.push(path.join(base, 'native', 'bin', BINARY))
    candidates.push(path.join(base, '..', 'native', 'bin', BINARY))
    candidates.push(path.join(base, 'Resources', BINARY))
  }
  candidates.push(path.join(process.cwd(), 'native', 'bin', BINARY))
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        binaryPath = candidate
        return candidate
      }
    } catch {
      /* ignore */
    }
  }
  binaryPath = ''
  return ''
}

export function inputSourceHelperPath(): string {
  return resolveBinary()
}

export function parseInputSourceHelperOutput(raw: string): InputSourceSwitchResult {
  try {
    const parsed = JSON.parse(raw.trim()) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') {
      return { ok: false, reason: 'bad-output' }
    }
    const result: InputSourceSwitchResult = { ok: parsed.ok }
    if (typeof parsed.from === 'string') result.from = parsed.from
    if (typeof parsed.to === 'string') result.to = parsed.to
    if (typeof parsed.reason === 'string') result.reason = parsed.reason
    return result
  } catch {
    return { ok: false, reason: 'bad-output' }
  }
}

/**
 * 在非激活面板（type: 'panel'）里，系统不会处理 Caps Lock 的「中英切换」。
 * 页面把 Caps Lock 按键交过来时，用 macOS TIS API 切换当前输入源。
 * 系统设置里显式关掉大写锁定切换时，helper 会返回 caps-lock-switch-disabled。
 */
export function toggleInputSource(): Promise<InputSourceSwitchResult> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({ ok: false, reason: 'unsupported-platform' })
  }
  const helper = resolveBinary()
  if (!helper) return Promise.resolve({ ok: false, reason: 'helper-missing' })
  return new Promise((resolve) => {
    execFile(helper, ['toggle'], { timeout: 2000 }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, reason: 'helper-failed' })
        return
      }
      const result = parseInputSourceHelperOutput(stdout)
      if (!result.ok) {
        console.warn('[知了] Caps Lock 切换输入源未生效：', result.reason ?? 'unknown')
      }
      resolve(result)
    })
  })
}
