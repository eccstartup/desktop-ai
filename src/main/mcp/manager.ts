import crypto from 'node:crypto'
import type { ToolRisk, ToolSpec } from '../../shared/agent'
import { emitAll } from '../windows'
import { readDataJson, readSecretMap, writeDataJson, writeSecretMap } from '../store'
import { McpClient, type McpServerConfig, type McpToolInfo } from './client'
import { mcpOAuth, type McpOAuthStatus } from './oauth'

export type McpStatus = 'disabled' | 'connecting' | 'ready' | 'error'
const MAX_MCP_TOOLS = 256
/** MCP 子进程空闲多久后退出（毫秒）；下次任务用到它的工具时自动重连。 */
const MCP_IDLE_MS = 5 * 60_000
const MCP_IDLE_CHECK_MS = 60_000

export interface McpServerState {
  name: string
  status: McpStatus
  lastError?: string
  oauth?: McpOAuthStatus
  tools: Array<{ original: string; mapped: string; description: string; risk: ToolRisk }>
}

interface ToolEntry {
  server: string
  original: string
  mapped: string
  spec: ToolSpec
  info: McpToolInfo
}

interface ServerRuntime {
  config: McpServerConfig
  client: McpClient | null
  status: McpStatus
  lastError?: string
  tools: McpToolInfo[]
  stopWatching?: () => void
  /** 最近一次被任务使用（连接 / 调用工具）的时间；用于空闲退出。 */
  lastUsedAt: number
  /** 进行中的工具调用数；有调用时不能因空闲而断开。 */
  inFlight: number
}

const RISKY_WORDS =
  /(write|create|delete|remove|move|rename|execute|exec|shell|run|send|post|update|put|patch|drop|insert|pay|purchase|install|upload|publish|deploy)/i

function sanitize(s: string): string {
  return s.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').slice(0, 40) || 'x'
}

function hash6(s: string): string {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 6)
}

export function mapToolName(server: string, tool: string): string {
  const base = `mcp__${sanitize(server)}__${sanitize(tool)}`
  if (base.length <= 64) return base
  const tail = `__${hash6(`${server}:${tool}`)}`
  return base.slice(0, 64 - tail.length) + tail
}

export function inferRisk(info: McpToolInfo): ToolRisk {
  if (info.annotations?.readOnlyHint === true) return 'safe'
  if (info.annotations?.readOnlyHint === false) return 'write'
  const text = `${info.name} ${info.description ?? ''}`
  if (/(shell|execute|exec|run_command|run\b)/i.test(info.name)) return 'exec'
  if (RISKY_WORDS.test(text)) return 'write'
  if (/(fetch|http|url|web|search|request)/i.test(text)) return 'network'
  // 无法判断时按写操作对待，避免未知工具绕过确认与只读任务限制
  return 'write'
}

function interpolate(value: string, secrets: Record<string, string>): string {
  return value
    .replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, k: string) => process.env[k] ?? '')
    .replace(/\$\{secret:([^}]+)\}/g, (_m, k: string) => secrets[k] ?? '')
}

function expandMap(
  obj: Record<string, string> | undefined,
  secrets: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj ?? {})) out[k] = interpolate(v, secrets)
  return out
}

export class McpManager {
  private servers = new Map<string, ServerRuntime>()
  private loaded = false
  private entries = new Map<string, ToolEntry>()
  private listeners = new Set<() => void>()
  private stopping = false
  private idleTimer: NodeJS.Timeout | null = null

  /** 只有真正连上过 Server 才启动空闲检查；没有 MCP 时不额外起定时器。 */
  private ensureIdleTimer(): void {
    if (this.idleTimer) return
    this.idleTimer = setInterval(() => {
      void this.closeIdle()
    }, MCP_IDLE_CHECK_MS)
    this.idleTimer.unref?.()
  }

  private async closeIdle(): Promise<void> {
    if (this.stopping) return
    const now = Date.now()
    for (const rt of this.servers.values()) {
      if (!rt.client || rt.status !== 'ready' || rt.inFlight > 0) continue
      if (now - rt.lastUsedAt < MCP_IDLE_MS) continue
      const client = rt.client
      // 先改成未连接，避免 onClose 把空闲退出当成断线并自动重连。
      rt.status = 'disabled'
      rt.client = null
      this.emitChange()
      try {
        await client.close()
      } catch {
        /* Server 可能已经自己退出 */
      }
    }
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emitChange(): void {
    for (const cb of this.listeners) {
      try {
        cb()
      } catch {
        /* ignore */
      }
    }
    try {
      emitAll({ type: 'mcp:changed', servers: this.list() })
    } catch {
      /* window not ready */
    }
  }

  private configFile(): { mcpServers?: Record<string, McpServerConfig> } {
    return readDataJson<{ mcpServers?: Record<string, McpServerConfig> }>('mcp.json', {
      mcpServers: {}
    })
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    const cfg = this.configFile()
    const secrets = readSecretMap('mcp-secrets.bin')
    for (const [name, raw] of Object.entries(cfg.mcpServers ?? {})) {
      if (!raw || typeof raw !== 'object') continue
      this.servers.set(name, {
        config: this.resolveConfig(raw, secrets),
        client: null,
        status: 'disabled',
        tools: [],
        lastUsedAt: 0,
        inFlight: 0
      })
    }
  }

  /** 把 mcp.json 的原始配置解析成运行时配置（展开 ${env:...} / ${secret:...}）。 */
  private resolveConfig(raw: McpServerConfig, secrets: Record<string, string>): McpServerConfig {
    return {
      ...raw,
      args: raw.args?.map((a) => interpolate(String(a), secrets)),
      env: expandMap(raw.env, secrets),
      headers: expandMap(raw.headers, secrets),
      ...(raw.oauth
        ? {
            oauth: {
              ...raw.oauth,
              ...(raw.oauth.clientId ? { clientId: interpolate(raw.oauth.clientId, secrets) } : {}),
              ...(raw.oauth.clientSecret
                ? { clientSecret: interpolate(raw.oauth.clientSecret, secrets) }
                : {}),
              ...(raw.oauth.scope ? { scope: interpolate(raw.oauth.scope, secrets) } : {})
            }
          }
        : {})
    }
  }

  reload(): void {
    const cfg = this.configFile()
    const secrets = readSecretMap('mcp-secrets.bin')
    const next = new Map<string, ServerRuntime>()
    for (const [name, raw] of Object.entries(cfg.mcpServers ?? {})) {
      if (!raw || typeof raw !== 'object') continue
      const config = this.resolveConfig(raw, secrets)
      const prev = this.servers.get(name)
      // 配置没变、仍然启用且连接还在的 Server 原样保留：一次无关的保存
      // （例如停用一个插件）不能断开其它 MCP Server，也不能丢掉它们的工具表。
      const alive =
        prev &&
        (prev.status === 'connecting' || (prev.client && !prev.client.isClosed()))
      const unchanged =
        prev &&
        prev.status !== 'error' &&
        alive &&
        JSON.stringify(prev.config) === JSON.stringify(config)
      if (unchanged && prev) {
        next.set(name, prev)
        continue
      }
      if (prev) {
        void prev.client?.close()
        prev.client = null
      }
      next.set(name, { config, client: null, status: 'disabled', tools: [], lastUsedAt: 0, inFlight: 0 })
    }
    for (const [name, prev] of this.servers) {
      if (next.get(name) === prev) continue
      void prev.client?.close()
    }
    // 只丢弃被删除或重建的 Server 的工具条目；保留的 Server 的工具继续可用。
    for (const [mapped, entry] of [...this.entries]) {
      const rt = next.get(entry.server)
      if (!rt || rt !== this.servers.get(entry.server)) this.entries.delete(mapped)
    }
    this.servers = next
    this.loaded = true
    this.emitChange()
  }

  list(): McpServerState[] {
    this.load()
    return [...this.servers.entries()].map(([name, rt]) => ({
      name,
      status: rt.config.enabled === false ? 'disabled' : rt.status,
      lastError: rt.lastError,
      oauth: mcpOAuth.status(name, rt.config),
      tools: rt.tools.map((t) => ({
        original: t.name,
        mapped: mapToolName(name, t.name),
        description: t.description ?? '',
        risk: inferRisk(t)
      }))
    }))
  }

  rawServers(): Record<string, McpServerConfig> {
    return this.configFile().mcpServers ?? {}
  }

  saveServers(servers: Record<string, McpServerConfig>): void {
    writeDataJson('mcp.json', { mcpServers: servers })
    this.reload()
  }

  setEnabled(name: string, enabled: boolean): void {
    const cfg = this.configFile()
    const servers = cfg.mcpServers ?? {}
    if (!servers[name]) return
    servers[name] = { ...servers[name], enabled }
    writeDataJson('mcp.json', { mcpServers: servers })
    const rt = this.servers.get(name)
    if (rt && !enabled) {
      void rt.client?.close()
      rt.client = null
      rt.status = 'disabled'
    }
    this.reload()
    if (enabled) void this.connect(name).catch(() => undefined)
  }

  setTools(name: string, tools: NonNullable<McpServerConfig['tools']>): void {
    const cfg = this.configFile()
    const servers = cfg.mcpServers ?? {}
    if (!servers[name]) return
    servers[name] = { ...servers[name], tools }
    writeDataJson('mcp.json', { mcpServers: servers })
    this.reload()
  }

  setSecrets(patch: Record<string, string>): void {
    const cur = readSecretMap('mcp-secrets.bin')
    for (const [k, v] of Object.entries(patch)) {
      if (v) cur[k] = v
      else delete cur[k]
    }
    writeSecretMap('mcp-secrets.bin', cur)
    this.reload()
  }

  async connect(name: string, force = false): Promise<void> {
    if (this.stopping) throw new Error('MCP 管理器已停止')
    this.load()
    const rt = this.servers.get(name)
    if (!rt) throw new Error(`没有这个 MCP Server：${name}`)
    if (rt.config.enabled === false) {
      rt.status = 'disabled'
      throw new Error('MCP Server 未启用')
    }
    if (rt.status === 'ready' && rt.client && !rt.client.isClosed() && !force) {
      rt.lastUsedAt = Date.now()
      return
    }
    // 先置为 connecting 再 await：连接尝试本身也要能被 reload 原样保留，
    // 否则连续启用两个插件时，后一次保存会把前一个还在握手的运行时丢掉。
    rt.status = 'connecting'
    rt.lastError = undefined
    this.emitChange()
    await rt.client?.close()
    if (this.servers.get(name) !== rt) throw new Error('MCP 配置已更新，连接已取消')
    const http = rt.config.type === 'http' || Boolean(rt.config.url && !rt.config.command)
    const oauthStatus = mcpOAuth.status(name, rt.config)
    const auth =
      http && (rt.config.oauth || oauthStatus.authorized)
        ? {
            token: () => mcpOAuth.getToken(name, rt.config),
            refresh: () => mcpOAuth.refresh(name, rt.config)
          }
        : undefined
    const client = new McpClient(rt.config, auth)
    rt.client = client
    client.onClose = () => {
      if (this.stopping) return
      if (rt.status !== 'ready') return
      rt.status = 'connecting'
      this.emitChange()
      let attempt = 0
      const retry = (): void => {
        if (this.servers.get(name) !== rt) return
        attempt++
        void this.connect(name, true).catch(() => {
          if (attempt < 3) setTimeout(retry, 400 * Math.pow(2, attempt))
          else {
            rt.status = 'error'
            rt.lastError = 'MCP Server 断线，重连失败'
            this.emitChange()
          }
        })
      }
      setTimeout(retry, 300)
    }
    let lastErr: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)))
        await client.connect()
        if (this.servers.get(name) !== rt) {
          await client.close()
          throw new Error('MCP 配置已更新，连接已取消')
        }
        const tools = await client.listTools()
        if (this.servers.get(name) !== rt) {
          await client.close()
          throw new Error('MCP 配置已更新，连接已取消')
        }
        rt.tools = tools
        rt.status = 'ready'
        rt.lastError = undefined
        rt.lastUsedAt = Date.now()
        this.ensureIdleTimer()
        client.onToolsChanged = () => {
          void client.listTools().then((tools) => {
            rt.tools = tools
            this.emitChange()
          })
        }
        this.emitChange()
        return
      } catch (err) {
        lastErr = err
        if (this.servers.get(name) !== rt) break
        if (this.stopping) break
        if (err instanceof Error && /OAuth|HTTP 401/i.test(err.message)) break
      }
    }
    if (this.stopping) {
      throw lastErr instanceof Error ? lastErr : new Error('MCP 管理器已停止')
    }
    rt.status = 'error'
    rt.lastError = lastErr instanceof Error ? lastErr.message.slice(0, 400) : String(lastErr)
    this.emitChange()
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }

  async test(name: string): Promise<{ ok: boolean; error?: string; tools?: number }> {
    try {
      await this.connect(name, true)
      const rt = this.servers.get(name)
      return { ok: true, tools: rt?.tools.length ?? 0 }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async oauthLogin(name: string): Promise<{ ok: boolean; error?: string }> {
    this.load()
    const rt = this.servers.get(name)
    if (!rt) return { ok: false, error: '没有这个 MCP 服务器' }
    let res: { ok: boolean; error?: string; authUrl?: string }
    try {
      res = await mcpOAuth.authorize(name, rt.config)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (!res.ok) return { ok: false, error: res.error }
    try {
      await this.connect(name, true)
      return { ok: true }
    } catch (err) {
      return {
        ok: true,
        error: `授权成功，但连接失败：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  oauthLogout(name: string): { ok: boolean } {
    this.load()
    mcpOAuth.logout(name)
    const rt = this.servers.get(name)
    if (rt?.client) {
      void rt.client.close()
      rt.client = null
    }
    if (rt) {
      rt.status = rt.config.enabled === false ? 'disabled' : 'error'
      rt.lastError = '需要 OAuth 登录'
      this.emitChange()
    }
    return { ok: true }
  }

  private toolAllowed(name: string, tool: McpToolInfo): boolean {
    const rt = this.servers.get(name)
    const conf = rt?.config.tools
    if (!rt) return false
    if (conf?.deny?.includes(tool.name)) return false
    if (conf?.allow?.length && !conf.allow.includes(tool.name) && !conf.allow.includes('*')) return false
    return true
  }

  /** 连接所有已启用的 Server（启动时调用；失败只标记状态，不影响其它） */
  async startAll(): Promise<void> {
    this.stopping = false
    this.load()
    const names = [...this.servers.keys()].filter((n) => this.servers.get(n)?.config.enabled !== false)
    await Promise.allSettled(names.map((n) => this.connect(n)))
  }

  /** 退出前调用：关闭所有 stdio MCP 子进程，并阻止断线重连在退出途中又把它拉起来。 */
  async stopAll(): Promise<void> {
    this.stopping = true
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    const closing: Promise<void>[] = []
    for (const rt of this.servers.values()) {
      const client = rt.client
      rt.client = null
      if (client) closing.push(client.close().catch(() => undefined))
    }
    await Promise.allSettled(closing)
  }

  /** 返回当前已启用 Server 的可用工具，供 Runtime 注册 */
  async availableTools(): Promise<Array<{ spec: ToolSpec; server: string; original: string }>> {
    this.load()
    const names = [...this.servers.keys()].filter((n) => this.servers.get(n)?.config.enabled !== false)
    await Promise.allSettled(names.map((n) => this.connect(n)))
    const out: Array<{ spec: ToolSpec; server: string; original: string }> = []
    const seen = new Set<string>()
    let count = 0
    for (const name of names) {
      const rt = this.servers.get(name)
      if (!rt || rt.status !== 'ready') continue
      for (const info of rt.tools) {
        if (!this.toolAllowed(name, info)) continue
        const mapped = mapToolName(name, info.name)
        if (seen.has(mapped) || count >= MAX_MCP_TOOLS) continue
        seen.add(mapped)
        const risk = inferRisk(info)
        const confirmList = rt.config.tools?.confirm ?? []
        const spec: ToolSpec = {
          name: mapped,
          title: `${name} · ${info.name}`,
          description: `[MCP ${name}] ${info.description ?? info.name}`,
          inputSchema: (info.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
          source: 'mcp',
          server: name,
          risk,
          confirm: confirmList.includes(info.name) ? 'ask' : undefined,
          timeoutMs: rt.config.timeoutMs ?? 60_000,
          maxOutputChars: 6000
        }
        const entry: ToolEntry = { server: name, original: info.name, mapped, spec, info }
        this.entries.set(mapped, entry)
        out.push({ spec, server: name, original: info.name })
        count++
      }
      if (count < MAX_MCP_TOOLS) {
        for (const res of [
          { original: '__list_resources', name: 'list_resources', desc: '列出该 MCP Server 提供的 resources' },
          { original: '__read_resource', name: 'read_resource', desc: '读取一个 MCP resource（参数 uri）' }
        ]) {
          const mapped = mapToolName(name, res.name)
          if (seen.has(mapped)) continue
          seen.add(mapped)
          const spec: ToolSpec = {
            name: mapped,
            title: `${name} · ${res.name}`,
            description: `[MCP ${name}] ${res.desc}`,
            inputSchema:
              res.name === 'read_resource'
                ? {
                    type: 'object',
                    properties: { uri: { type: 'string' } },
                    required: ['uri']
                  }
                : { type: 'object', properties: {}, required: [] },
            source: 'mcp',
            server: name,
            risk: 'safe',
            timeoutMs: rt.config.timeoutMs ?? 60_000,
            maxOutputChars: 8000
          }
          const info: McpToolInfo = { name: res.name, description: res.desc }
          this.entries.set(mapped, { server: name, original: res.original, mapped, spec, info })
          out.push({ spec, server: name, original: res.original })
          count++
        }
      }
    }
    return out
  }

  async callTool(mapped: string, args: Record<string, unknown>): Promise<{
    ok: boolean
    content: string
    image?: string
    error?: string
  }> {
    const entry = this.entries.get(mapped)
    if (!entry) return { ok: false, content: '', error: 'MCP 工具未注册或已被禁用' }
    const rt = this.servers.get(entry.server)
    if (!rt?.client || rt.status !== 'ready') {
      try {
        await this.connect(entry.server)
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (!rt) return { ok: false, content: '', error: 'MCP Server 已不存在' }
    rt.inFlight++
    try {
      if (entry.original === '__list_resources') {
        const r = await rt!.client!.listResources()
        return { ok: true, content: JSON.stringify(r, null, 2).slice(0, 8000) }
      }
      if (entry.original === '__read_resource') {
        const r = await rt!.client!.readResource(String(args['uri'] ?? ''))
        return { ok: true, content: JSON.stringify(r, null, 2).slice(0, 12000) }
      }
      const res = await rt!.client!.callTool(entry.original, args)
      const texts: string[] = []
      let image: string | undefined
      for (const c of res.content ?? []) {
        if (c.type === 'text' && c.text) texts.push(c.text)
        else if (c.type === 'image' && c.data && !image) {
          image = `data:${c.mimeType || 'image/png'};base64,${c.data}`
          texts.push('[图片结果]')
        } else if (c.type === 'resource') {
          const r = c.resource
          if (r?.text) texts.push(r.text)
          else if (r?.blob) texts.push(`[二进制资源 ${r.uri ?? ''}]`)
        }
      }
      const content = texts.join('\n').trim()
      if (res.isError) return { ok: false, content, error: content.slice(0, 300) || 'MCP 工具返回错误' }
      return { ok: true, content: content || '(无文本结果)', image }
    } catch (err) {
      return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
    } finally {
      rt.inFlight = Math.max(0, rt.inFlight - 1)
      rt.lastUsedAt = Date.now()
    }
  }
}

export const mcpManager = new McpManager()
