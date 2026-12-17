import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { McpOAuthManager } from '../src/main/mcp/oauth'
import type { McpServerConfig } from '../src/main/mcp/client'

function json(res: http.ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(body)
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

function form(body: string): URLSearchParams {
  return new URLSearchParams(body)
}

describe('MCP OAuth', () => {
  const servers: http.Server[] = []

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve())
          })
      )
    )
  })

  it('discovers metadata, dynamically registers, runs an authorization-code flow and refreshes', async () => {
    let tokenCalls = 0
    let refreshCalls = 0
    let port = 0
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        const u = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
        const origin = `http://127.0.0.1:${port}`
        if (req.method === 'POST' && u.pathname === '/mcp') {
          if (!req.headers.authorization) {
            res.setHeader(
              'www-authenticate',
              `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read"`
            )
            json(res, 401, { error: 'unauthorized' })
            return
          }
          json(res, 200, { jsonrpc: '2.0', id: 1, result: {} })
          return
        }
        if (u.pathname === '/.well-known/oauth-protected-resource/mcp') {
          json(res, 200, {
            authorization_servers: [origin],
            scopes_supported: ['read'],
            resource: `${origin}/mcp`
          })
          return
        }
        if (u.pathname === '/.well-known/oauth-authorization-server') {
          json(res, 200, {
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            code_challenge_methods_supported: ['S256'],
            scopes_supported: ['read']
          })
          return
        }
        if (req.method === 'POST' && u.pathname === '/register') {
          const data = JSON.parse(body) as Record<string, unknown>
          expect(data['redirect_uris']).toHaveLength(1)
          expect(data['token_endpoint_auth_method']).toBe('none')
          json(res, 200, { client_id: 'dynamic-client' })
          return
        }
        if (req.method === 'POST' && u.pathname === '/token') {
          const p = form(body)
          if (p.get('grant_type') === 'refresh_token') {
            refreshCalls++
            expect(p.get('refresh_token')).toBe('refresh-1')
            json(res, 200, {
              access_token: 'access-2',
              refresh_token: 'refresh-2',
              expires_in: 3600,
              token_type: 'Bearer'
            })
            return
          }
          tokenCalls++
          expect(p.get('grant_type')).toBe('authorization_code')
          expect(p.get('code')).toBe('auth-code')
          expect(p.get('code_verifier')).toBeTruthy()
          expect(p.get('resource')).toContain('/mcp')
          json(res, 200, {
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 3600,
            token_type: 'Bearer'
          })
          return
        }
        json(res, 404, { error: 'not found' })
      })
    })
    servers.push(server)
    port = await listen(server)

    const config: McpServerConfig = {
      type: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
      oauth: {}
    }
    let capturedAuthUrl = ''
    const manager = new McpOAuthManager(async (authUrl) => {
      capturedAuthUrl = authUrl
      const u = new URL(authUrl)
      const redirect = new URL(u.searchParams.get('redirect_uri') ?? '')
      const state = u.searchParams.get('state') ?? ''
      expect(u.searchParams.get('code_challenge_method')).toBe('S256')
      expect(u.searchParams.get('resource')).toContain('/mcp')
      await new Promise<void>((resolve, reject) => {
        const req = http.get(
          `${redirect.origin}${redirect.pathname}?code=auth-code&state=${encodeURIComponent(state)}`,
          (res) => {
            res.resume()
            res.on('end', resolve)
          }
        )
        req.on('error', reject)
      })
    })

    const result = await manager.authorize('remote', config)
    expect(result.ok).toBe(true)
    expect(capturedAuthUrl).toContain('/authorize')
    expect(tokenCalls).toBe(1)
    expect(await manager.getToken('remote', config)).toBe('access-1')
    expect(manager.status('remote', config).authorized).toBe(true)
    const refreshed = await manager.refresh('remote', config)
    expect(refreshed).toBe('access-2')
    expect(refreshCalls).toBe(1)
    manager.logout('remote')
    expect(manager.status('remote', config).authorized).toBe(false)
  })
})
