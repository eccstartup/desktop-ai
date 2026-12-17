import crypto from 'node:crypto'
import http from 'node:http'
import { shell } from 'electron'
import { readSecretMap, writeSecretMap } from '../store'
import type { McpServerConfig } from './client'

const SECRET_FILE = 'mcp-oauth.bin'

interface StoredAuth {
  url: string
  resource: string
  issuer?: string
  authorizationEndpoint?: string
  tokenEndpoint: string
  registrationEndpoint?: string
  clientId: string
  clientSecret?: string
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scope?: string
  tokenEndpointAuthMethod?: string
}

interface ResourceMetadata {
  authorization_servers?: string[]
  scopes_supported?: string[]
  resource?: string
}

interface AuthorizationServerMetadata {
  issuer?: string
  authorization_endpoint?: string
  token_endpoint?: string
  registration_endpoint?: string
  code_challenge_methods_supported?: string[]
  scopes_supported?: string[]
  token_endpoint_auth_methods_supported?: string[]
}

export type McpOAuthStatus = {
  authorized: boolean
  configured: boolean
  expiresAt?: number
  resource?: string
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function randomString(bytes = 32): string {
  return base64url(crypto.randomBytes(bytes))
}

function sha256(input: string): string {
  return base64url(crypto.createHash('sha256').update(input).digest())
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

function isSecureUrl(value: string): boolean {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname))
  } catch {
    return false
  }
}

function canonicalResource(value: string): string {
  const u = new URL(value)
  u.hash = ''
  u.search = ''
  if (u.pathname !== '/' && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1)
  return u.toString().replace(/\/$/, '')
}

function protectedMetadataUrls(resourceUrl: string): string[] {
  const u = new URL(resourceUrl)
  const path = u.pathname.replace(/^\/+|\/+$/g, '')
  const root = `${u.origin}/.well-known/oauth-protected-resource`
  return path ? [`${root}/${path}`, root] : [root]
}

function authorizationMetadataUrls(issuer: string): string[] {
  const u = new URL(issuer)
  const path = u.pathname.replace(/^\/+|\/+$/g, '')
  if (path) {
    return [
      `${u.origin}/.well-known/oauth-authorization-server/${path}`,
      `${u.origin}/.well-known/openid-configuration/${path}`,
      `${u.origin}/${path}/.well-known/openid-configuration`
    ]
  }
  return [
    `${u.origin}/.well-known/oauth-authorization-server`,
    `${u.origin}/.well-known/openid-configuration`
  ]
}

function parseWwwAuthenticate(header: string | null): {
  resourceMetadata?: string
  scope?: string
} {
  if (!header) return {}
  const resource = /resource_metadata\s*=\s*"([^"]+)"/i.exec(header)?.[1]
  const scope = /(?:^|\s)scope\s*=\s*"([^"]+)"/i.exec(header)?.[1]
  return { resourceMetadata: resource, scope }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('授权服务器返回了无效 JSON')
  }
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  if (!isSecureUrl(url)) throw new Error('OAuth 端点必须使用 HTTPS')
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  const data = await readJson(res)
  if (!data || typeof data !== 'object') throw new Error('授权元数据格式不对')
  return data as Record<string, unknown>
}

function normalizeIssuer(value: string): string {
  return value.replace(/\/+$/, '')
}

function buildAuthorizationUrl(
  endpoint: string,
  params: Record<string, string | undefined>
): string {
  const url = new URL(endpoint)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, value)
  }
  return url.toString()
}

interface CallbackServer {
  redirectUri: string
  waitForCode(state: string): Promise<string>
  close(): void
}

async function startCallbackServer(port: number): Promise<CallbackServer> {
  let resolveCode: ((code: string) => void) | undefined
  let rejectCode: ((err: Error) => void) | undefined
  let settled = false
  let timer: NodeJS.Timeout | undefined
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(code)
    }
    rejectCode = (err) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(err)
    }
  })
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
        return
      }
      const error = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      if (error) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(`授权失败：${error}`)
        rejectCode?.(new Error(`OAuth 授权失败：${error}`))
        return
      }
      if (!code) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('missing code')
        rejectCode?.(new Error('OAuth 回调缺少 code'))
        return
      }
      const expected = expectedState
      if (!expected || state !== expected) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('state mismatch')
        rejectCode?.(new Error('OAuth state 不匹配'))
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><body style="font-family:-apple-system,sans-serif"><h3>授权完成</h3><p>已收到授权码，可以关闭这个页面并回到知了。</p></body></html>')
      resolveCode?.(code)
    } catch (err) {
      rejectCode?.(err instanceof Error ? err : new Error(String(err)))
      res.writeHead(500)
      res.end('error')
    }
  })
  let expectedState: string | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve())
    })
  } catch {
    server.close()
    throw new Error('OAuth 回调端口不可用，请修改 mcp.json 中的 oauth.callbackPort')
  }
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  return {
    redirectUri: `http://127.0.0.1:${actualPort}/callback`,
    waitForCode(state: string): Promise<string> {
      expectedState = state
      timer = setTimeout(() => {
        rejectCode?.(new Error('OAuth 授权超时'))
      }, 5 * 60_000)
      return codePromise
    },
    close(): void {
      if (timer) clearTimeout(timer)
      server.close()
    }
  }
}

export class McpOAuthManager {
  private readonly openUrl: (url: string) => Promise<void>

  constructor(openUrl?: (url: string) => Promise<void>) {
    this.openUrl = openUrl ?? (async (url) => {
      await shell.openExternal(url)
    })
  }

  private readAll(): Record<string, StoredAuth> {
    const map = readSecretMap(SECRET_FILE)
    const out: Record<string, StoredAuth> = {}
    for (const [key, value] of Object.entries(map)) {
      try {
        const parsed = JSON.parse(value) as StoredAuth
        if (parsed && parsed.accessToken && parsed.url) out[key] = parsed
      } catch {
        /* ignore corrupt entries */
      }
    }
    return out
  }

  private writeAll(states: Record<string, StoredAuth>): void {
    const map: Record<string, string> = {}
    for (const [key, value] of Object.entries(states)) map[key] = JSON.stringify(value)
    writeSecretMap(SECRET_FILE, map)
  }

  status(name: string, config: McpServerConfig): McpOAuthStatus {
    const state = this.readAll()[name]
    const resource = config.url ? canonicalResource(config.url) : undefined
    if (!state || (resource && state.url !== resource)) {
      return { configured: Boolean(config.oauth), authorized: false, resource }
    }
    const expired = Boolean(state.expiresAt && state.expiresAt <= Date.now() + 30_000)
    return {
      configured: Boolean(config.oauth) || Boolean(state.clientId),
      authorized: !expired || Boolean(state.refreshToken),
      expiresAt: state.expiresAt,
      resource
    }
  }

  private lookup(name: string, config: McpServerConfig): StoredAuth | null {
    if (!config.url) return null
    const resource = canonicalResource(config.url)
    const state = this.readAll()[name]
    if (!state || state.url !== resource) return null
    return state
  }

  async getToken(name: string, config: McpServerConfig): Promise<string | undefined> {
    const state = this.lookup(name, config)
    if (!state) return undefined
    if (state.expiresAt && state.expiresAt <= Date.now() + 30_000) {
      if (!state.refreshToken) return undefined
      const refreshed = await this.refresh(name, config)
      return refreshed
    }
    return state.accessToken
  }

  async refresh(name: string, config: McpServerConfig): Promise<string | undefined> {
    const state = this.lookup(name, config)
    if (!state?.refreshToken) return undefined
    try {
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: state.refreshToken,
        client_id: state.clientId,
        resource: state.resource
      })
      const headers: Record<string, string> = {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json'
      }
      if (state.clientSecret) {
        headers['authorization'] = `Basic ${Buffer.from(`${state.clientId}:${state.clientSecret}`).toString('base64')}`
      } else {
        params.set('client_secret', '')
        params.delete('client_secret')
      }
      const res = await fetch(state.tokenEndpoint, { method: 'POST', headers, body: params })
      const data = await readJson(res) as Record<string, unknown>
      const accessToken = typeof data['access_token'] === 'string' ? data['access_token'] : undefined
      if (!accessToken) throw new Error('刷新令牌未返回 access_token')
      const expiresIn = typeof data['expires_in'] === 'number' ? data['expires_in'] : 3600
      const next: StoredAuth = {
        ...state,
        accessToken,
        refreshToken:
          typeof data['refresh_token'] === 'string' ? data['refresh_token'] : state.refreshToken,
        scope: typeof data['scope'] === 'string' ? data['scope'] : state.scope,
        expiresAt: Date.now() + Math.max(60, expiresIn) * 1000
      }
      const all = this.readAll()
      all[name] = next
      this.writeAll(all)
      return accessToken
    } catch {
      return undefined
    }
  }

  async authorize(name: string, config: McpServerConfig): Promise<{ ok: boolean; error?: string; authUrl?: string }> {
    if (!config.url) return { ok: false, error: 'OAuth 只适用于 HTTP MCP 服务器' }
    if (!isSecureUrl(config.url)) return { ok: false, error: 'OAuth MCP 必须使用 HTTPS（localhost 除外）' }
    const resource = canonicalResource(config.url)
    let challengeScope: string | undefined
    let resourceMetadata: ResourceMetadata | undefined

    // 1. 可选：从 401 的 WWW-Authenticate 获取 resource_metadata / scope。
    try {
      const probe = await fetch(config.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'zhiliao', version: '0.10.2' }
          }
        })
      })
      if (probe.status === 401) {
        const challenge = parseWwwAuthenticate(probe.headers.get('www-authenticate'))
        challengeScope = challenge.scope
        if (challenge.resourceMetadata && isSecureUrl(challenge.resourceMetadata)) {
          resourceMetadata = (await getJson(challenge.resourceMetadata)) as ResourceMetadata
        }
      }
      await probe.text().catch(() => '')
    } catch {
      /* fall through to well-known discovery */
    }

    // 2. RFC 9728 well-known fallback。
    if (!resourceMetadata) {
      for (const candidate of protectedMetadataUrls(resource)) {
        try {
          const data = (await getJson(candidate)) as ResourceMetadata
          if (data && Array.isArray(data.authorization_servers) && data.authorization_servers.length) {
            resourceMetadata = data
            break
          }
        } catch {
          /* try next */
        }
      }
    }

    // 3. 授权服务器 metadata。
    let asMetadata: AuthorizationServerMetadata | undefined
    let issuer: string | undefined
    if (config.oauth?.authServerMetadataUrl) {
      if (!isSecureUrl(config.oauth.authServerMetadataUrl)) {
        return { ok: false, error: 'oauth.authServerMetadataUrl 必须使用 HTTPS' }
      }
      asMetadata = (await getJson(config.oauth.authServerMetadataUrl)) as AuthorizationServerMetadata
      issuer = asMetadata?.issuer
    } else {
      const authServer = resourceMetadata?.authorization_servers?.[0]
      if (!authServer) {
        return { ok: false, error: '没有发现 OAuth 授权服务器；请检查 MCP 服务器的 protected resource metadata' }
      }
      issuer = authServer
      for (const candidate of authorizationMetadataUrls(authServer)) {
        try {
          const candidateData = (await getJson(candidate)) as AuthorizationServerMetadata
          if (
            candidateData?.token_endpoint &&
            candidateData.authorization_endpoint &&
            Array.isArray(candidateData.code_challenge_methods_supported) &&
            candidateData.code_challenge_methods_supported.includes('S256')
          ) {
            asMetadata = candidateData
            break
          }
        } catch {
          /* try next discovery URL */
        }
      }
    }
    if (
      !asMetadata?.token_endpoint ||
      !asMetadata.authorization_endpoint ||
      !Array.isArray(asMetadata.code_challenge_methods_supported) ||
      !asMetadata.code_challenge_methods_supported.includes('S256')
    ) {
      return { ok: false, error: '授权服务器未提供可用的 OAuth metadata（需要 authorization/token endpoint 与 PKCE S256）' }
    }
    if (issuer && asMetadata.issuer && normalizeIssuer(issuer) !== normalizeIssuer(asMetadata.issuer)) {
      return { ok: false, error: '授权服务器 metadata 的 issuer 与发现地址不一致' }
    }
    const authEndpoint = asMetadata.authorization_endpoint
    const tokenEndpoint = asMetadata.token_endpoint
    if (!isSecureUrl(authEndpoint) || !isSecureUrl(tokenEndpoint)) {
      return { ok: false, error: '授权端点必须使用 HTTPS' }
    }

    const scope =
      config.oauth?.scope ||
      challengeScope ||
      (asMetadata.scopes_supported ?? []).join(' ') ||
      undefined
    const callbackPort = config.oauth?.callbackPort
    const server = await startCallbackServer(
      callbackPort !== undefined
        ? callbackPort
        : config.oauth?.clientId
          ? 8765
          : 0
    )
    const state = randomString()
    const verifier = randomString(48)
    const challenge = sha256(verifier)
    try {
      let clientId = config.oauth?.clientId
      let clientSecret = config.oauth?.clientSecret
      let registrationEndpoint = asMetadata.registration_endpoint
      if (!clientId) {
        if (!registrationEndpoint) {
          return { ok: false, error: '授权服务器不支持动态客户端注册；请在 oauth 配置里提供 clientId' }
        }
        if (!isSecureUrl(registrationEndpoint)) {
          return { ok: false, error: '动态客户端注册端点必须使用 HTTPS' }
        }
        const registration = await fetch(registrationEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            client_name: config.oauth?.clientName ?? '知了',
            redirect_uris: [server.redirectUri],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none'
          })
        })
        const data = await readJson(registration) as Record<string, unknown>
        if (typeof data['client_id'] !== 'string') throw new Error('动态客户端注册未返回 client_id')
        clientId = data['client_id']
        if (typeof data['client_secret'] === 'string') clientSecret = data['client_secret']
        registrationEndpoint = typeof data['registration_endpoint'] === 'string' ? data['registration_endpoint'] : registrationEndpoint
      }
      if (!clientId) throw new Error('没有拿到 OAuth client_id')
      const authUrl = buildAuthorizationUrl(asMetadata.authorization_endpoint, {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: server.redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        resource,
        scope
      })
      const codePromise = server.waitForCode(state)
      codePromise.catch(() => undefined)
      await this.openUrl(authUrl)
      const code = await codePromise
      const tokenParams = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: server.redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource
      })
      const headers: Record<string, string> = {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json'
      }
      if (clientSecret) {
        headers['authorization'] = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`
      }
      const tokenRes = await fetch(tokenEndpoint, {
        method: 'POST',
        headers,
        body: tokenParams
      })
      const tokenData = await readJson(tokenRes) as Record<string, unknown>
      if (typeof tokenData['access_token'] !== 'string') throw new Error('OAuth 没有返回 access_token')
      const expiresIn = typeof tokenData['expires_in'] === 'number' ? tokenData['expires_in'] : 3600
      const auth: StoredAuth = {
        url: resource,
        resource,
        issuer: issuer ? normalizeIssuer(issuer) : undefined,
        authorizationEndpoint: asMetadata.authorization_endpoint,
        tokenEndpoint,
        registrationEndpoint,
        clientId,
        clientSecret,
        accessToken: tokenData['access_token'],
        refreshToken: typeof tokenData['refresh_token'] === 'string' ? tokenData['refresh_token'] : undefined,
        expiresAt: Date.now() + Math.max(60, expiresIn) * 1000,
        scope: typeof tokenData['scope'] === 'string' ? tokenData['scope'] : scope,
        tokenEndpointAuthMethod:
          typeof tokenData['token_endpoint_auth_method'] === 'string'
            ? tokenData['token_endpoint_auth_method']
            : undefined
      }
      const all = this.readAll()
      all[name] = auth
      this.writeAll(all)
      return { ok: true, authUrl }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      server.close()
    }
  }

  logout(name: string): void {
    const all = this.readAll()
    delete all[name]
    this.writeAll(all)
  }
}

export const mcpOAuth = new McpOAuthManager()
