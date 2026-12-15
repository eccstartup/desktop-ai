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

export interface ProviderPreset {
  id: string
  name: string
  description: string
  baseUrl: string
  keyUrl?: string
  auth?: 'bearer' | 'none'
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
  reasoningEffort?: string
  extraBody?: Record<string, unknown>
  models: ProviderPresetModel[]
}

const M = (
  id: string,
  opts: Omit<ProviderPresetModel, 'id'> = {}
): ProviderPresetModel => ({ id, name: id, tools: true, vision: false, thinking: false, ...opts })

/** 内置供应商预设。模型清单可按供应商文档修改，也可在向导里通过 /models 接口实时获取。 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek 官方 OpenAI 兼容接口',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    thinkingStyle: 'deepseek',
    models: [
      M('deepseek-flash', { name: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, vision: true, thinking: true }),
      M('deepseek-v4-pro', { name: 'DeepSeek V4 Pro', contextWindow: 1_000_000, thinking: true })
    ]
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT-5 系列等',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    thinkingStyle: 'openai',
    reasoningEffort: 'medium',
    models: [
      M('gpt-5.2', { vision: true, thinking: true, omitTemperature: true }),
      M('gpt-5.1', { vision: true, thinking: true, omitTemperature: true }),
      M('gpt-5', { vision: true, thinking: true, omitTemperature: true }),
      M('gpt-5-mini', { vision: true, thinking: true, omitTemperature: true }),
      M('gpt-5-nano', { vision: true, thinking: true, omitTemperature: true }),
      M('gpt-4.1', { vision: true }),
      M('gpt-4.1-mini', { vision: true })
    ]
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    description: '通过 Claude 官方 OpenAI SDK 兼容层',
    baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    thinkingStyle: 'none',
    models: [
      M('claude-opus-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('claude-sonnet-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('claude-haiku-5-5', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('claude-fable-5-2', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true })
    ]
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    description: 'Gemini API 的 OpenAI 兼容入口',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    thinkingStyle: 'none',
    models: [
      M('gemini-4-argon', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('gemini-2.5-pro', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('gemini-2.5-flash', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true })
    ]
  },
  {
    id: 'kimi',
    name: 'Kimi（Moonshot）',
    description: 'Kimi K3 / K3.1 Pro / K2.7 Code',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.kimi.com/',
    thinkingStyle: 'openai',
    reasoningEffort: 'high',
    models: [
      M('kimi-k3.1-pro', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('kimi-k3.1-pro-highspeed', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('kimi-k3', { contextWindow: 1_000_000, vision: true, thinking: true, omitTemperature: true }),
      M('kimi-k2.7-code', { thinking: true, omitTemperature: true }),
      M('kimi-k2.7-code-highspeed', { thinking: true, omitTemperature: true })
    ]
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    description: 'GLM-5 系列（思考由模型自动开启）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    thinkingStyle: 'none',
    models: [
      M('glm-5.4', { thinking: true }),
      M('glm-5.3', { thinking: true }),
      M('glm-5.2', { thinking: true }),
      M('glm-5.3-flash', { vision: true, thinking: true })
    ]
  },
  {
    id: 'qwen',
    name: '通义千问（阿里云百炼）',
    description: 'DashScope OpenAI 兼容入口',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/',
    thinkingStyle: 'none',
    models: [
      M('qwen4-max', { thinking: true }),
      M('qwen4-35b-a3b', { thinking: true }),
      M('qwen3.8-max', { thinking: true }),
      M('qwen3.8-flash', { thinking: true })
    ]
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: '一个 Key 访问多家模型',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    thinkingStyle: 'none',
    models: [
      M('openai/gpt-5.2', { vision: true, thinking: true }),
      M('anthropic/claude-opus-5-5', { vision: true, thinking: true }),
      M('google/gemini-4-argon', { vision: true, thinking: true }),
      M('deepseek/deepseek-v4-pro', { thinking: true })
    ]
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow（硅基流动）',
    description: '国内模型的 OpenAI 兼容入口',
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
    baseUrl: 'https://api.together.xyz/v1',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    thinkingStyle: 'none',
    models: [M('meta-llama/Llama-3.3-70B-Instruct-Turbo')]
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    description: 'Grok 4.7 / 4.6 / 4.1 Fast',
    baseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai/',
    thinkingStyle: 'none',
    models: [
      M('grok-4.7', { contextWindow: 500_000, vision: true, thinking: true }),
      M('grok-4.6', { contextWindow: 500_000, vision: true, thinking: true }),
      M('grok-4.1-fast', { contextWindow: 2_000_000, vision: true })
    ]
  },
  {
    id: 'mistral',
    name: 'Mistral',
    description: 'Mistral Large / Medium / Codestral',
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
    id: 'ollama',
    name: 'Ollama（本地）',
    description: '本机 Ollama，无需 API Key；模型请从 /models 获取',
    baseUrl: 'http://localhost:11434/v1',
    auth: 'none',
    thinkingStyle: 'none',
    models: []
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地）',
    description: '本机 LM Studio 服务，无需 API Key；模型请从 /models 获取',
    baseUrl: 'http://localhost:1234/v1',
    auth: 'none',
    thinkingStyle: 'none',
    models: []
  }
]

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}
