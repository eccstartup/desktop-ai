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
  clearExtensionSource,
  forgetExtensionManagement,
  getExtensionReleaseRecord,
  getExtensionRemoteSource,
  getExtensionSource,
  getExtensionUpdatePolicy,
  recordExtensionRemoteCheck,
  recordExtensionRelease,
  recordExtensionSource,
  setExtensionRemoteSource,
  setExtensionUpdatePolicy,
  type ExtensionReleaseRecord,
  type ExtensionUpdatePolicy
} from './management'
import {
  getExtensionReleaseTrustKey,
  listExtensionReleaseTrustKeys,
  removeExtensionReleaseTrustKey,
  addExtensionReleaseTrustKey,
  verifyExtensionReleaseDirectory,
  type ExtensionReleaseVerification,
  type ExtensionReleaseTrustKey
} from './release'
import {
  downloadExtensionRemoteRelease,
  fetchExtensionRemoteRelease,
  validateExtensionRemoteReleaseUrl
} from './remote'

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

function releaseRecordOf(verification: ExtensionReleaseVerification): ExtensionReleaseRecord | undefined {
  if (verification.status !== 'verified' || !verification.keyId) return undefined
  return {
    keyId: verification.keyId,
    ...(verification.publisher ? { publisher: verification.publisher } : {})
  }
}

function installedSignedReleaseOf(
  verification: ExtensionReleaseVerification
): ExtensionReleaseRecord | undefined {
  if (!verification.release) return undefined
  if (verification.status !== 'verified' && verification.status !== 'untrusted') return undefined
  return {
    keyId: verification.release.signature.keyId,
    ...(verification.release.publisher
      ? { publisher: verification.release.publisher }
      : {})
  }
}

function signatureViewForVerification(verification: ExtensionReleaseVerification): {
  status: ExtensionReleaseVerification['status']
  keyId?: string
  publisher?: string
  reason?: string
} {
  return {
    status: verification.status,
    ...(verification.keyId ? { keyId: verification.keyId } : {}),
    ...(verification.publisher ? { publisher: verification.publisher } : {}),
    ...(verification.errors.length ? { reason: verification.errors.join('；') } : {})
  }
}

function signatureViewForRecord(
  agentId: string,
  extensionId: string
): {
  status: 'unsigned' | 'verified' | 'untrusted'
  keyId?: string
  publisher?: string
  reason?: string
} {
  const record = getExtensionReleaseRecord(agentId, extensionId)
  if (!record) return { status: 'unsigned' }
  const trust = getExtensionReleaseTrustKey(record.keyId)
  return {
    status: trust ? 'verified' : 'untrusted',
    keyId: record.keyId,
    ...(record.publisher ?? trust?.publisher
      ? { publisher: record.publisher ?? trust?.publisher }
      : {}),
    ...(trust ? {} : { reason: `发布签名公钥不再受信任：${record.keyId}` })
  }
}

/** 安装 / 重装前的统一发布校验：签名无效或公钥未知都不进入安装路径。 */
function verifyCandidateRelease(
  sourceDirectory: string,
  existing: ExtensionReleaseRecord | undefined,
  options: { requireSigned?: boolean } = {}
): { ok: true; release?: ExtensionReleaseRecord } | { ok: false; reason: string } {
  const verification = verifyExtensionReleaseDirectory(sourceDirectory)
  if (verification.status === 'invalid') {
    return { ok: false, reason: verification.errors.join('；') || '扩展发布签名校验失败' }
  }
  if (verification.status === 'untrusted') {
    return {
      ok: false,
      reason:
        verification.errors.join('；') ||
        `发布签名公钥未受信任：${verification.keyId ?? '未知钥匙'}`
    }
  }
  if (verification.status === 'unsigned') {
    if (options.requireSigned) return { ok: false, reason: '远程更新必须提供受信任的发布签名' }
    if (existing) {
      return { ok: false, reason: '当前版本已带发布签名，不能用未签名版本覆盖；请先为更新签名' }
    }
    return { ok: true }
  }
  return { ok: true, release: releaseRecordOf(verification) }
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
): Array<
  ExtensionSummary & {
    credentials: Array<{ name: string; configured: boolean; updatedAt?: number }>
    signature: ReturnType<typeof signatureViewForRecord>
    updatePolicy: ExtensionUpdatePolicy
    updateAvailable?: {
      version: string
      sourcePath?: string
      source: 'local-source' | 'remote'
    }
    remoteSource?: { url: string; checkedAt?: number; error?: string }
  }
> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = runtimes.get(agentId)
  if (!entry) return []
  const manifests = new Map(
    entry.runtime.describe().map((view) => [view.id, view.manifest] as const)
  )
  return entry.runtime.list().map((item) => {
    const manifest = manifests.get(item.id)
    const names = manifest ? [...new Set(collectExtensionPermissions(manifest).credentials)] : []
    const currentVersion = item.activeVersion ?? item.version ?? item.installedVersions.at(-1) ?? '0'
    const icon = extensionIconDataUrl(
      agentId,
      item.id,
      item.activeVersion ?? item.installedVersions.at(-1),
      manifest?.icon
    )
    const updatePolicy = getExtensionUpdatePolicy(agentId, item.id)
    let updateAvailable:
      | { version: string; sourcePath?: string; source: 'local-source' | 'remote' }
      | undefined
    if (updatePolicy === 'local-source') {
      const source = getExtensionSource(agentId, item.id)
      if (source) {
        const candidate = readExtensionManifest(source)
        if (
          candidate.ok &&
          candidate.manifest &&
          candidate.manifest.id === item.id &&
          compareVersionStrings(candidate.manifest.version, currentVersion) > 0
        ) {
          updateAvailable = {
            version: candidate.manifest.version,
            sourcePath: source,
            source: 'local-source'
          }
        }
      }
    } else if (updatePolicy === 'remote') {
      const remote = getExtensionRemoteSource(agentId, item.id)
      if (
        remote?.available &&
        remote.available.releaseUrl === remote.url &&
        compareVersionStrings(remote.available.version, currentVersion) > 0 &&
        getExtensionReleaseTrustKey(remote.available.keyId)
      ) {
        updateAvailable = {
          version: remote.available.version,
          source: 'remote',
          sourcePath: remote.url
        }
      }
    }
    const remote = getExtensionRemoteSource(agentId, item.id)
    return {
      ...item,
      credentials: listExtensionCredentialStatus(agentId, item.id, names),
      disabledTools: disabledToolsFor(agentId, item.id),
      ...(icon ? { icon } : {}),
      signature: signatureViewForRecord(agentId, item.id),
      updatePolicy,
      ...(updateAvailable ? { updateAvailable } : {}),
      ...(remote
        ? {
            remoteSource: {
              url: remote.url,
              ...(remote.checkedAt ? { checkedAt: remote.checkedAt } : {}),
              ...(remote.lastError ? { error: remote.lastError } : {})
            }
          }
        : {})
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
  if (policy === 'remote' && !getExtensionRemoteSource(agentId, extensionId)) {
    return { ok: false, error: '先配置远程更新源，再启用远程更新策略' }
  }
  setExtensionUpdatePolicy(
    agentId,
    extensionId,
    policy === 'local-source' || policy === 'remote' ? policy : 'manual'
  )
  return { ok: true }
}

interface DesktopExtensionInstallOutcome {
  ok: boolean
  reason?: string
  code?: string
  version?: string
  installed?: boolean
}

async function installExtensionFromVerifiedSource(
  agentId: string,
  entry: RuntimeEntry,
  sourceDirectory: string,
  options: {
    wasEnabled: boolean
    requireSigned?: boolean
    recordLocalSource: boolean
  }
): Promise<DesktopExtensionInstallOutcome> {
  const manifestRead = readExtensionManifest(sourceDirectory)
  if (!manifestRead.ok || !manifestRead.manifest) {
    return { ok: false, reason: manifestRead.errors.join('；') || '扩展清单无效' }
  }
  const extensionId = manifestRead.manifest.id
  const existingRelease = getExtensionReleaseRecord(agentId, extensionId)
  const checked = verifyCandidateRelease(sourceDirectory, existingRelease, {
    requireSigned: options.requireSigned
  })
  if (!checked.ok) return { ok: false, reason: checked.reason }
  const installed = await entry.runtime.installFromDirectory(sourceDirectory, {
    activate: false,
    approve: false
  })
  if (!installed.ok) {
    return {
      ok: false,
      installed: false,
      reason: installed.errors.join('；') || '扩展安装校验失败',
      ...(installed.stage ? { code: installed.stage } : {})
    }
  }
  if (options.recordLocalSource) {
    recordExtensionSource(agentId, extensionId, sourceDirectory)
  }
  recordExtensionRelease(agentId, extensionId, checked.release)
  if (options.wasEnabled) {
    const activation = await entry.runtime.activate(extensionId, {
      version: installed.version,
      approve: false
    })
    if (!activation.ok) {
      return {
        ok: false,
        installed: true,
        version: installed.version,
        code: activation.code,
        reason: activation.reason ?? '扩展已安装但未能启用，可能需要补充权限或凭据'
      }
    }
  }
  return { ok: true, installed: true, version: installed.version }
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
  // 重装保持原启停状态；之前已启用的扩展按既有授权重新启用，不自动批准新增权限。
  return installExtensionFromVerifiedSource(agentId, entry, source, {
    wasEnabled: summary.enabled === true,
    recordLocalSource: true
  })
}

function currentExtensionVersion(entry: RuntimeEntry, extensionId: string): string | undefined {
  const summary = entry.runtime.list().find((item) => item.id === extensionId)
  return summary?.activeVersion ?? summary?.version ?? summary?.installedVersions.at(-1)
}

export function desktopExtensionTrustKeys(): ExtensionReleaseTrustKey[] {
  return listExtensionReleaseTrustKeys()
}

export function importDesktopExtensionTrustKey(
  input: unknown
): { ok: boolean; error?: string; key?: ExtensionReleaseTrustKey } {
  if (typeof input === 'string') {
    return addExtensionReleaseTrustKey({ publicKey: input })
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '公钥文件必须是 JSON 对象或 PEM 字符串' }
  }
  const raw = input as Record<string, unknown>
  if ('privateKey' in raw) return { ok: false, error: '只能导入发布公钥，不能导入私钥' }
  if (typeof raw['publicKey'] !== 'string') {
    return { ok: false, error: '公钥文件需要 publicKey 字段' }
  }
  return addExtensionReleaseTrustKey({
    publicKey: raw['publicKey'],
    ...(typeof raw['publisher'] === 'string' ? { publisher: raw['publisher'] } : {})
  })
}

export function removeDesktopExtensionTrustKey(keyId: string): { ok: boolean; error?: string } {
  return removeExtensionReleaseTrustKey(keyId)
}

/** 配置 / 清除远程签名更新源；空字符串表示清除。 */
export async function setDesktopExtensionRemoteSource(
  agentIdInput: string | undefined,
  extensionId: string,
  rawUrl: string
): Promise<{ ok: boolean; error?: string; url?: string }> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  if (!entry.runtime.list().some((item) => item.id === extensionId)) {
    return { ok: false, error: '没有这个扩展' }
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    setExtensionRemoteSource(agentId, extensionId, undefined)
    return { ok: true }
  }
  const validated = validateExtensionRemoteReleaseUrl(trimmed)
  if (!validated.ok) return { ok: false, error: validated.error }
  setExtensionRemoteSource(agentId, extensionId, validated.url.toString())
  return { ok: true, url: validated.url.toString() }
}

/** 检查一个远程源；只获取签名清单并缓存候选版本，不下载扩展文件、不安装。 */
export async function checkDesktopExtensionRemoteUpdate(
  agentIdInput: string | undefined,
  extensionId: string
): Promise<{
  ok: boolean
  updateAvailable?: { version: string; source: 'remote'; sourcePath: string }
  error?: string
  checkedAt: number
}> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const checkedAt = Date.now()
  const source = getExtensionRemoteSource(agentId, extensionId)
  if (!source) return { ok: false, error: '还没有配置远程更新源', checkedAt }
  if (!entry.runtime.list().some((item) => item.id === extensionId)) {
    return { ok: false, error: '没有这个扩展', checkedAt }
  }
  const fetched = await fetchExtensionRemoteRelease(source.url)
  if (!fetched.ok) {
    recordExtensionRemoteCheck(agentId, extensionId, { error: fetched.error, checkedAt })
    return { ok: false, error: fetched.error, checkedAt }
  }
  const { candidate } = fetched
  if (candidate.release.id !== extensionId) {
    const error = `远程更新源声明的扩展 id 不一致：${candidate.release.id}`
    recordExtensionRemoteCheck(agentId, extensionId, { error, checkedAt })
    return { ok: false, error, checkedAt }
  }
  const current = currentExtensionVersion(entry, extensionId) ?? '0'
  const available =
    compareVersionStrings(candidate.release.version, current) > 0
      ? {
          version: candidate.release.version,
          releaseUrl: source.url,
          keyId: candidate.keyId,
          ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
          checkedAt
        }
      : undefined
  recordExtensionRemoteCheck(agentId, extensionId, {
    ...(available ? { available } : {}),
    checkedAt
  })
  return {
    ok: true,
    checkedAt,
    ...(available
      ? {
          updateAvailable: {
            version: available.version,
            source: 'remote' as const,
            sourcePath: source.url
          }
        }
      : {})
  }
}

/** 下载、重新验签并按原启停状态安装远程更新；新增权限仍需用户批准。 */
export async function applyDesktopExtensionRemoteUpdate(
  agentIdInput: string | undefined,
  extensionId: string
): Promise<DesktopExtensionInstallOutcome> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const source = getExtensionRemoteSource(agentId, extensionId)
  if (!source) return { ok: false, reason: '还没有配置远程更新源' }
  const summary = entry.runtime.list().find((item) => item.id === extensionId)
  if (!summary) return { ok: false, reason: '没有这个扩展' }
  const fetched = await fetchExtensionRemoteRelease(source.url)
  if (!fetched.ok) {
    recordExtensionRemoteCheck(agentId, extensionId, { error: fetched.error })
    return { ok: false, reason: fetched.error }
  }
  const { candidate } = fetched
  if (candidate.release.id !== extensionId) {
    const reason = `远程更新源声明的扩展 id 不一致：${candidate.release.id}`
    recordExtensionRemoteCheck(agentId, extensionId, { error: reason })
    return { ok: false, reason }
  }
  const current = currentExtensionVersion(entry, extensionId) ?? '0'
  if (compareVersionStrings(candidate.release.version, current) <= 0) {
    recordExtensionRemoteCheck(agentId, extensionId, { checkedAt: Date.now() })
    return { ok: false, reason: `远程版本 v${candidate.release.version} 没有高于当前版本 v${current}` }
  }
  const tmpRoot = dataPath('extensions', agentId, 'tmp')
  fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 })
  const temp = fs.mkdtempSync(path.join(tmpRoot, 'remote-'))
  try {
    const downloaded = await downloadExtensionRemoteRelease(candidate, temp)
    if (!downloaded.ok) {
      recordExtensionRemoteCheck(agentId, extensionId, { error: downloaded.error })
      return { ok: false, reason: downloaded.error ?? '远程扩展下载失败' }
    }
    const verification = verifyExtensionReleaseDirectory(temp)
    if (verification.status !== 'verified') {
      const reason = verification.errors.join('；') || '下载内容未通过发布签名校验'
      recordExtensionRemoteCheck(agentId, extensionId, { error: reason })
      return { ok: false, reason }
    }
    const result = await installExtensionFromVerifiedSource(agentId, entry, temp, {
      wasEnabled: summary.enabled === true,
      requireSigned: true,
      recordLocalSource: false
    })
    if (result.installed) {
      // 远程版本生效后不再保留可能过时的本地来源，避免手动切回本地策略时重装旧版本。
      clearExtensionSource(agentId, extensionId)
      recordExtensionRemoteCheck(agentId, extensionId, { checkedAt: Date.now() })
    } else if (!result.ok) {
      recordExtensionRemoteCheck(agentId, extensionId, {
        error: result.reason ?? '远程扩展安装失败'
      })
    }
    return result
  } finally {
    try {
      fs.rmSync(temp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

/** 启动 / 手动刷新时检查所有已配置的远程源；失败只记录，不影响本地扩展。 */
export async function refreshDesktopExtensionUpdates(): Promise<{
  checked: number
  errors: string[]
}> {
  let checked = 0
  const errors: string[] = []
  for (const agent of listAgents()) {
    try {
      const entry = await ensureEntry(agent.id)
      const remoteIds = entry.runtime
        .list()
        .filter(
          (item) =>
            getExtensionUpdatePolicy(agent.id, item.id) === 'remote' &&
            Boolean(getExtensionRemoteSource(agent.id, item.id))
        )
        .map((item) => item.id)
      for (const id of remoteIds) {
        const result = await checkDesktopExtensionRemoteUpdate(agent.id, id)
        checked += 1
        if (!result.ok && result.error) errors.push(`${id}：${result.error}`)
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }
  return { checked, errors }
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
  signature: ReturnType<typeof signatureViewForVerification>
}

/** 安装前只读预览：清单、工具、权限与验证用例；不运行候选代码。 */
export function previewDesktopExtension(sourceDirectory: string): DesktopExtensionPreview {
  const read = readExtensionManifest(sourceDirectory)
  const releaseVerification = verifyExtensionReleaseDirectory(sourceDirectory)
  const signature = signatureViewForVerification(releaseVerification)
  if (!read.ok || !read.manifest) {
    return {
      ok: false,
      tools: [],
      requiredPermissions: [],
      credentials: [],
      checks: [],
      signature,
      errors: read.errors.length ? read.errors : ['扩展清单无效'],
      warnings: read.warnings
    }
  }
  const manifest: ExtensionManifest = read.manifest
  const permissions = collectExtensionPermissions(manifest)
  const required = requiredExtensionPermissions(manifest)
  const signatureErrors =
    releaseVerification.status === 'invalid' ? releaseVerification.errors : []
  return {
    ok: releaseVerification.status !== 'invalid',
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
    signature,
    errors: signatureErrors,
    warnings: [...read.warnings, ...releaseVerification.warnings]
  }
}

export async function installDesktopExtension(
  agentIdInput: string | undefined,
  sourceDirectory: string,
  options: { approve?: boolean; activate?: boolean } = {}
): Promise<ExtensionInstallResult> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const manifest = readExtensionManifest(sourceDirectory)
  if (!manifest.ok || !manifest.manifest) {
    return {
      ok: false,
      stage: 'manifest',
      errors: manifest.errors.length ? manifest.errors : ['扩展清单无效']
    }
  }
  const checked = verifyCandidateRelease(
    sourceDirectory,
    entry.runtime.list().some((item) => item.id === manifest.manifest?.id)
      ? getExtensionReleaseRecord(agentId, manifest.manifest.id)
      : undefined
  )
  if (!checked.ok) {
    return { ok: false, stage: 'manifest', errors: [checked.reason] }
  }
  const result = await entry.runtime.installFromDirectory(sourceDirectory, {
    activate: options.activate !== false,
    approve: options.approve === true
  })
  if (result.ok) {
    recordExtensionSource(agentId, result.id, sourceDirectory)
    recordExtensionRelease(agentId, result.id, checked.release)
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
  const result = await entry.runtime.uninstall(extensionId, options)
  if (result.ok) {
    forgetExtensionManagement(normalizeExtensionAgentId(agentIdInput), extensionId)
  }
  return result
}

export async function rollbackDesktopExtension(
  agentIdInput: string | undefined,
  extensionId: string,
  version?: string
): Promise<ExtensionActivationResult> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const entry = await ensureEntry(agentId)
  const result = await entry.runtime.rollback(extensionId, version)
  if (result.ok) {
    const active = result.record.activeVersion
    if (active) {
      const installed = path.join(
        dataPath('extensions', agentId, 'installed'),
        extensionId.replace(/:/g, '__'),
        active
      )
      recordExtensionRelease(
        agentId,
        extensionId,
        installedSignedReleaseOf(verifyExtensionReleaseDirectory(installed))
      )
    }
  }
  return result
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
