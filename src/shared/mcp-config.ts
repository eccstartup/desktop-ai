/**
 * MCP 配置 JSON 的解析与校验（设置页「高级 JSON」用）。
 *
 * 支持两种常见写法：
 *   1. 完整配置：{ "mcpServers": { "name": { ... } } }
 *   2. 仅服务器表：{ "name": { ... } }
 *
 * 校验失败给出能直接看懂的提示，而不是把解析错误或坏配置写进 mcp.json。
 */

export interface McpConfigServer {
  type?: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  tools?: { allow?: string[]; deny?: string[]; confirm?: string[] }
  exposure?: 'auto' | 'direct' | 'deferred'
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

export type McpConfigParseResult =
  | { ok: true; servers: Record<string, McpConfigServer> }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isStringMap(value: unknown): value is Record<string, string> {
  return isPlainObject(value) && Object.values(value).every((item) => typeof item === 'string')
}

function validateServer(name: string, raw: Record<string, unknown>): string[] {
  const problems: string[] = []
  const add = (message: string): void => {
    problems.push(`「${name}」${message}`)
  }
  const command = typeof raw['command'] === 'string' ? raw['command'].trim() : ''
  const url = typeof raw['url'] === 'string' ? raw['url'].trim() : ''
  if (raw['command'] !== undefined && typeof raw['command'] !== 'string') add('的 command 需要是字符串')
  if (raw['url'] !== undefined && typeof raw['url'] !== 'string') add('的 url 需要是字符串')
  if (!command && !url) add('缺少 command（stdio）或 url（HTTP）')
  if (command && url) add('同时写了 command 和 url：请只保留一种连接方式')
  if (raw['command'] !== undefined && typeof raw['command'] === 'string' && !command) {
    add('的 command 不能为空')
  }
  if (raw['url'] !== undefined && typeof raw['url'] === 'string' && url && !/^https?:\/\//i.test(url)) {
    add('的 url 需要以 http:// 或 https:// 开头')
  }
  if (raw['type'] !== undefined && raw['type'] !== 'stdio' && raw['type'] !== 'http') {
    add('的 type 只能是 stdio 或 http')
  }
  if (raw['type'] === 'http' && !url) add('的 type 是 http，但缺少 url')
  if (raw['type'] === 'stdio' && !command) add('的 type 是 stdio，但缺少 command')
  if (raw['args'] !== undefined && !isStringArray(raw['args'])) add('的 args 需要是字符串数组')
  if (raw['env'] !== undefined && !isStringMap(raw['env'])) add('的 env 需要是「名称 → 字符串」的对象')
  if (raw['headers'] !== undefined && !isStringMap(raw['headers'])) add('的 headers 需要是「名称 → 字符串」的对象')
  if (raw['cwd'] !== undefined && typeof raw['cwd'] !== 'string') add('的 cwd 需要是字符串')
  if (raw['enabled'] !== undefined && typeof raw['enabled'] !== 'boolean') add('的 enabled 需要是 true / false')
  if (
    raw['exposure'] !== undefined &&
    raw['exposure'] !== 'auto' &&
    raw['exposure'] !== 'direct' &&
    raw['exposure'] !== 'deferred'
  ) {
    add('的 exposure 只能是 auto / direct / deferred')
  }
  if (
    raw['timeoutMs'] !== undefined &&
    (typeof raw['timeoutMs'] !== 'number' || !Number.isFinite(raw['timeoutMs']) || raw['timeoutMs'] <= 0)
  ) {
    add('的 timeoutMs 需要是正数（毫秒）')
  }
  if (raw['tools'] !== undefined) {
    const tools = raw['tools']
    if (!isPlainObject(tools)) {
      add('的 tools 需要是对象')
    } else {
      for (const key of ['allow', 'deny', 'confirm'] as const) {
        if (tools[key] !== undefined && !isStringArray(tools[key])) {
          add(`的 tools.${key} 需要是字符串数组`)
        }
      }
    }
  }
  if (raw['oauth'] !== undefined) {
    const oauth = raw['oauth']
    if (!isPlainObject(oauth)) {
      add('的 oauth 需要是对象')
    } else if (
      oauth['callbackPort'] !== undefined &&
      (typeof oauth['callbackPort'] !== 'number' ||
        !Number.isInteger(oauth['callbackPort']) ||
        oauth['callbackPort'] <= 0)
    ) {
      add('的 oauth.callbackPort 需要是正整数')
    }
  }
  return problems
}

export function parseMcpConfigJson(text: string): McpConfigParseResult {
  const raw = text.trim()
  if (!raw) {
    return { ok: false, error: '配置是空的。请粘贴形如 {"mcpServers": {...}} 的 JSON。' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, error: `JSON 格式不正确：${err instanceof Error ? err.message : String(err)}` }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: '配置最外层需要是一个 JSON 对象。' }
  }
  if (!('mcpServers' in parsed) && ('command' in parsed || 'url' in parsed)) {
    return {
      ok: false,
      error: '这看起来是单个服务器的配置。请把它放进 {"mcpServers": {"服务器名": {…}}}，或用上面的表单添加。'
    }
  }
  const map = 'mcpServers' in parsed ? parsed['mcpServers'] : parsed
  if (!isPlainObject(map)) {
    return { ok: false, error: 'mcpServers 需要是一个对象：键是服务器名称，值是服务器配置。' }
  }
  const servers: Record<string, McpConfigServer> = {}
  const problems: string[] = []
  for (const [name, value] of Object.entries(map)) {
    const key = name.trim()
    if (!key) {
      problems.push('服务器名称不能为空')
      continue
    }
    if (!isPlainObject(value)) {
      problems.push(`「${key}」的配置需要是对象`)
      continue
    }
    const found = validateServer(key, value)
    if (found.length) {
      problems.push(...found)
      continue
    }
    const server = { ...value } as Record<string, unknown>
    if (typeof server['command'] === 'string') server['command'] = server['command'].trim()
    if (typeof server['url'] === 'string') server['url'] = server['url'].trim()
    if (server['type'] === undefined) {
      server['type'] = server['url'] && !server['command'] ? 'http' : 'stdio'
    }
    servers[key] = server as McpConfigServer
  }
  if (problems.length) {
    const shown = problems.slice(0, 4).join('；')
    return { ok: false, error: problems.length > 4 ? `${shown} 等 ${problems.length} 处问题` : shown }
  }
  return { ok: true, servers }
}

/** 配置里引用的 ${secret:key} 名称；设置页据此提示需要填写的密钥 */
export function collectSecretRefs(server: McpConfigServer | undefined): string[] {
  if (!server) return []
  const refs = new Set<string>()
  const scan = (value: unknown): void => {
    if (typeof value !== 'string') return
    for (const match of value.matchAll(/\$\{secret:([^}]+)\}/g)) {
      const key = match[1]?.trim()
      if (key) refs.add(key)
    }
  }
  for (const value of Object.values(server.env ?? {})) scan(value)
  for (const value of Object.values(server.headers ?? {})) scan(value)
  for (const value of server.args ?? []) scan(value)
  scan(server.oauth?.clientId)
  scan(server.oauth?.clientSecret)
  scan(server.oauth?.scope)
  return [...refs]
}
