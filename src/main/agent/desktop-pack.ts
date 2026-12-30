import { registerBuiltinTools } from './tools/builtin'
import { registerMemoryTools } from './tools/memory-tools'
import { registerSkillTools } from './tools/skill-tools'
import { registerScriptTools } from './tools/script-tools'
import { registerWebTools } from './tools/web-tools'
import { registerFsTools } from './tools/fs-tools'
import { registerDocumentTools } from './tools/document-tools'
import { registerMcpConfigTool } from './tools/mcp-config'
import { registerCapabilityPluginTools } from './tools/capability-tools'
import { registerMaterialTools } from './tools/material-tools'
import { registerExtraTools } from './runtime-extra-tools'
import { registerKernelTools } from './tools/kernel-tools'
import { registerExtensionTools } from './tools/extension-tools'
import type { ToolRegistry } from './tools/registry'
import type { Source } from './runtime-types'

export function installDesktopTools(
  registry: ToolRegistry,
  env: {
    workspaceRoot?: string
    allowOutsideWorkspace?: boolean
    agentId?: string
    tools?: { mcpServers?: string[] | null }
  },
  source: Source,
  opts: { legacyDesktopEnabled?: boolean } = {}
): void {
  registerBuiltinTools(registry)
  registerMemoryTools(registry)
  registerSkillTools(registry)
  registerScriptTools(registry)
  registerWebTools(registry)
  registerFsTools(registry, {
    workspaceRoot: env.workspaceRoot,
    allowOutsideWorkspace: env.allowOutsideWorkspace
  })
  registerDocumentTools(registry, {
    workspaceRoot: env.workspaceRoot,
    allowOutsideWorkspace: env.allowOutsideWorkspace,
    agentId: env.agentId,
    mcpServers: env.tools?.mcpServers
  })
  registerMcpConfigTool(registry)
  // 装第三方代码只能在桌面 chat / code 任务里由用户明确要求并确认；
  // 不从 IM / 自动化 / 对等消息开放。
  if (source === 'chat' || source === 'code') registerCapabilityPluginTools(registry)
  registerMaterialTools(registry)
  // 内核自更新只从桌面对话 / 代码模式开放；不从 IM、自动化或对等消息触发重启。
  if (source === 'chat' || source === 'code') registerKernelTools(registry)
  // 可执行扩展管理同样只从桌面对话 / 代码模式开放；不从 IM、自动化或对等消息卸载。
  if (source === 'chat' || source === 'code') registerExtensionTools(registry)
  registerExtraTools(registry, source, opts)
}
