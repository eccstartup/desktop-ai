import fs from 'node:fs'
import path from 'node:path'
import type {
  CustomToolConfig,
  GlobalConfig,
  ModelProfile,
  ModelPricing,
  ProviderConfig,
  ProviderPaths,
  RouterPlusConnectionConfig,
  RuntimeParams,
  ConnectionCatalogStatus,
  ToolOverride,
  ToolsConfig
} from '../../shared/config'
import { parseConnectionConfig, parseProviderConfig, providerToJson } from 'routerplus'
import type { ToolRisk } from '../../shared/agent'
import type { VoiceRealtimeConfig } from '../../shared/realtime'
import { DEFAULT_VOICE_REALTIME, REALTIME_CONNECTION_ID } from '../../shared/realtime'
import { dataPath, getApiKey, getJevKey, getSettings, readSecretMap, writeSecretMap } from '../store'
import {
  DEFAULT_IDENTITY,
  DEFAULT_PARAMS,
  DEFAULT_TOOLS,
  defaultModelConfig
} from './defaults'
import { resolveRouterPlusConnection } from './routerplus'
import {
  catalogEntryFromProvider,
  connectionCatalogPath,
  ensureRealtimeConnection,
  loadConnectionCatalog,
  setConnectionCatalogApiKey,
  updateRealtimeConnectionWorkspace,
  upsertConnectionCatalogEntry,
  withConnectionCatalog,
  writeConnectionCatalogEntries
} from './connectionCatalog'

const RISKS: ToolRisk[] = ['safe', 'ui', 'write', 'exec', 'network']
const CONFIRMS = ['never', 'ask', 'always'] as const
const THINKING_STYLES = ['deepseek', 'openai', 'none'] as const
const API_PROTOCOLS = ['chat', 'responses'] as const
const ROLE_KEYS = ['chat', 'agent', 'plan', 'summary', 'review', 'judge', 'asr', 'tts', 'search', 'fetch'] as const
const MODEL_ROLES = new Set(['chat', 'agent', 'plan', 'summary', 'review', 'judge'])
const SERVICE_ROLES = new Set(['asr', 'tts', 'search', 'fetch'])
const PATH_KEYS = ['chat', 'responses', 'asr', 'tts', 'search', 'fetch', 'judge', 'models'] as const
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const API_KEY_REF_RE = /^(main|jev|provider:[A-Za-z0-9][A-Za-z0-9_-]*|env:[A-Za-z_][A-Za-z0-9_]*)$/
const PROVIDER_SECRETS = 'provider-secrets.bin'

export function configPath(): string {
  return process.env['ZHILIAO_CONFIG_PATH'] || dataPath('config.json')
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function mergePlain(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? mergePlain(base[k], v) : v
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 默认配置 & 持久化
 * ------------------------------------------------------------------ */

export function defaultConfig(): GlobalConfig {
  const settings = getSettings()
  const models = defaultModelConfig(settings)
  return clone({
    version: 1,
    identity: {
      ...DEFAULT_IDENTITY,
      modes: { ...DEFAULT_IDENTITY.modes },
      intents: { ...DEFAULT_IDENTITY.intents }
    },
    models,
    tools: {
      disabled: [...DEFAULT_TOOLS.disabled],
      overrides: { ...DEFAULT_TOOLS.overrides },
      custom: [...DEFAULT_TOOLS.custom]
    },
    params: { ...DEFAULT_PARAMS },
    voiceRealtime: { ...DEFAULT_VOICE_REALTIME }
  } as GlobalConfig)
}

function readStored(): { present: boolean; value: Record<string, unknown> } {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8')
    if (!raw.trim()) return { present: false, value: {} }
    const parsed = JSON.parse(raw) as unknown
    return { present: true, value: isPlainObject(parsed) ? parsed : {} }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.warn('[知了] 配置文件读取失败，暂时使用默认配置：', err)
    return { present: false, value: {} }
  }
}

/** 默认配置 + config.json 覆盖（不含共享 routerplus 连接）。 */
function getBaseConfig(): GlobalConfig {
  const defaults = defaultConfig()
  const { value } = readStored()
  const merged = mergePlain(defaults, value) as unknown
  return normalizeConfig(merged, defaults, false)
}

/**
 * 生效配置 = 默认配置 + 知了 config.json 覆盖 + routerplus Connection Catalog。
 * Catalog（默认 ~/.config/routerplus/config.json）是模型 API 基础配置（URL / Key）的来源：
 * 它按 id 覆盖知了 provider 的 routerplus 连接与 apiKey，但不改 roles / 模型参数。
 */
export function getConfig(): GlobalConfig {
  return withConnectionCatalog(getBaseConfig()).config
}

/** 供 config:info 一次读出「生效配置 + Connection Catalog 状态」。 */
export function getConfigWithConnectionCatalog(): {
  config: GlobalConfig
  connectionCatalog: ConnectionCatalogStatus
} {
  const { config, status } = withConnectionCatalog(getBaseConfig())
  return { config, connectionCatalog: status }
}

/** 把旧 config.json 里 provider 的 URL / Key 迁到 routerplus Connection Catalog。 */
function legacyProviderApiKey(provider: ProviderConfig): string {
  if (provider.apiKey && provider.apiKey.trim()) return provider.apiKey.trim()
  const ref = provider.apiKeyRef
  if (!ref) return ''
  if (ref === 'main') return getApiKey()
  if (ref === 'jev') return getJevKey()
  if (ref.startsWith('provider:')) return getProviderKey(ref.slice('provider:'.length))
  if (ref.startsWith('env:')) return process.env[ref.slice('env:'.length)] ?? ''
  return ''
}

/** 0.11.8 的 ~/.config/routerplus/connection.json（单连接）现在只在迁移时读一次。 */
function readLegacySharedConnection(): {
  providerId: string
  model?: string
  routerplus: RouterPlusConnectionConfig
  apiKey: string
} | null {
  const legacyPath = path.join(path.dirname(connectionCatalogPath()), 'connection.json')
  try {
    const raw = fs.readFileSync(legacyPath, 'utf8')
    const parsed = parseConnectionConfig(raw)
    const providerId = typeof parsed.provider === 'string' ? parsed.provider : parsed.provider.id
    const providerRef =
      typeof parsed.provider === 'string' ? parsed.provider : providerToJson(parsed.provider)
    return {
      providerId,
      ...(parsed.model ? { model: parsed.model } : {}),
      apiKey: parsed.apiKey,
      routerplus: {
        provider: providerRef,
        ...(parsed.endpoint ? { endpoint: parsed.endpoint } : {}),
        ...(parsed.params && Object.keys(parsed.params).length ? { params: { ...parsed.params } } : {}),
        ...(parsed.extraHeaders && Object.keys(parsed.extraHeaders).length
          ? { extraHeaders: { ...parsed.extraHeaders } }
          : {})
      }
    }
  } catch {
    return null
  }
}

/**
 * 一次性迁移（routerplus Connection Catalog 上线后）：
 * - 以 0.11.8 的生效配置（config.json + 旧单连接 connection.json）为准，为每个 provider
 *   生成一条 Connection Catalog entry（provider / endpoint / params / api_key）。
 * - 把 config.json 的 provider 里 routerplus / apiKey / apiKeyRef 删掉，只留模型清单、
 *   能力、价格、思考参数等 App 侧资料。
 * - 已有 Connection Catalog 时不做事。
 */
export function migrateToConnectionCatalog(): boolean {
  if (fs.existsSync(connectionCatalogPath())) return false
  const config = getBaseConfig()
  const legacy = readLegacySharedConnection()
  const entries = []
  for (const [id, original] of Object.entries(config.models.providers)) {
    let provider = original
    let apiKey = legacyProviderApiKey(original)
    if (legacy && legacy.providerId === id) {
      provider = { ...original, routerplus: legacy.routerplus }
      apiKey = legacy.apiKey
    }
    entries.push(catalogEntryFromProvider(provider, apiKey))
  }
  if (!entries.length) return false
  writeConnectionCatalogEntries(entries)

  const providers: Record<string, ProviderConfig> = {}
  for (const [id, original] of Object.entries(config.models.providers)) {
    const next = { ...original }
    delete next.routerplus
    delete next.apiKey
    delete next.apiKeyRef
    providers[id] = next
  }
  const roles = { ...config.models.roles }
  if (legacy?.model) {
    roles.chat = `${legacy.providerId}/${legacy.model}`
    roles.agent = `${legacy.providerId}/${legacy.model}`
  }
  writeConfigFile({ ...config, models: { providers, roles } })
  if (legacy) {
    try {
      fs.renameSync(
        path.join(path.dirname(connectionCatalogPath()), 'connection.json'),
        path.join(path.dirname(connectionCatalogPath()), 'connection.json.bak')
      )
    } catch {
      /* 备份失败不影响迁移结果 */
    }
  }
  return true
}

/**
 * 0.11.8 → Connection Catalog 的实时语音迁移：
 * voiceRealtime 的 region / workspaceId / Key 迁到 routerplus 的 qwen-realtime connection，
 * 知了 config.json 只留 enabled / model / voice / turnDetection / maxHistoryTurns。
 *
 * 每次启动都可以调；connection 已存在时只补齐旧 secret 里没迁走的 Key / 业务空间。
 */
export function migrateVoiceRealtimeToConnectionCatalog(legacyInput?: unknown): boolean {
  if (!fs.existsSync(connectionCatalogPath())) return false
  const loaded = loadConnectionCatalog()
  if (!loaded.entries) return false

  const stored = readStored().value
  const storedVoice = stored['voiceRealtime']
  const savedLegacy = isPlainObject(legacyInput) ? legacyInput : undefined
  const legacy = savedLegacy ?? (isPlainObject(storedVoice) ? storedVoice : {})
  const hasLegacyFields =
    Object.prototype.hasOwnProperty.call(legacy, 'region') ||
    Object.prototype.hasOwnProperty.call(legacy, 'workspaceId')
  const legacyKey = getProviderKey(REALTIME_CONNECTION_ID).trim()
  const legacyRegion = legacy['region'] === 'singapore' ? 'realtime_singapore' : 'realtime_beijing'
  const legacyWorkspace = typeof legacy['workspaceId'] === 'string' ? legacy['workspaceId'].trim() : ''

  const existing = loaded.entries.find((entry) => entry.id === REALTIME_CONNECTION_ID)
  let changed = false
  if (!existing) {
    changed = ensureRealtimeConnection({
      endpoint: legacyRegion,
      apiKey: legacyKey,
      workspaceId: legacyWorkspace
    })
  } else {
    if (!existing.apiKey.trim() && legacyKey) {
      setConnectionCatalogApiKey(REALTIME_CONNECTION_ID, legacyKey)
      changed = true
    }
    if (legacyWorkspace) {
      const hasWorkspaceHeader = Object.keys(existing.extraHeaders ?? {}).some(
        (key) => key.toLowerCase() === 'x-dashscope-workspace'
      )
      if (!hasWorkspaceHeader) {
        updateRealtimeConnectionWorkspace(legacyWorkspace)
        changed = true
      }
    }
  }

  // 旧字段只属于 Connection Catalog：从 config.json 里删掉（不重新 merge 默认值，
  // 避免把已经迁走的 provider 连接字段又写回 config.json）。
  if (isPlainObject(storedVoice) && hasLegacyFields) {
    const next = { ...storedVoice }
    delete next['region']
    delete next['workspaceId']
    writeConfigFile({ ...stored, voiceRealtime: next })
  }
  return changed || hasLegacyFields
}

export function getConfigOverrides(): Record<string, unknown> {
  return readStored().value
}

export interface SaveResult {
  ok: boolean
  config?: GlobalConfig
  error?: string
}

const PROVIDER_CONNECTION_FIELDS = [
  'routerplus',
  'apiKey',
  'apiKeyRef',
  'baseUrl',
  'auth',
  'headers',
  'paths',
  'thinkingStyle'
] as const

function patchTouchesConnection(raw: unknown): boolean {
  return (
    isPlainObject(raw) &&
    PROVIDER_CONNECTION_FIELDS.some((key) => Object.prototype.hasOwnProperty.call(raw, key))
  )
}

/** 把 provider 上 routerplus 连接 / Key 字段从写回的 config.json 里删掉（它们属于 Connection Catalog）。 */
function stripProviderConnectionFields<T extends GlobalConfig>(config: T, ids: Set<string>): T {
  const copy = JSON.parse(JSON.stringify(config)) as T
  for (const id of ids) {
    const provider = copy.models.providers[id]
    if (!provider) continue
    delete provider.routerplus
    delete provider.apiKey
    delete provider.apiKeyRef
  }
  return copy
}

export function saveConfig(patch: unknown): SaveResult {
  if (!isPlainObject(patch)) return { ok: false, error: '配置必须是一个 JSON 对象' }
  const defaults = defaultConfig()
  const stored = readStored().value
  const overrides = mergePlain(stored, patch) as Record<string, unknown>
  try {
    const merged = mergePlain(defaults, overrides) as unknown
    const next = normalizeConfig(merged, defaults, true)

    // 用户在设置页 / ProviderWizard 里编辑 provider 的 URL / Key 时，把连接写进
    // routerplus Connection Catalog；知了 config.json 只留下模型清单 / 能力 / 模型参数。
    const patchedProviders =
      isPlainObject(patch) && isPlainObject(patch['models']) && isPlainObject(patch['models']['providers'])
        ? (patch['models']['providers'] as Record<string, unknown>)
        : undefined
    const synced = new Set<string>()
    if (patchedProviders) {
      for (const id of Object.keys(patchedProviders)) {
        if (!patchTouchesConnection(patchedProviders[id])) continue
        const provider = next.models.providers[id]
        if (!provider) continue
        try {
          upsertConnectionCatalogEntry(catalogEntryFromProvider(provider, legacyProviderApiKey(provider)))
          synced.add(id)
        } catch (err) {
          throw new Error(
            `写入 routerplus Connection Catalog 失败：${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }
    const forDisk = synced.size ? stripProviderConnectionFields(next, synced) : next
    // 整份生效配置写回文件，用户打开 config.json 能看到全部模型 / 角色 / 身份 / 工具 / 参数。
    // 模型 API 的 URL 与 Key 不在 config.json：它们由 Connection Catalog 维护。
    writeConfigFile(forDisk)
    return { ok: true, config: withConnectionCatalog(forDisk).config }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function resetConfig(): GlobalConfig {
  writeConfigFile(defaultConfig())
  return getConfig()
}

function writeConfigFile(config: unknown): void {
  const target = configPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, target)
}

/**
 * 确保磁盘上有一份完整的 config.json：首次启动时写入当前全部默认配置；
 * 旧版可能只有 `{version:1}` 或少量覆盖项，会在不丢用户修改的前提下补全。
 * 如果文件存在但 JSON 已损坏，不覆盖它，留给用户修复。
 */
export function ensureConfigFile(): string {
  const target = configPath()
  let needWrite = false
  try {
    const raw = fs.readFileSync(target, 'utf8')
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!isPlainObject(parsed)) {
        needWrite = true
      } else {
        const models = parsed['models']
        const complete =
          isPlainObject(models) &&
          isPlainObject(models['providers']) &&
          isPlainObject(parsed['identity']) &&
          isPlainObject(parsed['tools']) &&
          isPlainObject(parsed['params'])
        needWrite = !complete
      }
    } catch {
      // 用户改坏了 JSON：不要用默认配置覆盖，让他在文件里自行修复
      needWrite = false
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') needWrite = true
  }
  // 先留一份旧版 voiceRealtime 快照：下面的 model 迁移会用 normalize 后的配置重写
  // config.json，旧版 region / workspaceId 会被 normalize 丢掉。
  const legacyVoiceRealtime = readStored().value['voiceRealtime']
  if (needWrite) {
    // 不把 Connection Catalog 的连接固化进 config.json，它有自己的 routerplus 配置文件。
    writeConfigFile(getBaseConfig())
  }
  try {
    migrateToConnectionCatalog()
  } catch (err) {
    console.warn('[知了] 迁移 model config 到 routerplus Connection Catalog 失败：', err)
  }
  try {
    migrateVoiceRealtimeToConnectionCatalog(legacyVoiceRealtime)
  } catch (err) {
    console.warn('[知了] 迁移实时语音配置到 routerplus Connection Catalog 失败：', err)
  }
  return target
}

/* ------------------------------------------------------------------ *
 * 供应商自己的密钥（加密存储，不写进 config.json）
 * ------------------------------------------------------------------ */

export function getProviderKey(providerId: string): string {
  return readSecretMap(PROVIDER_SECRETS)[providerId] ?? ''
}

export function setProviderKey(providerId: string, key: string): { ok: boolean; hasKey: boolean; error?: string } {
  if (!ID_RE.test(providerId)) return { ok: false, hasKey: false, error: '供应商 id 不合法' }
  const k = key.trim()
  if (setConnectionCatalogApiKey(providerId, k)) {
    return { ok: true, hasKey: k.length > 0 }
  }
  // 没有对应 Connection Catalog 条目的旧配置才回退到旧的加密存储。
  const map = readSecretMap(PROVIDER_SECRETS)
  if (k) map[providerId] = k
  else delete map[providerId]
  writeSecretMap(PROVIDER_SECRETS, map)
  return { ok: true, hasKey: k.length > 0 }
}

/* ------------------------------------------------------------------ *
 * 校验与归一化
 * ------------------------------------------------------------------ */

interface Ctx {
  strict: boolean
  errors: string[]
}

function fail(ctx: Ctx, message: string): void {
  ctx.errors.push(message)
}

function pick(
  v: unknown,
  fallback: string,
  label: string,
  ctx: Ctx,
  maxLen = 200_000
): string {
  if (typeof v === 'string' && v.length <= maxLen) return v
  fail(ctx, `${label} 应为不超过 ${maxLen} 字的字符串`)
  return fallback
}

function pickNum(
  v: unknown,
  fallback: number,
  label: string,
  ctx: Ctx,
  min: number,
  max: number,
  integer = false
): number {
  if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v))) {
    return v
  }
  fail(ctx, `${label} 应为 ${min}–${max} 之间的${integer ? '整数' : '数字'}`)
  return fallback
}

function pickBool(v: unknown, fallback: boolean, label: string, ctx: Ctx): boolean {
  if (typeof v === 'boolean') return v
  fail(ctx, `${label} 应为布尔值`)
  return fallback
}

function pickRecord(v: unknown, fallback: Record<string, string>, label: string, ctx: Ctx): Record<string, string> {
  if (!isPlainObject(v)) {
    fail(ctx, `${label} 应为字符串键值对象`)
    return fallback
  }
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === 'string') out[k] = val
    else fail(ctx, `${label}.${k} 应为字符串`)
  }
  return out
}

function normalizePricing(v: unknown, fallback: ModelPricing | undefined, label: string, ctx: Ctx): ModelPricing | undefined {
  if (v === undefined) return fallback
  if (!isPlainObject(v)) {
    fail(ctx, `${label} 应为对象`)
    return fallback
  }
  const base = fallback ?? { cacheHitPerMillion: 0, cacheMissPerMillion: 0, outputPerMillion: 0 }
  const out: ModelPricing = {
    cacheHitPerMillion: pickNum(v['cacheHitPerMillion'], base.cacheHitPerMillion, `${label}.cacheHitPerMillion`, ctx, 0, 1e6),
    cacheMissPerMillion: pickNum(v['cacheMissPerMillion'], base.cacheMissPerMillion, `${label}.cacheMissPerMillion`, ctx, 0, 1e6),
    outputPerMillion: pickNum(v['outputPerMillion'], base.outputPerMillion, `${label}.outputPerMillion`, ctx, 0, 1e6)
  }
  for (const k of ['peakCacheHitPerMillion', 'peakCacheMissPerMillion', 'peakOutputPerMillion'] as const) {
    const raw = v[k]
    const fb = base[k]
    if (raw === undefined) {
      if (fb !== undefined) out[k] = fb
    } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1e6) {
      out[k] = raw
    } else {
      fail(ctx, `${label}.${k} 应为非负数字`)
    }
  }
  return out
}

function normalizeModelProfile(v: unknown, fallback: ModelProfile | undefined, label: string, ctx: Ctx): ModelProfile | null {
  if (!isPlainObject(v)) {
    fail(ctx, `${label} 应为对象`)
    return fallback ?? null
  }
  const id = pick(v['id'], fallback?.id ?? '', `${label}.id`, ctx, 200)
  if (!id.trim()) {
    fail(ctx, `${label}.id 不能为空`)
    return fallback ?? null
  }
  const out: ModelProfile = { ...(fallback ?? {}), id }
  if (v['name'] !== undefined) out.name = pick(v['name'], fallback?.name ?? '', `${label}.name`, ctx, 200)
  if (v['contextWindow'] !== undefined) {
    out.contextWindow = pickNum(v['contextWindow'], fallback?.contextWindow ?? 0, `${label}.contextWindow`, ctx, 1, 100_000_000, true)
  }
  for (const k of ['vision', 'tools', 'thinking', 'omitTemperature'] as const) {
    if (v[k] !== undefined) out[k] = pickBool(v[k], fallback?.[k] ?? false, `${label}.${k}`, ctx)
  }
  if (v['protocol'] !== undefined) {
    if (typeof v['protocol'] === 'string' && (API_PROTOCOLS as readonly string[]).includes(v['protocol'])) {
      out.protocol = v['protocol'] as ModelProfile['protocol']
    } else {
      fail(ctx, `${label}.protocol 只能是 chat / responses`)
    }
  } else if (fallback?.protocol) {
    out.protocol = fallback.protocol
  }
  if (v['temperature'] !== undefined) {
    out.temperature = pickNum(v['temperature'], fallback?.temperature ?? 0.6, `${label}.temperature`, ctx, 0, 2)
  }
  if (v['pricing'] !== undefined) out.pricing = normalizePricing(v['pricing'], fallback?.pricing, `${label}.pricing`, ctx)
  return out
}

function normalizeRouterPlusConnection(
  v: unknown,
  label: string,
  ctx: Ctx
): RouterPlusConnectionConfig | undefined {
  if (v === null) return undefined
  if (!isPlainObject(v)) {
    fail(ctx, `${label} 应为对象`)
    return undefined
  }
  const providerRaw = v['provider']
  let provider: string | Record<string, unknown>
  if (typeof providerRaw === 'string') {
    if (!providerRaw.trim()) {
      fail(ctx, `${label}.provider 不能为空`)
      return undefined
    }
    provider = providerRaw.trim()
  } else if (isPlainObject(providerRaw)) {
    try {
      provider = providerToJson(parseProviderConfig(providerRaw))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      fail(ctx, `${label}.provider 不合法：${message}`)
      return undefined
    }
  } else {
    fail(ctx, `${label}.provider 应为供应商 id 或 routerplus 供应商预设对象`)
    return undefined
  }

  let endpoint: string | undefined
  if (v['endpoint'] !== undefined) {
    if (typeof v['endpoint'] === 'string' && v['endpoint'].trim()) endpoint = v['endpoint'].trim()
    else {
      fail(ctx, `${label}.endpoint 应为非空字符串`)
      return undefined
    }
  }
  const params = v['params'] === undefined ? undefined : pickRecord(v['params'], {}, `${label}.params`, ctx)
  const extraHeadersRaw = v['extraHeaders'] ?? v['extra_headers']
  const extraHeaders =
    extraHeadersRaw === undefined
      ? undefined
      : pickRecord(extraHeadersRaw, {}, `${label}.extraHeaders`, ctx)
  const out: RouterPlusConnectionConfig = {
    provider,
    ...(endpoint ? { endpoint } : {}),
    ...(params ? { params } : {}),
    ...(extraHeaders ? { extraHeaders } : {})
  }

  try {
    resolveRouterPlusConnection(
      {
        id: 'routerplus-validation',
        baseUrl: undefined,
        routerplus: out,
        models: []
      },
      'routerplus-validation-key',
      'routerplus-validation-model'
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    fail(ctx, `${label} 不合法：${message}`)
    return undefined
  }
  return out
}

function normalizeProvider(
  id: string,
  v: unknown,
  fallback: ProviderConfig | undefined,
  ctx: Ctx
): ProviderConfig | null {
  const label = `models.providers.${id}`
  if (!ID_RE.test(id)) {
    fail(ctx, `供应商 id「${id}」不合法（只能用字母、数字、下划线、连字符）`)
    return null
  }
  if (!isPlainObject(v)) {
    fail(ctx, `${label} 应为对象`)
    return fallback ?? null
  }
  const routerplusRaw = v['routerplus']
  let routerplus: RouterPlusConnectionConfig | undefined
  if (routerplusRaw === null) {
    routerplus = undefined
  } else if (routerplusRaw !== undefined) {
    routerplus = normalizeRouterPlusConnection(routerplusRaw, `${label}.routerplus`, ctx)
  } else {
    routerplus = fallback?.routerplus
  }

  const baseUrlRaw = v['baseUrl']
  let baseUrl = fallback?.baseUrl
  if (typeof baseUrlRaw === 'string') {
    try {
      const u = new URL(baseUrlRaw)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
      baseUrl = baseUrlRaw.replace(/\/+$/, '')
    } catch {
      fail(ctx, `${label}.baseUrl 必须是 http(s) 地址`)
    }
  } else if (baseUrlRaw !== undefined) {
    fail(ctx, `${label}.baseUrl 必须是 http(s) 地址`)
  }
  // 模型 API 的连接（URL / Key）现在由 routerplus Connection Catalog 提供：
  // 知了 config.json 里的 provider 只保存模型清单 / 能力 / 费用等 App 侧资料。
  // 旧的 baseUrl / routerplus 字段仍然接受（兼容旧文件），但不再强制。

  const out: ProviderConfig = { ...(fallback ?? { id, models: [] }), id }
  if (baseUrl) out.baseUrl = baseUrl
  else delete out.baseUrl
  if (routerplus) out.routerplus = routerplus
  else delete out.routerplus
  if (v['name'] !== undefined) out.name = pick(v['name'], fallback?.name ?? id, `${label}.name`, ctx, 200)

  const apiKeyRefRaw = v['apiKeyRef']
  const fallbackRef = fallback?.apiKeyRef ?? (id === 'deepseek' ? 'main' : id === 'typesafe' ? 'jev' : `provider:${id}`)
  if (apiKeyRefRaw === undefined) out.apiKeyRef = fallbackRef
  else if (typeof apiKeyRefRaw === 'string' && API_KEY_REF_RE.test(apiKeyRefRaw)) out.apiKeyRef = apiKeyRefRaw
  else fail(ctx, `${label}.apiKeyRef 只能是 main / jev / catalog / provider:<id> / env:<变量名>`)
  if (v['apiKey'] !== undefined) {
    out.apiKey = pick(v['apiKey'], fallback?.apiKey ?? '', `${label}.apiKey`, ctx, 8000)
  }
  if (v['auth'] !== undefined) {
    if (v['auth'] === 'bearer' || v['auth'] === 'none') out.auth = v['auth']
    else fail(ctx, `${label}.auth 只能是 bearer / none`)
  } else if (fallback?.auth) {
    out.auth = fallback.auth
  } else {
    out.auth = 'bearer'
  }
  if (v['reasoningEffort'] !== undefined) {
    if (typeof v['reasoningEffort'] === 'string' && v['reasoningEffort'].length <= 32) {
      out.reasoningEffort = v['reasoningEffort']
    } else {
      fail(ctx, `${label}.reasoningEffort 应为不超过 32 字的字符串`)
    }
  }
  if (v['protocol'] !== undefined) {
    if (typeof v['protocol'] === 'string' && (API_PROTOCOLS as readonly string[]).includes(v['protocol'])) {
      out.protocol = v['protocol'] as ProviderConfig['protocol']
    } else {
      fail(ctx, `${label}.protocol 只能是 chat / responses`)
    }
  } else if (fallback?.protocol) {
    out.protocol = fallback.protocol
  }

  if (v['headers'] !== undefined) out.headers = pickRecord(v['headers'], fallback?.headers ?? {}, `${label}.headers`, ctx)
  if (v['paths'] !== undefined) {
    if (!isPlainObject(v['paths'])) {
      fail(ctx, `${label}.paths 应为对象`)
    } else {
      const paths: ProviderPaths = { ...(fallback?.paths ?? {}) }
      for (const key of PATH_KEYS) {
        const p = v['paths'][key]
        if (p === undefined) continue
        if (typeof p === 'string' && p.startsWith('/')) paths[key] = p
        else fail(ctx, `${label}.paths.${key} 应以 / 开头`)
      }
      out.paths = paths
    }
  }
  if (v['thinkingStyle'] !== undefined) {
    if (typeof v['thinkingStyle'] === 'string' && (THINKING_STYLES as readonly string[]).includes(v['thinkingStyle'])) {
      out.thinkingStyle = v['thinkingStyle'] as ProviderConfig['thinkingStyle']
    } else {
      fail(ctx, `${label}.thinkingStyle 只能是 deepseek / openai / none`)
    }
  } else if (fallback?.thinkingStyle) {
    out.thinkingStyle = fallback.thinkingStyle
  } else {
    out.thinkingStyle = 'none'
  }
  if (v['extraBody'] !== undefined) {
    if (isPlainObject(v['extraBody'])) out.extraBody = clone(v['extraBody'])
    else fail(ctx, `${label}.extraBody 应为对象`)
  }

  const rawModels = v['models']
  if (rawModels === undefined) {
    out.models = fallback?.models ? clone(fallback.models) : []
  } else if (!Array.isArray(rawModels)) {
    fail(ctx, `${label}.models 应为数组`)
    out.models = fallback?.models ? clone(fallback.models) : []
  } else {
    const models: ModelProfile[] = []
    for (let i = 0; i < rawModels.length; i++) {
      const fbModel = rawModels[i] && isPlainObject(rawModels[i]) ? fallback?.models?.find((m) => m.id === rawModels[i]['id']) : undefined
      const m = normalizeModelProfile(rawModels[i], fbModel, `${label}.models[${i}]`, ctx)
      if (m) models.push(m)
    }
    out.models = models
  }
  return out
}

function normalizeTools(v: unknown, fallback: ToolsConfig, ctx: Ctx): ToolsConfig {
  if (!isPlainObject(v)) {
    fail(ctx, 'tools 应为对象')
    return fallback
  }
  const out: ToolsConfig = { disabled: [], overrides: {}, custom: [] }

  if (Array.isArray(v['disabled'])) {
    const seen = new Set<string>()
    for (const item of v['disabled']) {
      if (typeof item !== 'string' || !item.trim()) {
        fail(ctx, 'tools.disabled 应为非空字符串数组')
        continue
      }
      if (!seen.has(item)) {
        seen.add(item)
        out.disabled.push(item)
      }
    }
  } else if (v['disabled'] !== undefined) {
    fail(ctx, 'tools.disabled 应为数组')
  }

  if (v['overrides'] !== undefined) {
    if (!isPlainObject(v['overrides'])) {
      fail(ctx, 'tools.overrides 应为对象')
    } else {
      for (const [name, raw] of Object.entries(v['overrides'])) {
        if (!TOOL_NAME_RE.test(name)) {
          fail(ctx, `工具名「${name}」不合法`)
          continue
        }
        if (!isPlainObject(raw)) {
          fail(ctx, `tools.overrides.${name} 应为对象`)
          continue
        }
        const o: ToolOverride = {}
        if (raw['enabled'] !== undefined) o.enabled = pickBool(raw['enabled'], true, `tools.overrides.${name}.enabled`, ctx)
        if (raw['title'] !== undefined) o.title = pick(raw['title'], '', `tools.overrides.${name}.title`, ctx, 200)
        if (raw['description'] !== undefined) o.description = pick(raw['description'], '', `tools.overrides.${name}.description`, ctx, 4000)
        if (raw['guidance'] !== undefined) o.guidance = pick(raw['guidance'], '', `tools.overrides.${name}.guidance`, ctx, 8000)
        if (raw['risk'] !== undefined) {
          if (typeof raw['risk'] === 'string' && (RISKS as string[]).includes(raw['risk'])) o.risk = raw['risk'] as ToolRisk
          else fail(ctx, `tools.overrides.${name}.risk 不合法`)
        }
        if (raw['confirm'] !== undefined) {
          if (typeof raw['confirm'] === 'string' && (CONFIRMS as readonly string[]).includes(raw['confirm'])) {
            o.confirm = raw['confirm'] as ToolOverride['confirm']
          } else {
            fail(ctx, `tools.overrides.${name}.confirm 只能是 never / ask / always`)
          }
        }
        if (raw['timeoutMs'] !== undefined) o.timeoutMs = pickNum(raw['timeoutMs'], 60_000, `tools.overrides.${name}.timeoutMs`, ctx, 100, 3_600_000, true)
        if (raw['maxOutputChars'] !== undefined) o.maxOutputChars = pickNum(raw['maxOutputChars'], 4000, `tools.overrides.${name}.maxOutputChars`, ctx, 100, 1_000_000, true)
        out.overrides[name] = o
      }
    }
  }

  if (Array.isArray(v['custom'])) {
    const names = new Set<string>()
    for (let i = 0; i < v['custom'].length; i++) {
      const raw = v['custom'][i]
      const label = `tools.custom[${i}]`
      if (!isPlainObject(raw)) {
        fail(ctx, `${label} 应为对象`)
        continue
      }
      const name = pick(raw['name'], '', `${label}.name`, ctx, 100)
      if (!TOOL_NAME_RE.test(name)) {
        fail(ctx, `${label}.name 不合法`)
        continue
      }
      if (names.has(name)) {
        fail(ctx, `${label}.name 重复：${name}`)
        continue
      }
      names.add(name)
      const description = pick(raw['description'], '', `${label}.description`, ctx, 4000)
      const risk = typeof raw['risk'] === 'string' && (RISKS as string[]).includes(raw['risk']) ? (raw['risk'] as ToolRisk) : null
      if (!risk) fail(ctx, `${label}.risk 不合法`)
      if (!isPlainObject(raw['inputSchema'])) fail(ctx, `${label}.inputSchema 应为对象`)
      const run = raw['run']
      if (!isPlainObject(run) || typeof run['command'] !== 'string' || !run['command'].trim()) {
        fail(ctx, `${label}.run.command 不能为空`)
        continue
      }
      const custom: CustomToolConfig = {
        name,
        title: typeof raw['title'] === 'string' ? raw['title'] : undefined,
        description,
        inputSchema: isPlainObject(raw['inputSchema']) ? clone(raw['inputSchema']) : { type: 'object', properties: {} },
        risk: (risk ?? 'safe') as ToolRisk,
        run: {
          command: run['command'],
          shell: typeof run['shell'] === 'boolean' ? run['shell'] : undefined,
          cwd: typeof run['cwd'] === 'string' ? run['cwd'] : undefined,
          env: isPlainObject(run['env']) ? pickRecord(run['env'], {}, `${label}.run.env`, ctx) : undefined,
          args: Array.isArray(run['args']) ? run['args'].map(String) : undefined
        }
      }
      if (typeof raw['guidance'] === 'string') custom.guidance = raw['guidance']
      if (typeof raw['confirm'] === 'string' && (CONFIRMS as readonly string[]).includes(raw['confirm'])) {
        custom.confirm = raw['confirm'] as CustomToolConfig['confirm']
      }
      if (typeof raw['timeoutMs'] === 'number' && Number.isFinite(raw['timeoutMs']) && raw['timeoutMs'] > 0) custom.timeoutMs = raw['timeoutMs']
      if (typeof raw['maxOutputChars'] === 'number' && raw['maxOutputChars'] > 0) custom.maxOutputChars = raw['maxOutputChars']
      out.custom.push(custom)
    }
  } else if (v['custom'] !== undefined) {
    fail(ctx, 'tools.custom 应为数组')
  }
  return out
}

function normalizeParams(v: unknown, fallback: RuntimeParams, ctx: Ctx): RuntimeParams {
  if (!isPlainObject(v)) {
    fail(ctx, 'params 应为对象')
    return fallback
  }
  return {
    chatTimeoutMs: pickNum(v['chatTimeoutMs'], fallback.chatTimeoutMs, 'params.chatTimeoutMs', ctx, 1000, 3_600_000, true),
    chatHistoryTurns: pickNum(v['chatHistoryTurns'], fallback.chatHistoryTurns, 'params.chatHistoryTurns', ctx, 1, 100, true),
    chatHistoryChars: pickNum(v['chatHistoryChars'], fallback.chatHistoryChars, 'params.chatHistoryChars', ctx, 100, 1_000_000, true),
    agentHistoryTurns: pickNum(v['agentHistoryTurns'], fallback.agentHistoryTurns, 'params.agentHistoryTurns', ctx, 1, 100, true),
    agentHistoryChars: pickNum(v['agentHistoryChars'], fallback.agentHistoryChars, 'params.agentHistoryChars', ctx, 100, 1_000_000, true),
    defaultToolTimeoutMs: pickNum(v['defaultToolTimeoutMs'], fallback.defaultToolTimeoutMs, 'params.defaultToolTimeoutMs', ctx, 1000, 3_600_000, true),
    defaultToolMaxOutputChars: pickNum(
      v['defaultToolMaxOutputChars'],
      fallback.defaultToolMaxOutputChars,
      'params.defaultToolMaxOutputChars',
      ctx,
      100,
      1_000_000,
      true
    ),
    confirmTimeoutMs: pickNum(v['confirmTimeoutMs'], fallback.confirmTimeoutMs, 'params.confirmTimeoutMs', ctx, 1000, 3_600_000, true)
  }
}

function normalizeVoiceRealtime(
  v: unknown,
  fallback: VoiceRealtimeConfig,
  ctx: Ctx
): VoiceRealtimeConfig {
  if (v === undefined) return { ...fallback }
  if (!isPlainObject(v)) {
    fail(ctx, 'voiceRealtime 应为对象')
    return { ...fallback }
  }
  const enabled =
    typeof v['enabled'] === 'boolean'
      ? v['enabled']
      : (fail(ctx, 'voiceRealtime.enabled 应为布尔值'), fallback.enabled)
  const turnDetection =
    v['turnDetection'] === 'smart_turn_v2' || v['turnDetection'] === 'server_vad'
      ? v['turnDetection']
      : v['turnDetection'] === undefined
        ? fallback.turnDetection
        : (fail(ctx, 'voiceRealtime.turnDetection 应为 smart_turn_v2 或 server_vad'), fallback.turnDetection)
  const model = pick(v['model'], fallback.model, 'voiceRealtime.model', ctx, 200).trim()
  return {
    enabled,
    model: model || fallback.model,
    voice: pick(v['voice'], fallback.voice, 'voiceRealtime.voice', ctx, 200).trim(),
    turnDetection,
    maxHistoryTurns: pickNum(
      v['maxHistoryTurns'],
      fallback.maxHistoryTurns,
      'voiceRealtime.maxHistoryTurns',
      ctx,
      1,
      50,
      true
    )
  }
}

function normalizeIdentity(
  v: unknown,
  fallback: GlobalConfig['identity'],
  ctx: Ctx
): GlobalConfig['identity'] {
  if (!isPlainObject(v)) {
    fail(ctx, 'identity 应为对象')
    return fallback
  }
  const out: GlobalConfig['identity'] = {
    name: pick(v['name'], fallback.name, 'identity.name', ctx, 100),
    userName: pick(v['userName'], fallback.userName, 'identity.userName', ctx, 100),
    platform: pick(v['platform'], fallback.platform, 'identity.platform', ctx, 100),
    extraInstructions: pick(v['extraInstructions'], fallback.extraInstructions, 'identity.extraInstructions', ctx, 20_000),
    agentPrompt: pick(v['agentPrompt'], fallback.agentPrompt, 'identity.agentPrompt', ctx, 50_000),
    basePrompt: pick(v['basePrompt'], fallback.basePrompt, 'identity.basePrompt', ctx, 50_000),
    modes: { ...fallback.modes },
    visionPrompt: pick(v['visionPrompt'], fallback.visionPrompt, 'identity.visionPrompt', ctx, 20_000),
    intents: { ...fallback.intents }
  }
  if (isPlainObject(v['modes'])) {
    for (const key of ['quick', 'explain', 'expand'] as const) {
      const raw = v['modes'][key]
      if (raw === undefined) continue
      if (typeof raw === 'string' && raw.length <= 20_000) out.modes[key] = raw
      else fail(ctx, `identity.modes.${key} 应为字符串`)
    }
  } else if (v['modes'] !== undefined) {
    fail(ctx, 'identity.modes 应为对象')
  }
  if (isPlainObject(v['intents'])) {
    for (const key of ['ask', 'ocr', 'translate', 'table', 'screen'] as const) {
      const raw = v['intents'][key]
      if (raw === undefined) continue
      if (typeof raw === 'string' && raw.length <= 20_000) out.intents[key] = raw
      else fail(ctx, `identity.intents.${key} 应为字符串`)
    }
  } else if (v['intents'] !== undefined) {
    fail(ctx, 'identity.intents 应为对象')
  }
  return out
}

function normalizeModels(v: unknown, fallback: GlobalConfig['models'], ctx: Ctx): GlobalConfig['models'] {
  if (!isPlainObject(v)) {
    fail(ctx, 'models 应为对象')
    return fallback
  }
  const providersRaw = v['providers']
  const providers: Record<string, ProviderConfig> = {}
  if (isPlainObject(providersRaw)) {
    const ids = new Set([...Object.keys(fallback.providers), ...Object.keys(providersRaw)])
    for (const id of ids) {
      if (!(id in providersRaw)) {
        if (fallback.providers[id]) providers[id] = clone(fallback.providers[id])
        continue
      }
      const p = normalizeProvider(id, providersRaw[id], fallback.providers[id], ctx)
      if (p) providers[id] = p
      else if (fallback.providers[id]) providers[id] = clone(fallback.providers[id])
    }
  } else {
    fail(ctx, 'models.providers 应为对象')
    for (const [id, p] of Object.entries(fallback.providers)) providers[id] = clone(p)
  }

  const rolesRaw = isPlainObject(v['roles']) ? v['roles'] : {}
  if (v['roles'] !== undefined && !isPlainObject(v['roles'])) fail(ctx, 'models.roles 应为对象')
  // roles 可以引用 Connection Catalog 里的 connection id（即使 config.json 里还没有它的模型资料）。
  const catalogIds = new Set((loadConnectionCatalog().entries ?? []).map((entry) => entry.id))
  const roles: GlobalConfig['models']['roles'] = {}
  for (const role of ROLE_KEYS) {
    const raw = rolesRaw[role]
    if (raw === undefined) {
      const fb = fallback.roles[role]
      if (fb !== undefined) roles[role] = fb
      continue
    }
    if (typeof raw !== 'string') {
      fail(ctx, `models.roles.${role} 应为字符串`)
      const fb = fallback.roles[role]
      if (fb !== undefined) roles[role] = fb
      continue
    }
    const ref = raw.trim()
    if (!ref) {
      roles[role] = ''
      continue
    }
    const slash = ref.indexOf('/')
    const providerId = slash >= 0 ? ref.slice(0, slash) : ref
    const modelId = slash >= 0 ? ref.slice(slash + 1) : ''
    let bad = false
    if (!MODEL_ROLES.has(role) && !SERVICE_ROLES.has(role)) bad = true
    if (!providers[providerId] && !catalogIds.has(providerId)) {
      fail(ctx, `models.roles.${role} 引用了不存在的供应商：${providerId}`)
      bad = true
    }
    if (MODEL_ROLES.has(role) && !modelId) {
      fail(ctx, `models.roles.${role} 应写成 provider/model`)
      bad = true
    }
    if (bad) {
      const fb = fallback.roles[role]
      if (fb !== undefined) roles[role] = fb
      continue
    }
    roles[role] = ref
  }
  return { providers, roles }
}

function normalizeConfig(raw: unknown, defaults: GlobalConfig, strict: boolean): GlobalConfig {
  const ctx: Ctx = { strict, errors: [] }
  const input = isPlainObject(raw) ? raw : {}
  const out: GlobalConfig = {
    version: 1,
    identity: normalizeIdentity(input['identity'], defaults.identity, ctx),
    models: normalizeModels(input['models'], defaults.models, ctx),
    tools: normalizeTools(input['tools'], defaults.tools, ctx),
    params: normalizeParams(input['params'], defaults.params, ctx),
    voiceRealtime: normalizeVoiceRealtime(input['voiceRealtime'], defaults.voiceRealtime, ctx)
  }
  if (strict && ctx.errors.length) {
    throw new Error(ctx.errors.slice(0, 5).join('；'))
  }
  return out
}

export type { GlobalConfig }
