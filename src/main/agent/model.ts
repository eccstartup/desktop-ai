import type { Connection } from 'routerplus'
import type { Usage } from '../../shared/types'
import type { ModelPricing } from '../../shared/config'
import type { ContentPart } from '../prompts'
import { resolveRouterPlusConnection } from '../config/routerplus'
import {
  streamRouterPlusModel,
  type RequestThinkingStyle,
  type SourceMessage
} from '../routerplusClient'

export interface ModelToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ModelToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type ModelRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ModelMessage {
  role: ModelRole
  content: string | ContentPart[]
  name?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  tool_call_id?: string
}

export interface ModelOptions {
  apiKey: string
  baseUrl: string
  model: string
  messages: ModelMessage[]
  tools?: ModelToolDefinition[]
  signal: AbortSignal
  onDelta?: (text: string) => void
  thinking?: boolean
  /** 思考参数写法；auto 由 routerplus 按供应商协议自动处理 */
  thinkingStyle?: RequestThinkingStyle
  /** 调用方解析后的请求头（含 Authorization） */
  headers?: Record<string, string>
  /** 模型定价，用来计算本次花费 */
  pricing?: ModelPricing
  /** 相对 baseUrl 的接口路径，默认 /chat/completions */
  chatPath?: string
  extraBody?: Record<string, unknown>
  temperature?: number
  omitTemperature?: boolean
  reasoningEffort?: string
  /** 服务端不支持原生 tools 时允许回退文本协议；默认允许 */
  allowNativeFallback?: boolean
  /** 统一解析后的 routerplus 连接；不传时用 apiKey/baseUrl 临时组装 */
  connection?: Connection
  /** 测试/自定义 endpoint 用 */
  fetchImpl?: typeof fetch
}

export interface ModelResult {
  text: string
  toolCalls: ModelToolCall[]
  usage?: Usage
  /** 本地/服务端不支持原生 tools 时回退文本协议 */
  nativeFallback?: boolean
}

function fallbackConnection(opts: ModelOptions): Connection {
  return resolveRouterPlusConnection(
    {
      id: 'model',
      baseUrl: opts.baseUrl,
      auth: opts.apiKey.trim() ? 'bearer' : 'none',
      headers: opts.headers,
      paths: { chat: opts.chatPath || '/chat/completions' },
      models: []
    },
    opts.apiKey,
    opts.model
  ).connection
}

export async function streamModel(opts: ModelOptions): Promise<ModelResult> {
  const connection = opts.connection ?? fallbackConnection(opts)
  const result = await streamRouterPlusModel({
    connection,
    model: opts.model,
    messages: opts.messages as SourceMessage[],
    tools: opts.tools,
    signal: opts.signal,
    onDelta: opts.onDelta,
    pricing: opts.pricing,
    thinking: opts.thinking === true,
    thinkingStyle: opts.thinkingStyle,
    reasoningEffort: opts.reasoningEffort,
    temperature: opts.temperature,
    omitTemperature: opts.omitTemperature,
    extraBody: opts.extraBody,
    allowNativeFallback: opts.allowNativeFallback,
    fetchImpl: opts.fetchImpl
  })
  return {
    text: result.text,
    toolCalls: result.toolCalls,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.nativeFallback ? { nativeFallback: true } : {})
  }
}
