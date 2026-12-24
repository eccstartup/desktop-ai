import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getProvider, parseConnectionCatalog, providerToJson } from 'routerplus'
import type { ConnectionCatalogEntry, Provider, ProviderEndpoint } from 'routerplus'
import {
  setConnectionInCatalogFile,
  syncConnectionCatalogFileWithTemplate,
  updateConnectionInCatalogFile,
  writeConnectionCatalogFile
} from '../../../vendor/zhiliao-core/src/routerplus/typescript/src/config-file'
import { legacyProvider } from './routerplus'
import type {
  ConnectionCatalogStatus,
  GlobalConfig,
  ProviderConfig,
  RouterPlusConnectionConfig
} from '../../shared/config'
import {
  DEFAULT_REALTIME_ENDPOINT,
  REALTIME_CATALOG_PROVIDER,
  REALTIME_CONNECTION_ID,
  validWorkspaceId
} from '../../shared/realtime'

/** 共享 Connection Catalog 的路径覆盖环境变量（沿用 0.11.8 的名字）。 */
export const CONNECTION_CATALOG_ENV = 'ROUTERPLUS_CONFIG_PATH'

/** routerplus 约定的 Connection Catalog 默认路径。 */
export function connectionCatalogPath(): string {
  const override = process.env[CONNECTION_CATALOG_ENV]?.trim()
  if (override) {
    if (override === '~') return os.homedir()
    if (override.startsWith('~/')) return path.join(os.homedir(), override.slice(2))
    return override
  }
  return path.join(os.homedir(), '.config', 'routerplus', 'config.json')
}

export interface LoadedConnectionCatalog {
  status: ConnectionCatalogStatus
  /** 解析成功的条目；文件缺失或无效时为 undefined。 */
  entries?: ReturnType<typeof parseConnectionCatalog>
}

/** 读取并校验 Connection Catalog。文件缺失 / 无效都不影响 config.json 的使用。 */
export function loadConnectionCatalog(): LoadedConnectionCatalog {
  const file = connectionCatalogPath()
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { status: { path: file, exists: false, active: false, count: 0 } }
    }
    return {
      status: {
        path: file,
        exists: true,
        active: false,
        count: 0,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }
  try {
    const entries = parseConnectionCatalog(raw)
    return { status: { path: file, exists: true, active: true, count: entries.length }, entries }
  } catch (err) {
    return {
      status: {
        path: file,
        exists: true,
        active: false,
        count: 0,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }
}

function entryProviderLabel(provider: string | Provider): string | undefined {
  if (typeof provider === 'string') return getProvider(provider)?.displayName.zh
  return provider.displayName.zh || provider.displayName.en
}

function entryToRouterplus(entry: {
  provider: string | Provider
  endpoint?: string
  params?: Readonly<Record<string, string>>
  extraHeaders?: Readonly<Record<string, string>>
}): RouterPlusConnectionConfig {
  const provider: string | Record<string, unknown> =
    typeof entry.provider === 'string' ? entry.provider : providerToJson(entry.provider)
  return {
    provider,
    ...(entry.endpoint ? { endpoint: entry.endpoint } : {}),
    ...(entry.params && Object.keys(entry.params).length ? { params: { ...entry.params } } : {}),
    ...(entry.extraHeaders && Object.keys(entry.extraHeaders).length
      ? { extraHeaders: { ...entry.extraHeaders } }
      : {})
  }
}

/**
 * 把 Connection Catalog 的每条连接叠加进知了的模型配置。
 *
 * - `entry.id` 同时是知了 `models.providers` 的键（也是 roles 里 `id/model` 的 id）。
 * - 同名 provider 的 routerplus 连接与 API Key 以 Connection Catalog 为准；
 *   Catalog 里有、知了里没有的 id 会自动补一个只有名字的 provider 条目（models 为空）。
 * - 不改 roles：选哪个连接 / 哪个模型由知了自己 config.json 决定。
 * - 不改 provider 的模型清单 / 能力 / 价格 / reasoningEffort / extraBody 等 App 侧参数。
 */
export function applyConnectionCatalog(
  config: GlobalConfig,
  entries: NonNullable<LoadedConnectionCatalog['entries']>
): GlobalConfig {
  if (entries.length === 0) return config
  const providers: Record<string, ProviderConfig> = { ...config.models.providers }
  for (const entry of entries) {
    const existing = providers[entry.id]
    const label = entry.label || entryProviderLabel(entry.provider)
    const next: ProviderConfig = {
      ...(existing ?? { id: entry.id, models: [] }),
      id: entry.id,
      ...(existing?.name ? {} : label ? { name: label } : {}),
      routerplus: entryToRouterplus(entry),
      apiKey: entry.apiKey,
      // catalog 标记：空 api_key 时不再回退到旧的 main / jev 加密 Key。
      apiKeyRef: 'catalog'
    }
    providers[entry.id] = next
  }
  return { ...config, models: { ...config.models, providers } }
}

/** 读取 Connection Catalog，并返回叠加后的生效配置与状态。 */
export function withConnectionCatalog(config: GlobalConfig): {
  config: GlobalConfig
  status: ConnectionCatalogStatus
} {
  const loaded = loadConnectionCatalog()
  if (!loaded.entries) return { config, status: loaded.status }
  return { config: applyConnectionCatalog(config, loaded.entries), status: loaded.status }
}


/**
 * 从知了 provider 条目 + 解析出来的 Key 构造一条 Connection Catalog entry。
 * provider.routerplus 存在就用它；否则用旧 baseUrl / paths 生成内联 Provider Preset。
 */
export function catalogEntryFromProvider(provider: ProviderConfig, apiKey: string): ConnectionCatalogEntry {
  const kind = provider.id === 'typesafe' || provider.paths?.judge ? 'systemone' : 'chat'
  if (provider.routerplus) {
    const rp = provider.routerplus
    return parseConnectionCatalog([
      {
        id: provider.id,
        label: provider.name ?? provider.id,
        provider: rp.provider,
        api_key: apiKey,
        ...(rp.endpoint ? { endpoint: rp.endpoint } : {}),
        ...(rp.params && Object.keys(rp.params).length ? { params: rp.params } : {}),
        ...(rp.extraHeaders && Object.keys(rp.extraHeaders).length
          ? { extra_headers: rp.extraHeaders }
          : {})
      }
    ])[0]
  }
  return parseConnectionCatalog([
    {
      id: provider.id,
      label: provider.name ?? provider.id,
      provider: providerToJson(legacyProvider(provider, kind)),
      api_key: apiKey
    }
  ])[0]
}

/** 整体写入 Connection Catalog（只有全新迁移/初始化用；日常修改用单项 API）。 */
export function writeConnectionCatalogEntries(entries: readonly ConnectionCatalogEntry[]): void {
  writeConnectionCatalogFile(connectionCatalogPath(), entries)
}

/** 按 id 插入 / 替换一条 connection。返回是否已有同 id 条目。 */
export function upsertConnectionCatalogEntry(entry: ConnectionCatalogEntry): boolean {
  const loaded = loadConnectionCatalog()
  const existed = Boolean(loaded.entries?.some((item) => item.id === entry.id))
  if (!loaded.entries) writeConnectionCatalogEntries([entry])
  else setConnectionInCatalogFile(connectionCatalogPath(), entry)
  return existed
}

/** 更新某条 connection 的 api_key（空字符串也算有效值）。找不到返回 false。 */
export function setConnectionCatalogApiKey(id: string, apiKey: string): boolean {
  const entries = loadConnectionCatalog().entries
  if (!entries || !entries.some((item) => item.id === id)) return false
  updateConnectionInCatalogFile(connectionCatalogPath(), id, { api_key: apiKey })
  return true
}

/** 更新某条 connection 的普通字段（JSON Merge Patch）。 */
export function updateConnectionCatalogEntry(id: string, patch: Record<string, unknown>): void {
  updateConnectionInCatalogFile(connectionCatalogPath(), id, patch)
}


/** 把 routerplus 内置的常用模型 API 模板追加进 Connection Catalog（只加缺失 id）。返回新增条数。 */
export function syncConnectionCatalogFromTemplate(ids?: readonly string[]): number {
  const before = loadConnectionCatalog().entries?.length ?? 0
  const next = syncConnectionCatalogFileWithTemplate(
    connectionCatalogPath(),
    ids === undefined ? {} : { ids }
  )
  return Math.max(0, next.length - before)
}


/* ------------------------------------------------------------------ *
 * 实时语音（Qwen-Audio-Realtime）connection
 * ------------------------------------------------------------------ */

function isQwenRealtimeEndpoint(endpoint: ProviderEndpoint): boolean {
  // family=realtime 还有 OpenAI Realtime / Gemini Live 等协议，知了的通话层只会说
  // Qwen 的 WebSocket 事件；必须认 api_style，不能只看 family。
  return (
    endpoint.family === 'realtime' &&
    endpoint.transport === 'websocket' &&
    endpoint.apiStyle === 'qwen_realtime'
  )
}

function catalogProviderForEntry(entry: ConnectionCatalogEntry): Provider | undefined {
  return typeof entry.provider === 'string' ? getProvider(entry.provider) : entry.provider
}

export interface RealtimeConnectionOptions {
  endpoint?: string
  apiKey?: string
  workspaceId?: string
}

/**
 * 在 Connection Catalog 里创建 `qwen-realtime` connection（已存在则不动）。
 *
 * 旧版知了把 region / workspaceId / Key 存在自己的 config 与密钥表里；这里把它
 * 们迁进 routerplus：端点决定地域，X-DashScope-WorkSpace 放 extra_headers，
 * api_key 写 Connection Catalog。返回是否真的新建了 connection。
 */
export function ensureRealtimeConnection(options: RealtimeConnectionOptions = {}): boolean {
  const loaded = loadConnectionCatalog()
  if (!loaded.entries) return false
  if (loaded.entries.some((entry) => entry.id === REALTIME_CONNECTION_ID)) return false

  const endpointId = options.endpoint?.trim() || DEFAULT_REALTIME_ENDPOINT
  const provider = getProvider(REALTIME_CATALOG_PROVIDER)
  const endpoint = provider?.endpoints.find(
    (item) => item.id === endpointId && isQwenRealtimeEndpoint(item)
  )
  if (!endpoint) {
    throw new Error(`routerplus 的 ${REALTIME_CATALOG_PROVIDER} 目录没有 Qwen-Audio-Realtime 端点「${endpointId}」`)
  }
  const workspaceId = options.workspaceId?.trim() ?? ''
  if (!validWorkspaceId(workspaceId)) throw new Error('业务空间 ID 格式不对')

  const entry = parseConnectionCatalog([
    {
      id: REALTIME_CONNECTION_ID,
      label: 'Qwen 实时语音',
      provider: REALTIME_CATALOG_PROVIDER,
      endpoint: endpoint.id,
      api_key: options.apiKey?.trim() ?? '',
      ...(workspaceId ? { extra_headers: { 'X-DashScope-WorkSpace': workspaceId } } : {})
    }
  ])[0]
  upsertConnectionCatalogEntry(entry)
  return true
}

/** 切换 qwen-realtime connection 的 endpoint（地域写回 Connection Catalog）。 */
export function updateRealtimeConnectionEndpoint(endpointId: string): void {
  const loaded = loadConnectionCatalog()
  if (!loaded.entries) throw new Error('routerplus Connection Catalog 不存在或无效')
  const entry = loaded.entries.find((item) => item.id === REALTIME_CONNECTION_ID)
  if (!entry) throw new Error('Connection Catalog 里还没有 qwen-realtime 连接')
  const provider = catalogProviderForEntry(entry)
  const endpoint = provider?.endpoints.find((item) => item.id === endpointId)
  if (!endpoint || !isQwenRealtimeEndpoint(endpoint)) {
    throw new Error(`qwen-realtime connection 不能用这个端点：${endpointId}`)
  }
  updateConnectionInCatalogFile(connectionCatalogPath(), REALTIME_CONNECTION_ID, { endpoint: endpoint.id })
}

/** 设置 / 清除 qwen-realtime connection 的业务空间请求头。 */
export function updateRealtimeConnectionWorkspace(workspaceId: string): void {
  const value = workspaceId.trim()
  if (!validWorkspaceId(value)) throw new Error('业务空间 ID 应为 1-63 位字母、数字或连字符')
  const loaded = loadConnectionCatalog()
  if (!loaded.entries) throw new Error('routerplus Connection Catalog 不存在或无效')
  const entry = loaded.entries.find((item) => item.id === REALTIME_CONNECTION_ID)
  if (!entry) throw new Error('Connection Catalog 里还没有 qwen-realtime 连接')

  const header = 'X-DashScope-WorkSpace'
  const patch: Record<string, string | null> = {}
  for (const key of Object.keys(entry.extraHeaders ?? {})) {
    if (key.toLowerCase() === header.toLowerCase()) patch[key] = null
  }
  if (value) patch[header] = value
  updateConnectionInCatalogFile(connectionCatalogPath(), REALTIME_CONNECTION_ID, {
    extra_headers: patch
  })
}


export interface RealtimeConnectionPatch {
  endpoint?: string
  workspaceId?: string
}

/**
 * 设置页修改 qwen-realtime connection：地域（endpoint）与业务空间写回
 * Connection Catalog；connection 还不在时按目录的实时端点新建。
 */
export function configureRealtimeConnection(patch: RealtimeConnectionPatch): {
  ok: boolean
  error?: string
} {
  try {
    const loaded = loadConnectionCatalog()
    if (!loaded.entries) {
      return { ok: false, error: 'routerplus Connection Catalog 不存在或无效' }
    }
    const existing = loaded.entries.find((entry) => entry.id === REALTIME_CONNECTION_ID)
    if (!existing) {
      ensureRealtimeConnection(patch)
    } else {
      if (patch.endpoint !== undefined) updateRealtimeConnectionEndpoint(patch.endpoint)
      if (patch.workspaceId !== undefined) updateRealtimeConnectionWorkspace(patch.workspaceId)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
