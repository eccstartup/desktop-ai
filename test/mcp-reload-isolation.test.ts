import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mcpManager } from '../src/main/mcp/manager'
import type { McpServerConfig } from '../src/main/mcp/client'

const mockServer = path.join(process.cwd(), 'scripts/dev/mock-mcp.cjs')

function server(extra: Partial<McpServerConfig> = {}): McpServerConfig {
  return { command: process.execPath, args: [mockServer], enabled: true, ...extra }
}

afterEach(() => {
  mcpManager.saveServers({})
})

describe('MCP config reload keeps unrelated servers alive', () => {
  it('does not disconnect a ready server when another one is disabled', async () => {
    mcpManager.saveServers({ keep: server(), drop: server() })
    const tools = await mcpManager.availableTools()
    expect(tools.some((tool) => tool.server === 'keep')).toBe(true)
    expect(tools.some((tool) => tool.server === 'drop')).toBe(true)
    expect(mcpManager.list().every((item) => item.status === 'ready')).toBe(true)

    // 停用 drop 只应影响 drop：keep 的进程、状态与工具表都要原样保留。
    mcpManager.saveServers({ keep: server(), drop: server({ enabled: false }) })
    const states = mcpManager.list()
    expect(states.find((item) => item.name === 'keep')?.status).toBe('ready')
    expect(states.find((item) => item.name === 'drop')?.status).toBe('disabled')

    const stillThere = await mcpManager.callTool('mcp__keep__echo', { text: 'after disable' })
    expect(stillThere.ok).toBe(true)
    expect(stillThere.content).toContain('echo: after disable')

    const gone = await mcpManager.callTool('mcp__drop__echo', { text: 'after disable' })
    expect(gone.ok).toBe(false)
  }, 15000)

  it('drops stale tools for a changed server but keeps the others untouched', async () => {
    mcpManager.saveServers({ keep: server(), edit: server() })
    await mcpManager.availableTools()
    expect(mcpManager.list().find((item) => item.name === 'keep')?.status).toBe('ready')

    // 修改 edit 的配置：只有 edit 被重建，keep 连接不受影响。
    mcpManager.saveServers({ keep: server(), edit: server({ env: { CHANGED: '1' } }) })
    const states = mcpManager.list()
    expect(states.find((item) => item.name === 'keep')?.status).toBe('ready')
    expect(states.find((item) => item.name === 'edit')?.status).toBe('disabled')

    const keep = await mcpManager.callTool('mcp__keep__echo', { text: 'still alive' })
    expect(keep.ok).toBe(true)
    // edit 的旧工具条目已失效，不会悄悄调用到旧进程上。
    await expect(mcpManager.callTool('mcp__edit__echo', { text: 'stale' })).resolves.toMatchObject({
      ok: false
    })

    // 下一次任务装配时会重新连接并重建 edit 的工具。
    await mcpManager.availableTools()
    expect(mcpManager.list().find((item) => item.name === 'edit')?.status).toBe('ready')
    const edit = await mcpManager.callTool('mcp__edit__echo', { text: 'fresh' })
    expect(edit.ok).toBe(true)
  }, 15000)
})
