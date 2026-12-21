import type { Connection } from 'routerplus'
import type { ChatMessage } from './prompts'
import type { Usage } from '../shared/types'
import type { ModelPricing } from '../shared/config'
import { resolveRouterPlusConnection } from './config/routerplus'
import { ApiError } from './modelSupport'
import { shouldUseResponses, streamResponses } from './responses'
import {
  streamRouterPlusModel,
  type RequestThinkingStyle,
  type SourceMessage
} from './routerplusClient'

export { ApiError, computeUsage, friendlyError, isPeak, prices } from './modelSupport'

export interface StreamOpts {
  apiKey: string
  baseUrl: string
  model: string
  messages: ChatMessage[]
  signal: AbortSignal
  onDelta: (text: string) => void
  onReasoning?: (text: string) => void
  thinking?: boolean
  thinkingStyle?: RequestThinkingStyle
  headers?: Record<string, string>
  pricing?: ModelPricing
  chatPath?: string
  protocol?: 'chat' | 'responses'
  responsesPath?: string
  extraBody?: Record<string, unknown>
  temperature?: number
  omitTemperature?: boolean
  reasoningEffort?: string
  connection?: Connection
  fetchImpl?: typeof fetch
}

function streamChatViaResponses(opts: StreamOpts, path: string): Promise<{ text: string; usage?: Usage }> {
  return streamResponses({
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl,
    model: opts.model,
    messages: opts.messages,
    signal: opts.signal,
    path,
    headers: opts.headers,
    pricing: opts.pricing,
    thinking: opts.thinking,
    thinkingStyle: opts.thinkingStyle === 'auto' ? 'openai' : opts.thinkingStyle,
    reasoningEffort: opts.reasoningEffort,
    temperature: opts.temperature,
    omitTemperature: opts.omitTemperature,
    extraBody: opts.extraBody,
    onDelta: opts.onDelta,
    onReasoning: opts.onReasoning,
    fetchImpl: opts.fetchImpl
  }).then((result) => ({ text: result.text, usage: result.usage }))
}


export async function streamChat(
  opts: StreamOpts
): Promise<{ text: string; usage?: Usage }> {
  if (opts.protocol === 'responses') {
    return streamChatViaResponses(opts, opts.responsesPath ?? '/responses')
  }
  const connection =
    opts.connection ??
    resolveRouterPlusConnection(
      {
        id: 'chat',
        baseUrl: opts.baseUrl,
        auth: opts.apiKey.trim() ? 'bearer' : 'none',
        headers: opts.headers,
        paths: { chat: opts.chatPath || '/chat/completions' },
        models: []
      },
      opts.apiKey,
      opts.model
    ).connection
  try {
    const result = await streamRouterPlusModel({
      connection,
      model: opts.model,
      messages: opts.messages as SourceMessage[],
      signal: opts.signal,
      onDelta: opts.onDelta,
      onReasoning: opts.onReasoning,
      pricing: opts.pricing,
      thinking: opts.thinking === true,
      thinkingStyle: opts.thinkingStyle ?? 'deepseek',
      reasoningEffort: opts.reasoningEffort,
      temperature: opts.temperature,
      omitTemperature: opts.omitTemperature,
      extraBody: opts.extraBody,
      allowNativeFallback: false,
      fetchImpl: opts.fetchImpl
    })
    return { text: result.text, ...(result.usage ? { usage: result.usage } : {}) }
  } catch (err) {
    if (err instanceof ApiError && shouldUseResponses(err.message)) {
      return streamChatViaResponses(opts, opts.responsesPath ?? '/responses')
    }
    throw err
  }
}
