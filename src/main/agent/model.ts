import type { Connection } from 'routerplus'
import type { Usage } from '../../shared/types'
import type { ModelPricing } from '../../shared/config'
import type { ContentPart } from '../prompts'
import { resolveRouterPlusConnection } from '../config/routerplus'
import { ApiError } from '../modelSupport'
import { shouldUseResponses, streamResponses } from '../responses'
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
  /** 请求协议；默认 chat，responses 用于只支持 Responses API 的模型 */
  protocol?: 'chat' | 'responses'
  /** 供应商的 Responses API 路径，默认 /responses */
  responsesPath?: string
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

async function streamModelViaResponses(opts: ModelOptions, path: string): Promise<ModelResult> {
  const request = (useTools: boolean, useThinking: boolean) =>
    streamResponses({
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl,
      model: opts.model,
      messages: opts.messages,
      tools: useTools ? opts.tools : undefined,
      signal: opts.signal,
      path,
      headers: opts.headers,
      pricing: opts.pricing,
      thinking: useThinking,
      thinkingStyle: opts.thinkingStyle === 'auto' ? 'openai' : opts.thinkingStyle,
      reasoningEffort: opts.reasoningEffort,
      temperature: opts.temperature,
      omitTemperature: opts.omitTemperature,
      extraBody: opts.extraBody,
      onDelta: opts.onDelta,
      fetchImpl: opts.fetchImpl
    })
  try {
    const result = await request(Boolean(opts.tools?.length), opts.thinking === true)
    return { text: result.text, toolCalls: result.toolCalls, usage: result.usage }
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 400 &&
      opts.allowNativeFallback !== false &&
      (opts.tools?.length || opts.thinking) &&
      !shouldUseResponses(err.message)
    ) {
      const hadTools = Boolean(opts.tools?.length)
      const retry = await request(false, false)
      return {
        text: retry.text,
        toolCalls: retry.toolCalls,
        usage: retry.usage,
        nativeFallback: hadTools
      }
    }
    throw err
  }
}


export async function streamModel(opts: ModelOptions): Promise<ModelResult> {
  if (opts.protocol === 'responses') {
    return streamModelViaResponses(opts, opts.responsesPath ?? '/responses')
  }
  const connection = opts.connection ?? fallbackConnection(opts)
  try {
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
  } catch (err) {
    // 有些模型只开放 /responses（例如 GitHub Copilot 本地代理的 GPT-6 / Codex）；
    // routerplus 按配置端点发起请求失败时，识别错误并改用 Responses API 重试。
    if (err instanceof ApiError && shouldUseResponses(err.message)) {
      return streamModelViaResponses(opts, opts.responsesPath ?? '/responses')
    }
    throw err
  }
}
