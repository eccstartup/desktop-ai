/**
 * Agent Plugins 1.1.0 / Agent Skills 的安装、启停、升级与卸载。
 *
 * 边界：
 * - 先在隔离的 .staging 目录里复制并校验，全部通过后才换入受管目录；
 * - 安装后默认停用；启用只是写入 mcp.json 的 enabled 并把 Skill 暴露给 SkillManager；
 * - 不执行 hooks / 脚本，不替用户授权 MCP，不把声明权限当成系统级沙箱；
 * - 升级保留 ${PLUGIN_DATA}，卸载默认保留数据目录。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  expandAgentPluginServer,
  readAgentPlugin,
  type AgentPluginServer,
  type AgentPluginStdioServer
} from '../../../vendor/zhiliao-core/src/capability/agent-plugins'
import { validateAgentSkillDirectory } from '../../../vendor/zhiliao-core/src/capability/agent-skills'
import type {
  CapabilityInstallKind,
  CapabilityInstallPreview,
  CapabilityInstallRecord,
  CapabilityInstallResult
} from '../../shared/capability'
import { mcpManager } from '../mcp/manager'
import { validateDocumentProviders } from '../documents/plugin-providers'
import type { DocumentPluginProviderDeclaration } from '../../shared/documents'
import type { McpServerConfig } from '../mcp/client'
import { skillManager } from '../skills/manager'
import {
  getInstallRecord,
  installDataDirFor,
  installId,
  installRootFor,
  installStagingRoot,
  isInside,
  readInstallRecords,
  writeInstallRecords
} from './records'

const MAX_INSTALL_FILES = 2000
const MAX_INSTALL_BYTES = 50 * 1024 * 1024
const MAX_INSTALL_DEPTH = 8
const PLUGIN_MANIFEST = 'plugin.json'
const PLUGIN_SKILL_FILE = 'SKILL.md'

type ServerTransport = 'stdio' | 'http' | 'unsupported'

interface AnalyzedSkill {
  name: string
  directoryName: string
  /** 相对安装根目录的 Skill 目录；独立 Agent Skill 是 '.'。 */
  relativeDir: string
  ok: boolean
  description?: string
  issues: string[]
}

interface AnalyzedServer {
  fullName: string
  serverName: string
  server: AgentPluginServer
  transport: ServerTransport
  target?: string
}

interface InstallAnalysis {
  ok: boolean
  error?: string
  kind?: CapabilityInstallKind
  name?: string
  version?: string
  description?: string
  root: string
  contentHash?: string
  skills: AnalyzedSkill[]
  servers: AnalyzedServer[]
  hooksPresent: boolean
  documentProviders?: DocumentPluginProviderDeclaration[]
  unsupported: string[]
  warnings: string[]
  requirements: string[]
  conflicts: string[]
  conflictSkills: string[]
  conflictServers: string[]
  alreadyInstalled: boolean
}

function emptyAnalysis(root: string): InstallAnalysis {
  return {
    ok: false,
    root,
    skills: [],
    servers: [],
    hooksPresent: false,
    unsupported: [],
    warnings: [],
    requirements: [],
    conflicts: [],
    conflictSkills: [],
    conflictServers: [],
    alreadyInstalled: false
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function scanTree(root: string): { ok: boolean; files: string[]; totalBytes: number; error?: string } {
  const files: string[] = []
  let totalBytes = 0
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
    if (!fs.statSync(realRoot).isDirectory()) return { ok: false, files, totalBytes, error: '来源不是目录' }
  } catch {
    return { ok: false, files, totalBytes, error: '目录不存在或不可读' }
  }
  const walk = (dir: string, rel: string, depth: number): string | null => {
    if (depth > MAX_INSTALL_DEPTH) return `目录层数超过 ${MAX_INSTALL_DEPTH}`
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      return `无法读取目录 ${rel || '.'}：${messageOf(err)}`
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) return `不允许符号链接：${childRel}`
      const child = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const err = walk(child, childRel, depth + 1)
        if (err) return err
      } else if (entry.isFile()) {
        if (files.length >= MAX_INSTALL_FILES) return `文件数超过 ${MAX_INSTALL_FILES}`
        let size = 0
        try {
          size = fs.statSync(child).size
        } catch {
          return `无法读取文件：${childRel}`
        }
        totalBytes += size
        if (totalBytes > MAX_INSTALL_BYTES) return `总大小超过 ${MAX_INSTALL_BYTES} 字节`
        files.push(childRel)
      } else {
        return `不支持的条目类型：${childRel}`
      }
    }
    return null
  }
  const error = walk(realRoot, '', 0)
  if (error) return { ok: false, files, totalBytes, error }
  return { ok: true, files, totalBytes }
}

function hashTree(root: string, files: string[]): string {
  const hash = crypto.createHash('sha256')
  for (const rel of [...files].sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(fs.readFileSync(path.join(root, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function requirementsFor(skillNames: string[], servers: AnalyzedServer[]): string[] {
  const out = new Set<string>()
  for (const name of skillNames) out.add(`skill:${name}`)
  for (const server of servers) {
    out.add(`mcp:${server.fullName}`)
    if (server.server.type === 'stdio') out.add(`process:${server.server.command}`)
    else if (server.server.type !== 'sse') {
      try {
        out.add(`network:${new URL(server.server.url).host}`)
      } catch {
        /* preview 已验证过 URL，这里只是展示 */
      }
    }
  }
  return [...out]
}

function analyze(root: string, options: { selfId?: string } = {}): InstallAnalysis {
  const base = emptyAnalysis(root)
  const scan = scanTree(root)
  if (!scan.ok) return { ...base, error: scan.error }
  const contentHash = hashTree(root, scan.files)

  if (fs.existsSync(path.join(root, PLUGIN_MANIFEST))) {
    return analyzePlugin(root, contentHash, options)
  }
  if (fs.existsSync(path.join(root, PLUGIN_SKILL_FILE))) {
    return analyzeSkill(root, contentHash, options)
  }
  return { ...base, error: '既没有 plugin.json（Agent Plugins）也没有 SKILL.md（Agent Skills）' }
}

function conflictState(
  selfId: string | undefined,
  skillNames: string[],
  serverNames: string[]
): { conflictSkills: string[]; conflictServers: string[] } {
  const records = readInstallRecords().filter((record) => record.id !== selfId)
  const selfRecord = selfId ? getInstallRecord(selfId) : undefined
  const currentServers = mcpManager.rawServers()
  const otherOwnedServerNames = new Set(records.flatMap((record) => record.mcpServers))
  const conflictSkills = skillNames.filter(
    (name) =>
      skillManager.hasDirectoryOrBuiltin(name) ||
      records.some((record) => record.skills.some((skill) => skill.name === name))
  )
  const conflictServers = serverNames.filter((name) => {
    if (otherOwnedServerNames.has(name)) return true
    if (!currentServers[name]) return false
    return !(selfRecord?.mcpServers.includes(name) ?? false)
  })
  return { conflictSkills, conflictServers }
}

function conflictMessages(conflictSkills: string[], conflictServers: string[]): string[] {
  return [
    ...conflictSkills.map((name) => `Skill「${name}」已存在，安装时将跳过`),
    ...conflictServers.map((name) => `MCP Server「${name}」已存在于 mcp.json，安装时将跳过`)
  ]
}

function analyzePlugin(
  root: string,
  contentHash: string,
  options: { selfId?: string }
): InstallAnalysis {
  const base = emptyAnalysis(root)
  const plugin = readAgentPlugin(root)
  if (!plugin.accepted || !plugin.manifest) {
    const messages = plugin.issues
      .filter((issue) => issue.scope === 'plugin' || issue.severity === 'error')
      .map((issue) => `${issue.path}: ${issue.message}`)
    return {
      ...base,
      kind: 'agent-plugin',
      contentHash,
      error: messages.join('；') || 'plugin.json 未通过校验'
    }
  }
  const manifest = plugin.manifest
  const id = installId('agent-plugin', manifest.name)
  const existing = getInstallRecord(id)
  const selfId = options.selfId ?? (existing ? id : undefined)

  const skills: AnalyzedSkill[] = plugin.skills.map((entry) => ({
    name: entry.validation.skill?.name ?? entry.directoryName,
    directoryName: entry.directoryName,
    relativeDir: `skills/${entry.directoryName}`,
    ok: entry.validation.ok,
    ...(entry.validation.skill?.description
      ? { description: entry.validation.skill.description }
      : {}),
    issues: entry.validation.issues.map((issue) => `${issue.path}: ${issue.message}`)
  }))

  const warnings: string[] = []
  const unsupported: string[] = []
  const documentExtension = manifest.extensions?.['com.eccstartup.zhiliao']
  const documentProviders = validateDocumentProviders(
    documentExtension,
    new Set(plugin.mcpServers.map((server) => server.name))
  )
  warnings.push(...documentProviders.warnings)
  for (const issue of [...plugin.issues, ...plugin.warnings]) {
    warnings.push(`${issue.path}: ${issue.message}`)
  }
  if (plugin.hooks.present) {
    unsupported.push('hooks')
    warnings.push(plugin.hooks.message ?? 'hooks.json 不支持，未执行')
  }

  const servers: AnalyzedServer[] = plugin.mcpServers.map((server) => {
    const transport: ServerTransport =
      server.type === 'stdio' ? 'stdio' : server.type === 'streamable-http' ? 'http' : 'unsupported'
    const fullName = `${manifest.name}.${server.name}`
    if (transport === 'unsupported') {
      unsupported.push(`mcp:${fullName}`)
      warnings.push(`MCP Server「${server.name}」：当前客户端不支持 ${server.type}，安装时将跳过`)
    }
    return {
      fullName,
      serverName: server.name,
      server,
      transport,
      ...(server.type === 'stdio' ? { target: server.command } : { target: server.url })
    }
  })

  const usableSkills = skills.filter((skill) => skill.ok)
  const usableServers = servers.filter((server) => server.transport !== 'unsupported')
  const { conflictSkills, conflictServers } = conflictState(
    selfId,
    usableSkills.map((skill) => skill.name),
    usableServers.map((server) => server.fullName)
  )

  return {
    ...base,
    ok: true,
    kind: 'agent-plugin',
    name: manifest.name,
    ...(manifest.version ? { version: manifest.version } : {}),
    ...(manifest.description ? { description: manifest.description } : {}),
    contentHash,
    skills,
    servers,
    hooksPresent: plugin.hooks.present,
    ...(documentProviders.declarations.length ? { documentProviders: documentProviders.declarations } : {}),
    unsupported,
    warnings,
    requirements: requirementsFor(
      usableSkills.map((skill) => skill.name),
      usableServers
    ),
    conflicts: conflictMessages(conflictSkills, conflictServers),
    conflictSkills,
    conflictServers,
    alreadyInstalled: Boolean(existing) && options.selfId !== id
  }
}

function analyzeSkill(
  root: string,
  contentHash: string,
  options: { selfId?: string }
): InstallAnalysis {
  const base = emptyAnalysis(root)
  const directoryName = path.basename(root)
  const validation = validateAgentSkillDirectory(root)
  const skill: AnalyzedSkill = {
    name: validation.skill?.name ?? directoryName,
    directoryName,
    relativeDir: '.',
    ok: validation.ok,
    ...(validation.skill?.description ? { description: validation.skill.description } : {}),
    issues: validation.issues.map((issue) => `${issue.path}: ${issue.message}`)
  }
  if (!validation.ok || !validation.skill) {
    return {
      ...base,
      kind: 'agent-skill',
      name: skill.name,
      contentHash,
      skills: [skill],
      warnings: validation.warnings.map((issue) => `${issue.path}: ${issue.message}`),
      error: validation.errors.map((issue) => issue.message).join('；') || 'Agent Skill 校验失败'
    }
  }
  const doc = validation.skill
  const id = installId('agent-skill', doc.name)
  const existing = getInstallRecord(id)
  const selfId = options.selfId ?? (existing ? id : undefined)
  const { conflictSkills, conflictServers } = conflictState(selfId, [doc.name], [])
  const versionRaw = doc.extensions['version'] ?? doc.metadata?.version
  const version =
    typeof versionRaw === 'string' || typeof versionRaw === 'number' ? String(versionRaw) : undefined

  return {
    ...base,
    ok: true,
    kind: 'agent-skill',
    name: doc.name,
    ...(version ? { version } : {}),
    description: doc.description,
    contentHash,
    skills: [skill],
    warnings: validation.warnings.map((issue) => `${issue.path}: ${issue.message}`),
    requirements: requirementsFor([doc.name], []),
    conflicts: conflictMessages(conflictSkills, conflictServers),
    conflictSkills,
    conflictServers,
    alreadyInstalled: Boolean(existing) && options.selfId !== id
  }
}

function toPreview(analysis: InstallAnalysis, sourcePath: string): CapabilityInstallPreview {
  return {
    ok: analysis.ok,
    ...(analysis.kind ? { kind: analysis.kind } : {}),
    ...(analysis.name ? { name: analysis.name } : {}),
    ...(analysis.version ? { version: analysis.version } : {}),
    ...(analysis.description ? { description: analysis.description } : {}),
    sourcePath,
    ...(analysis.contentHash ? { contentHash: analysis.contentHash } : {}),
    skills: analysis.skills.map((skill) => ({
      name: skill.name,
      ok: skill.ok,
      ...(skill.description ? { description: skill.description } : {}),
      issues: skill.issues
    })),
    mcpServers: analysis.servers.map((server) => ({
      name: server.fullName,
      server: server.serverName,
      transport: server.transport,
      ...(server.target ? { target: server.target } : {})
    })),
    hooksPresent: analysis.hooksPresent,
    ...(analysis.documentProviders?.length
      ? {
          documentProviders: analysis.documentProviders.map((provider) => ({
            id: provider.id,
            name: provider.name ?? provider.id,
            extensions: provider.extensions,
            capabilities: [...provider.capabilities],
            server: provider.server
          }))
        }
      : {}),
    unsupported: analysis.unsupported,
    requirements: analysis.requirements,
    conflicts: analysis.conflicts,
    warnings: analysis.warnings,
    ...(analysis.error ? { error: analysis.error } : {}),
    ...(analysis.alreadyInstalled ? { alreadyInstalled: true } : {})
  }
}

/** 只读预览：不写文件、不连接 MCP、不执行 hooks / 脚本。 */
export function previewCapabilityInstall(sourceDir: string): CapabilityInstallPreview {
  const base: CapabilityInstallPreview = {
    ok: false,
    sourcePath: '',
    skills: [],
    mcpServers: [],
    hooksPresent: false,
    unsupported: [],
    requirements: [],
    conflicts: [],
    warnings: []
  }
  if (typeof sourceDir !== 'string' || !sourceDir.trim()) {
    return { ...base, error: '没有选择目录' }
  }
  let root: string
  try {
    root = fs.realpathSync(path.resolve(sourceDir))
    if (!fs.statSync(root).isDirectory()) return { ...base, sourcePath: root, error: '来源不是目录' }
  } catch {
    return { ...base, sourcePath: path.resolve(sourceDir), error: '目录不存在或不可读' }
  }
  const analysis = analyze(root)
  return toPreview(analysis, root)
}

function expandServerCommand(command: string, roots: { pluginRoot: string; pluginData: string }): string {
  let value = command
    .replace(/\$\{PLUGIN_ROOT\}/g, roots.pluginRoot)
    .replace(/\$\{PLUGIN_DATA\}/g, roots.pluginData)
  if (value.startsWith('./')) value = path.resolve(roots.pluginRoot, value)
  return value
}

function buildMcpConfig(
  server: AgentPluginServer,
  roots: { pluginRoot: string; pluginData: string }
): McpServerConfig | null {
  if (server.type === 'sse') return null
  if (server.type === 'streamable-http') {
    return {
      type: 'http',
      url: server.url,
      ...(Object.keys(server.headers).length ? { headers: { ...server.headers } } : {}),
      enabled: false
    }
  }
  const stdio = server as AgentPluginStdioServer
  const expanded = expandAgentPluginServer(stdio, roots) as AgentPluginStdioServer
  return {
    type: 'stdio',
    command: expandServerCommand(stdio.command, roots),
    args: [...expanded.args],
    ...(Object.keys(expanded.env).length ? { env: { ...expanded.env } } : {}),
    // 与 command 相同：'./' 是相对插件根，不是相对知了进程的 cwd。
    ...(expanded.cwd ? { cwd: expandServerCommand(expanded.cwd, roots) } : {}),
    enabled: false
  }
}

function skippedOf(analysis: InstallAnalysis): string[] {
  const out: string[] = []
  for (const skill of analysis.skills) {
    if (!skill.ok) out.push(`Skill「${skill.name}」无效：${skill.issues[0] ?? '校验失败'}`)
    else if (analysis.conflictSkills.includes(skill.name)) out.push(`Skill「${skill.name}」已存在`)
  }
  for (const server of analysis.servers) {
    if (server.transport === 'unsupported') {
      out.push(`MCP Server「${server.serverName}」不支持 ${server.server.type}`)
    } else if (analysis.conflictServers.includes(server.fullName)) {
      out.push(`MCP Server「${server.fullName}」已存在`)
    }
  }
  return out
}

function selectedSkills(analysis: InstallAnalysis): AnalyzedSkill[] {
  return analysis.skills.filter(
    (skill) => skill.ok && !analysis.conflictSkills.includes(skill.name)
  )
}

function selectedServers(analysis: InstallAnalysis): AnalyzedServer[] {
  return analysis.servers.filter(
    (server) =>
      server.transport !== 'unsupported' && !analysis.conflictServers.includes(server.fullName)
  )
}

function makeRecord(input: {
  analysis: InstallAnalysis
  root: string
  dataDir: string
  skills: AnalyzedSkill[]
  servers: AnalyzedServer[]
  enabled: boolean
  installedAt: number
  sourcePath: string
  installedBy?: 'user' | 'agent'
  previous?: CapabilityInstallRecord
}): CapabilityInstallRecord {
  const { analysis, root, dataDir, skills, servers, enabled } = input
  const kind = analysis.kind!
  const name = analysis.name!
  const requirements = requirementsFor(
    skills.map((skill) => skill.name),
    servers
  )
  const record: CapabilityInstallRecord = {
    id: installId(kind, name),
    kind,
    name,
    ...(analysis.version ? { version: analysis.version } : {}),
    ...(analysis.description ? { description: analysis.description } : {}),
    sourcePath: input.sourcePath,
    installedBy: input.previous?.installedBy ?? input.installedBy ?? 'user',
    contentHash: analysis.contentHash ?? '',
    installedAt: input.installedAt,
    updatedAt: Date.now(),
    root,
    dataDir,
    enabled,
    skills: skills.map((skill) => ({
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      dir: skill.relativeDir === '.' ? root : path.join(root, skill.relativeDir)
    })),
    mcpServers: servers.map((server) => server.fullName),
    requirements,
    grantedPermissions: enabled
      ? requirements
      : input.previous?.grantedPermissions ?? [],
    hooksPresent: analysis.hooksPresent,
    unsupported: [...analysis.unsupported],
    warnings: [...analysis.warnings],
    health: enabled ? 'ready' : 'disabled',
    ...(input.previous?.enabledAgentIds?.length
      ? { enabledAgentIds: [...input.previous.enabledAgentIds] }
      : {})
  }
  return record
}

/** 升级时保留宿主侧的 MCP 配置（工具过滤、暴露策略、超时、OAuth），不覆盖用户数据。 */
function mergeHostConfig(
  fresh: McpServerConfig,
  existing: McpServerConfig | undefined
): McpServerConfig {
  if (!existing) return fresh
  const out: McpServerConfig = { ...fresh }
  if (existing.tools) out.tools = existing.tools
  if (existing.exposure !== undefined) out.exposure = existing.exposure
  if (existing.timeoutMs !== undefined) out.timeoutMs = existing.timeoutMs
  if (existing.oauth) out.oauth = existing.oauth
  return out
}

function configsFor(
  servers: AnalyzedServer[],
  roots: { pluginRoot: string; pluginData: string },
  enabled: boolean
): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {}
  for (const server of servers) {
    const config = buildMcpConfig(server.server, roots)
    if (!config) continue
    out[server.fullName] = { ...config, enabled }
  }
  return out
}

/**
 * 把一个目录（Agent Plugin 或 Agent Skill）安装到受管目录，默认停用。
 * 复制到临时目录后重新校验；导入失败不留下半成品。
 */
export function installCapability(
  sourceDir: string,
  options: { installedBy?: 'user' | 'agent' } = {}
): CapabilityInstallResult {
  let sourceRoot: string
  try {
    sourceRoot = fs.realpathSync(path.resolve(sourceDir))
    if (!fs.statSync(sourceRoot).isDirectory()) return { ok: false, error: '来源不是目录' }
  } catch {
    return { ok: false, error: '目录不存在或不可读' }
  }
  const preview = analyze(sourceRoot)
  if (!preview.ok || !preview.kind || !preview.name) {
    return { ok: false, error: preview.error ?? '无法识别这个能力包' }
  }
  const kind = preview.kind
  const name = preview.name
  const id = installId(kind, name)
  if (getInstallRecord(id)) {
    return { ok: false, error: `已安装「${name}」；请使用升级或先卸载` }
  }

  const finalRoot = installRootFor(kind, name)
  const finalData = installDataDirFor(kind, name)
  fs.mkdirSync(installStagingRoot(), { recursive: true })
  const stagingDir = fs.mkdtempSync(path.join(installStagingRoot(), `${kind}-`))
  // Agent Skills 要求目录名与 name 一致，独立 Skill 的暂存目录也要保留这个名字。
  const stagedRoot = kind === 'agent-skill' ? path.join(stagingDir, name) : path.join(stagingDir, 'package')
  let moved = false
  let mcpWritten = false
  const previousMcp = mcpManager.rawServers()
  try {
    fs.cpSync(sourceRoot, stagedRoot, { recursive: true, errorOnExist: true, force: false })
    const stagedScan = scanTree(stagedRoot)
    if (!stagedScan.ok) throw new Error(stagedScan.error ?? '安装副本校验失败')
    if (hashTree(stagedRoot, stagedScan.files) !== preview.contentHash) {
      throw new Error('安装内容在预览后发生变化，请重试')
    }
    const analysis = analyze(stagedRoot)
    if (!analysis.ok || analysis.kind !== kind || analysis.name !== name) {
      throw new Error(analysis.error ?? '安装副本与预览不一致')
    }
    const skills = selectedSkills(analysis)
    const servers = selectedServers(analysis)
    const skipped = skippedOf(analysis)
    if (skills.length === 0 && servers.length === 0) {
      throw new Error(
        skipped.length
          ? `没有可安装的组件：${skipped.join('；')}`
          : '这个能力包没有任何可用的 Skill 或 MCP Server'
      )
    }
    if (fs.existsSync(finalRoot)) throw new Error(`安装目录已存在：${name}`)
    fs.mkdirSync(path.dirname(finalRoot), { recursive: true })
    fs.renameSync(stagedRoot, finalRoot)
    moved = true
    const configs = configsFor(
      servers,
      { pluginRoot: finalRoot, pluginData: finalData },
      false
    )
    if (Object.keys(configs).length) {
      const current = mcpManager.rawServers()
      for (const [serverName, config] of Object.entries(configs)) current[serverName] = config
      mcpManager.saveServers(current)
      mcpWritten = true
    }
    const record = makeRecord({
      analysis,
      root: finalRoot,
      dataDir: finalData,
      skills,
      servers,
      enabled: false,
      installedAt: Date.now(),
      sourcePath: sourceRoot,
      installedBy: options.installedBy === 'agent' ? 'agent' : 'user'
    })
    const records = readInstallRecords()
    records.push(record)
    writeInstallRecords(records)
    return { ok: true, record, ...(skipped.length ? { skipped } : {}) }
  } catch (err) {
    if (mcpWritten) {
      try {
        mcpManager.saveServers(previousMcp)
      } catch {
        /* ignore rollback failure */
      }
    }
    if (moved) {
      try {
        fs.rmSync(finalRoot, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
    return { ok: false, error: messageOf(err) }
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

function updateRecordHealth(
  id: string,
  health: CapabilityInstallRecord['health'],
  lastError?: string
): void {
  try {
    const records = readInstallRecords()
    const record = records.find((item) => item.id === id)
    if (!record || !record.enabled) return
    record.health = health
    if (lastError === undefined) delete record.lastError
    else record.lastError = lastError
    record.updatedAt = Date.now()
    writeInstallRecords(records)
  } catch {
    /* health 更新失败不影响安装状态 */
  }
}

function refreshRecordHealth(id: string): void {
  const record = readInstallRecords().find((item) => item.id === id)
  if (!record || !record.enabled) return
  if (record.mcpServers.length === 0) {
    updateRecordHealth(id, 'ready')
    return
  }
  const list = mcpManager.list().filter((server) => record.mcpServers.includes(server.name))
  const failed = list.find((server) => server.status === 'error')
  if (failed) {
    updateRecordHealth(id, 'error', failed.lastError ?? 'MCP Server 连接失败')
    return
  }
  if (list.length === record.mcpServers.length && list.every((server) => server.status === 'ready')) {
    updateRecordHealth(id, 'ready')
  }
}

function connectRecordServers(id: string, names: string[], force = false): void {
  for (const name of names) {
    void mcpManager
      .connect(name, force)
      .catch(() => undefined)
      .finally(() => refreshRecordHealth(id))
  }
}

function deriveServerConfigs(record: CapabilityInstallRecord): {
  configs: Record<string, McpServerConfig>
  error?: string
} {
  if (record.kind !== 'agent-plugin' || record.mcpServers.length === 0) return { configs: {} }
  const plugin = readAgentPlugin(record.root)
  if (!plugin.accepted || !plugin.manifest) {
    return { configs: {}, error: '已安装的插件清单不可读，请重新安装或卸载' }
  }
  const wanted = new Set(record.mcpServers)
  const configs: Record<string, McpServerConfig> = {}
  for (const server of plugin.mcpServers) {
    const fullName = `${record.name}.${server.name}`
    if (!wanted.has(fullName)) continue
    const config = buildMcpConfig(server, { pluginRoot: record.root, pluginData: record.dataDir })
    if (config) configs[fullName] = config
  }
  if (Object.keys(configs).length !== record.mcpServers.length) {
    return { configs: {}, error: '已安装的插件缺少声明的 MCP Server，请重新安装或卸载' }
  }
  return { configs }
}

/** 启用 / 停用安装。停用立即收紧下一个任务；已经运行的任务按计划机制处理。 */
export function setCapabilityInstallEnabled(
  id: string,
  enabled: boolean
): { ok: boolean; error?: string } {
  const records = readInstallRecords()
  const index = records.findIndex((record) => record.id === id)
  if (index < 0) return { ok: false, error: '没有这个安装' }
  const record = { ...records[index] }
  let previousMcp: Record<string, McpServerConfig> | null = null
  let mcpChanged = false
  try {
    if (enabled) {
      if (!fs.existsSync(record.root)) {
        return { ok: false, error: '安装文件缺失，请重新安装或卸载' }
      }
      if (record.mcpServers.length) {
        const derived = deriveServerConfigs(record)
        if (derived.error) return { ok: false, error: derived.error }
        const current = mcpManager.rawServers()
        previousMcp = JSON.parse(JSON.stringify(current)) as Record<string, McpServerConfig>
        for (const name of record.mcpServers) {
          const fresh = derived.configs[name]
          const existing = current[name]
          if (existing) current[name] = { ...existing, enabled: true }
          else if (fresh) current[name] = { ...fresh, enabled: true }
        }
        mcpManager.saveServers(current)
        mcpChanged = true
      }
      record.enabled = true
      record.health = 'ready'
      record.grantedPermissions = [...record.requirements]
      delete record.lastError
    } else {
      if (record.mcpServers.length) {
        const current = mcpManager.rawServers()
        previousMcp = JSON.parse(JSON.stringify(current)) as Record<string, McpServerConfig>
        let changed = false
        for (const name of record.mcpServers) {
          if (!current[name]) continue
          current[name] = { ...current[name], enabled: false }
          changed = true
        }
        if (changed) {
          mcpManager.saveServers(current)
          mcpChanged = true
        }
      }
      record.enabled = false
      record.health = 'disabled'
    }
    record.updatedAt = Date.now()
    records[index] = record
    writeInstallRecords(records)
  } catch (err) {
    // writeInstallRecords 失败时把已经写入的 mcp.json 改回去，避免安装记录与 MCP 配置不一致。
    if (mcpChanged && previousMcp) {
      try {
        mcpManager.saveServers(previousMcp)
      } catch {
        /* 回滚失败不覆盖原始错误 */
      }
    }
    return { ok: false, error: messageOf(err) }
  }
  if (enabled) connectRecordServers(id, record.mcpServers)
  return { ok: true }
}

/**
 * 从新的来源目录升级 / 重新安装同一个能力包。
 * 保留配置数据目录；已启用状态保持；失败时回滚到旧目录与旧 MCP 配置。
 */
export function upgradeCapability(id: string, sourceDir?: string): CapabilityInstallResult {
  const records = readInstallRecords()
  const index = records.findIndex((record) => record.id === id)
  if (index < 0) return { ok: false, error: '没有这个安装' }
  const previous = records[index]
  const source = sourceDir ?? previous.sourcePath
  let sourceRoot: string
  try {
    sourceRoot = fs.realpathSync(path.resolve(source))
    if (!fs.statSync(sourceRoot).isDirectory()) return { ok: false, error: '来源不是目录' }
  } catch {
    return { ok: false, error: '来源目录不存在或不可读；请重新选择目录或先卸载' }
  }
  const preview = analyze(sourceRoot, { selfId: id })
  if (!preview.ok || !preview.kind || !preview.name) {
    return { ok: false, error: preview.error ?? '无法识别这个能力包' }
  }
  if (preview.kind !== previous.kind || preview.name !== previous.name) {
    return { ok: false, error: '来源能力包与已安装项的名称或类型不一致' }
  }

  fs.mkdirSync(installStagingRoot(), { recursive: true })
  const stagingDir = fs.mkdtempSync(path.join(installStagingRoot(), 'upgrade-'))
  const stagedRoot = preview.kind === 'agent-skill' ? path.join(stagingDir, preview.name) : path.join(stagingDir, 'package')
  const finalRoot = previous.root
  const backup = `${finalRoot}.backup-${Date.now()}`
  const previousMcp = mcpManager.rawServers()
  let movedOld = false
  let movedNew = false
  let mcpWritten = false
  try {
    fs.cpSync(sourceRoot, stagedRoot, { recursive: true, errorOnExist: true, force: false })
    const stagedScan = scanTree(stagedRoot)
    if (!stagedScan.ok) throw new Error(stagedScan.error ?? '安装副本校验失败')
    if (hashTree(stagedRoot, stagedScan.files) !== preview.contentHash) {
      throw new Error('安装内容在预览后发生变化，请重试')
    }
    const analysis = analyze(stagedRoot, { selfId: id })
    if (!analysis.ok || analysis.kind !== previous.kind || analysis.name !== previous.name) {
      throw new Error(analysis.error ?? '安装副本与预览不一致')
    }
    const skills = selectedSkills(analysis)
    const servers = selectedServers(analysis)
    const skipped = skippedOf(analysis)
    if (skills.length === 0 && servers.length === 0) {
      throw new Error(skipped.length ? `没有可安装的组件：${skipped.join('；')}` : '没有可用的组件')
    }
    if (isInside(installRootFor(previous.kind, previous.name), finalRoot) === false) {
      throw new Error('安装记录路径不在受管目录内')
    }
    fs.mkdirSync(path.dirname(finalRoot), { recursive: true })
    if (fs.existsSync(finalRoot)) {
      fs.renameSync(finalRoot, backup)
      movedOld = true
    }
    fs.renameSync(stagedRoot, finalRoot)
    movedNew = true

    const configs = configsFor(servers, { pluginRoot: finalRoot, pluginData: previous.dataDir }, previous.enabled)
    const current = mcpManager.rawServers()
    for (const oldName of previous.mcpServers) {
      if (!configs[oldName]) delete current[oldName]
    }
    for (const [name, config] of Object.entries(configs)) {
      current[name] = mergeHostConfig(config, current[name])
    }
    mcpManager.saveServers(current)
    mcpWritten = true

    const record = makeRecord({
      analysis,
      root: finalRoot,
      dataDir: previous.dataDir,
      skills,
      servers,
      enabled: previous.enabled,
      installedAt: previous.installedAt,
      sourcePath: sourceRoot,
      previous
    })
    records[index] = record
    writeInstallRecords(records)
    if (movedOld) {
      try {
        fs.rmSync(backup, { recursive: true, force: true })
      } catch {
        /* 备份清理失败不影响升级结果 */
      }
    }
    // 升级后即使 mcp.json 没变，也要重启插件自己的 MCP 子进程，让新代码生效。
    if (record.enabled) connectRecordServers(id, record.mcpServers, true)
    return { ok: true, record, ...(skipped.length ? { skipped } : {}) }
  } catch (err) {
    if (mcpWritten) {
      try {
        mcpManager.saveServers(previousMcp)
      } catch {
        /* ignore */
      }
    }
    if (movedNew) {
      try {
        fs.rmSync(finalRoot, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
    if (movedOld) {
      try {
        fs.renameSync(backup, finalRoot)
      } catch {
        /* ignore */
      }
    }
    return { ok: false, error: messageOf(err) }
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

/** 卸载：移除安装副本与它写入的 MCP 配置；默认保留独立的持久化数据目录。 */
export function uninstallCapability(
  id: string,
  options: { purgeData?: boolean } = {}
): { ok: boolean; error?: string } {
  const records = readInstallRecords()
  const record = records.find((item) => item.id === id)
  if (!record) return { ok: false, error: '没有这个安装' }
  try {
    if (record.mcpServers.length) {
      const current = mcpManager.rawServers()
      let changed = false
      for (const name of record.mcpServers) {
        if (!current[name]) continue
        delete current[name]
        changed = true
      }
      if (changed) mcpManager.saveServers(current)
    }
    const installedRoot = installRootFor(record.kind, record.name)
    if (!isInside(installedRoot, record.root)) {
      return { ok: false, error: '安装记录的路径不在受管目录内，已拒绝删除' }
    }
    if (fs.existsSync(record.root)) fs.rmSync(record.root, { recursive: true, force: true })
    if (options.purgeData) {
      const dataRoot = installDataDirFor(record.kind, record.name)
      if (isInside(dataRoot, record.dataDir)) {
        fs.rmSync(record.dataDir, { recursive: true, force: true })
      }
    }
    writeInstallRecords(records.filter((item) => item.id !== id))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: messageOf(err) }
  }
}

export function listCapabilityInstallations(): CapabilityInstallRecord[] {
  return readInstallRecords()
}

/**
 * 按身份收窄某个安装包的启用范围。传 null / 空数组表示所有身份。
 * 只影响能力解析（之后的新任务，以及运行中任务的收紧），不改变安装是否启用。
 */
export function setCapabilityInstallAgents(
  id: string,
  agentIds: string[] | null
): { ok: boolean; error?: string } {
  // 只有 null 才表示“所有身份”；缺参 / 类型错误绝不能悄悄清空范围、扩大授权。
  if (agentIds !== null && !Array.isArray(agentIds)) {
    return { ok: false, error: 'agentIds 必须是身份 id 数组，或 null 表示所有身份' }
  }
  const records = readInstallRecords()
  const index = records.findIndex((record) => record.id === id)
  if (index < 0) return { ok: false, error: '没有这个安装' }
  const record = { ...records[index] }
  const normalized = Array.isArray(agentIds)
    ? [...new Set(agentIds.filter((value) => typeof value === 'string' && value.trim()).map((v) => v.trim()))]
    : []
  if (normalized.length) record.enabledAgentIds = normalized
  else delete record.enabledAgentIds
  record.updatedAt = Date.now()
  records[index] = record
  try {
    writeInstallRecords(records)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: messageOf(err) }
  }
}

interface InstallationDiagnosis {
  health: CapabilityInstallRecord['health']
  issues: string[]
  needsAuth: boolean
}

function diagnoseInstallation(record: CapabilityInstallRecord): InstallationDiagnosis {
  const issues: string[] = []
  let needsAuth = false
  if (!fs.existsSync(record.root)) {
    issues.push('安装目录缺失，请重新安装或卸载')
  } else {
    for (const skill of record.skills) {
      try {
        if (!fs.existsSync(path.join(skill.dir, 'SKILL.md'))) {
          issues.push(`Skill「${skill.name}」的 SKILL.md 缺失`)
          continue
        }
        const validation = validateAgentSkillDirectory(skill.dir)
        if (!validation.ok) {
          const reason = validation.errors.map((item) => item.message).join('；')
          issues.push(`Skill「${skill.name}」无效：${reason}`)
        }
      } catch (err) {
        issues.push(`Skill「${skill.name}」不可读：${messageOf(err)}`)
      }
    }
  }
  if (record.mcpServers.length) {
    const raw = mcpManager.rawServers()
    const states = mcpManager.list()
    for (const name of record.mcpServers) {
      const config = raw[name]
      if (!config) {
        issues.push(`MCP Server「${name}」的配置缺失`)
        continue
      }
      if (record.enabled && config.enabled === false) {
        issues.push(`MCP Server「${name}」配置仍是停用状态`)
      }
      if (!record.enabled) continue
      const state = states.find((item) => item.name === name)
      if (!state) continue
      if (state.oauth?.configured && !state.oauth.authorized) {
        needsAuth = true
        issues.push(`MCP Server「${name}」需要重新授权（OAuth）`)
      }
      if (state.status === 'error') {
        issues.push(`MCP Server「${name}」连接失败：${state.lastError ?? '未知错误'}`)
      }
    }
  }
  if (!record.enabled) return { health: 'disabled', issues, needsAuth }
  if (needsAuth) return { health: 'needs-auth', issues, needsAuth }
  if (issues.length) return { health: 'error', issues, needsAuth }
  return { health: 'ready', issues, needsAuth }
}

/**
 * 重新检查所有安装（或指定安装）的健康状态并写回安装记录。
 * 只读检查：不连接 MCP、不执行 hooks / 脚本、不改变启用范围。
 */
export function refreshCapabilityInstallHealth(id?: string): CapabilityInstallRecord[] {
  const records = readInstallRecords()
  let changed = false
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (id && record.id !== id) continue
    const diagnosis = diagnoseInstallation(record)
    const issues = diagnosis.issues.length ? diagnosis.issues : undefined
    if (
      record.health !== diagnosis.health ||
      record.lastError !== issues?.[0] ||
      JSON.stringify(record.healthIssues ?? []) !== JSON.stringify(issues ?? [])
    ) {
      records[index] = {
        ...record,
        health: diagnosis.health,
        ...(issues ? { lastError: issues[0], healthIssues: issues } : {})
      }
      if (!issues) {
        delete records[index]!.lastError
        delete records[index]!.healthIssues
      }
      records[index]!.updatedAt = Date.now()
      changed = true
    }
  }
  if (changed) {
    try {
      writeInstallRecords(records)
    } catch {
      /* 诊断写回失败不影响把内存中的诊断结果返回给界面 */
    }
  }
  return records
}
