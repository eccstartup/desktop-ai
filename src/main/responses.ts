import type { ModelPricing } from '../shared/config'
import type { ContentPart } from './prompts'
import { ApiError, computeUsage } from './modelSupport'
import type { Usage } from '../shared/types'

/**
 * OpenAI Responses API 传输层。
 *
 * 有些模型（例如 GitHub Copilot 的 GPT-6 / Codex 系列）只允许走 /responses，
 * 不兼容 /chat/completions。这里把知了内部的 Chat Completions 风格消息转换成
 * Responses 的 input，再把 Responses 的 SSE 事件还原成同一套文本 / 工具调用。
 */

export type ResponsesContentPart = ContentPart

export interface ResponsesMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ResponsesContentPart[]
  name?: string
  tool_calls?: Array<{
    id: string
    type?: string
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

export interface ResponsesToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ResponsesToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ResponsesOptions {
  apiKey: string
  baseUrl: string
  model: string
  messages: ResponsesMessage[]
  signal: AbortSignal
  path?: string
  headers?: Record<string, string>
  pricing?: ModelPricing
  thinking?: boolean
  thinkingStyle?: 'deepseek' | 'openai' | 'none'
  reasoningEffort?: string
  temperature?: number
  omitTemperature?: boolean
  extraBody?: Record<string, unknown>
  tools?: ResponsesToolDefinition[]
  onDelta?: (text: string) => void
  onReasoning?: (text: string) => void
  fetchImpl?: typeof fetch
}

export interface ResponsesResult {
  text: string
  toolCalls: ResponsesToolCall[]
  usage?: Usage
}

function toInputContent(content: string | ResponsesContentPart[]): unknown {
  if (typeof content === 'string') return content
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'input_text', text: part.text }
      : { type: 'input_image', image_url: part.image_url.url }
  )
}

function textOf(content: string | ResponsesContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .filter((part): part is Extract<ResponsesContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

/** Chat Completions 风格消息 → Responses API 的 input 数组 */
export function toResponsesInput(messages: ResponsesMessage[]): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = []
  for (const message of messages) {
    if (message.role === 'tool') {
      const output =
        typeof message.content === 'string'
          ? message.content
          : message.content.map((part) =>
              part.type === 'text'
                ? { type: 'input_text', text: part.text }
                : { type: 'input_image', image_url: part.image_url.url }
            )
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id ?? '',
        output
      })
      continue
    }
    const role = message.role === 'assistant' ? 'assistant' : message.role
    const content = role === 'user' ? toInputContent(message.content) : textOf(message.content)
    if (content || role !== 'assistant') input.push({ role, content })
    for (const call of message.tool_calls ?? []) {
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments
      })
    }
  }
  return input
}

function buildBody(
  opts: ResponsesOptions,
  stream: boolean,
  includeTools: boolean
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: opts.model,
    input: toResponsesInput(opts.messages),
    stream
  }
  const thinkingStyle = opts.thinkingStyle ?? 'deepseek'
  const thinking = opts.thinking === true && thinkingStyle !== 'none'
  if (thinking) {
    body['reasoning'] = { effort: opts.reasoningEffort || 'medium' }
  } else if (!opts.omitTemperature) {
    body['temperature'] = opts.temperature ?? 0.6
  }
  if (includeTools && opts.tools?.length) {
    body['tools'] = opts.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }))
    body['tool_choice'] = 'auto'
  }
  if (opts.extraBody) Object.assign(body, opts.extraBody)
  return body
}

function responseUrl(opts: ResponsesOptions): string {
  return `${opts.baseUrl.replace(/\/+$/, '')}${opts.path ?? '/responses'}`
}

function requestHeaders(opts: ResponsesOptions): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(opts.headers ?? { Authorization: `Bearer ${opts.apiKey}` })
  }
}

function errorDetailFromJson(value: unknown): { message: string; code?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const obj = value as Record<string, unknown>
  const nested = obj['error']
  const error = nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : obj
  const message =
    typeof error['message'] === 'string'
      ? error['message']
      : typeof obj['message'] === 'string'
        ? (obj['message'] as string)
        : ''
  const code = typeof error['code'] === 'string' ? error['code'] : undefined
  if (!message && !code) return undefined
  return { message, code }
}

async function readHttpError(res: Response): Promise<{ detail: string; code?: string }> {
  let detail = ''
  let code: string | undefined
  try {
    const text = await res.text()
    try {
      const parsed = errorDetailFromJson(JSON.parse(text))
      if (parsed) {
        detail = parsed.message || parsed.code || ''
        code = parsed.code
      } else {
        detail = text.slice(0, 400)
      }
    } catch {
      detail = text.slice(0, 400)
    }
  } catch {
    /* ignore */
  }
  return { detail: detail || res.statusText, code }
}

function rawUsage(input: unknown): Record<string, number> | undefined {
  if (!input || typeof input !== 'object') return undefined
  const usage = input as Record<string, unknown>
  const inputTokens = Number(usage['input_tokens'] ?? usage['prompt_tokens'] ?? 0) || 0
  const outputTokens = Number(usage['output_tokens'] ?? usage['completion_tokens'] ?? 0) || 0
  if (!inputTokens && !outputTokens) return undefined
  const details =
    usage['input_tokens_details'] && typeof usage['input_tokens_details'] === 'object'
      ? (usage['input_tokens_details'] as Record<string, unknown>)
      : undefined
  const cached =
    Number(details?.['cached_tokens'] ?? usage['prompt_cache_hit_tokens'] ?? 0) || 0
  return {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    prompt_cache_hit_tokens: cached,
    prompt_cache_miss_tokens: Math.max(0, inputTokens - cached)
  }
}

function textFromOutput(output: unknown): string {
  if (!Array.isArray(output)) return ''
  let text = ''
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record['type'] === 'message' && Array.isArray(record['content'])) {
      for (const part of record['content']) {
        if (!part || typeof part !== 'object') continue
        const p = part as Record<string, unknown>
        if (p['type'] === 'output_text' && typeof p['text'] === 'string') text += p['text']
      }
    }
  }
  return text
}

function toolCallsFromOutput(output: unknown): ResponsesToolCall[] {
  if (!Array.isArray(output)) return []
  const calls: ResponsesToolCall[] = []
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record['type'] !== 'function_call') continue
    const name = typeof record['name'] === 'string' ? record['name'] : ''
    if (!name) continue
    let args: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(String(record['arguments'] ?? '{}')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>
      }
    } catch {
      args = { __raw: String(record['arguments'] ?? '') }
    }
    calls.push({
      id:
        (typeof record['call_id'] === 'string' && record['call_id']) ||
        (typeof record['id'] === 'string' && record['id']) ||
        `call_${calls.length}_${Date.now()}`,
      name,
      args
    })
  }
  return calls
}

interface ToolAccumulator {
  order: number
  id: string
  name: string
  args: string
}

function finalToolCalls(calls: Map<string, ToolAccumulator>): ResponsesToolCall[] {
  return [...calls.values()]
    .sort((a, b) => a.order - b.order)
    .filter((call) => call.name)
    .map((call, index) => {
      let args: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(call.args || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>
        }
      } catch {
        args = { __raw: call.args }
      }
      return { id: call.id || `call_${index}_${Date.now()}`, name: call.name, args }
  })
}

async function postResponses(
  opts: ResponsesOptions,
  body: Record<string, unknown>
): Promise<Response> {
  const doFetch = opts.fetchImpl ?? fetch
  const send = (payload: Record<string, unknown>) =>
    doFetch(responseUrl(opts), {
      method: 'POST',
      headers: requestHeaders(opts),
      body: JSON.stringify(payload),
      signal: opts.signal
    })
  let res = await send(body)
  if (res.ok) return res
  let error = await readHttpError(res)
  // 推理模型（例如 GPT-6.3 Astra）不接受 temperature / top_p：去掉采样参数后重试一次
  if (
    res.status === 400 &&
    ('temperature' in body || 'top_p' in body) &&
    /temperature|top[_ -]?p|sampling/i.test(`${error.detail} ${error.code ?? ''}`)
  ) {
    const retry = { ...body }
    delete retry['temperature']
    delete retry['top_p']
    res = await send(retry)
    if (res.ok) return res
    error = await readHttpError(res)
  }
  throw new ApiError(res.status, error.detail || error.code || res.statusText)
}

export async function streamResponses(opts: ResponsesOptions): Promise<ResponsesResult> {
  const res = await postResponses(opts, buildBody(opts, true, true))
  if (!res.body) throw new ApiError(500, '没有收到数据流')

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let text = ''
  let failure = ''
  let failureStatus = 500
  let usage: Usage | undefined
  let finalText = ''
  let completedToolCalls: ResponsesToolCall[] | undefined
  const calls = new Map<string, ToolAccumulator>()
  const aliases = new Map<string, string>()
  let callSeq = 0

  const keyFor = (obj: Record<string, unknown>, itemId?: unknown, outputIndex?: unknown): string => {
    if (typeof itemId === 'string' && itemId) return itemId
    if (typeof outputIndex === 'number' || typeof outputIndex === 'string') {
      const alias = `idx:${outputIndex}`
      return aliases.get(alias) ?? alias
    }
    const item = obj['item']
    if (item && typeof item === 'object') {
      const id = (item as Record<string, unknown>)['id']
      if (typeof id === 'string' && id) return id
    }
    return `seq:${callSeq++}`
  }

  const ensureCall = (key: string): ToolAccumulator => {
    let call = calls.get(key)
    if (!call) {
      call = { order: calls.size, id: '', name: '', args: '' }
      calls.set(key, call)
    }
    return call
  }

  const handleData = (json: Record<string, unknown>, eventName: string): void => {
    const type = typeof json['type'] === 'string' ? (json['type'] as string) : eventName
    if (type === 'response.output_text.delta') {
      const delta = typeof json['delta'] === 'string' ? (json['delta'] as string) : ''
      if (delta) {
        text += delta
        opts.onDelta?.(delta)
      }
      return
    }
    if (type === 'response.refusal.delta') {
      const delta = typeof json['delta'] === 'string' ? (json['delta'] as string) : ''
      if (delta) {
        text += delta
        opts.onDelta?.(delta)
      }
      return
    }
    if (type === 'response.reasoning_text.delta' || type === 'response.reasoning_summary_text.delta') {
      const delta = typeof json['delta'] === 'string' ? (json['delta'] as string) : ''
      if (delta) opts.onReasoning?.(delta)
      return
    }
    if (type === 'response.output_item.added') {
      const item = json['item']
      if (item && typeof item === 'object' && (item as Record<string, unknown>)['type'] === 'function_call') {
        const rec = item as Record<string, unknown>
        const itemId = typeof rec['id'] === 'string' ? rec['id'] : ''
        const key = itemId || `seq:${callSeq++}`
        const call = ensureCall(key)
        call.id = typeof rec['call_id'] === 'string' ? rec['call_id'] : ''
        call.name = typeof rec['name'] === 'string' ? rec['name'] : ''
        call.args = typeof rec['arguments'] === 'string' ? rec['arguments'] : ''
        if (json['output_index'] !== undefined) aliases.set(`idx:${json['output_index']}`, key)
      }
      return
    }
    if (type === 'response.function_call_arguments.delta') {
      const key = keyFor(json, json['item_id'], json['output_index'])
      const call = ensureCall(key)
      if (typeof json['delta'] === 'string') call.args += json['delta']
      return
    }
    if (type === 'response.function_call_arguments.done') {
      const key = keyFor(json, json['item_id'], json['output_index'])
      const call = ensureCall(key)
      if (typeof json['arguments'] === 'string') call.args = json['arguments']
      return
    }
    if (type === 'response.output_item.done') {
      const item = json['item']
      if (item && typeof item === 'object' && (item as Record<string, unknown>)['type'] === 'function_call') {
        const rec = item as Record<string, unknown>
        const key = keyFor(json, rec['id'], json['output_index'])
        const call = ensureCall(key)
        call.id = typeof rec['call_id'] === 'string' ? rec['call_id'] : call.id
        call.name = typeof rec['name'] === 'string' ? rec['name'] : call.name
        call.args = typeof rec['arguments'] === 'string' ? rec['arguments'] : call.args
      }
      return
    }
    if (type === 'response.completed' || type === 'response.done') {
      const response = json['response']
      if (response && typeof response === 'object') {
        const rec = response as Record<string, unknown>
        const raw = rawUsage(rec['usage'])
        if (raw) usage = computeUsage(raw, opts.pricing) ?? usage
        const output = rec['output']
        finalText = textFromOutput(output)
        const callsFromFinal = toolCallsFromOutput(output)
        if (callsFromFinal.length) completedToolCalls = callsFromFinal
      }
      const raw = rawUsage(json['usage'])
      if (raw) usage = computeUsage(raw, opts.pricing) ?? usage
      return
    }
    if (type === 'response.failed') {
      const response = json['response']
      const rec = response && typeof response === 'object' ? (response as Record<string, unknown>) : undefined
      const parsed = errorDetailFromJson(rec?.['error'] ?? rec)
      failure = parsed?.message || parsed?.code || 'Responses 请求失败'
      return
    }
    if (type === 'error' || type === 'response.error') {
      const parsed = errorDetailFromJson(json)
      failure = parsed?.message || parsed?.code || 'Responses 请求失败'
      const code = parsed?.code
      if (code && /unsupported|invalid/i.test(code)) failureStatus = 400
    }
  }

  const handleBlock = (block: string): void => {
    let eventName = ''
    const dataLines: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
    }
    if (!dataLines.length) return
    const data = dataLines.join('\n').trim()
    if (!data || data === '[DONE]') return
    let json: unknown
    try {
      json = JSON.parse(data)
    } catch {
      return
    }
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      handleData(json as Record<string, unknown>, eventName)
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx = buffer.indexOf('\n\n')
    while (idx >= 0) {
      handleBlock(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 2)
      idx = buffer.indexOf('\n\n')
    }
  }
  if (buffer.trim()) handleBlock(buffer)

  if (failure) throw new ApiError(failureStatus, failure)
  return {
    text: finalText || text,
    toolCalls: completedToolCalls ?? finalToolCalls(calls),
    usage
  }
}

export async function completeResponses(
  opts: Omit<ResponsesOptions, 'onDelta' | 'onReasoning' | 'tools'>
): Promise<{ text: string; usage?: Usage }> {
  const res = await postResponses(opts, buildBody(opts, false, false))
  let json: Record<string, unknown>
  try {
    json = (await res.json()) as Record<string, unknown>
  } catch {
    throw new ApiError(500, '模型返回的内容不是 JSON')
  }
  let text = typeof json['output_text'] === 'string' ? (json['output_text'] as string) : ''
  if (!text) text = textFromOutput(json['output'])
  const raw = rawUsage(json['usage'])
  return { text, usage: raw ? computeUsage(raw, opts.pricing) : undefined }
}

export function shouldUseResponses(errorDetail: string): boolean {
  const text = (errorDetail || '').toLowerCase()
  return (
    text.includes('not accessible via the /chat/completions endpoint') ||
    text.includes('unsupported_api_for_model') ||
    /requires? (the )?responses (api|endpoint)/.test(text) ||
    /not supported (in|on|by) (the )?chat.?completions/.test(text)
  )
}
