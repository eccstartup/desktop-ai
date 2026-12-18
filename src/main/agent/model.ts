import type { Usage } from '../../shared/types'
import type { ModelPricing } from '../../shared/config'
import type { ContentPart } from '../prompts'
import { computeUsage, ApiError } from '../deepseek'
import { shouldUseResponses, streamResponses } from '../responses'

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
  /** 思考参数写法，默认 deepseek */
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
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

interface StreamOut {
  text: string
  toolCalls: ModelToolCall[]
  usage?: Usage
  status: number
  ok: boolean
  errorDetail: string
}

function toApiMessage(m: ModelMessage): Record<string, unknown> {
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.tool_call_id ?? '', content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }
  }
  if (m.role === 'assistant' && m.tool_calls?.length) {
    return { role: 'assistant', content: typeof m.content === 'string' && m.content ? m.content : null, tool_calls: m.tool_calls }
  }
  return { role: m.role, content: m.content }
}

async function consumeStream(
  res: Response,
  onDelta: ((t: string) => void) | undefined,
  pricing: ModelPricing | undefined,
  onReasoning?: (t: string) => void
): Promise<StreamOut> {
  if (!res.ok) {
    let detail = ''
    let code = ''
    try {
      const raw = await res.text()
      try {
        const json = JSON.parse(raw) as { error?: { message?: string; code?: string } }
        detail = json.error?.message ?? raw.slice(0, 400)
        code = json.error?.code ?? ''
      } catch {
        detail = raw.slice(0, 400)
      }
    } catch {
      /* ignore */
    }
    return {
      text: '',
      toolCalls: [],
      status: res.status,
      ok: false,
      errorDetail: detail || code || res.statusText
    }
  }
  if (!res.body) {
    return { text: '', toolCalls: [], status: 500, ok: false, errorDetail: '没有收到数据流' }
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let text = ''
  let usage: Usage | undefined
  const calls = new Map<number, { id: string; name: string; args: string }>()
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
        let json: Record<string, unknown>
        try {
          json = JSON.parse(data) as Record<string, unknown>
        } catch {
          continue
        }
        if (json['usage']) usage = computeUsage(json['usage'] as Record<string, number>, pricing) ?? usage
        const choices = json['choices'] as Array<Record<string, unknown>> | undefined
        const delta = choices?.[0]?.['delta'] as Record<string, unknown> | undefined
        if (!delta) continue
        if (typeof delta['reasoning_content'] === 'string') {
          // 思考内容不进入正文，但可以透传给调用方
          if (delta['reasoning_content']) onReasoning?.(delta['reasoning_content'])
        }
        if (typeof delta['content'] === 'string' && delta['content']) {
          text += delta['content']
          onDelta?.(delta['content'])
        }
        const tc = delta['tool_calls'] as Array<Record<string, unknown>> | undefined
        if (Array.isArray(tc)) {
          for (const part of tc) {
            const index = Number(part['index'] ?? 0)
            const cur = calls.get(index) ?? { id: '', name: '', args: '' }
            if (typeof part['id'] === 'string' && part['id']) cur.id = part['id']
            const fn = part['function'] as Record<string, unknown> | undefined
            if (fn) {
              if (typeof fn['name'] === 'string') cur.name += fn['name']
              if (typeof fn['arguments'] === 'string') cur.args += fn['arguments']
            }
            calls.set(index, cur)
          }
        }
      }
      idx = buffer.indexOf('\n\n')
    }
  }
  const toolCalls: ModelToolCall[] = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, c]) => c.name)
    .map(([i, c]) => {
      let args: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(c.args || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>
      } catch {
        args = { __raw: c.args }
      }
      return { id: c.id || `call_${i}_${Date.now()}`, name: c.name, args }
    })
  return { text, toolCalls, usage, status: 200, ok: true, errorDetail: '' }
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
      thinkingStyle: opts.thinkingStyle,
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

function applyThinking(
  body: Record<string, unknown>,
  enabled: boolean,
  style: 'deepseek' | 'openai' | 'none',
  temperature: number,
  omitTemperature: boolean,
  reasoningEffort: string
): void {
  delete body['thinking']
  delete body['reasoning_effort']
  if (enabled) delete body['temperature']
  else if (omitTemperature) delete body['temperature']
  else body['temperature'] = temperature
  if (style === 'deepseek') {
    body['thinking'] = { type: enabled ? 'enabled' : 'disabled' }
  } else if (style === 'openai' && enabled) {
    body['reasoning_effort'] = reasoningEffort
  }
}

export async function streamModel(opts: ModelOptions): Promise<ModelResult> {
  if (opts.protocol === 'responses') {
    return streamModelViaResponses(opts, opts.chatPath ?? opts.responsesPath ?? '/responses')
  }
  const url = `${opts.baseUrl.replace(/\/+$/, '')}${opts.chatPath ?? '/chat/completions'}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers ?? { Authorization: `Bearer ${opts.apiKey}` })
  }
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages.map(toApiMessage),
    stream: true,
    stream_options: { include_usage: true }
  }
  const thinkingStyle = opts.thinkingStyle ?? 'deepseek'
  const temperature = opts.temperature ?? 0.6
  const omitTemperature = opts.omitTemperature === true
  const reasoningEffort = opts.reasoningEffort || 'medium'
  applyThinking(body, opts.thinking === true, thinkingStyle, temperature, omitTemperature, reasoningEffort)
  if (opts.extraBody) Object.assign(body, opts.extraBody)
  const tools = opts.tools?.length
    ? opts.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema }
      }))
    : undefined
  if (tools) {
    body['tools'] = tools
    body['tool_choice'] = 'auto'
  }
  const doFetch = opts.fetchImpl ?? fetch
  let res = await doFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: opts.signal
  })
  let out = await consumeStream(res, opts.onDelta, opts.pricing)
  if (!out.ok && out.status === 400 && shouldUseResponses(out.errorDetail)) {
    return streamModelViaResponses(opts, opts.responsesPath ?? '/responses')
  }
  // 原生 tools / thinking 不被该模型或端点支持时，退回 actions JSON 文本协议（thinking 关闭）
  if (!out.ok && out.status === 400 && opts.allowNativeFallback !== false && (tools || opts.thinking)) {
    const hadTools = Boolean(tools)
    delete body['tools']
    delete body['tool_choice']
    if (opts.thinking) applyThinking(body, false, thinkingStyle, temperature, omitTemperature, reasoningEffort)
    if (opts.extraBody) Object.assign(body, opts.extraBody)
    res = await doFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: opts.signal
    })
    out = await consumeStream(res, opts.onDelta, opts.pricing)
    if (out.ok) {
      return {
        text: out.text,
        toolCalls: out.toolCalls,
        usage: out.usage,
        nativeFallback: hadTools
      }
    }
  }
  if (!out.ok) throw new ApiError(out.status, out.errorDetail || '请求失败')
  return { text: out.text, toolCalls: out.toolCalls, usage: out.usage }
}
