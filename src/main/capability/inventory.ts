/**
 * 知了桌面端的 Capability Catalog 装配。
 *
 * 内核只定义 Provider / Catalog / Resolver 契约；这里把现有管理器
 * （ToolRegistry、SkillManager、McpManager、配置、工作区 AGENTS.md）
 * 接成只读 Provider，不引入新的执行路径。
 */

import type { Automation, Skill, Watch } from '../../shared/agent'
import type { GlobalConfig } from '../../shared/config'
import type { Settings } from '../../shared/types'
import type { ToolRegistry } from '../agent/tools/registry'
import type { McpServerState } from '../mcp/manager'
import { skillManager } from '../skills/manager'
import { mcpManager } from '../mcp/manager'
import { getConfig } from '../config'
import { getSettings } from '../store'
import { watchManager } from '../proactive/watches'
import { automationManager } from '../automation/manager'
import { meetingSessionService } from '../host/meeting'
import {
  agentsMdContextDescriptors,
  collectCapabilityCatalog,
  projectInstructionsDescriptor,
  readAgentsInstructions,
  registryToolDescriptors,
  skillDescriptors,
  staticCapabilityProvider,
  type AgentsInstructionReadResult,
  type CapabilityCatalog,
  type CapabilityProvider
} from '../../../vendor/zhiliao-core/src/capability/index'
import { mcpServerDescriptors } from './providers/mcp'
import { disabledCustomToolDescriptors } from './providers/custom'
import {
  importedArtifactContextDescriptors,
  knowledgeContextDescriptors
} from './providers/resources'
import { triggerDescriptors } from './providers/triggers'
import { installedSkillIndex } from './installed-skills'
import { readInstallRecords } from './records'
import { importedBundleInstructionDescriptors } from './context-bundles'
import { desktopExtensionDescriptors, desktopExtensionToolNames } from '../extensions/service'

export interface RuntimeCapabilityCatalogInput {
  registry: ToolRegistry
  workspaceRoot: string
  settings?: Settings
  config?: GlobalConfig
  /** 测试 / 诊断可注入快照；默认读当前管理器。 */
  skills?: Skill[]
  isSkillEnabled?: (name: string) => boolean
  mcpServers?: McpServerState[]
  /** runtime 刚 await 出来的 MCP 可用工具快照（含 deferred 工具）。 */
  availableMcpTools?: Array<{ spec: import('../../shared/agent').ToolSpec; server: string; original: string }>
  agentsInstructions?: AgentsInstructionReadResult
  /** 要读取哪条子目录的 AGENTS.md 链；默认工作区根。 */
  targetPath?: string
  /** 任务运行中已经触发过的多个子目录目标；合并去重后一起进入计划。 */
  targetPaths?: string[]
  /** 用于过滤导入的、按身份启用的上下文来源。 */
  agentId?: string
  /** 测试 / 诊断可注入的触发器快照；默认读现有 Watch / 自动化管理器。 */
  watches?: Watch[]
  automations?: Automation[]
  watchesPausedAll?: boolean
}

export interface RuntimeCapabilityCatalog {
  catalog: CapabilityCatalog
  agentsInstructions: AgentsInstructionReadResult
}

function mergeAgentsInstructions(
  reads: AgentsInstructionReadResult[]
): AgentsInstructionReadResult {
  const documents = new Map<string, AgentsInstructionReadResult['documents'][number]>()
  const skipped = new Map<string, AgentsInstructionReadResult['skipped'][number]>()
  for (const read of reads) {
    for (const doc of read.documents) {
      if (!documents.has(doc.relativePath)) documents.set(doc.relativePath, doc)
    }
    for (const item of read.skipped) {
      if (!skipped.has(item.relativePath)) skipped.set(item.relativePath, item)
    }
  }
  return { documents: [...documents.values()], skipped: [...skipped.values()] }
}

export function buildRuntimeCapabilityCatalog(
  input: RuntimeCapabilityCatalogInput
): RuntimeCapabilityCatalog {
  const settings = input.settings ?? getSettings()
  const config = input.config ?? getConfig()
  const agentsInstructions =
    input.agentsInstructions ??
    mergeAgentsInstructions(
      input.targetPaths?.length
        ? input.targetPaths.map((targetPath) =>
            readAgentsInstructions(input.workspaceRoot, { targetPath })
          )
        : [readAgentsInstructions(input.workspaceRoot, { targetPath: input.targetPath })]
    )
  const skills = input.skills ?? skillManager.listAll()
  const isSkillEnabled = input.isSkillEnabled ?? ((name: string) => skillManager.isEnabled(name))
  const mcpServers = input.mcpServers ?? mcpManager.list()
  const mcpInstalls = new Map<
    string,
    { installationId: string; origin: 'agent-plugin'; version?: string; source: string }
  >()
  for (const record of readInstallRecords()) {
    if (record.kind !== 'agent-plugin') continue
    for (const name of record.mcpServers) {
      mcpInstalls.set(name, {
        installationId: record.id,
        origin: 'agent-plugin',
        ...(record.version ? { version: record.version } : {}),
        source: `Agent Plugin · ${record.name}`
      })
    }
  }

  const providers: CapabilityProvider[] = [
    // MCP 工具统一由 mcp-available-tools 提供：它会按 Server 当前状态过滤，
    // 并按安装记录补齐 packageId（身份范围 / 来源）。registry 里已注册的 MCP spec
    // 是任务开始时的快照，不能再先进目录（catalog 同 id 只保留第一条）。
    staticCapabilityProvider('registry-tools', () => {
      const extensionTools = desktopExtensionToolNames(input.agentId)
      return registryToolDescriptors(
        input.registry.list().filter((spec) => spec.source !== 'mcp' && !extensionTools.has(spec.name))
      )
    }),
    // 可执行扩展的真实状态（启用 / 停用 / 崩溃 / 待授权）进入同一份能力目录；
    // 启用中的扩展工具同时由 registry-tools 提供，这里按 id 去重时以先出现者为准。
    staticCapabilityProvider('executable-extensions', () => desktopExtensionDescriptors(input.agentId)),
    staticCapabilityProvider('mcp-servers', () => mcpServerDescriptors(mcpServers, mcpInstalls)),
    staticCapabilityProvider('mcp-available-tools', () => {
      const currentServers = new Map(mcpServers.map((server) => [server.name, server]))
      return (input.availableMcpTools ?? [])
        .filter((tool) => {
          const server = currentServers.get(tool.server)
          // 安装包被停用后，任务启动时的 MCP 工具快照不能再把工具带回计划。
          // 没有 Server 状态（例如测试注入的可用工具快照）时保持原行为；
          // 卸载后的快照清理由 runtime.notifyCapabilityChanged 负责。
          return !server || server.status !== 'disabled'
        })
        .map((tool) => {
          const base = registryToolDescriptors([
            { ...tool.spec, server: tool.spec.server ?? tool.server }
          ])[0]!
          const install = mcpInstalls.get(tool.server)
          if (!install) return base
          return {
            ...base,
            packageId: install.installationId,
            origin: install.origin,
            ...(install.version ? { version: install.version } : {}),
            source: install.source
          }
        })
    }),
    staticCapabilityProvider('skills', () => {
      const installed = installedSkillIndex()
      return skillDescriptors(skills, isSkillEnabled).map((descriptor) => {
        const name = descriptor.provides[0] ?? ''
        const entry = installed.get(name)
        if (!entry) return descriptor
        // 同名 Skill 由内置 / 用户目录提供时，不把来源错记到安装包上。
        const actual = skills.find((skill) => skill.name === name)
        if (actual && actual.dir !== entry.skill.dir) return descriptor
        const enabled = entry.enabled && isSkillEnabled(entry.skill.name)
        return {
          ...descriptor,
          packageId: entry.installationId,
          origin: entry.origin,
          version: entry.installationVersion ?? descriptor.version,
          source: entry.source,
          health: enabled ? 'ready' : 'disabled',
          enabled,
          ...(enabled
            ? {}
            : {
                disabledReason: entry.enabled
                  ? '用户已停用这个 Skill'
                  : '所属能力包已停用'
              })
        }
      })
    }),
    staticCapabilityProvider('disabled-custom-tools', () =>
      disabledCustomToolDescriptors(config.tools)
    ),
    staticCapabilityProvider('workspace-context', () => {
      const out = []
      if (settings.project.enabled) {
        const project = projectInstructionsDescriptor(settings.project.instructions)
        if (project) out.push(project)
      }
      out.push(...agentsMdContextDescriptors(agentsInstructions))
      return out
    }),
    staticCapabilityProvider('context-bundle-context', () =>
      importedBundleInstructionDescriptors(input.agentId)
    ),
    staticCapabilityProvider('knowledge-context', () =>
      knowledgeContextDescriptors(input.agentId)
    ),
    staticCapabilityProvider('artifact-context', () =>
      importedArtifactContextDescriptors(input.agentId)
    ),
    staticCapabilityProvider('triggers', () => {
      let watches: Watch[]
      let automations: Automation[]
      let pausedAll: boolean
      try {
        watches = input.watches ?? watchManager.list()
      } catch {
        watches = []
      }
      try {
        automations = input.automations ?? automationManager.list()
      } catch {
        automations = []
      }
      try {
        pausedAll = input.watchesPausedAll ?? watchManager.pausedAll()
      } catch {
        pausedAll = false
      }
      return triggerDescriptors({
        watches,
        automations,
        watchesPausedAll: pausedAll
      })
    }),
    // 特权会话（阶段 5）：只暴露 descriptor / 能力计划绑定；真正启动、订阅与
    // 资源归属仍由 PrivilegedCapabilityHost / 领域服务校验。
    staticCapabilityProvider('privileged-sessions', () => meetingSessionService.host.descriptors())
  ]
  return { catalog: collectCapabilityCatalog(providers), agentsInstructions }
}
