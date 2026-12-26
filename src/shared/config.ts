import type { AnswerMode, ShotIntent } from './types'
import type { ToolRisk } from './agent'
import type { VoiceRealtimeConfig } from './realtime'

/**
 * 全局可替换配置（模型 / 身份 / 工具 / 运行参数）。
 *
 * 所有字段都有内置默认值，且默认值等于改造前写死在代码里的行为。
 * 用户不配置任何东西时，应用的表现与之前完全一致；想替换时再覆盖对应项即可。
 * 实际生效配置 = 默认值 + config.json 中的覆盖项。
 */

export const MODEL_ROLE_KEYS = [
  'chat',
  'agent',
  'plan',
  'summary',
  'review',
  'judge',
  'asr',
  'tts',
  'search',
  'fetch'
] as const

export type ModelRoleKey = (typeof MODEL_ROLE_KEYS)[number]
export type ModelRole = 'chat' | 'agent' | 'plan' | 'summary' | 'review' | 'judge'
export type ServiceRole = 'asr' | 'tts' | 'search' | 'fetch'

/** 模型能力；未写的字段走保守默认值 */
export interface ModelCapabilities {
  vision?: boolean
  tools?: boolean
  thinking?: boolean
}

/** 每百万 token 价格，单位美元。peak* 未填则高峰/非高峰同价 */
export interface ModelPricing {
  cacheHitPerMillion: number
  cacheMissPerMillion: number
  outputPerMillion: number
  peakCacheHitPerMillion?: number
  peakCacheMissPerMillion?: number
  peakOutputPerMillion?: number
}

export interface ModelProfile extends ModelCapabilities {
  id: string
  name?: string
  contextWindow?: number
  pricing?: ModelPricing
  /** 该模型使用的请求协议，覆盖供应商的 protocol；默认 chat */
  protocol?: ApiProtocol
  /** 关闭深度思考时的采样温度；默认 0.6 */
  temperature?: number
  /** 不发送 temperature（部分推理模型只接受默认值） */
  omitTemperature?: boolean
}

/**
 * 请求协议：
 * - chat：OpenAI 兼容 /chat/completions（默认）
 * - responses：OpenAI Responses API /responses（GPT-6、Codex 等模型使用）
 */
export type ApiProtocol = 'chat' | 'responses'

export interface ProviderPaths {
  chat?: string
  responses?: string
  asr?: string
  tts?: string
  search?: string
  fetch?: string
  judge?: string
  models?: string
}

/**
 * routerplus 标准连接配置（不在这里写 API Key）。
 *
 * 字段语义与 routerplus 的 ConnectionConfig 一致：
 * - provider：内置供应商 id，或内联的 Provider Preset
 * - endpoint：端点 id；省略时用预设的 default_endpoint
 * - params：url_params（例如 Cloudflare 的 account_id / gateway_id）
 * - extraHeaders：额外请求头，支持 {api_key} / {url_param}
 *
 * 密钥仍通过 apiKey / apiKeyRef 管理，真正调用模型时再组装成 routerplus
 * 的完整连接配置。
 */
export interface RouterPlusConnectionConfig {
  provider: string | Record<string, unknown>
  endpoint?: string
  params?: Record<string, string>
  extraHeaders?: Record<string, string>
}

export interface ProviderConfig {
  id: string
  name?: string
  /**
   * 旧版 OpenAI 兼容端点根地址；也继续用于 ASR / TTS / search / fetch 这类
   * 非 chat 服务。使用 routerplus 的 chat 连接时可以不填。
   */
  baseUrl?: string
  /**
   * 规范化后的 routerplus 连接。聊天 / Agent / 判断 / 模型列表都会走它；
   * 未填时会把下面的旧字段自动转换成 routerplus 的内联预设，保持旧配置兼容。
   */
  routerplus?: RouterPlusConnectionConfig
  /**
   * 密钥引用，不直接存 Key：
   * - main：沿用基础设置里的 DeepSeek API Key（默认）
   * - jev：沿用 Jev API Key
   * - provider:<id>：该供应商自己的加密 Key
   * - env:<NAME>：读取环境变量
   */
  apiKeyRef?: string
  /**
   * 直接写在该供应商配置里的 API Key（可选）。
   * 默认供应商使用 apiKeyRef 复用已有 Key，不需要重新填写；新增供应商可以在配置文件里直接填这里。
   */
  apiKey?: string
  /** 请求认证方式：bearer 默认；none 用于本地无需 Key 的服务 */
  auth?: 'bearer' | 'none'
  /** thinkingStyle=openai 时开启思考发送的 reasoning_effort，默认 medium */
  reasoningEffort?: string
  /** 附加请求头 */
  headers?: Record<string, string>
  /** 相对 baseUrl 的接口路径，默认 /chat/completions 等 */
  paths?: ProviderPaths
  /** 该供应商默认使用的请求协议；模型上可单独覆盖，默认 chat */
  protocol?: ApiProtocol
  /** 思考参数写法：deepseek thinking / openai reasoning_effort / none */
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
  /** 合并进聊天请求体的额外参数（会覆盖默认字段） */
  extraBody?: Record<string, unknown>
  models: ModelProfile[]
}

/**
 * 角色引用写法："provider/model"；服务类角色（asr/tts/search/fetch）写 provider。
 * 留空表示沿用上一级默认：agent→chat，plan/summary/review→agent。
 */
export interface ModelRolesConfig {
  chat?: string
  agent?: string
  plan?: string
  summary?: string
  review?: string
  judge?: string
  asr?: string
  tts?: string
  search?: string
  fetch?: string
}

export interface ModelsConfig {
  providers: Record<string, ProviderConfig>
  roles: ModelRolesConfig
}

export interface IdentityConfig {
  /** 助手名字，用于系统提示 */
  name: string
  /** 对用户的称呼 */
  userName: string
  /** 所在平台，用于 Agent 身份提示 */
  platform: string
  /** 追加到身份/基础提示后的额外指令 */
  extraInstructions: string
  /** 覆盖 Agent 身份提示；支持 {{name}} {{userName}} {{platform}}。留空用默认 */
  agentPrompt: string
  /** 覆盖普通问答的基础提示；支持 {{name}} {{userName}} {{platform}}。留空用默认 */
  basePrompt: string
  /** 按回答口径覆盖；留空用默认 */
  modes: Partial<Record<AnswerMode, string>>
  /** 覆盖识图提示；留空用默认 */
  visionPrompt: string
  /** 按截图意图覆盖；留空用默认 */
  intents: Partial<Record<ShotIntent, string>>
}

export interface ToolOverride {
  enabled?: boolean
  title?: string
  description?: string
  guidance?: string
  risk?: ToolRisk
  confirm?: 'never' | 'ask' | 'always'
  timeoutMs?: number
  maxOutputChars?: number
}

export interface CustomToolRun {
  /** 可执行文件或命令；不会经过 shell，除非 shell: true */
  command: string
  /** 参数模板，{{name}} 会替换成对应入参 */
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  shell?: boolean
}

export interface CustomToolConfig {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  risk: ToolRisk
  guidance?: string
  confirm?: 'never' | 'ask' | 'always'
  timeoutMs?: number
  maxOutputChars?: number
  run: CustomToolRun
}

export interface ToolsConfig {
  /** 禁用的工具名（内置 / MCP / 自定义均可） */
  disabled: string[]
  /** 覆盖已有工具的元数据；同名自定义工具可直接替换内置实现 */
  overrides: Record<string, ToolOverride>
  /** 用外部命令注册/替换工具 */
  custom: CustomToolConfig[]
}

/** 原来散落在代码里的可调参数 */
export interface RuntimeParams {
  chatTimeoutMs: number
  chatHistoryTurns: number
  chatHistoryChars: number
  agentHistoryTurns: number
  agentHistoryChars: number
  defaultToolTimeoutMs: number
  defaultToolMaxOutputChars: number
  confirmTimeoutMs: number
}

export interface GlobalConfig {
  version: number
  identity: IdentityConfig
  models: ModelsConfig
  tools: ToolsConfig
  params: RuntimeParams
  voiceRealtime: VoiceRealtimeConfig
}

export type DeepPartial<T> = T extends Array<infer U>
  ? Array<U>
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T

export interface ConfigSaveResult {
  ok: boolean
  config?: GlobalConfig
  error?: string
}

/** 模型选择下拉项的轻量视图 */
export interface ModelOption {
  provider: string
  providerName: string
  model: string
  label: string
  vision?: boolean
  tools?: boolean
  thinking?: boolean
  contextWindow?: number
}

/** 供应商密钥状态（只返回是否已设置，不返回 Key） */
export interface ProviderKeyStatus {
  provider: string
  apiKeyRef: string
  hasKey: boolean
  requiresKey: boolean
  managedBy: 'main' | 'jev' | 'provider' | 'env' | 'inline' | 'catalog' | 'none'
}

export interface ProbeModelsInput {
  providerId?: string
  baseUrl?: string
  apiKey?: string
  auth?: 'bearer' | 'none'
  /** 用 catalog 里的 routerplus 供应商临时探测，不必先写入配置。 */
  routerplus?: RouterPlusConnectionConfig
}

export interface ProbeModelsResult {
  ok: boolean
  models: string[]
  error?: string
}

/**
 * routerplus Connection Catalog 的状态。
 * 默认位置 `~/.config/routerplus/config.json`，可用 ROUTERPLUS_CONFIG_PATH 覆盖。
 * Catalog 是模型 API 基础配置（URL / Key）的唯一来源；知了自己的 config.json 只保存
 * 模型选择（roles）、模型能力 / 价格 / 思考参数等 App 侧配置。
 */
export interface ConnectionCatalogStatus {
  path: string
  exists: boolean
  active: boolean
  count: number
  error?: string
}

export interface ConfigInfo {
  path: string
  config: GlobalConfig
  options: ModelOption[]
  providerKeys: ProviderKeyStatus[]
  connectionCatalog: ConnectionCatalogStatus
}

/**
 * 主模型是否已经可用：对应供应商已配置 Key，或该供应商无需 Key。
 * 与快速设置页使用同一口径，供聊天页判断首次设置入口是否还需要出现。
 */
export function isChatModelReady(info: ConfigInfo | undefined, hasMainKey = false): boolean {
  const provider = info?.config.models.roles.chat?.split('/')[0] || 'deepseek'
  const status = info?.providerKeys.find((item) => item.provider === provider)
  return status ? !status.requiresKey || status.hasKey : provider === 'deepseek' && hasMainKey
}
