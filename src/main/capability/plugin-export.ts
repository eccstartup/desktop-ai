/**
 * Agent Plugins 1.1.0 导出的桌面端适配层。
 *
 * 这里把知了当前的 Skills / MCP 配置翻译成 Agent Plugins 标准字段：
 * - 只导出用户明确选择的项；
 * - 只写标准字段，宿主配置（enabled / tools / exposure / timeoutMs / oauth）不导出；
 * - 凭证和宿主密钥引用不导出；
 * - 安装包的 PLUGIN_ROOT / PLUGIN_DATA 路径还原成占位符；
 * - 不导出 hooks 与 hook 授权记录。
 */

import path from 'node:path'
import {
  validateAgentSkillDirectory
} from '../../../vendor/zhiliao-core/src/capability/agent-skills'
import {
  previewAgentPluginExport,
  writeAgentPluginExport,
  type AgentPluginExportInput,
  type AgentPluginExportHttpServer,
  type AgentPluginExportStdioServer
} from '../../../vendor/zhiliao-core/src/capability/agent-plugins-export'
import { scanContextBundleText } from '../../../vendor/zhiliao-core/src/capability/context-bundle'
import type {
  AgentPluginExportMcpServerOption,
  AgentPluginExportOptions,
  AgentPluginExportPreviewView,
  AgentPluginExportResponse,
  AgentPluginExportSelection,
  AgentPluginExportSkillOption
} from '../../shared/capability'
import type { McpServerConfig } from '../mcp/client'
import { mcpManager } from '../mcp/manager'
import { skillManager } from '../skills/manager'
import { readInstallRecords } from './records'

const SENSITIVE_KEY =
  /(authorization|token|secret|password|passwd|api[_-]?key|cookie|credential)/i
const SECRET_VALUE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/i
const HOST_SECRET_REF = /\$\{(?:secret|env):[^}]+\}/

interface ExportRoots {
  root: string
  dataDir: string
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

function within(parent: string, candidate: string): string | null {
  const rel = path.relative(parent, candidate)
  if (!rel) return ''
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  return toPosix(rel)
}

function installRoots(): ExportRoots[] {
  return readInstallRecords()
    .map((record) => ({
      root: path.resolve(record.root),
      dataDir: path.resolve(record.dataDir)
    }))
    .sort((a, b) => b.root.length - a.root.length)
}

function portablePlaceholder(value: string, roots: ExportRoots[]): string {
  if (!path.isAbsolute(value)) return value
  for (const item of roots) {
    const inRoot = within(item.root, value)
    if (inRoot !== null) return inRoot ? `\${PLUGIN_ROOT}/${inRoot}` : '${PLUGIN_ROOT}'
    const inData = within(item.dataDir, value)
    if (inData !== null) return inData ? `\${PLUGIN_DATA}/${inData}` : '${PLUGIN_DATA}'
  }
  return value
}

function portableCommand(value: string, roots: ExportRoots[]): { value?: string; error?: string } {
  if (!value.trim()) return { error: 'stdio Server 缺少 command' }
  if (/\s/.test(value)) {
    return { error: 'command 必须是单个可执行 token，不能包含空白字符' }
  }
  if (value.includes('${PLUGIN_ROOT}') || value.includes('${PLUGIN_DATA}')) {
    return { error: 'command 不能使用 PLUGIN_ROOT / PLUGIN_DATA 占位符' }
  }
  if (path.isAbsolute(value)) {
    for (const item of roots) {
      const inRoot = within(item.root, value)
      if (inRoot !== null) return { value: inRoot ? `./${inRoot}` : './' }
    }
    return { error: 'command 是插件目录之外的绝对路径，无法转成可移植路径' }
  }
  if (value.startsWith('./')) return { value }
  if (value.includes('/') || value.includes('\\')) {
    return { error: 'command 只能是裸命令名，或以 ./ 开头的插件内相对路径' }
  }
  return { value }
}

function portableCwd(value: string, roots: ExportRoots[]): { value?: string; error?: string } {
  if (!value.trim()) return { value: undefined }
  if (value === '${PLUGIN_ROOT}' || value.startsWith('${PLUGIN_ROOT}/')) return { value }
  if (value === '${PLUGIN_DATA}' || value.startsWith('${PLUGIN_DATA}/')) return { value }
  if (value.startsWith('./')) return { value }
  if (!path.isAbsolute(value)) {
    return { error: 'cwd 必须是 ./ 相对路径，或使用 PLUGIN_ROOT / PLUGIN_DATA 占位符' }
  }
  for (const item of roots) {
    const inRoot = within(item.root, value)
    if (inRoot !== null) return { value: inRoot ? `\${PLUGIN_ROOT}/${inRoot}` : '${PLUGIN_ROOT}' }
    const inData = within(item.dataDir, value)
    if (inData !== null) return { value: inData ? `\${PLUGIN_DATA}/${inData}` : '${PLUGIN_DATA}' }
  }
  return { error: 'cwd 是插件目录之外的绝对路径，无法转成可移植路径' }
}

function looksSensitive(value: string): boolean {
  return SECRET_VALUE.test(value) || scanContextBundleText(value).length > 0
}

function cleanStringMap(
  raw: Record<string, string> | undefined,
  roots: ExportRoots[],
  context: { server: string; field: 'env' | 'headers' },
  warnings: string[]
): Record<string, string> | undefined {
  if (!raw) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue
    if (SENSITIVE_KEY.test(key) || HOST_SECRET_REF.test(value) || looksSensitive(value)) {
      warnings.push(`MCP「${context.server}」：已移除疑似凭证或宿主密钥引用 ${context.field}.${key}`)
      continue
    }
    out[key] = context.field === 'env' ? portablePlaceholder(value, roots) : value
  }
  return Object.keys(out).length ? out : undefined
}

function portableArgs(
  args: string[] | undefined,
  roots: ExportRoots[]
): { args?: string[]; error?: string } {
  if (!args) return {}
  const out: string[] = []
  for (const value of args) {
    if (typeof value !== 'string') continue
    if (looksSensitive(value)) {
      return { error: 'args 疑似包含凭证，无法安全导出' }
    }
    out.push(portablePlaceholder(value, roots))
  }
  return { args: out }
}

function portMcpServer(
  name: string,
  cfg: McpServerConfig,
  roots: ExportRoots[],
  warnings: string[]
): { server?: AgentPluginExportStdioServer | AgentPluginExportHttpServer; error?: string } {
  const isHttp = cfg.type === 'http' || Boolean(cfg.url && !cfg.command)
  if (isHttp) {
    if (typeof cfg.url !== 'string' || !cfg.url.trim()) {
      return { error: 'HTTP Server 缺少 url' }
    }
    if (looksSensitive(cfg.url)) return { error: 'url 疑似包含凭证，无法安全导出' }
    const headers = cleanStringMap(cfg.headers, roots, { server: name, field: 'headers' }, warnings)
    return {
      server: {
        type: 'streamable-http',
        url: cfg.url,
        ...(headers ? { headers } : {})
      }
    }
  }
  if (typeof cfg.command !== 'string' || !cfg.command.trim()) {
    return { error: '无法识别的 MCP Server 配置（既没有 command 也没有 url）' }
  }
  if (looksSensitive(cfg.command)) return { error: 'command 疑似包含凭证，无法安全导出' }
  const command = portableCommand(cfg.command, roots)
  if (command.error || !command.value) return { error: command.error ?? 'command 不可导出' }
  const args = portableArgs(cfg.args, roots)
  if (args.error) return { error: args.error }
  const env = cleanStringMap(cfg.env, roots, { server: name, field: 'env' }, warnings)
  let cwd: string | undefined
  if (cfg.cwd !== undefined) {
    const converted = portableCwd(cfg.cwd, roots)
    if (converted.error) return { error: `cwd：${converted.error}` }
    cwd = converted.value
  }
  return {
    server: {
      type: 'stdio',
      command: command.value,
      ...(args.args?.length ? { args: args.args } : {}),
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {})
    }
  }
}

export interface PreparedAgentPluginExport {
  input?: AgentPluginExportInput
  skipped: string[]
  warnings: string[]
  error?: string
}

/**
 * 把界面上的名称选择翻译成内核导出输入。未知或不可导出的项跳过并报告。
 * 这里只读当前配置，不连接 MCP、不执行 Skill 脚本或 hooks。
 */
export function buildAgentPluginExportInput(
  selection: AgentPluginExportSelection
): PreparedAgentPluginExport {
  const skipped: string[] = []
  const warnings: string[] = []
  const name = typeof selection?.name === 'string' ? selection.name.trim() : ''
  if (!name) return { skipped, warnings, error: '请填写 Agent Plugins 包名（name）' }

  const allSkills = skillManager.listAll()
  const skills: AgentPluginExportInput['skills'] = []
  const seenSkills = new Set<string>()
  for (const selected of new Set(selection.skillNames ?? [])) {
    if (seenSkills.has(selected)) continue
    const skill = allSkills.find((item) => item.name === selected)
    if (!skill) {
      skipped.push(`Skill「${selected}」不存在`)
      continue
    }
    if (skill.builtin) {
      skipped.push(`Skill「${selected}」是内置 Skill，不导出`)
      continue
    }
    if (!skill.dir) {
      skipped.push(`Skill「${selected}」没有可读取的目录`)
      continue
    }
    const validation = validateAgentSkillDirectory(skill.dir)
    if (!validation.ok) {
      skipped.push(
        `Skill「${selected}」不符合 Agent Skills 规范：${validation.errors
          .map((item) => item.message)
          .join('；')}`
      )
      continue
    }
    seenSkills.add(selected)
    skills.push({ dir: skill.dir })
  }

  const mcpServers: NonNullable<AgentPluginExportInput['mcpServers']> = {}
  const rawServers = mcpManager.rawServers()
  const roots = installRoots()
  for (const selected of new Set(selection.mcpServerNames ?? [])) {
    const cfg = rawServers[selected]
    if (!cfg) {
      skipped.push(`MCP Server「${selected}」不存在`)
      continue
    }
    const ported = portMcpServer(selected, cfg, roots, warnings)
    if (!ported.server || ported.error) {
      skipped.push(`MCP Server「${selected}」未导出：${ported.error ?? '配置不可导出'}`)
      continue
    }
    mcpServers[selected] = ported.server
  }

  return {
    input: {
      manifest: {
        name,
        ...(selection.version?.trim() ? { version: selection.version.trim() } : {}),
        ...(selection.description?.trim() ? { description: selection.description.trim() } : {})
      },
      skills,
      mcpServers
    },
    skipped,
    warnings
  }
}

function failureView(error: string, skipped: string[], warnings: string[]): AgentPluginExportPreviewView {
  return {
    ok: false,
    files: [],
    totals: { files: 0, bytes: 0 },
    skills: [],
    mcpServers: [],
    skipped,
    warnings,
    sensitive: [],
    error
  }
}

function manifestSummary(
  manifest: AgentPluginExportPreviewView['manifest']
): AgentPluginExportPreviewView['manifest'] {
  return manifest
    ? {
        schema: manifest.schema,
        name: manifest.name,
        ...(manifest.version ? { version: manifest.version } : {}),
        ...(manifest.description ? { description: manifest.description } : {})
      }
    : undefined
}

/** 设置页可选的 Skills / MCP Server 列表；不可导出的项也会列出原因。 */
export function listAgentPluginExportOptions(): AgentPluginExportOptions {
  const skills: AgentPluginExportSkillOption[] = []
  for (const skill of skillManager.listAll()) {
    if (skill.builtin) continue
    let exportable = Boolean(skill.dir)
    let reason: string | undefined
    if (!skill.dir) {
      reason = '没有可读取的目录'
    } else {
      const validation = validateAgentSkillDirectory(skill.dir)
      if (!validation.ok) {
        exportable = false
        reason = `不符合 Agent Skills 规范：${validation.errors.map((item) => item.message).join('；')}`
      }
    }
    skills.push({
      name: skill.name,
      description: skill.description,
      exportable,
      ...(reason ? { reason } : {})
    })
  }
  const roots = installRoots()
  const servers: AgentPluginExportMcpServerOption[] = []
  for (const [name, cfg] of Object.entries(mcpManager.rawServers())) {
    const isHttp = cfg.type === 'http' || Boolean(cfg.url && !cfg.command)
    const warnings: string[] = []
    const ported = portMcpServer(name, cfg, roots, warnings)
    servers.push({
      name,
      transport: isHttp ? 'http' : cfg.command ? 'stdio' : 'unsupported',
      exportable: Boolean(ported.server) && !ported.error,
      ...(ported.error ? { reason: ported.error } : {})
    })
  }
  return { skills, mcpServers: servers }
}

export function previewAgentPluginSelectionExport(
  selection: AgentPluginExportSelection
): AgentPluginExportPreviewView {
  const prepared = buildAgentPluginExportInput(selection)
  if (prepared.error || !prepared.input) {
    return failureView(prepared.error ?? '没有可导出的内容', prepared.skipped, prepared.warnings)
  }
  const preview = previewAgentPluginExport(prepared.input)
  return {
    ok: preview.ok,
    files: preview.files,
    totals: preview.totals,
    ...(preview.manifest ? { manifest: manifestSummary(preview.manifest) } : {}),
    skills: preview.skills,
    mcpServers: preview.mcpServers,
    skipped: [...prepared.skipped, ...preview.skipped],
    warnings: [...prepared.warnings, ...preview.issues.map((item) => item.message)],
    sensitive: preview.sensitive,
    ...(preview.error ? { error: preview.error } : {})
  }
}

export function exportAgentPluginSelection(
  targetDir: string,
  selection: AgentPluginExportSelection,
  options: { overwrite?: boolean; allowSensitive?: boolean } = {}
): AgentPluginExportResponse {
  const prepared = buildAgentPluginExportInput(selection)
  if (prepared.error || !prepared.input) {
    return { ...failureView(prepared.error ?? '没有可导出的内容', prepared.skipped, prepared.warnings) }
  }
  const result = writeAgentPluginExport(targetDir, prepared.input, options)
  return {
    ok: result.ok,
    ...(result.root ? { path: result.root } : {}),
    files: result.files,
    totals: result.totals,
    ...(result.manifest ? { manifest: manifestSummary(result.manifest) } : {}),
    skills: result.skills,
    mcpServers: result.mcpServers,
    skipped: [...prepared.skipped, ...result.skipped],
    warnings: [...prepared.warnings, ...result.issues.map((item) => item.message)],
    sensitive: result.sensitive,
    ...(result.error ? { error: result.error } : {})
  }
}
