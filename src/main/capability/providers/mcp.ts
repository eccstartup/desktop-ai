import type { CapabilityDescriptor, CapabilityHealth } from '../../../shared/capability'
import type { McpServerState } from '../../mcp/manager'
import { toolCapabilityId } from '../../../../vendor/zhiliao-core/src/capability/descriptors'

function serverHealth(server: McpServerState): {
  health: CapabilityHealth
  reason?: string
  enabled: boolean
} {
  if (server.status === 'disabled') {
    return { health: 'disabled', reason: 'MCP Server 未启用', enabled: false }
  }
  if (server.status === 'ready') return { health: 'ready', enabled: true }
  if (server.oauth?.configured && !server.oauth.authorized) {
    return { health: 'needs-auth', reason: '需要 OAuth 授权', enabled: true }
  }
  if (server.status === 'error') {
    return { health: 'error', reason: server.lastError ?? 'MCP Server 连接失败', enabled: true }
  }
  return { health: 'needs-config', reason: 'MCP Server 正在连接或尚未配置完成', enabled: true }
}

/**
 * MCP Server 的目录适配：每个 Server 一条诊断汇总（diagnostic=true，不可直接调用），
 * 每个已发现工具一条可解析的 tool Descriptor。Server 停用 / 出错时条目仍在，
 * 只是 health 不同——这是排查“为什么这个 MCP 工具没出现”的入口。
 */
export interface McpInstallInfo {
  installationId: string
  origin: 'agent-plugin'
  version?: string
  source: string
}

export function mcpServerDescriptors(
  servers: McpServerState[],
  installs?: Map<string, McpInstallInfo>
): CapabilityDescriptor[] {
  const out: CapabilityDescriptor[] = []
  for (const server of servers) {
    const state = serverHealth(server)
    const packageId = `mcp:${server.name}`
    const install = installs?.get(server.name)
    const origin: CapabilityDescriptor['origin'] = install?.origin ?? 'local'
    const source = install?.source ?? 'MCP 配置'
    out.push({
      id: packageId,
      kind: 'tool',
      packageId: install?.installationId ?? packageId,
      origin,
      ...(install?.version ? { version: install.version } : {}),
      title: `MCP · ${server.name}`,
      description: server.tools.length
        ? `${server.tools.length} 个工具`
        : server.lastError ?? (server.status === 'ready' ? '已连接，没有工具' : '未连接'),
      provides: server.tools.map((t) => t.mapped),
      health: state.health,
      healthReason: state.reason,
      enabled: state.enabled,
      disabledReason: state.health === 'disabled' ? state.reason : undefined,
      source,
      diagnostic: true
    })
    for (const tool of server.tools) {
      out.push({
        id: toolCapabilityId({ name: tool.mapped, source: 'mcp', server: server.name }),
        kind: 'tool',
        packageId: install?.installationId ?? packageId,
        origin,
        ...(install?.version ? { version: install.version } : {}),
        title: `${server.name} · ${tool.original}`,
        description: tool.description,
        provides: [tool.mapped],
        health: state.health,
        healthReason: state.reason,
        enabled: state.enabled,
        disabledReason: state.health === 'disabled' ? state.reason : undefined,
        source,
        tool: { name: tool.mapped, risk: tool.risk, source: 'mcp', server: server.name }
      })
    }
  }
  return out
}
