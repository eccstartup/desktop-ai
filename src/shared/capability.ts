/**
 * 应用层共享的能力契约类型。
 *
 * 契约本体在 zhiliao-core 内核里（vendor/zhiliao-core/src/capability/types.ts），
 * 这里只做类型转发，避免主进程和渲染层各记一份。
 */

export type {
  CapabilityKind,
  CapabilityOrigin,
  CapabilityHealth,
  CapabilityToolInfo,
  CapabilityContextInfo,
  CapabilityDescriptor,
  TaskCapabilityContext,
  TaskCapabilityExclusion,
  TaskCapabilityPlan
} from '../../vendor/zhiliao-core/src/capability/types'

/** 可安装的能力包种类（首期只支持 Agent Plugins 1.1.0 与 Agent Skills）。 */
export type CapabilityInstallKind = 'agent-plugin' | 'agent-skill'

export type CapabilityInstallHealth = 'ready' | 'needs-config' | 'needs-auth' | 'error' | 'disabled'

export interface CapabilityInstallSkill {
  name: string
  description?: string
  /** 已安装的 Skill 目录（绝对路径，位于安装根目录内）。 */
  dir: string
}

/**
 * 一份安装记录：回答“装了什么、从哪来、装了哪些组件、用户授权了什么”。
 * 记录本身不包含执行器；MCP 配置写入原有 mcp.json，Skills 由 SkillManager 读取。
 */
export interface CapabilityInstallRecord {
  id: string
  kind: CapabilityInstallKind
  name: string
  version?: string
  description?: string
  /** 安装时的来源目录（用于“重新安装 / 升级”）。 */
  sourcePath: string
  contentHash: string
  installedAt: number
  updatedAt: number
  /** 安装包的受管副本目录。 */
  root: string
  /** 安装来源：用户从设置 / 对话安装，或由知了自己安装。用于限制自主管理只能处理自己安装的能力包。 */
  installedBy?: 'user' | 'agent'
  /** 独立的持久化数据目录（${PLUGIN_DATA}）；升级保留，卸载时由用户决定是否清除。 */
  dataDir: string
  enabled: boolean
  /**
   * 启用范围：省略 / 空数组表示所有身份；非空时只对这些 agent id 生效。
   * 它只收窄「哪些身份能用」，不绕过工具风险确认与身份原有工具范围。
   */
  enabledAgentIds?: string[]
  skills: CapabilityInstallSkill[]
  /** 写入 mcp.json 的 Server 名（带插件命名空间）。 */
  mcpServers: string[]
  /** 声明的资源需求；只是提示与审计，不是系统级沙箱。 */
  requirements: string[]
  /** 用户启用时同意的权限项。 */
  grantedPermissions: string[]
  hooksPresent: boolean
  unsupported: string[]
  warnings: string[]
  health: CapabilityInstallHealth
  lastError?: string
  /** 最近一次健康检查发现的问题（只读诊断，不改变启用状态）。 */
  healthIssues?: string[]
  /**
   * 用户逐项授权的 hooks handler id。只有这里列出的 handler 才会运行；
   * 缺失 / 空数组 = 不执行任何 hook（导入不等于授权）。
   */
  approvedHooks?: string[]
}

/** 安装界面的 hook handler 视图：是否支持、是否已逐项授权。 */
export interface CapabilityInstallHookView {
  installId: string
  installName: string
  hookId: string
  event: string
  command: string
  args: string[]
  supported: boolean
  approved: boolean
  reason?: string
}

/** 安装前预览：不写文件、不连接 MCP、不执行 hooks / 脚本。 */
export interface CapabilityInstallPreview {
  ok: boolean
  kind?: CapabilityInstallKind
  name?: string
  version?: string
  description?: string
  sourcePath: string
  contentHash?: string
  skills: Array<{ name: string; ok: boolean; description?: string; issues: string[] }>
  mcpServers: Array<{
    name: string
    server: string
    transport: 'stdio' | 'http' | 'unsupported'
    target?: string
  }>
  hooksPresent: boolean
  /** plugin.json 的 com.eccstartup.zhiliao.documents 声明；只展示，不执行。 */
  documentProviders?: Array<{
    id: string
    name: string
    extensions: string[]
    capabilities: string[]
    server: string
  }>
  unsupported: string[]
  requirements: string[]
  /** 与已有 Skill / MCP / 安装冲突、安装时会被跳过的项。 */
  conflicts: string[]
  warnings: string[]
  error?: string
  alreadyInstalled?: boolean
}

export interface CapabilityInstallResult {
  ok: boolean
  record?: CapabilityInstallRecord
  error?: string
  skipped?: string[]
}

/** 可携带上下文包的导出选择：只接受用户明确勾选的项（白名单输入）。 */
export interface ContextBundleExportSelection {
  materialIds?: string[]
  /** 选中某个不可变快照；没选时导出当前最新快照。 */
  materialSnapshots?: Record<string, string>
  skillNames?: string[]
  /** 用户选择的本地成果文件路径。 */
  artifactPaths?: string[]
  /** 是否把项目指令另存为包内 AGENTS.md。 */
  instructionsSource?: 'none' | 'project' | 'agents-md'
  /** 导出 AGENTS.md 时使用的工作区根目录；默认用 settings.project.root。 */
  workspaceRoot?: string
}

export interface ContextBundleLinkIssue {
  from: string
  target: string
  reason: string
}

export interface ContextBundleExportPreviewView {
  ok: boolean
  error?: string
  files: Array<{ path: string; bytes: number }>
  totals: { files: number; bytes: number }
  manifest?: import('../../vendor/zhiliao-core/src/capability/context-bundle').ContextBundleManifest
  issues: import('../../vendor/zhiliao-core/src/capability/context-bundle').ContextBundleIssue[]
  skipped: string[]
  sensitive: import('../../vendor/zhiliao-core/src/capability/context-bundle').ContextBundleSecretFinding[]
  /** 无法改写的本地链接（保持原样，不伪造目标）。 */
  unresolvedLinks: ContextBundleLinkIssue[]
}

export interface ContextBundleExportResultView extends ContextBundleExportPreviewView {
  /** 实际写入的包根目录。 */
  path?: string
}

export interface ContextBundleImportKnowledgePreview {
  id: string
  title: string
  source: { kind: 'file' | 'web' | 'text'; url?: string }
  contentHash: string
  chars: number
  bytes: number
  tags: string[]
  snapshotAt: number
  license?: string
  /** 本地资料库已有相同内容；仍会生成新的本地 material id 与快照。 */
  duplicateContent: boolean
}

export interface ContextBundleImportSkillPreview {
  name: string
  files: number
  valid: boolean
  conflict: boolean
  /** 冲突来自哪里：本地 / 内置 Skill、受管 Agent Skill 安装，还是插件包里的 Skill。 */
  conflictKind?: 'local' | 'installed' | 'plugin'
  /** 是否允许通过 conflictPolicy: 'replace' 显式替换（仅受管的同名 Agent Skill 安装）。 */
  replaceable?: boolean
  reason?: string
}

export interface ContextBundleImportArtifactPreview {
  path: string
  relativePath: string
  bytes: number
  sha256: string
}

export interface ContextBundleImportPreviewView {
  ok: boolean
  error?: string
  manifest?: import('../../vendor/zhiliao-core/src/capability/context-bundle').ContextBundleManifest
  instructions?: { present: boolean; sha256?: string; bytes?: number; excerpt?: string }
  skills: ContextBundleImportSkillPreview[]
  knowledge: ContextBundleImportKnowledgePreview[]
  artifacts: ContextBundleImportArtifactPreview[]
  issues: import('../../vendor/zhiliao-core/src/capability/context-bundle').ContextBundleIssue[]
  unsupported: string[]
  skipped: Array<{ kind: 'instructions' | 'skill' | 'knowledge' | 'artifact'; name: string; reason: string }>
  totals: { files: number; bytes: number }
  conflicts: string[]
  warnings: string[]
}

export interface ContextBundleImportOptions {
  token: string
  /** 导入的知识归属某个身份；不传为所有智能体共享。 */
  ownerAgentId?: string
  includeKnowledge?: boolean
  includeSkills?: boolean
  includeArtifacts?: boolean
  includeInstructions?: boolean
  /**
   * 同名 Skill 冲突的处理。默认 skip（不覆盖）。
   * replace 只替换由能力安装管理、且可替换的同名 Agent Skill；本地 / 内置 / 插件里的同名 Skill 仍跳过。
   */
  conflictPolicy?: 'skip' | 'replace'
}

export interface ContextBundleImportedKnowledge {
  bundleId: string
  title: string
  materialId: string
  snapshotId: string
  contentHash: string
}

export interface ContextBundleImportResult {
  ok: boolean
  error?: string
  recordId?: string
  knowledge: ContextBundleImportedKnowledge[]
  skills: Array<{ name: string; ok: boolean; installationId?: string; error?: string }>
  artifacts: Array<{ path: string; relativePath: string; localPath?: string; bytes: number; sha256: string }>
  instructions?: { ok: boolean; path?: string; sha256?: string; bytes?: number; error?: string }
  warnings: string[]
}

/** 一次已提交的 Context Bundle 导入（用于审计与导入的指令来源）。 */
export interface ContextBundleImportRecord {
  id: string
  importedAt: number
  ownerAgentId?: string
  sourceName?: string
  bundleCreatedAt?: number
  /** 导入的 AGENTS.md 文档；可按文档独立启停（缺省 enabled 视为 true）。 */
  instructions?: { path: string; sha256: string; bytes: number; enabled?: boolean }
  knowledge: ContextBundleImportedKnowledge[]
  skills: Array<{ name: string; ok: boolean; installationId?: string; error?: string }>
  artifacts: Array<{ path: string; relativePath: string; localPath: string; bytes: number; sha256: string }>
  unsupported: string[]
  warnings: string[]
}

export interface ContextBundleImportPreviewResponse {
  ok: boolean
  canceled?: boolean
  token?: string
  preview?: ContextBundleImportPreviewView
  error?: string
}

export interface ContextBundleExportResponse extends ContextBundleExportResultView {
  canceled?: boolean
}

/** Agent Plugins 1.1.0 导出选择：只导出用户明确勾选的 Skills 与 MCP Server。 */
export interface AgentPluginExportSelection {
  /** Agent Plugins 的 plugin.json name；必须是小写字母、数字、连字符、点。 */
  name: string
  version?: string
  description?: string
  skillNames?: string[]
  mcpServerNames?: string[]
}

export interface AgentPluginExportSkillOption {
  name: string
  description?: string
  exportable: boolean
  reason?: string
}

export interface AgentPluginExportMcpServerOption {
  name: string
  transport: 'stdio' | 'http' | 'unsupported'
  exportable: boolean
  reason?: string
}

/** 设置页可勾选的导出候选项；只读，不连接 MCP、不执行脚本 / hooks。 */
export interface AgentPluginExportOptions {
  skills: AgentPluginExportSkillOption[]
  mcpServers: AgentPluginExportMcpServerOption[]
}

export interface AgentPluginExportPreviewView {
  ok: boolean
  files: Array<{ path: string; bytes: number }>
  totals: { files: number; bytes: number }
  manifest?: {
    schema: string
    name: string
    version?: string
    description?: string
  }
  skills: string[]
  mcpServers: string[]
  skipped: string[]
  warnings: string[]
  sensitive: Array<{ path: string; rule: string; preview: string }>
  error?: string
}

export interface AgentPluginExportResponse extends AgentPluginExportPreviewView {
  canceled?: boolean
  /** 实际写出的 Agent Plugins 目录。 */
  path?: string
}
