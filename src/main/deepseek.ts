import type { ChatMessage } from './prompts'
import type { Usage } from '../shared/types'
import type { ModelPricing } from '../shared/config'
import { ApiError, computeUsage } from './model-utils'
import { shouldUseResponses, streamResponses } from './responses'

export { ApiError, computeUsage, isPeak, prices } from './model-utils'

export interface StreamOpts {
  apiKey: string
  baseUrl: string
  model: string
  messages: ChatMessage[]
  signal: AbortSignal
  onDelta: (text: string) => void
  onReasoning?: (text: string) => void
  thinking?: boolean
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
  headers?: Record<string, string>
  pricing?: ModelPricing
  chatPath?: string
  extraBody?: Record<string, unknown>
  temperature?: number
  omitTemperature?: boolean
  reasoningEffort?: string
  protocol?: 'chat' | 'responses'
  responsesPath?: string
  /** 测试/自定义 endpoint 用 */
  fetchImpl?: typeof fetch
}

export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.status) {
      case 401:
        return 'API Key 无效或已过期，去「设置」里换一个'
      case 402:
        return '账户余额不足，请到服务商控制台充值'
      case 403:
        return '这个 Key 没有权限访问该模型'
      case 429:
        return '请求太频繁了，等一秒再问'
      case 400:
        return `请求有问题：${err.message}`
      case 503:
        return '服务商正忙，稍后再试'
      default:
        return `出错了（${err.status}）：${err.message}`
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/abort/i.test(msg)) return '已停止'
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(msg)) {
    return '连不上模型服务，检查一下网络和模型配置'
  }
  return msg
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
    thinkingStyle: opts.thinkingStyle,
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
    return streamChatViaResponses(opts, opts.chatPath ?? opts.responsesPath ?? '/responses')
  }
  const url = `${opts.baseUrl.replace(/\/+$/, '')}${opts.chatPath ?? '/chat/completions'}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers ?? { Authorization: `Bearer ${opts.apiKey}` })
  }
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
    stream_options: { include_usage: true }
  }
  const thinkingStyle = opts.thinkingStyle ?? 'deepseek'
  const temperature = opts.temperature ?? 0.6
  if (thinkingStyle === 'deepseek') {
    body['thinking'] = { type: opts.thinking ? 'enabled' : 'disabled' }
  } else if (thinkingStyle === 'openai' && opts.thinking) {
    body['reasoning_effort'] = opts.reasoningEffort || 'medium'
  }
  if (opts.thinking) {
    delete body['temperature']
  } else if (opts.omitTemperature) {
    delete body['temperature']
  } else {
    body['temperature'] = temperature
  }
  if (opts.extraBody) Object.assign(body, opts.extraBody)

  const doFetch = opts.fetchImpl ?? fetch
  const res = await doFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: opts.signal
  })

  if (!res.ok) {
    let detail = ''
    let code = ''
    try {
      const text = await res.text()
      try {
        const json = JSON.parse(text) as { error?: { message?: string; code?: string }; message?: string }
        detail = json.error?.message ?? json.message ?? text.slice(0, 300)
        code = json.error?.code ?? ''
      } catch {
        detail = text.slice(0, 300)
      }
    } catch {
      /* ignore */
    }
    if (shouldUseResponses(`${detail} ${code}`)) {
      return streamChatViaResponses(opts, opts.responsesPath ?? '/responses')
    }
    throw new ApiError(res.status, detail || code || res.statusText)
  }
  if (!res.body) throw new ApiError(500, '没有收到数据流')

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let full = ''
  let usage: Usage | undefined

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let idx = buffer.indexOf('\n\n')
    while (idx >= 0) {
      const chunk = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      for (const rawLine of chunk.split('\n')) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        let json: any
        try {
          json = JSON.parse(data)
        } catch {
          continue
        }
        if (json.usage) usage = computeUsage(json.usage, opts.pricing) ?? usage
        const delta = json.choices?.[0]?.delta
        if (!delta) continue
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          opts.onReasoning?.(delta.reasoning_content)
        }
        if (typeof delta.content === 'string' && delta.content) {
          full += delta.content
          opts.onDelta(delta.content)
        }
      }
      idx = buffer.indexOf('\n\n')
    }
  }

  return { text: full, usage }
}
