import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

/**
 * Windows 桌面 helper 的 JSON Lines 客户端。
 *
 * 协议：每行一个 {id, cmd, args}；helper 回一行 {id, ok, result|error}。
 * helper 是长驻进程，所有 Windows 的界面感知 / 输入 / 应用切换都走它。
 * 找不到 helper 或它退出时，调用方收到带 code 的错误，由上层降级，不在主进程里崩。
 */

const HELPER_NAME = 'zhiliao-win-helper.exe'
const DEFAULT_TIMEOUT_MS = 10_000

export interface HelperErrorInfo {
  code: string
  message: string
}

export class HelperError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'HelperError'
    this.code = code
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  timer: NodeJS.Timeout
  cmd: string
}

let child: ChildProcessWithoutNullStreams | null = null
let nextId = 1
let shuttingDown = false
const pending = new Map<number, PendingRequest>()
let resolution: string | null | undefined

function candidatePaths(): string[] {
  const out: string[] = []
  const env = process.env['ZHILIAO_WIN_HELPER']
  if (env) out.push(env)
  try {
    if (process.resourcesPath) out.push(path.join(process.resourcesPath, HELPER_NAME))
  } catch {
    /* plain node */
  }
  try {
    const appPath = app.getAppPath()
    if (appPath) out.push(path.join(appPath, 'native', 'bin', HELPER_NAME))
  } catch {
    /* tests / non-Electron */
  }
  out.push(path.join(process.cwd(), 'native', 'bin', HELPER_NAME))
  return [...new Set(out)]
}

export function resolveHelperPath(): string {
  if (resolution !== undefined) return resolution ?? ''
  for (const candidate of candidatePaths()) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        resolution = candidate
        return candidate
      }
    } catch {
      /* ignore */
    }
  }
  resolution = null
  return ''
}

function failAll(code: string, message: string): void {
  for (const [id, request] of pending) {
    clearTimeout(request.timer)
    pending.delete(id)
    request.reject(new HelperError(code, message))
  }
}

function handleLine(line: string): void {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed: {
    id?: number | string
    ok?: boolean
    result?: unknown
    error?: Partial<HelperErrorInfo>
  }
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    console.warn('[知了] Windows helper 返回了无法解析的行：', trimmed.slice(0, 200))
    return
  }
  const id = Number(parsed.id)
  if (!Number.isFinite(id)) return
  const request = pending.get(id)
  if (!request) return
  pending.delete(id)
  clearTimeout(request.timer)
  if (parsed.ok) {
    request.resolve(parsed.result ?? {})
  } else {
    const code = parsed.error?.code || 'FAILED'
    const message = parsed.error?.message || `${request.cmd} 失败`
    request.reject(new HelperError(code, message))
  }
}

function start(): ChildProcessWithoutNullStreams {
  if (child && !child.killed) return child
  const helperPath = resolveHelperPath()
  if (!helperPath) {
    throw new HelperError(
      'HELPER_MISSING',
      `找不到 Windows helper（${HELPER_NAME}）；请确认安装包包含该文件`
    )
  }
  // Keep a local reference typed as a non-null stream; spawn may still emit 'error' async.
  const proc = spawn(helperPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  }) as ChildProcessWithoutNullStreams
  child = proc
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      handleLine(line)
      index = buffer.indexOf('\n')
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk: string) => {
    const text = chunk.trim()
    if (text) console.warn('[知了] win-helper:', text.slice(0, 400))
  })
  proc.on('error', (err) => {
    if (child === proc) child = null
    failAll('HELPER_ERROR', `Windows helper 启动失败：${err.message}`)
  })
  proc.on('close', (code, signal) => {
    if (child === proc) child = null
    failAll(
      'HELPER_EXITED',
      `Windows helper 已退出（${signal ?? code ?? 'unknown'}）；桌面操作暂时不可用`
    )
    if (!shuttingDown) {
      // 下一次请求会重新拉起；这里只留一条日志，避免刷屏
      console.warn('[知了] Windows helper 退出，后续请求会尝试重启')
    }
  })
  return proc
}

export function requestWindowsHelper<T = Record<string, unknown>>(
  cmd: string,
  args: Record<string, unknown> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  if (process.platform !== 'win32' && !process.env['ZHILIAO_WIN_HELPER']) {
    return Promise.reject(new HelperError('UNSUPPORTED', 'Windows helper 只能在 Windows 上使用'))
  }
  let proc: ChildProcessWithoutNullStreams
  try {
    proc = start()
  } catch (err) {
    return Promise.reject(err)
  }

  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new HelperError('TIMEOUT', `${cmd} 超时（${timeoutMs}ms）`))
    }, timeoutMs)
    timer.unref?.()
    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
      cmd
    })
    try {
      proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`)
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(
        new HelperError(
          'HELPER_ERROR',
          `发送给 Windows helper 失败：${err instanceof Error ? err.message : String(err)}`
        )
      )
    }
  })
}

export function isWindowsHelperRunning(): boolean {
  return Boolean(child && !child.killed)
}

export function stopWindowsHelper(): void {
  shuttingDown = true
  const proc = child
  child = null
  failAll('HELPER_STOPPED', '应用正在退出')
  if (proc) {
    try {
      proc.stdin.end()
    } catch {
      /* ignore */
    }
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
  }
}
