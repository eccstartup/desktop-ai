/**
 * 桌面宿主的可执行扩展接线。
 *
 * 桌面沿用默认最小运行时的同一套扩展运行时（ExtensionRuntime）：

 * - 每个身份独立扩展状态目录 `data/extensions/<agentId>/`；
 * - 预授权范围来自该身份的权限档案与工作区：默认只包含工作区读写范围，
 *   网络 / 命令 / 凭据 / 界面不在预授权内，需要用户明确同意；
 * - 启用的扩展工具只是进入普通 ToolRegistry，之后仍经过身份工具范围、
 *   权限档案、风险确认与任务能力计划，不新开绕过审批的执行入口；
 * - 扩展当前真实状态（含已停用 / 崩溃 / 待授权）通过能力目录进入自我模型。
 */

import fs from 'node:fs'
import path from 'node:path'
import type { ToolRegistry } from '../agent/tools/registry'
import type { HandPermissionScope } from '../../../vendor/zhiliao-core/src/extensions/types'
import type { CapabilityDescriptor } from '../../../vendor/zhiliao-core/src/capability/types'
import {
  ExtensionRuntime,
  readExtensionManifest,
  type ExtensionActivationResult,
  type ExtensionInstallResult,
  type ExtensionPermissionPolicy,
  type ExtensionSummary,
  type ExtensionUninstallResult
} from '../../../vendor/zhiliao-core/src/runtime/index'
import type { ExtensionManifest } from '../../../vendor/zhiliao-core/src/extensions/types'
import { requiredExtensionPermissions, collectExtensionPermissions } from '../../../vendor/zhiliao-core/src/extensions/types'
import { getAgentOrMain, listAgents, resolveAgentEnvironment } from '../agents/identity-registry'
import { dataPath } from '../store'
import { kernelExtensionNodePath } from '../kernel/manager'
import {
  credentialValuesByExtensionForAgent,
  listExtensionCredentialStatus
} from './credentials'
import { disabledToolsFor, readDisabledTools, writeDisabledTools } from './tool-policy'
import {
  getExtensionSource,
  getExtensionUpdatePolicy,
  recordExtensionSource,
  setExtensionUpdatePolicy,
  type ExtensionUpdatePolicy
} from './management'

interface RuntimeEntry {
  runtime: ExtensionRuntime
  workspaceRoot: string
  initialized?: Promise<void>
}

const runtimes = new Map<string, RuntimeEntry>()

/**
 * 桌面宿主对可执行扩展的可选权限放宽（data/extension-policy.json）。
 *
 * 默认策略只预授权工作区读写；宿主可以在用户数据目录写一份受校验的配置，
 * 显式预授权命令或网络范围，并用内核新增的 commandAllowlist / networkPolicy
 * 把它收窄到具体命令前缀、域名或代理。文件损坏或格式未知时忽略，不会扩大授权。
 */
interface DesktopExtensionPolicyOverride {
  formatVersion: 1
  preauthorize?: { command?: boolean; network?: boolean }
  commandAllowlist?: string[]
  networkPolicy?: { domains?: string[]; proxy?: string }
  allowUnenforcedPermissions?: boolean
}

function readDesktopExtensionPolicyOverride(): DesktopExtensionPolicyOverride | undefined {
  const file = dataPath('extension-policy.json')
  if (!fs.existsSync(file)) return undefined
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('必须是对象')
    }
    if (raw['formatVersion'] !== 1) throw new Error('formatVersion 必须为 1')
    const override: DesktopExtensionPolicyOverride = { formatVersion: 1 }
    const pre = raw['preauthorize']
    if (pre !== undefined) {
      if (!pre || typeof pre !== 'object' || Array.isArray(pre)) {
        throw new Error('preauthorize 必须是对象')
      }
      const p = pre as Record<string, unknown>
      override.preauthorize = { command: p['command'] === true, network: p['network'] === true }
    }
    if (raw['commandAllowlist'] !== undefined) {
      if (!Array.isArray(raw['commandAllowlist'])) {
        throw new Error('commandAllowlist 必须是数组')
      }
      override.commandAllowlist = [
        ...new Set(
          raw['commandAllowlist']
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
        )
      ]
    }
    if (raw['networkPolicy'] !== undefined) {
      const net = raw['networkPolicy']
      if (!net || typeof net !== 'object' || Array.isArray(net)) {
        throw new Error('networkPolicy 必须是对象')
      }
      const n = net as Record<string, unknown>
      const policy: { domains?: string[]; proxy?: string } = {}
      if (n['domains'] !== undefined) {
        if (!Array.isArray(n['domains'])) throw new Error('networkPolicy.domains 必须是数组')
        policy.domains = [
          ...new Set(
            n['domains']
              .filter((item): item is string => typeof item === 'string')
              .map((item) => item.trim().toLowerCase())
              .filter(Boolean)
          )
        ]
      }
      if (n['proxy'] !== undefined) {
        if (typeof n['proxy'] !== 'string' || !n['proxy'].trim()) {
          throw new Error('networkPolicy.proxy 必须是代理 URL')
        }
        const parsed = new URL(n['proxy'].trim())
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('networkPolicy.proxy 只支持 http / https 代理')
        }
        policy.proxy = n['proxy'].trim()
      }
      if (policy.domains === undefined && policy.proxy === undefined) {
        throw new Error('networkPolicy 至少需要 domains 或 proxy')
      }
      override.networkPolicy = policy
    }
    if (raw['allowUnenforcedPermissions'] !== undefined) {
      override.allowUnenforcedPermissions = raw['allowUnenforcedPermissions'] === true
    }
    return override
  } catch (err) {
    console.warn(
      `[知了] 忽略无效的扩展权限配置 extension-policy.json：${
        err instanceof Error ? err.message : String(err)
      }`
    )
    return undefined
  }
}

/** 统一把缺省或未知身份归到主身份，避免扩展状态写到空目录。 */
export function normalizeExtensionAgentId(agentId?: string | null): string {
  return getAgentOrMain(agentId ?? undefined).id
}

function compareVersionStrings(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : 0))
  const pb = b.replace(/^v/, '').split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : 0))
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

function permissionPolicyFor(agentId: string): { policy: ExtensionPermissionPolicy; workspaceRoot: string } {
  const env = resolveAgentEnvironment(agentId)
  const allowRisks = env.permissionProfile.allowRisks
  const canWrite = !allowRisks || allowRisks.includes('write') || allowRisks.includes('exec')
  const override = readDesktopExtensionPolicyOverride()
  const scopes: HandPermissionScope[] = [
    {
      kind: 'filesystem',
      scope: 'workspace',
      access: 'read',
      required: false,
      description: `工作区：${env.workspaceRoot}`
    },
    ...(canWrite
      ? [
          {
            kind: 'filesystem' as const,
            scope: 'workspace',
            access: 'write' as const,
            required: false,
            description: '工作区写入（来自身份权限档案）'
          }
        ]
      : []),
    {
      kind: 'resource',
      scope: 'extension-data',
      access: 'write',
      required: false,
      description: '扩展自己的数据目录'
    }
  ]
  if (override?.preauthorize?.command) {
    scopes.push({
      kind: 'command',
      scope: '*',
      access: 'execute',
      required: false,
      description: `宿主 extension-policy.json 预授权：${
        override.commandAllowlist?.join('、') || '全部命令（未配置白名单）'
      }`
    })
  }
  if (override?.preauthorize?.network) {
    scopes.push({
      kind: 'network',
      scope: '*',
      access: 'connect',
      required: false,
      description: `宿主 extension-policy.json 预授权：${
        override.networkPolicy?.proxy ?? override.networkPolicy?.domains?.join('、') ?? '全部网络'
      }`
    })
  }
  const credentialValuesByExtension = credentialValuesByExtensionForAgent(agentId)
  return {
    workspaceRoot: env.workspaceRoot,
    policy: {
      enabled: true,
      // 执行扩展代码不是默认自动行为；新增 / 启用扩展需要用户明确同意。
      autoActivate: false,
      scopes,
      ...(Object.keys(credentialValuesByExtension).length
        ? { credentialValuesByExtension }
        : {}),
      ...(Object.keys(readDisabledTools(agentId)).length
        ? { disabledTools: readDisabledTools(agentId) }
        : {}),
      ...(override?.commandAllowlist !== undefined
        ? { commandAllowlist: [...override.commandAllowlist] }
        : {}),
      ...(override?.networkPolicy ? { networkPolicy: { ...override.networkPolicy } } : {}),
      ...(override?.allowUnenforcedPermissions === true
        ? { allowUnenforcedPermissions: true }
        : {})
    }
  }
}

/** 供测试 / 诊断读取桌面宿主当前会交给扩展运行时的权限策略。 */
export function desktopExtensionPolicyFor(agentIdInput?: string): {
  policy: ExtensionPermissionPolicy
  workspaceRoot: string
} {
  return permissionPolicyFor(normalizeExtensionAgentId(agentIdInput))
}

function createEntry(agentId: string): RuntimeEntry {
  const { policy, workspaceRoot } = permissionPolicyFor(agentId)
  const nodePath = kernelExtensionNodePath()
  const runtime = new ExtensionRuntime({
    root: dataPath('extensions', agentId),
    workspaceRoot,
    policy,
    // 扩展权限模型以 Node 26 为基线；应用自带的内核工具链优先，避免 Electron 自带旧 Node。
    ...(nodePath ? { nodePath } : {})
  })
  return { runtime, workspaceRoot }
}

export function desktopExtensionRuntime(agentIdInput?: string): ExtensionRuntime {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  let entry = runtimes.get(agentId)
  if (!entry) {
    entry = createEntry(agentId)
    runtimes.set(agentId, entry)
  }
  return entry.runtime
}

/**
 * 绑定 / 刷新某个身份的运行环境。工作区或权限档案变化时重建扩展运行时，
 * 避免旧策略继续生效（旧运行时会先关闭再重建）。
 */
async function ensureEntry(agentIdInput?: string): Promise<RuntimeEntry> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const { policy, workspaceRoot } = permissionPolicyFor(agentId)
  let entry = runtimes.get(agentId)
  if (entry && entry.workspaceRoot !== workspaceRoot) {
    runtimes.delete(agentId)
    try {
      await entry.runtime.close()
    } catch {
      /* ignore */
    }
    entry = undefined
  }
  if (!entry) {
    entry = createEntry(agentId)
    runtimes.set(agentId, entry)
  } else {
    entry.runtime.setPolicy(policy)
  }
  if (!entry.initialized) {
    entry.initialized = entry.runtime.initialize().catch((err) => {
      console.warn(`[知了] 扩展运行时初始化失败（${agentId}）：`, err)
    })
  }
  await entry.initialized
  return entry
}

/** 应用启动时预热主身份（以及已存在的身份）的扩展运行时；失败只记录。 */
export async function initializeDesktopExtensions(): Promise<void> {
  for (const agent of listAgents()) {
    try {
      await ensureEntry(agent.id)
    } catch (err) {
      console.warn(`[知了] 初始化可执行扩展失败（${agent.id}）：`, err)
    }
  }
}

/** 启动时只保证主身份 / 当前身份可用；其余身份按任务首次使用时初始化。 */
export async function ensureDesktopExtensions(agentId?: string): Promise<void> {
  await ensureEntry(agentId)
}

/** 把该身份当前启用的扩展工具并入桌面任务工具表；返回 detach 供任务结束时释放。 */
export async function attachDesktopExtensions(
  agentIdInput: string | undefined,
  registry: ToolRegistry
): Promise<{ names: string[]; detach: () => void }> {
  const entry = await ensureEntry(agentIdInput)
  return entry.runtime.attach(registry)
}

/** 供能力目录 / 自我模型读取：包含已停用、崩溃、待授权扩展的真实状态。 */
export function desktopExtensionDescriptors(agentIdInput?: string): CapabilityDescriptor[] {
  const ids = agentIdInput ? [normalizeExtensionAgentId(agentIdInput)] : [...runtimes.keys()]
  const descriptors: CapabilityDescriptor[] = []
  for (const id of ids) {
    const entry = runtimes.get(id)
    if (!entry) continue
    for (const view of entry.runtime.describe()) {
      descriptors.push(...view.descriptors)
    }
  }
  return descriptors
}

/** 当前由可执行扩展提供的工具名；能力目录用它避免与 registry 工具重复登记。 */
export function desktopExtensionToolNames(agentIdInput?: string): Set<string> {
  const ids = agentIdInput ? [normalizeExtensionAgentId(agentIdInput)] : [...runtimes.keys()]
  const names = new Set<string>()
  for (const id of ids) {
    const entry = runtimes.get(id)
    if (!entry) continue
    for (const item of entry.runtime.toolNames()) names.add(item.name)
  }
  return names
}

function extensionIconDataUrl(
  agentId: string,
  extensionId: string,
  version: string | undefined,
  iconPath: string | undefined
): string | undefined {
  if (!version || !iconPath) return undefined
  try {
    const root = path.resolve(
      dataPath('extensions', agentId, 'installed', extensionId.replace(/:/g, '__'), version)
    )
    const target = path.resolve(root, iconPath)
    if (target !== root && !target.startsWith(root + path.sep)) return undefined
    const stat = fs.lstatSync(target)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return undefined
    const real = fs.realpathSync(target)
    const realRoot = fs.realpathSync(root)
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return undefined
    const ext = path.extname(target).toLowerCase()
    const mime =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : 'image/png'
    return `data:${mime};base64,${fs.readFileSync(target).toString('base64')}`
  } catch {
    return undefined
  }
}

export function desktopExtensionSummaries(
  agentIdInput?: string
): Array<ExtensionSummary & { credentials: Array<{ name: string; configured: boolean; updatedAt?: number }> }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = runtimes.get(agentId)
  if (!entry) return []
  const manifests = new Map(
    entry.runtime.describe().map((view) => [view.id, view.manifest] as const)
  )
  return entry.runtime.list().map((item) => {
    const manifest = manifests.get(item.id)
    const names = manifest ? [...new Set(collectExtensionPermissions(manifest).credentials)] : []
    const icon = extensionIconDataUrl(
      agentId,
      item.id,
      item.activeVersion ?? item.installedVersions.at(-1),
      manifest?.icon
    )
    const updatePolicy = getExtensionUpdatePolicy(agentId, item.id)
    let updateAvailable: { version: string; sourcePath?: string } | undefined
    if (updatePolicy === 'local-source') {
      const source = getExtensionSource(agentId, item.id)
      if (source) {
        const candidate = readExtensionManifest(source)
        if (
          candidate.ok &&
          candidate.manifest &&
          candidate.manifest.id === item.id &&
          compareVersionStrings(candidate.manifest.version, item.activeVersion ?? item.version ?? '0') > 0
        ) {
          updateAvailable = { version: candidate.manifest.version, sourcePath: source }
        }
      }
    }
    return {
      ...item,
      credentials: listExtensionCredentialStatus(agentId, item.id, names),
      disabledTools: disabledToolsFor(agentId, item.id),
      ...(icon ? { icon } : {}),
      updatePolicy,
      ...(updateAvailable ? { updateAvailable } : {})
    }
  })
}

/** 按工具启停：只改变投影，不修改扩展权限、审批或沙箱边界。 */
export async function setDesktopExtensionToolEnabled(
  agentIdInput: string | undefined,
  extensionId: string,
  toolName: string,
  enabled: boolean
): Promise<{ ok: boolean; error?: string }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const view = entry.runtime.describe().find((item) => item.id === extensionId)
  const tools = view?.manifest?.tools.map((tool) => tool.contract.tool?.name).filter(Boolean) ?? []
  if (!view || !tools.includes(toolName)) return { ok: false, error: '没有找到这个扩展工具' }
  const disabled = readDisabledTools(agentId)
  const current = new Set(disabled[extensionId] ?? [])
  if (enabled) current.delete(toolName)
  else current.add(toolName)
  if (current.size) disabled[extensionId] = [...current]
  else delete disabled[extensionId]
  writeDisabledTools(agentId, disabled)
  await reloadDesktopExtensionRuntime(agentId)
  return { ok: true }
}

/** 记录扩展来源目录，供重装 / 本地目录源更新策略使用。 */
export function recordDesktopExtensionSource(
  agentIdInput: string | undefined,
  extensionId: string,
  sourceDirectory: string
): void {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  recordExtensionSource(agentId, extensionId, sourceDirectory)
}

export async function setDesktopExtensionUpdatePolicy(
  agentIdInput: string | undefined,
  extensionId: string,
  policy: ExtensionUpdatePolicy
): Promise<{ ok: boolean; error?: string }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  if (!entry.runtime.list().some((item) => item.id === extensionId)) {
    return { ok: false, error: '没有这个扩展' }
  }
  setExtensionUpdatePolicy(agentId, extensionId, policy === 'local-source' ? 'local-source' : 'manual')
  return { ok: true }
}

/**
 * 从已记录的本地来源目录或已安装版本目录重新验证、安装并尝试激活。
 * 仍走 installFromDirectory 的统一校验与权限边界，不自动批准新增权限。
 */
export async function reinstallDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string
): Promise<{ ok: boolean; reason?: string; code?: string; version?: string }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const summary = entry.runtime.list().find((item) => item.id === extensionId)
  if (!summary) return { ok: false, reason: '没有这个扩展' }
  const recorded = getExtensionSource(agentId, extensionId)
  const version = summary.activeVersion ?? summary.installedVersions.at(-1)
  const installedDir = version
    ? path.join(dataPath('extensions', agentId, 'installed'), extensionId.replace(/:/g, '__'), version)
    : undefined
  const candidates = [recorded, installedDir].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  let source: string | undefined
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    const manifest = readExtensionManifest(candidate)
    if (manifest.ok && manifest.manifest?.id === extensionId) {
      source = candidate
      break
    }
  }
  if (!source) {
    return {
      ok: false,
      reason: '找不到可重装的来源目录（记录的本地来源或已安装版本目录不可用），请重新选择扩展目录安装'
    }
  }
  const wasEnabled = summary.enabled === true
  const installed = await entry.runtime.installFromDirectory(source, {
    activate: false,
    approve: false
  })
  if (!installed.ok) {
    return {
      ok: false,
      reason: installed.errors.join('；') || '扩展重装校验失败',
      ...(installed.stage ? { code: installed.stage } : {})
    }
  }
  recordExtensionSource(agentId, extensionId, source)
  // 重装保持原来的启停状态；之前已启用的扩展按既有授权重新启用，不自动批准新增权限。
  if (wasEnabled) {
    const activation = await entry.runtime.activate(extensionId, {
      version: installed.version,
      approve: false
    })
    if (!activation.ok) {
      return {
        ok: false,
        code: activation.code,
        reason: activation.reason ?? '扩展已重装但未能启用，可能需要补充权限或凭据'
      }
    }
  }
  return { ok: true, version: installed.version }
}

export interface DesktopExtensionPreview {
  ok: boolean
  id?: string
  name?: string
  version?: string
  description?: string
  publisher?: string
  tools: string[]
  requiredPermissions: Array<{ kind: string; scope: string; access: string; required: boolean; description?: string }>
  credentials: string[]
  checks: string[]
  errors: string[]
  warnings: string[]
}

/** 安装前只读预览：清单、工具、权限与验证用例；不运行候选代码。 */
export function previewDesktopExtension(sourceDirectory: string): DesktopExtensionPreview {
  const read = readExtensionManifest(sourceDirectory)
  if (!read.ok || !read.manifest) {
    return {
      ok: false,
      tools: [],
      requiredPermissions: [],
      credentials: [],
      checks: [],
      errors: read.errors.length ? read.errors : ['扩展清单无效'],
      warnings: read.warnings
    }
  }
  const manifest: ExtensionManifest = read.manifest
  const permissions = collectExtensionPermissions(manifest)
  const required = requiredExtensionPermissions(manifest)
  return {
    ok: true,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    ...(manifest.publisher ? { publisher: manifest.publisher } : {}),
    tools: manifest.tools.map((tool) => tool.contract.tool?.name ?? tool.contract.identity.name),
    requiredPermissions: required.map((scope) => ({
      kind: scope.kind,
      scope: scope.scope,
      access: scope.access,
      required: scope.required,
      ...(scope.description ? { description: scope.description } : {})
    })),
    credentials: permissions.credentials,
    checks: (manifest.checks ?? []).map((check) => check.name),
    errors: [],
    warnings: read.warnings
  }
}

export async function installDesktopExtension(
  agentIdInput: string | undefined,
  sourceDirectory: string,
  options: { approve?: boolean; activate?: boolean } = {}
): Promise<ExtensionInstallResult> {
  const entry = await ensureEntry(agentIdInput)
  const result = await entry.runtime.installFromDirectory(sourceDirectory, {
    activate: options.activate !== false,
    approve: options.approve === true
  })
  if (result.ok) {
    recordExtensionSource(normalizeExtensionAgentId(agentIdInput), result.id, sourceDirectory)
  }
  return result
}

export async function activateDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string,
  options: { approve?: boolean } = {}
): Promise<ExtensionActivationResult> {
  const entry = await ensureEntry(agentIdInput)
  return entry.runtime.activate(extensionId, { approve: options.approve === true })
}

export async function disableDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string
): Promise<{ ok: boolean; reason?: string }> {
  const entry = await ensureEntry(agentIdInput)
  return entry.runtime.disable(extensionId)
}

export async function uninstallDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string,
  options: { keepData?: boolean } = {}
): Promise<ExtensionUninstallResult> {
  const entry = await ensureEntry(agentIdInput)
  return entry.runtime.uninstall(extensionId, options)
}

export async function rollbackDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string,
  version?: string
): Promise<ExtensionActivationResult> {
  const entry = await ensureEntry(agentIdInput)
  return entry.runtime.rollback(extensionId, version)
}

/** 退出应用时关闭所有扩展子进程；不改变启用状态，下次启动重新挂载。 */
/** 清理某个扩展自己目录里的数据；只影响该扩展数据目录，不触碰用户工作区。 */
export async function clearDesktopExtensionData(
  agentIdInput: string | undefined,
  extensionId: string
): Promise<{ ok: boolean; error?: string }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  if (!extensionId || extensionId.includes('/') || extensionId.includes('\\') || extensionId.includes('..')) {
    return { ok: false, error: '扩展 id 无效' }
  }
  const base = path.resolve(dataPath('extensions', agentId, 'data'))
  const target = path.resolve(base, extensionId.replace(/:/g, '__'))
  if (target !== base && !target.startsWith(base + path.sep)) {
    return { ok: false, error: '扩展数据路径越界' }
  }
  try {
    fs.rmSync(target, { recursive: true, force: true })
    await reloadDesktopExtensionRuntime(agentId)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 凭据变更后重建该身份的扩展运行时：新值只从密文解密进内存策略，
 * 已启用且凭据齐全的扩展重新挂载；缺少凭据的扩展保持停用并标记 needs-config。
 */
export async function reloadDesktopExtensionRuntime(agentIdInput?: string): Promise<void> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = runtimes.get(agentId)
  if (entry) {
    runtimes.delete(agentId)
    try {
      await entry.runtime.close()
    } catch {
      /* ignore */
    }
  }
  await ensureEntry(agentId)
}

export async function closeDesktopExtensions(): Promise<void> {
  const entries = [...runtimes.values()]
  runtimes.clear()
  await Promise.allSettled(entries.map((entry) => entry.runtime.close()))
}
