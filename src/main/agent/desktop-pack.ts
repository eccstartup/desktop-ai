import { registerBuiltinTools } from './tools/builtin'
import { registerMemoryTools } from './tools/memory-tools'
import { registerSkillTools } from './tools/skill-tools'
import { registerScriptTools } from './tools/script-tools'
import { registerWebTools } from './tools/web-tools'
import { registerFsTools } from './tools/fs-tools'
import { registerMcpConfigTool } from './tools/mcp-config'
import { registerMaterialTools } from './tools/material-tools'
import { registerExtraTools } from './runtime-extra-tools'
import type { ToolRegistry } from './tools/registry'
import type { Source } from './runtime-types'

export function installDesktopTools(
  registry: ToolRegistry,
  env: { workspaceRoot?: string; allowOutsideWorkspace?: boolean },
  source: Source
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
  registerMcpConfigTool(registry)
  registerMaterialTools(registry)
  registerExtraTools(registry, source)
}
