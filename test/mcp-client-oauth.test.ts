import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { McpClient } from '../src/main/mcp/client'

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

describe('MCP HTTP auth provider', () => {
  it('adds a bearer token and refreshes it once after a 401', async () => {
    let token = 'expired'
    let refreshes = 0
    let unauthorized = 0
    let port = 0
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        if (req.headers.authorization !== 'Bearer fresh') {
          unauthorized++
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end('{"error":"unauthorized"}')
          return
        }
        const msg = JSON.parse(body) as { id?: number; method?: string }
        if (msg.id === undefined) {
          res.writeHead(202)
          res.end()
          return
        }
        const result =
          msg.method === 'tools/list'
            ? { tools: [{ name: 'echo', description: 'echo' }] }
            : { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'test', version: '1' } }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
      })
    })
    port = await listen(server)
    const client = new McpClient(
      { type: 'http', url: `http://127.0.0.1:${port}/mcp` },
      {
        token: async () => token,
        refresh: async () => {
          refreshes++
          token = 'fresh'
          return token
        }
      }
    )
    try {
      await client.connect()
      const tools = await client.listTools()
      expect(tools.map((t) => t.name)).toEqual(['echo'])
      expect(refreshes).toBe(1)
      expect(unauthorized).toBe(1)
    } finally {
      await client.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
