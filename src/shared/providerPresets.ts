import {
  localizedText,
  paramsUsed,
  providers as ROUTERPLUS_PROVIDERS,
  type EndpointFamily,
  type EndpointProtocol,
  type EndpointTransport,
  type Provider as RouterPlusProvider
} from 'routerplus'
import type { ModelPricing } from './config'

export interface ProviderPresetModel {
  id: string
  name?: string
  contextWindow?: number
  vision?: boolean
  tools?: boolean
  thinking?: boolean
  omitTemperature?: boolean
  pricing?: ModelPricing
}

export interface ProviderPresetEndpoint {
  id: string
  label: string
  description?: string
  baseUrl: string
  messagesPath: string
  protocol: EndpointProtocol
  family: EndpointFamily
  transport: EndpointTransport
  exampleModels: string[]
  /** 所选端点实际引用到的 url_params id，配置页面只渲染这些。 */
  params: string[]
}

export interface ProviderPresetUrlParam {
  id: string
  label: string
  placeholder?: string
  pattern: string
}

export interface RouterPlusPresetMeta {
  provider: string
  defaultEndpoint?: string
  endpoints: ProviderPresetEndpoint[]
  urlParams: ProviderPresetUrlParam[]
  discovery: boolean
  chatCapable: boolean
  requiresOAuth: boolean
}

export interface ProviderPreset {
  id: string
  name: string
  description: string
  source: 'routerplus' | 'legacy'
  baseUrl?: string
  keyUrl?: string
  auth?: 'bearer' | 'none'
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
  reasoningEffort?: string
  extraBody?: Record<string, unknown>
  models: ProviderPresetModel[]
  /** routerplus catalog 入口信息；legacy 预设没有。 */
  routerplus?: RouterPlusPresetMeta
}

const M = (
  id: string,
  opts: Omit<ProviderPresetModel, 'id'> = {}
): ProviderPresetModel => ({ id, name: id, tools: true, vision: false, thinking: false, ...opts })

/**
 * 旧版预设里已经整理好的模型能力信息。routerplus catalog 只给示例模型名，
 * 不带 vision / thinking 等能力位，所以同源供应商继续沿用这份清单。
 */
const MODEL_LISTS: Record<string, ProviderPresetModel[]> = {
  deepseek: [
    M('deepseek-flash', { name: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, vision: true, thinking: true }),
    M('deepseek-v4-pro', { name: 'DeepSeek V4 Pro', contextWindow: 1_000_000, thinking: true })
  ],
  openai: [
    M('gpt-5.2', { vision: true, thinking: true, omitTemperature: true }),
    M('gpt-5.1', { vision: true, thinking: true, omitTemperature: true }),
    M('gpt-5', { vision: true, thinking: true, omitTemperature: true }),
    M('gpt-5-mini', { vision: true, thinking: true, omitTemperature: true }),
    M('gpt-5-nano', { vision: true, thinking: true, omitTemperature: true }),
    M('gpt-4.1', { vision: true }),
    M('gpt-4.1-mini', { vision: true })
  ],
  anthropic: [
    M('claude-opus-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('claude-sonnet-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('claude-haiku-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('claude-fable-5-2', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true })
  ],
  gemini: [
    M('gemini-4-argon', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('gemini-2.5-pro', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('gemini-2.5-flash', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true })
  ],
  kimi: [
    M('kimi-k3.1-pro', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('kimi-k3.1-pro-highspeed', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('kimi-k3', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
    M('kimi-k2.7-code', { thinking: true, omitTemperature: true }),
    M('kimi-k2.7-code-highspeed', { thinking: true, omitTemperature: true })
  ],
  qwen: [
    M('qwen4-max', { thinking: true }),
    M('qwen4-35b-a3b', { thinking: true }),
    M('qwen3.8-max', { thinking: true }),
    M('qwen3.8-flash', { thinking: true })
  ],
  zhipu: [
    M('glm-5.4', { thinking: true }),
    M('glm-5.3', { thinking: true }),
    M('glm-5.2', { thinking: true }),
    M('glm-5.3-flash', { vision: true, thinking: true })
  ],
  openrouter: [
    M('openai/gpt-5.2', { vision: true, thinking: true }),
    M('anthropic/claude-opus-5-5', { vision: true, thinking: true }),
    M('google/gemini-4-argon', { vision: true, thinking: true }),
    M('deepseek/deepseek-v4-pro', { thinking: true })
  ],
  xai: [
    M('grok-4.7', { contextWindow: 500_000, vision: true, thinking: true }),
    M('grok-4.6', { contextWindow: 500_000, vision: true, thinking: true }),
    M('grok-4.1-fast', { contextWindow: 2_000_000, vision: true })
  ]
}

const CATALOG_MODEL_SOURCE: Record<string, string> = {
  deepseek: 'deepseek',
  openai: 'openai',
  anthropic: 'anthropic',
  google_ai_studio: 'gemini',
  moonshot: 'kimi',
  alibaba: 'qwen',
  zhipu: 'zhipu',
  openrouter: 'openrouter',
  xai: 'xai'
}

/** 旧预设里对个别供应商设置的默认推理强度，迁移到 catalog 后继续保留。 */
const CATALOG_REASONING_EFFORT: Record<string, string> = {
  openai: 'medium',
  moonshot: 'high'
}

function catalogExampleModels(provider: RouterPlusProvider): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  // 「添加模型 / 供应商」只用来配对话模型：目录现在带 realtime / tts / embeddings 等
  // 多 family 端点，别把非 chat 的 example_models 混进聊天模型下拉框。
  const chatEndpoints = provider.endpoints.filter((endpoint) => endpoint.family === 'chat')
  for (const id of [
    ...provider.modelDiscovery.exampleModels,
    ...chatEndpoints.flatMap((endpoint) => endpoint.exampleModels)
  ]) {
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function metaFor(provider: RouterPlusProvider): RouterPlusPresetMeta {
  const endpoints: ProviderPresetEndpoint[] = provider.endpoints.map((endpoint) => ({
    id: endpoint.id,
    label: localizedText(endpoint.label, 'zh') || endpoint.id,
    ...(endpoint.description ? { description: localizedText(endpoint.description, 'zh') } : {}),
    baseUrl: endpoint.baseUrl,
    messagesPath: endpoint.messagesPath,
    protocol: endpoint.protocol,
    family: endpoint.family,
    transport: endpoint.transport,
    exampleModels: [...endpoint.exampleModels],
    params: paramsUsed(provider, endpoint)
  }))
  const defaultEndpoint = provider.defaultEndpoint ?? endpoints[0]?.id
  const defaultEntry = endpoints.find((endpoint) => endpoint.id === defaultEndpoint) ?? endpoints[0]
  const requiresOAuth = provider.auth.type === 'chatgpt_oauth' || provider.auth.type === 'kiro_oauth'
  return {
    provider: provider.id,
    ...(defaultEntry ? { defaultEndpoint: defaultEntry.id } : {}),
    endpoints,
    urlParams: provider.urlParams.map((param) => ({
      id: param.id,
      label: localizedText(param.label, 'zh') || param.id,
      ...(param.placeholder ? { placeholder: localizedText(param.placeholder, 'zh') } : {}),
      pattern: param.pattern
    })),
    discovery: provider.modelDiscovery.enabled && !requiresOAuth,
    chatCapable: endpoints.some((endpoint) => endpoint.family === 'chat'),
    requiresOAuth
  }
}

function catalogPreset(provider: RouterPlusProvider): ProviderPreset {
  const meta = metaFor(provider)
  const sourceId = CATALOG_MODEL_SOURCE[provider.id]
  const models = sourceId ? MODEL_LISTS[sourceId] : catalogExampleModels(provider).map((id) => M(id))
  const defaultEntry = meta.endpoints.find((endpoint) => endpoint.id === meta.defaultEndpoint) ?? meta.endpoints[0]
  return {
    id: provider.id,
    name: localizedText(provider.displayName, 'zh') || provider.id,
    description:
      (provider.description ? localizedText(provider.description, 'zh') : '') ||
      'routerplus 内置供应商',
    source: 'routerplus',
    ...(defaultEntry ? { baseUrl: defaultEntry.baseUrl } : {}),
    ...(provider.apiKeyUrl ? { keyUrl: provider.apiKeyUrl } : {}),
    ...(CATALOG_REASONING_EFFORT[provider.id]
      ? { reasoningEffort: CATALOG_REASONING_EFFORT[provider.id] }
      : {}),
    models,
    routerplus: meta
  }
}

// 原来在知了里手写的 legacy 预设（SiliconFlow / Groq / Together / Mistral / LM Studio）
// 已全部进入 routerplus 目录，统一从目录生成。

const catalogPresets = ROUTERPLUS_PROVIDERS.map(catalogPreset)

/** 内置供应商预设：routerplus catalog + 少量本地扩展。 */
export const PROVIDER_PRESETS: ProviderPreset[] = [...catalogPresets]

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}
