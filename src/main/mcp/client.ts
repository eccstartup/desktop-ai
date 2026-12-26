import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import { IS_WINDOWS } from '../platform'

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; [k: string]: unknown }
}

export interface McpContent {
  type: string
  text?: string
  data?: string
  mimeType?: string
  resource?: { uri?: string; text?: string; blob?: string }
}

export interface McpToolCallResult {
  content?: McpContent[]
  isError?: boolean
}

export interface McpAuthProvider {
  token(): Promise<string | undefined>
  refresh(): Promise<string | undefined>
}

export interface McpServerConfig {
  type?: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** stdio Server 的工作目录（Agent Plugins 的 cwd 字段） */
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  tools?: { allow?: string[]; deny?: string[]; confirm?: string[] }
  /** 工具暴露策略：auto 按总数阈值；direct 始终直接声明；deferred 通过 tool_search 发现 */
  exposure?: 'auto' | 'direct' | 'deferred'
  /** 远程 MCP 的 OAuth 配置 */
  oauth?: {
    clientId?: string
    clientSecret?: string
    callbackPort?: number
    scope?: string
    clientName?: string
    authServerMetadataUrl?: string
  }
  timeoutMs?: number
}

const execFileAsync = promisify(execFile)

async function resolveCommand(cmd: string): Promise<string> {
  if (!cmd) return cmd
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) return cmd
  if (IS_WINDOWS) {
    try {
      const out = await execFileAsync('where.exe', [cmd], { timeout: 3000 })
      const found = out.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && fsExists(line))
      if (found) return found
    } catch {
      /* 下面用常见目录兜底 */
    }
    const dirs = [
      process.env['APPDATA'] ? path.join(process.env['APPDATA'], 'npm') : '',
      process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'Programs') : '',
      process.env['ProgramFiles'] || '',
      process.env['SystemRoot'] ? path.join(process.env['SystemRoot'], 'System32') : ''
    ].filter(Boolean)
    for (const dir of dirs) {
      for (const ext of ['.exe', '.cmd', '.bat', '']) {
        const candidate = path.join(dir, `${cmd}${ext}`)
        if (fsExists(candidate)) return candidate
      }
    }
    return cmd
  }
  try {
    const out = await execFileAsync('/bin/zsh', ['-lc', `command -v ${JSON.stringify(cmd)}`], {
      timeout: 3000
    })
    const found = out.stdout.trim().split('\n').pop()
    if (found) return found
  } catch {
    /* ignore */
  }
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  for (const dir of extra) {
    const candidate = `${dir}/${cmd}`
    try {
      const fs = await import('node:fs')
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* ignore */
    }
  }
  return cmd
}

function fsExists(file: string): boolean {
  try {
    return fs.existsSync(file)
  } catch {
    return false
  }
}

export class McpClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private sessionId: string | undefined
  private closed = false
  onToolsChanged?: () => void
  onClose?: (error: Error) => void

  isClosed(): boolean {
    return this.closed
  }

  constructor(
    private config: McpServerConfig,
    private auth?: McpAuthProvider
  ) {}

  private isHttp(): boolean {
    return this.config.type === 'http' || Boolean(this.config.url && !this.config.command)
  }

  private timeoutMs(): number {
    return this.config.timeoutMs ?? 60_000
  }

  async connect(): Promise<void> {
    this.closed = false
    try {
      await this.connectInner()
    } catch (err) {
      // 握手失败/超时时清理可能已经拉起的子进程，避免重试时泄漏
      await this.close()
      throw err
    }
  }

  private async connectInner(): Promise<void> {
    if (this.isHttp()) {
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'zhiliao', version: '0.8.2' }
      })
      await this.notify('notifications/initialized', {})
      return
    }
    const command = await resolveCommand(this.config.command ?? '')
    if (!command) throw new Error('MCP 服务器缺少 command')
    const env = { ...process.env, ...(this.config.env ?? {}) }
    const args = this.config.args ?? []
    const spawnOptions = {
      env,
      ...(this.config.cwd ? { cwd: this.config.cwd } : {}),
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    }
    // Windows 上 .cmd / .bat 不能直接被 spawn，交给 cmd.exe 解释；参数来自用户自己的 MCP 配置。
    const child =
      IS_WINDOWS && /\.(cmd|bat)$/i.test(command)
        ? spawn(process.env['ComSpec'] || 'cmd.exe', ['/d', '/s', '/c', command, ...args], spawnOptions)
        : spawn(command, args, spawnOptions)
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.onData(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      const line = String(chunk).trim()
      if (line) console.warn('[mcp stderr]', line.slice(0, 400))
    })
    child.on('exit', (code) => this.handleClose(new Error(`MCP Server 退出（code ${code}）`)))
    child.on('error', (err) => this.handleClose(err))
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'zhiliao', version: '0.8.2' }
    })
    await this.notify('notifications/initialized', {})
  }

  private handleClose(err: Error): void {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
    this.onClose?.(err)
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let idx = this.buffer.indexOf('\n')
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim()
      this.buffer = this.buffer.slice(idx + 1)
      idx = this.buffer.indexOf('\n')
      if (!line) continue
      try {
        const msg = JSON.parse(line) as {
          id?: number
          method?: string
          result?: unknown
          error?: { message?: string; code?: number }
        }
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id)
          if (!p) continue
          this.pending.delete(msg.id)
          clearTimeout(p.timer)
          if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP 调用失败'))
          else p.resolve(msg.result)
        } else if (msg.method === 'notifications/tools/list_changed') {
          this.onToolsChanged?.()
        }
      } catch {
        /* ignore non-json */
      }
    }
  }

  private async writeLine(payload: unknown): Promise<void> {
    if (this.isHttp()) {
      const body = JSON.stringify(payload)
      const buildHeaders = (token?: string): Record<string, string> => ({
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
        ...(this.config.headers ?? {}),
        ...(token && !this.config.headers?.['Authorization'] && !this.config.headers?.['authorization']
          ? { Authorization: `Bearer ${token}` }
          : {})
      })
      let token = this.auth ? await this.auth.token().catch(() => undefined) : undefined
      let res = await fetch(this.config.url ?? '', {
        method: 'POST',
        headers: buildHeaders(token),
        body
      })
      if (res.status === 401 && this.auth) {
        await res.text().catch(() => '')
        const refreshed = await this.auth.refresh().catch(() => undefined)
        if (refreshed) {
          token = refreshed
          res = await fetch(this.config.url ?? '', {
            method: 'POST',
            headers: buildHeaders(token),
            body
          })
        }
      }
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200)
        if (res.status === 401) {
          throw new Error(`MCP 需要 OAuth 授权（HTTP 401）${detail ? `：${detail}` : ''}`)
        }
        throw new Error(`MCP HTTP ${res.status}: ${detail}`)
      }
      const text = await res.text()
      if (!text.trim()) return
      const data = text.startsWith('event:') || text.startsWith('data:')
        ? text
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('')
        : text
      if (!data) return
      const msg = JSON.parse(data) as { id?: number; result?: unknown; error?: { message?: string } }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP 调用失败'))
        else p.resolve(msg.result)
      }
    } else {
      if (!this.child || this.child.killed) throw new Error('MCP Server 未连接')
      this.child.stdin.write(JSON.stringify(payload) + '\n')
    }
  }

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP ${method} 超时`))
      }, this.timeoutMs())
      this.pending.set(id, { resolve, reject, timer })
      void this.writeLine({ jsonrpc: '2.0', id, method, params }).catch((err) => {
        const p = this.pending.get(id)
        if (!p) return
        this.pending.delete(id)
        clearTimeout(p.timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      })
    })
  }

  async notify(method: string, params: Record<string, unknown>): Promise<void> {
    try {
      await this.writeLine({ jsonrpc: '2.0', method, params })
    } catch {
      /* notifications 失败不致命 */
    }
  }

  async listTools(): Promise<McpToolInfo[]> {
    const res = (await this.request('tools/list', {})) as { tools?: McpToolInfo[] }
    return Array.isArray(res?.tools) ? res.tools : []
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    return (await this.request('tools/call', { name, arguments: args })) as McpToolCallResult
  }

  async listResources(): Promise<unknown> {
    return this.request('resources/list', {})
  }

  async readResource(uri: string): Promise<unknown> {
    return this.request('resources/read', { uri })
  }

  async close(): Promise<void> {
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('MCP 已关闭'))
    }
    this.pending.clear()
    const child = this.child
    this.child = null
    this.buffer = ''
    this.sessionId = undefined
    if (!child || child.exitCode !== null || child.killed) return
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    // 等它真正退出；不配合的 MCP Server 超时后 SIGKILL，退出应用时不留孤儿进程。
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        finish()
      }, 800)
      timer.unref?.()
      child.once('exit', finish)
    })
  }
}
