import {
  parseProviderConfig,
  resolveConnection,
  type Connection,
  type Provider,
  type ProviderEndpoint,
  type LocalizedText
} from 'routerplus'
import type { ProviderConfig } from '../../shared/config'

/** 缺失 Key 时用于解析 URL / 端点信息，真正请求前一定会被拦截。 */
const MISSING_KEY = 'zhiliao-routerplus-missing-key'
/** 本地无需认证的服务仍要给 routerplus 一个非空 Key，最终请求会移除这个占位头。 */
const LOCAL_KEY = 'zhiliao-local'

const NO_AUTH_HEADER = 'x-zhiliao-local-auth'

function loc(text: string): LocalizedText {
  return { zh: text, 'zh-Hant': text, en: text, ja: text }
}

function hasHeader(headers: Record<string, string> | undefined, name: string): boolean {
  const lower = name.toLowerCase()
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === lower)
}

export type LegacyModelKind = 'chat' | 'systemone'

function legacyEndpoint(provider: ProviderConfig, kind: LegacyModelKind): ProviderEndpoint {
  const baseUrl = provider.baseUrl?.replace(/\/+$/, '')
  if (!baseUrl) {
    throw new Error(
      `供应商「${provider.name ?? provider.id}」既没有 routerplus 连接，也没有可用的 baseUrl`
    )
  }
  const messagesPath =
    kind === 'systemone'
      ? provider.paths?.judge || '/v1/systemone'
      : provider.paths?.chat || '/chat/completions'
  return {
    id: kind === 'systemone' ? 'systemone' : 'chat',
    label: loc(kind === 'systemone' ? 'System One' : 'Chat'),
    description: null,
    family: 'chat',
    transport: 'http',
    baseUrl,
    path: messagesPath,
    messagesPath,
    region: null,
    billing: null,
    protocol: kind === 'systemone' ? 'systemone' : 'messages',
    apiStyle: null,
    auth: null,
    exampleModels: [],
    headers: {},
    systemoneWire: 'standard',
    sourceUrl: null,
    verifiedAt: null
  }
}

/**
 * 把旧版的 baseUrl / auth / paths 字段适配成 routerplus 的内联供应商预设。
 * 这样旧 config.json 不用迁移，模型调用也会统一走 routerplus。
 */
export function legacyProvider(provider: ProviderConfig, kind: LegacyModelKind): Provider {
  const baseUrl = provider.baseUrl?.replace(/\/+$/, '') ?? ''
  const endpoint = legacyEndpoint(provider, kind)
  const authNone = provider.auth === 'none'
  const preserveAuthorization = hasHeader(provider.headers, 'authorization')
  const usePlaceholderAuth = authNone || preserveAuthorization
  const discoveryEnabled = kind !== 'systemone' && baseUrl.length > 0
  return {
    id: provider.id,
    displayName: loc(provider.name ?? provider.id),
    description: null,
    homepage: null,
    docsUrl: null,
    apiKeyUrl: null,
    compatibility: 'untested',
    compatibilityNotes: null,
    category: 'first_party',
    urlParams: [],
    endpoints: [endpoint],
    defaultEndpoint: endpoint.id,
    auth: {
      type: kind === 'systemone' ? 'api_key' : 'openai_chat_completions_api_key',
      headerName:
        kind === 'systemone' ? 'Authorization' : usePlaceholderAuth ? NO_AUTH_HEADER : 'Authorization',
      headerFormat: kind === 'systemone' || !usePlaceholderAuth ? 'bearer' : 'raw'
    },
    requiredHeaders: {},
    forwardHeaders: [],
    modelDiscovery: {
      enabled: discoveryEnabled,
      path: provider.paths?.models || '/models',
      url: null,
      cacheTtlHours: 24,
      exampleModels: [],
      envelope: 'openai'
    },
    balanceDiscovery: null,
    exposeReasoning: false,
    defaultReasoningEffort: null,
    injectMissingThinkingPlaceholder: false,
    serverTools: []
  }
}

function inlineProvider(value: Record<string, unknown>): Provider {
  return parseProviderConfig(value)
}

function stripAuth(connection: Connection): Connection {
  const authName = connection.provider.auth.headerName.toLowerCase()
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(connection.headers)) {
    if (key.toLowerCase() !== authName) headers[key] = value
  }
  return { ...connection, apiKey: '', headers }
}

export interface ResolvedRouterPlusConnection {
  connection: Connection
  requiresApiKey: boolean
  missingApiKey: boolean
}

/**
 * 解析某个供应商 + 模型的 routerplus 连接。
 *
 * 优先使用 `provider.routerplus`（catalog id / 内联预设 + endpoint + params）；
 * 没有时把旧字段转换为内联预设。API Key 从这里传入，避免配置层依赖密钥存储。
 */
export function resolveRouterPlusConnection(
  provider: ProviderConfig,
  apiKey: string,
  modelId: string,
  options: { role?: string; legacyKind?: LegacyModelKind } = {}
): ResolvedRouterPlusConnection {
  const configured = provider.routerplus
  const authNone = provider.auth === 'none'
  const preserveAuthorization =
    !configured && !authNone && hasHeader(provider.headers, 'authorization')
  const useLocalAuth = authNone || preserveAuthorization
  const key = apiKey.trim()
  const missingApiKey = !authNone && !key
  const effectiveKey = useLocalAuth ? LOCAL_KEY : key || MISSING_KEY

  let routeProvider: string | Provider
  let endpoint: string | undefined
  let params: Record<string, string> | undefined
  let extraHeaders: Record<string, string> = { ...(provider.headers ?? {}) }

  if (configured) {
    routeProvider =
      typeof configured.provider === 'string'
        ? configured.provider
        : inlineProvider(configured.provider)
    endpoint = configured.endpoint
    params = configured.params
    extraHeaders = { ...extraHeaders, ...(configured.extraHeaders ?? {}) }
  } else {
    const kind: LegacyModelKind =
      options.legacyKind ?? (options.role === 'judge' && (provider.id === 'typesafe' || provider.paths?.judge) ? 'systemone' : 'chat')
    const preset = legacyProvider(provider, kind)
    routeProvider = preset
    endpoint = preset.defaultEndpoint ?? preset.endpoints[0]?.id
  }

  const connection = resolveConnection({
    provider: routeProvider,
    apiKey: effectiveKey,
    ...(endpoint ? { endpoint } : {}),
    model: modelId,
    ...(params ? { params } : {}),
    ...(Object.keys(extraHeaders).length ? { extraHeaders } : {})
  })

  const requiresApiKey = !authNone
  // 无 Key、本地免认证或旧配置自带 Authorization 时，把占位认证头移除；
  // 真正请求前调用方会再检查 missingApiKey。
  const safeConnection = missingApiKey || useLocalAuth ? stripAuth(connection) : connection
  return { connection: safeConnection, requiresApiKey, missingApiKey }
}

/** 供类型检查引用，避免 adapter 的使用者直接依赖 vendor 路径。 */
export type { Connection, Provider }
