import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import path from 'node:path'
import { McpClient } from '../src/main/mcp/client'

describe('MCP stdio client', () => {
  let client: McpClient

  beforeAll(async () => {
    client = new McpClient({
      command: process.execPath,
      args: [path.join(process.cwd(), 'scripts/dev/mock-mcp.cjs')]
    })
    await client.connect()
  })

  afterAll(async () => {
    await client.close()
  })

  it('lists and calls tools including images', async () => {
    const tools = await client.listTools()
    expect(tools.map((t) => t.name)).toContain('echo')
    expect(tools.map((t) => t.name)).toContain('unread_messages')
    const echo = await client.callTool('echo', { text: 'hello' })
    expect(echo.content?.[0]?.text).toContain('echo: hello')
    const img = await client.callTool('return_image', {})
    expect(img.content?.some((c) => c.type === 'image')).toBe(true)
    const msgs = await client.callTool('unread_messages', { importantOnly: true })
    expect(msgs.content?.[0]?.text).toContain('合同')
  })
})

describe('MCP manager (mock server config)', () => {
  it('loads config, filters tools with allow/deny and calls them', async () => {
    const mod = await import('../src/main/mcp/manager')
    const store = await import('../src/main/store')
    const script = path.join(process.cwd(), 'scripts/dev/mock-mcp.cjs')
    mod.mcpManager.saveServers({
      mock: {
        command: process.execPath,
        args: [script],
        enabled: true,
        tools: { allow: ['echo', 'write_file'], deny: ['write_file'], confirm: ['echo'] }
      }
    })
    const tools = await mod.mcpManager.availableTools()
    const names = tools.map((t) => t.spec.name)
    expect(names).toContain('mcp__mock__echo')
    expect(names).not.toContain('mcp__mock__write_file')
    expect(names).not.toContain('mcp__mock__unread_messages')
    expect(names).toContain('mcp__mock__list_resources')
    const res = await mod.mcpManager.callTool('mcp__mock__echo', { text: 'manager' })
    expect(res.ok).toBe(true)
    expect(res.content).toContain('echo: manager')
    const writeSpec = tools.find((t) => t.spec.name === 'mcp__mock__echo')?.spec
    expect(writeSpec?.confirm).toBe('ask')
    mod.mcpManager.saveServers({})
    mod.mcpManager.reload()
    void store
  }, 15000)
})
