/**
 * 给智能体使用的“安装第三方插件/能力包”动作。
 *
 * 这里只做路径解析、预览文案和调用现有安装器；安装仍复用 installations.ts 的校验与复制，
 * 不会启用、连接 MCP、执行 Skill 脚本或 hooks。用户仍必须在设置里自己启用。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installCapability,
  listCapabilityInstallations,
  previewCapabilityInstall,
  setCapabilityInstallEnabled,
  uninstallCapability
} from './installations'
import type {
  CapabilityInstallPreview,
  CapabilityInstallRecord
} from '../../shared/capability'

export interface AgentPluginActionResult {
  ok: boolean
  content: string
  error?: string
  contentHash?: string
  name?: string
}

const SETTINGS_HINT = '设置 → 能力与连接 → 能力包 → 能力安装'

function resolveSourcePath(
  sourcePath: string,
  baseDir?: string
): { ok: true; path: string } | { ok: false; error: string } {
  const raw = typeof sourcePath === 'string' ? sourcePath.trim() : ''
  if (!raw) return { ok: false, error: '请提供插件目录的本地路径。' }

  let local = raw
  if (/^file:\/\//i.test(raw)) {
    try {
      local = fileURLToPath(raw)
    } catch {
      return { ok: false, error: 'file:// 地址无法解析成有效的本地路径。' }
    }
  } else if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) {
    return {
      ok: false,
      error:
        '这里只接受本机目录，不接受网址。请先把插件下载或克隆到本机目录，再把这个目录的路径给我；不要直接把网页地址当成插件安装。'
    }
  }

  if (local === '~') local = os.homedir()
  else if (local.startsWith('~/') || local.startsWith(`~${path.sep}`)) {
    local = path.join(os.homedir(), local.slice(2))
  }

  const absolute = path.isAbsolute(local)
    ? local
    : path.resolve(baseDir || process.cwd(), local)
  try {
    const real = fs.realpathSync(absolute)
    if (!fs.statSync(real).isDirectory()) {
      return { ok: false, error: '这个路径不是目录；请给我插件目录，而不是某个文件。' }
    }
    return { ok: true, path: real }
  } catch {
    return { ok: false, error: '找不到这个本地目录，或者它不可读。请先确认路径存在。' }
  }
}

function describeSkills(preview: CapabilityInstallPreview): string {
  if (!preview.skills.length) return '无'
  return preview.skills
    .map((skill) => `${skill.name}${skill.ok ? '' : `（无效：${skill.issues.join('；').slice(0, 200)}）`}`)
    .join('、')
}

function describeServers(preview: CapabilityInstallPreview): string {
  if (!preview.mcpServers.length) return '无'
  return preview.mcpServers
    .map((server) => `${server.name}（${server.transport}${server.target ? ` ${server.target}` : ''}）`)
    .join('；')
}

function previewText(preview: CapabilityInstallPreview, sourcePath: string): string {
  const lines = [
    `插件：${preview.name ?? '未知'}${preview.version ? ` v${preview.version}` : ''}`,
    `类型：${preview.kind === 'agent-plugin' ? 'Agent Plugin' : 'Agent Skill'}`,
    `来源目录：${sourcePath}`,
    ...(preview.description ? [`说明：${preview.description}`] : []),
    `Skills：${describeSkills(preview)}`,
    `MCP Server：${describeServers(preview)}`,
    ...(preview.documentProviders?.length
      ? [
          `文稿格式（${preview.documentProviders
            .map((provider) => `${provider.name}：${provider.extensions.join(' ')}`)
            .join('；')}）—— 启用能力包和对应 MCP Server 后，document_read / document_edit / document_create 与文稿阅读器会自动接入`
        ]
      : []),
    `声明需求（仅提示与审计，不是沙箱）：${preview.requirements.join('、') || '无'}`
  ]
  if (preview.conflicts.length) lines.push(`会发生冲突、将跳过的项：${preview.conflicts.join('；')}`)
  if (preview.warnings.length) lines.push(`警告：${preview.warnings.join('；')}`)
  if (preview.unsupported.length) lines.push(`不支持、将跳过的项：${preview.unsupported.join('；')}`)
  if (preview.alreadyInstalled) {
    lines.push('已安装：是（同名能力包已存在；其中组件可能会被跳过，需在设置里查看或卸载）')
  } else {
    lines.push('已安装：否')
  }
  lines.push('安装不会启用插件，也不会运行它的 MCP、脚本或 hooks。')
  if (preview.contentHash) lines.push(`内容哈希：${preview.contentHash}`)
  return lines.join('\n')
}

/** 只读预览。不写文件、不连接 MCP、不执行插件中的任何内容。 */
export function previewCapabilityPluginForAgent(
  sourcePath: string,
  options: { baseDir?: string } = {}
): AgentPluginActionResult {
  const resolved = resolveSourcePath(sourcePath, options.baseDir)
  if (!resolved.ok) return { ok: false, content: '', error: resolved.error }
  const preview = previewCapabilityInstall(resolved.path)
  if (!preview.ok) {
    return { ok: false, content: '', error: preview.error ?? '这个目录不是可安装的 Agent Plugin 或 Agent Skill。' }
  }
  return {
    ok: true,
    content: previewText(preview, resolved.path),
    ...(preview.contentHash ? { contentHash: preview.contentHash } : {}),
    ...(preview.name ? { name: preview.name } : {})
  }
}

function summarizeInstalled(record: CapabilityInstallRecord): string {
  return [
    record.name,
    `id: ${record.id}`,
    ...(record.version ? [`v${record.version}`] : []),
    record.enabled ? '已启用' : '已停用',
    record.kind === 'agent-plugin' ? 'Agent Plugin' : 'Agent Skill',
    `Skills：${record.skills.map((skill) => skill.name).join('、') || '无'}`,
    `MCP：${record.mcpServers.join('、') || '无'}`,
    ...(record.health && record.health !== 'ready' ? [`健康：${record.health}`] : [])
  ].join(' · ')
}

/** 查看已经由用户可以管理的能力安装；不改变启用状态。 */
export function listCapabilityPluginsForAgent(): AgentPluginActionResult {
  const records = listCapabilityInstallations()
  if (!records.length) {
    return { ok: true, content: '还没有安装任何 Agent Plugin 或 Agent Skill。' }
  }
  return {
    ok: true,
    content: records
      .map((record, index) => `${index + 1}. ${summarizeInstalled(record)}`)
      .join('\n')
  }
}

/** 按 id / 名称找一条唯一的能力安装；名称重名时要求模型提供 id，避免卸载错对象。 */
function findCapabilityRecord(
  nameOrIdInput: string
): { ok: true; record: CapabilityInstallRecord } | { ok: false; error: string } {
  const query = typeof nameOrIdInput === 'string' ? nameOrIdInput.trim() : ''
  const records = listCapabilityInstallations()
  if (!records.length) {
    return { ok: false, error: '还没有安装任何 Agent Plugin 或 Agent Skill。' }
  }
  if (!query) {
    return {
      ok: false,
      error: `需要 nameOrId。已安装：${records.map((record) => `${record.name}（${record.id}）`).join('、')}`
    }
  }
  const exact = records.find((record) => record.id === query)
  if (exact) return { ok: true, record: exact }
  const byName = records.filter((record) => record.name === query)
  if (byName.length === 1) return { ok: true, record: byName[0]! }
  if (byName.length > 1) {
    return {
      ok: false,
      error: `有多个同名安装，请提供 id：${byName.map((record) => record.id).join('、')}`
    }
  }
  const lower = query.toLowerCase()
  const fuzzy = records.filter((record) => record.name.toLowerCase().includes(lower))
  if (fuzzy.length === 1) return { ok: true, record: fuzzy[0]! }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `匹配到多个安装，请提供更完整的名称或 id：${fuzzy
        .map((record) => `${record.name}（${record.id}）`)
        .join('、')}`
    }
  }
  return {
    ok: false,
    error: `没有找到「${query}」。已安装：${records
      .map((record) => `${record.name}（${record.id}）`)
      .join('、')}`
  }
}

/**
 * 卸载一个已安装的能力包 / 插件。默认保留插件数据目录；
 * 卸载会移除安装副本并清理它写入的 MCP 配置，之后的动态任务不再看到它。
 */
export function uninstallCapabilityPluginForAgent(input: {
  nameOrId: string
  purgeData?: boolean
}): AgentPluginActionResult {
  const found = findCapabilityRecord(input?.nameOrId ?? '')
  if (!found.ok) return { ok: false, content: '', error: found.error }
  const result = uninstallCapability(found.record.id, {
    purgeData: input?.purgeData === true
  })
  if (!result.ok) {
    return { ok: false, content: '', error: result.error ?? '卸载失败' }
  }
  return {
    ok: true,
    content: `已卸载插件「${found.record.name}」（${found.record.id}）。${
      input?.purgeData === true ? '它的数据目录也已清理。' : '已保留它的数据目录。'
    }之后的动态任务不再看到它。`
  }
}

/**
 * 启用 / 停用一个已安装的能力包 / 插件。
 * 启用会让它的 Skills、MCP Server 与 hooks 对之后的任务生效；工具侧必须再次请求用户确认。
 */
export function setCapabilityPluginEnabledForAgent(input: {
  nameOrId: string
  enabled: boolean
}): AgentPluginActionResult {
  const found = findCapabilityRecord(input?.nameOrId ?? '')
  if (!found.ok) return { ok: false, content: '', error: found.error }
  const record = found.record
  if (record.enabled === input.enabled) {
    return {
      ok: true,
      content: `插件「${record.name}」（${record.id}）已经是${record.enabled ? '已启用' : '已停用'}状态。`
    }
  }
  const result = setCapabilityInstallEnabled(record.id, input.enabled)
  if (!result.ok) {
    return { ok: false, content: '', error: result.error ?? '切换启用状态失败' }
  }
  return {
    ok: true,
    content: input.enabled
      ? `已启用插件「${record.name}」（${record.id}）。它的 Skills、MCP Server 与 hooks 会对之后的新任务生效。`
      : `已停用插件「${record.name}」（${record.id}）。之后的动态任务不再看到它；已安装文件与数据保留。`
  }
}

/**
 * 安装一个已经预览过的本地插件目录。expectedHash 必须是预览返回的 contentHash；
 * 安装后保持停用，用户需要到设置里自己启用。
 */
export function installCapabilityPluginForAgent(
  input: { sourcePath: string; expectedHash: string },
  options: { baseDir?: string } = {}
): AgentPluginActionResult {
  const sourcePath = typeof input?.sourcePath === 'string' ? input.sourcePath : ''
  const expectedHash = typeof input?.expectedHash === 'string' ? input.expectedHash.trim() : ''
  if (!expectedHash) {
    return {
      ok: false,
      content: '',
      error:
        '需要 expectedHash。先用 preview_capability_plugin 预览这个目录，把返回的内容哈希原样带上，再调用安装工具。'
    }
  }
  const resolved = resolveSourcePath(sourcePath, options.baseDir)
  if (!resolved.ok) return { ok: false, content: '', error: resolved.error }

  const fresh = previewCapabilityInstall(resolved.path)
  if (!fresh.ok) {
    return { ok: false, content: '', error: fresh.error ?? '这个目录不是可安装的 Agent Plugin 或 Agent Skill。' }
  }
  if (fresh.contentHash !== expectedHash) {
    return {
      ok: false,
      content: '',
      error: '这个目录在预览之后发生了变化。请重新用 preview_capability_plugin 预览，再把新的内容哈希带来。'
    }
  }

  const installed = installCapability(resolved.path, { installedBy: 'agent' })
  if (!installed.ok || !installed.record) {
    return {
      ok: false,
      content: '',
      error: `${installed.error ?? '安装失败'}。如果已经安装过，请到「${SETTINGS_HINT}」查看、启用/停用或卸载。`
    }
  }

  const record = installed.record
  const lines = [
    `已安装插件「${record.name}」${record.version ? ` v${record.version}` : ''}。`,
    '当前状态：已安装，仍为停用（enabled=false）；它的 MCP Server、Skill 脚本和 hooks 都还没有启动。',
    `包含：Skills ${record.skills.map((skill) => skill.name).join('、') || '无'}；MCP Server ${record.mcpServers.join('、') || '无'}。`,
    ...(fresh.documentProviders?.length
      ? [
          `文稿格式：${fresh.documentProviders
            .map((provider) => `${provider.name}（${provider.extensions.join(' ')}，${provider.capabilities.join(' / ')}）`)
            .join('、')}。启用后，智能体的 document_read / document_edit 会自动路由到它们的 MCP 工具。`
        ]
      : []),
    ...(installed.skipped?.length ? [`因冲突或不支持而跳过：${installed.skipped.join('；')}`] : []),
    `请到「${SETTINGS_HINT}」里自己选择启用或停用。启用后对之后的新任务生效，启用前不会自动开始工作。`
  ]
  return { ok: true, content: lines.join('\n'), ...(record.name ? { name: record.name } : {}) }
}
