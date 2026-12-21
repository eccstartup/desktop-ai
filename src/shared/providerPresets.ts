import {
  localizedText,
  paramsUsed,
  providers as ROUTERPLUS_PROVIDERS,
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
  protocol: 'messages' | 'systemone'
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
  for (const id of [
    ...provider.modelDiscovery.exampleModels,
    ...provider.endpoints.flatMap((endpoint) => endpoint.exampleModels)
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
    chatCapable: endpoints.some((endpoint) => endpoint.protocol === 'messages'),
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

/**
 * routerplus 目录之外的 OpenAI 兼容供应商，保留原预设；
 * 运行时仍会被适配成 routerplus 的内联供应商预设。
 */
const LEGACY_ONLY_PRESETS: ProviderPreset[] = [
  {
    id: 'siliconflow',
    name: 'SiliconFlow（硅基流动）',
    description: '国内模型的 OpenAI 兼容入口',
    source: 'legacy',
    baseUrl: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    thinkingStyle: 'none',
    models: [
      M('deepseek-ai/DeepSeek-V4-Flash', { vision: true, thinking: true }),
      M('deepseek-ai/DeepSeek-V4-Pro', { thinking: true }),
      M('Qwen/Qwen3.6-35B-A3B', { thinking: true }),
      M('Qwen/Qwen3.5-35B-A3B', { vision: true, thinking: true })
    ]
  },
  {
    id: 'groq',
    name: 'Groq',
    description: '低延迟推理服务',
    source: 'legacy',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    thinkingStyle: 'none',
    models: [
      M('llama-3.3-70b-versatile'),
      M('openai/gpt-oss-120b', { thinking: true }),
      M('openai/gpt-oss-20b', { thinking: true })
    ]
  },
  {
    id: 'together',
    name: 'Together AI',
    description: '开源模型托管',
    source: 'legacy',
    baseUrl: 'https://api.together.xyz/v1',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    thinkingStyle: 'none',
    models: [M('meta-llama/Llama-3.3-70B-Instruct-Turbo')]
  },
  {
    id: 'mistral',
    name: 'Mistral',
    description: 'Mistral Large / Medium / Codestral',
    source: 'legacy',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
    thinkingStyle: 'none',
    models: [
      M('mistral-large-latest', { contextWindow: 262_144, vision: true }),
      M('mistral-medium-latest'),
      M('codestral-latest')
    ]
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地）',
    description: '本机 LM Studio 服务，无需 API Key；模型请从 /models 获取',
    source: 'legacy',
    baseUrl: 'http://localhost:1234/v1',
    auth: 'none',
    thinkingStyle: 'none',
    models: []
  }
]

const catalogPresets = ROUTERPLUS_PROVIDERS.map(catalogPreset)

/** 内置供应商预设：routerplus catalog + 少量本地扩展。 */
export const PROVIDER_PRESETS: ProviderPreset[] = [...catalogPresets, ...LEGACY_ONLY_PRESETS]

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}
