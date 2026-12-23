import type {
  ApiProtocol,
  GlobalConfig,
  ModelOption,
  ModelProfile,
  ModelPricing,
  ModelRole,
  ProviderConfig,
  ProviderKeyStatus,
  ServiceRole
} from '../../shared/config'
import type { Connection } from 'routerplus'
import { getApiKey, getJevKey, getSettings } from '../store'
import { DEFAULT_PRICING, ZERO_PRICING, defaultModelConfig } from './defaults'
import { getConfig, getProviderKey } from './index'
import { resolveRouterPlusConnection, type LegacyModelKind } from './routerplus'

export interface ResolvedModel {
  role: ModelRole
  providerId: string
  provider: ProviderConfig
  modelId: string
  profile: ModelProfile
  baseUrl: string
  apiKey: string
  headers: Record<string, string>
  chatPath: string
  protocol: ApiProtocol
  /** 供应商的 Responses API 路径，默认 /responses */
  responsesPath: string
  /** 统一后的 routerplus 连接；聊天 / Agent / 判断都从这里取协议与端点。 */
  connection: Connection
  pricing: ModelPricing
  thinkingStyle: 'deepseek' | 'openai' | 'none' | 'auto'
  extraBody?: Record<string, unknown>
  requiresApiKey: boolean
  omitTemperature: boolean
  reasoningEffort: string
  capabilities: { vision: boolean; tools: boolean; thinking: boolean }
  temperature: number
  /** 判断模型的请求协议：typesafe = System One；chat = 按 routerplus 解析出的聊天协议调用 */
  judgeProtocol: 'typesafe' | 'chat'
}

export interface ResolvedService {
  role: ServiceRole
  providerId: string
  provider: ProviderConfig
  baseUrl: string
  apiKey: string
  headers: Record<string, string>
  path: string
  requiresApiKey: boolean
}

const SERVICE_DEFAULT_PATHS: Record<ServiceRole, string> = {
  asr: '/v1/tools/asr',
  tts: '/v1/tools/tts',
  search: '/v1/tools/search',
  fetch: '/v1/tools/fetch'
}

function defaultKeyRef(providerId: string): string {
  if (providerId === 'deepseek') return 'main'
  if (providerId === 'typesafe') return 'jev'
  return `provider:${providerId}`
}

/** 解析供应商当前的 API Key（inline / apiKeyRef / 环境变量）。 */
export function providerApiKey(provider: ProviderConfig): string {
  return resolveApiKey(provider)
}

function resolveApiKey(provider: ProviderConfig): string {
  if (provider.apiKey && provider.apiKey.trim()) return provider.apiKey.trim()
  const ref = provider.apiKeyRef || defaultKeyRef(provider.id)
  if (ref === 'catalog') return ''
  if (ref === 'main') return getApiKey()
  if (ref === 'jev') return getJevKey()
  if (ref.startsWith('provider:')) return getProviderKey(ref.slice('provider:'.length))
  if (ref.startsWith('env:')) return process.env[ref.slice('env:'.length)] ?? ''
  return ''
}

function buildHeaders(provider: ProviderConfig, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { ...(provider.headers ?? {}) }
  const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')
  if (provider.auth !== 'none' && apiKey.trim() && !hasAuth) headers['Authorization'] = `Bearer ${apiKey}`
  return headers
}

export interface ProviderConnection {
  baseUrl: string
  apiKey: string
  headers: Record<string, string>
  requiresApiKey: boolean
}

export function resolveProviderConnection(provider: ProviderConfig): ProviderConnection {
  if (!provider.baseUrl) {
    throw new Error(`供应商「${provider.name ?? provider.id}」没有 baseUrl，不能用于语音 / 联网等服务角色`)
  }
  const apiKey = resolveApiKey(provider)
  return {
    baseUrl: provider.baseUrl.replace(/\/+$/, ''),
    apiKey,
    headers: buildHeaders(provider, apiKey),
    requiresApiKey: provider.auth !== 'none'
  }
}

function parseRef(ref: string): { provider: string; model: string } {
  const slash = ref.indexOf('/')
  if (slash < 0) return { provider: ref, model: '' }
  return { provider: ref.slice(0, slash), model: ref.slice(slash + 1) }
}

function roleRef(config: GlobalConfig, role: ModelRole): string {
  const roles = config.models.roles
  const defaults = defaultModelConfig(getSettings()).roles as Record<string, string | undefined>
  const fallback = (key: string): string => {
    const own = (roles as Record<string, string | undefined>)[key]
    if (own && own.trim()) return own
    const def = defaults[key]
    if (def) return def
    return ''
  }
  switch (role) {
    case 'chat':
      return fallback('chat')
    case 'agent':
      return fallback('agent') || fallback('chat')
    case 'plan':
    case 'summary':
    case 'review':
      return fallback(role) || fallback('agent') || fallback('chat')
    case 'judge':
      return fallback('judge')
  }
}

function syntheticProfile(id: string): ModelProfile {
  // 没在模型清单里声明的模型按「多数支持工具 / 视觉 / 思考的模型」处理；
  // 能力不对时可在 config.json 的 models 里显式声明。
  return { id, name: id, tools: true, vision: true, thinking: true }
}

function providerFor(config: GlobalConfig, providerId: string): ProviderConfig {
  const provider = config.models.providers[providerId]
  if (!provider) throw new Error(`模型配置里找不到供应商「${providerId}」`)
  return provider
}

/**
 * 按角色取生效模型。角色找不到时会沿用上一级（plan/summary/review → agent → chat），
 * 配置不完整时抛错，由调用方转成用户可读的提示。
 */
export function resolveModelRole(role: ModelRole, modelOverride?: string): ResolvedModel {
  const config = getConfig()
  let ref = roleRef(config, role)
  const override = (modelOverride ?? '').trim()
  if (override) {
    if (override.includes('/')) {
      ref = override
    } else {
      // 只给了模型名时沿用当前角色所在供应商
      const provider = ref.includes('/') ? ref.slice(0, ref.indexOf('/')) : 'deepseek'
      ref = `${provider}/${override}`
    }
  }
  if (!ref) throw new Error(`没有为模型角色「${role}」配置模型`)
  const { provider: providerId, model: modelId } = parseRef(ref)
  if (!providerId || !modelId) throw new Error(`模型角色「${role}」应写成 provider/model，当前是「${ref}」`)
  const provider = providerFor(config, providerId)
  const profile = provider.models.find((m) => m.id === modelId) ?? syntheticProfile(modelId)
  const protocol: ApiProtocol = profile.protocol ?? provider.protocol ?? 'chat'
  const apiKey = resolveApiKey(provider)
  const legacyKind: LegacyModelKind =
    role === 'judge' && (provider.id === 'typesafe' || provider.paths?.judge) ? 'systemone' : 'chat'
  const resolvedConnection = resolveRouterPlusConnection(provider, apiKey, modelId, {
    role,
    legacyKind
  })
  const connection = resolvedConnection.connection
  const judgeProtocol: ResolvedModel['judgeProtocol'] =
    connection.apiStyle === 'systemone' ? 'typesafe' : 'chat'
  return {
    role,
    providerId,
    provider,
    modelId,
    profile,
    baseUrl: connection.baseUrl,
    apiKey: resolvedConnection.requiresApiKey ? apiKey.trim() : '',
    headers: connection.headers,
    chatPath: connection.messagesPath,
    protocol,
    responsesPath: provider.paths?.responses || '/responses',
    connection,
    pricing: profile.pricing ?? (providerId === 'deepseek' ? DEFAULT_PRICING : ZERO_PRICING),
    // routerplus 自己根据端点/auth 推导协议；旧的 thinkingStyle 只用于兼容
    // OpenAI 兼容连接（deepseek thinking / reasoning_effort 这两种手工写法）。
    thinkingStyle: provider.routerplus ? 'auto' : provider.thinkingStyle ?? 'none',
    extraBody: provider.extraBody,
    requiresApiKey: resolvedConnection.requiresApiKey,
    omitTemperature: profile.omitTemperature === true,
    reasoningEffort: provider.reasoningEffort || 'medium',
    judgeProtocol,
    capabilities: {
      vision: profile.vision === true,
      tools: profile.tools !== false,
      thinking: profile.thinking === true
    },
    temperature: profile.temperature ?? 0.6
  }
}

export function resolveServiceRole(role: ServiceRole): ResolvedService {
  const config = getConfig()
  const roles = config.models.roles
  const refRaw = roles[role]
  const ref = refRaw && refRaw.trim() ? refRaw : 'deepseek'
  const { provider: providerId } = parseRef(ref)
  const provider = providerFor(config, providerId)
  const connection = resolveProviderConnection(provider)
  return {
    role,
    providerId,
    provider,
    baseUrl: connection.baseUrl,
    apiKey: connection.apiKey,
    headers: connection.headers,
    path: provider.paths?.[role] || SERVICE_DEFAULT_PATHS[role],
    requiresApiKey: connection.requiresApiKey
  }
}

export function modelOptions(config: GlobalConfig = getConfig()): ModelOption[] {
  const out: ModelOption[] = []
  for (const [providerId, provider] of Object.entries(config.models.providers)) {
    if (!provider.models.length) {
      out.push({
        provider: providerId,
        providerName: provider.name ?? providerId,
        model: '',
        label: `${provider.name ?? providerId}（未声明模型）`
      })
      continue
    }
    for (const m of provider.models) {
      out.push({
        provider: providerId,
        providerName: provider.name ?? providerId,
        model: m.id,
        label: `${provider.name ?? providerId} · ${m.name ?? m.id}`,
        vision: m.vision,
        tools: m.tools,
        thinking: m.thinking,
        contextWindow: m.contextWindow
      })
    }
  }
  return out
}

export function providerKeyStatuses(config: GlobalConfig = getConfig()): ProviderKeyStatus[] {
  return Object.values(config.models.providers).map((provider) => {
    const ref = provider.apiKeyRef || defaultKeyRef(provider.id)
    const inline = Boolean(provider.apiKey && provider.apiKey.trim())
    const requiresKey = provider.routerplus ? true : provider.auth !== 'none'
    const managedBy: ProviderKeyStatus['managedBy'] =
      !requiresKey
        ? 'none'
        : ref === 'catalog'
          ? 'catalog'
          : inline
            ? 'inline'
            : ref === 'main'
              ? 'main'
              : ref === 'jev'
                ? 'jev'
                : ref.startsWith('provider:')
                  ? 'provider'
                  : ref.startsWith('env:')
                    ? 'env'
                    : 'none'
    return {
      provider: provider.id,
      apiKeyRef: ref,
      hasKey: requiresKey ? resolveApiKey(provider).trim().length > 0 : false,
      requiresKey,
      managedBy
    }
  })
}
