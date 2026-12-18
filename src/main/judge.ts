import { getSettings } from './store'
import { resolveModelRole, type ResolvedModel } from './config/models'
import { completeResponses, shouldUseResponses } from './responses'

/**
 * 判断模型：对界面状态做高频小判断。
 *   - 这一步做完了吗（noul）
 *   - 界面现在是什么状态（choice：加载中 / 待输入 / 完成 / 出错）
 *   - 目标达成了吗（noul）
 *
 * 支持两种协议：
 *   - TypeSafe Jev（System One，/v1/systemone）：只下判断、不生成正文；
 *   - 任意 OpenAI 兼容 Chat 模型（DeepSeek / OpenAI / Claude / Gemini / 自定义）：
 *     通过提示词要求只返回判断 JSON，再解析成同一套 answers 结构。
 */

export interface JevAnswer {
  type: string
  choice?: string
  probabilities?: Record<string, number>
  noul?: number
  score?: number
  confidence?: number
  box?: { top: number; bottom: number; left: number; right: number }
}

export interface JevResult {
  ok: boolean
  answers?: Record<string, JevAnswer>
  error?: string
  tokens?: number
}

function toProbability(value: unknown): number | undefined {
  if (typeof value === 'boolean') return value ? 1 : 0
  const num = typeof value === 'string' ? Number(value) : value
  if (typeof num !== 'number' || !Number.isFinite(num)) return undefined
  return Math.max(0, Math.min(1, num))
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const candidates = [cleaned]
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return null
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object') {
        const text = (part as Record<string, unknown>)['text']
        return typeof text === 'string' ? text : ''
      }
      return ''
    })
    .join('')
}

function normalizeChatAnswers(
  parsed: Record<string, unknown>,
  questions: Record<string, unknown>
): Record<string, JevAnswer> | null {
  const nested = parsed['answers']
  const source =
    nested && typeof nested === 'object' && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : parsed
  const out: Record<string, JevAnswer> = {}
  for (const [key, question] of Object.entries(questions)) {
    const q = question && typeof question === 'object' ? (question as Record<string, unknown>) : {}
    const raw = source[key]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const a = raw as Record<string, unknown>
    const type =
      typeof a['type'] === 'string'
        ? a['type']
        : typeof q['type'] === 'string'
          ? q['type']
          : ''
    const answer: JevAnswer = { type }
    const noul = toProbability(a['noul'])
    if (noul !== undefined) answer.noul = noul
    const score = toProbability(a['score'])
    if (score !== undefined) answer.score = score
    const confidence = toProbability(a['confidence'])
    if (confidence !== undefined) answer.confidence = confidence
    const probabilities = a['probabilities']
    if (probabilities && typeof probabilities === 'object' && !Array.isArray(probabilities)) {
      const probs: Record<string, number> = {}
      for (const [k, v] of Object.entries(probabilities as Record<string, unknown>)) {
        const p = toProbability(v)
        if (p !== undefined) probs[k] = p
      }
      if (Object.keys(probs).length) answer.probabilities = probs
    }
    if (typeof a['choice'] === 'string') {
      const criteria = q['criteria']
      const allowed =
        criteria && typeof criteria === 'object' && !Array.isArray(criteria)
          ? Object.keys(criteria as Record<string, unknown>)
          : []
      if (!allowed.length) {
        answer.choice = a['choice']
      } else {
        const lower = a['choice'].toLowerCase()
        const matched = allowed.find((x) => x.toLowerCase() === lower)
        if (matched) answer.choice = matched
      }
    }
    out[key] = answer
  }
  return Object.keys(out).length ? out : null
}

function buildChatJudgePrompt(
  state: string,
  questions: Record<string, unknown>
): { system: string; user: string } {
  const specs = Object.entries(questions).map(([id, q]) => ({ id, ...(q as Record<string, unknown>) }))
  const system = [
    '你是一个只做判断的模型，不生成正文，只返回 JSON。',
    '根据用户给出的「判断输入」（界面状态、动作记录等）回答每个问题。',
    '输出必须是一个合法 JSON 对象，格式：{"answers":{"<问题id>":{"type":"noul","noul":0.0}}}。',
    'noul 表示概率 0~1；choice 返回 criteria 里的一个 key 并带 confidence 0~1；score 返回 0~1。',
    '不要输出 Markdown 代码块或额外解释；每个问题 id 都要回答。'
  ].join('\n')
  const user = [
    '判断输入：',
    state.slice(0, 8000),
    '',
    '需要回答的问题（JSON）：',
    JSON.stringify(specs, null, 2),
    '',
    '请只输出：{"answers":{...}}'
  ].join('\n')
  return { system, user }
}

async function requestJudge(
  model: ResolvedModel,
  endpoint: string,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<{ ok: boolean; json?: Record<string, unknown>; error?: string }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...model.headers
    },
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.text()).slice(0, 200)
    } catch {
      /* ignore */
    }
    return { ok: false, error: `Jev ${res.status}：${detail}` }
  }
  try {
    return { ok: true, json: (await res.json()) as Record<string, unknown> }
  } catch {
    return { ok: false, error: '判断模型返回的内容不是 JSON' }
  }
}

async function chatJudge(
  model: ResolvedModel,
  endpoint: string,
  state: string,
  questions: Record<string, unknown>,
  signal: AbortSignal
): Promise<JevResult> {
  const prompt = buildChatJudgePrompt(state, questions)
  const body: Record<string, unknown> = {
    model: model.modelId,
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user }
    ],
    stream: false,
    ...(model.omitTemperature ? {} : { temperature: 0 }),
    ...(model.extraBody ?? {})
  }
  const res = await requestJudge(model, endpoint, body, signal)
  if (!res.ok || !res.json) return { ok: false, error: res.error ?? '判断模型请求失败' }
  const choices = res.json['choices']
  const first =
    Array.isArray(choices) && choices[0] && typeof choices[0] === 'object'
      ? (choices[0] as Record<string, unknown>)
      : undefined
  const message =
    first && first['message'] && typeof first['message'] === 'object'
      ? (first['message'] as Record<string, unknown>)
      : undefined
  const text = contentText(message?.['content'])
  if (!text.trim()) return { ok: false, error: '判断模型没有返回内容' }
  const parsed = parseJsonObject(text)
  if (!parsed) return { ok: false, error: '判断模型没有返回可解析的判断 JSON' }
  const answers = normalizeChatAnswers(parsed, questions)
  if (!answers) return { ok: false, error: '判断模型返回的格式不正确（缺少 answers）' }
  const usage =
    res.json['usage'] && typeof res.json['usage'] === 'object'
      ? (res.json['usage'] as Record<string, unknown>)
      : {}
  const promptTokens = Number(usage['prompt_tokens'] ?? usage['input_tokens'] ?? 0) || 0
  const completionTokens =
    Number(usage['completion_tokens'] ?? usage['output_tokens'] ?? 0) || 0
  return { ok: true, answers, tokens: promptTokens + completionTokens }
}

async function chatJudgeResponses(
  model: ResolvedModel,
  state: string,
  questions: Record<string, unknown>,
  signal: AbortSignal
): Promise<JevResult> {
  const prompt = buildChatJudgePrompt(state, questions)
  let text = ''
  let tokens = 0
  try {
    const res = await completeResponses({
      apiKey: model.apiKey,
      baseUrl: model.baseUrl,
      model: model.modelId,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user }
      ],
      signal,
      path: model.responsesPath,
      headers: model.headers,
      pricing: model.pricing,
      temperature: 0,
      omitTemperature: model.omitTemperature,
      extraBody: model.extraBody
    })
    text = res.text
    if (res.usage) tokens = res.usage.promptTokens + res.usage.completionTokens
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (!text.trim()) return { ok: false, error: '判断模型没有返回内容' }
  const parsed = parseJsonObject(text)
  if (!parsed) return { ok: false, error: '判断模型没有返回可解析的判断 JSON' }
  const answers = normalizeChatAnswers(parsed, questions)
  if (!answers) return { ok: false, error: '判断模型返回的格式不正确（缺少 answers）' }
  return { ok: true, answers, tokens }
}

async function typesafeJudge(
  model: ResolvedModel,
  endpoint: string,
  state: string,
  questions: Record<string, unknown>,
  signal: AbortSignal
): Promise<JevResult> {
  const body: Record<string, unknown> = {
    model: model.modelId,
    state,
    questions,
    ...(model.extraBody ?? {})
  }
  const res = await requestJudge(model, endpoint, body, signal)
  if (!res.ok || !res.json) return { ok: false, error: res.error ?? 'Jev 请求失败' }
  const answers = res.json['answers']
  const usage =
    res.json['usage'] && typeof res.json['usage'] === 'object'
      ? (res.json['usage'] as Record<string, unknown>)
      : {}
  return {
    ok: true,
    answers:
      answers && typeof answers === 'object' && !Array.isArray(answers)
        ? (answers as Record<string, JevAnswer>)
        : {},
    tokens: Number(usage['input_tokens'] ?? usage['prompt_tokens'] ?? 0) || 0
  }
}

export async function jevDecide(
  state: string,
  questions: Record<string, unknown>
): Promise<JevResult> {
  let model: ResolvedModel
  try {
    model = resolveModelRole('judge')
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (model.requiresApiKey && !model.apiKey.trim()) return { ok: false, error: '没填判断模型 API Key' }
  const endpoint = `${model.baseUrl}${model.chatPath}`

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    if (model.judgeProtocol !== 'chat') {
      return await typesafeJudge(model, endpoint, state, questions, ctrl.signal)
    }
    if (model.protocol === 'responses') {
      return await chatJudgeResponses(model, state, questions, ctrl.signal)
    }
    const result = await chatJudge(model, endpoint, state, questions, ctrl.signal)
    if (!result.ok && shouldUseResponses(result.error ?? '')) {
      return await chatJudgeResponses(model, state, questions, ctrl.signal)
    }
    return result
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `连不上 ${endpoint}：${msg.slice(0, 120)}` }
  } finally {
    clearTimeout(timer)
  }
}

const QUESTIONS = {
  completed: {
    type: 'noul',
    instructions:
      '根据下面这段界面状态与动作记录，判断用户的目标是否已经完成。目标：{GOAL}。只有明确完成才算完成；还在加载、还没点、刚填了但没提交都不算。'
  },
  state: {
    type: 'choice',
    instructions: '根据下面这段界面状态与动作记录，界面现在处于什么状态？',
    criteria: {
      loading: '还在加载、转圈、页面没出来',
      waiting: '等着用户输入或点击',
      done: '目标已经完成，界面显示出结果',
      error: '出现了错误提示、报错、失败'
    }
  }
}

export function buildJudgeQuestions(goal: string): Record<string, unknown> {
  const goalText = goal.slice(0, 300)
  return {
    completed: {
      type: QUESTIONS.completed.type,
      instructions: QUESTIONS.completed.instructions.replace('{GOAL}', () => goalText)
    },
    state: QUESTIONS.state
  }
}

export interface RoundJudgement {
  ok: boolean
  completed: number
  state: string
  confidence: number
  error?: string
}

/** 一轮动作做完后：目标完成了吗 / 界面什么状态（文本输入，官方不支持图片） */
export async function judgeRound(goal: string, context: string): Promise<RoundJudgement> {
  const qs = buildJudgeQuestions(goal)
  const contextText = `目标：${goal.slice(0, 400)}\n\n界面状态与动作记录：\n${context.slice(0, 6000)}`
  const res = await jevDecide(contextText, qs)
  if (!res.ok || !res.answers) {
    return { ok: false, completed: 0, state: 'unknown', confidence: 0, error: res.error }
  }
  const completed = res.answers['completed']?.noul ?? 0
  const phase = res.answers['state']?.choice ?? 'unknown'
  const confidence = res.answers['state']?.confidence ?? 0
  return { ok: true, completed, state: phase, confidence }
}

export function isJevReady(): boolean {
  if (!getSettings().jevEnabled) return false
  try {
    const model = resolveModelRole('judge')
    return !model.requiresApiKey || model.apiKey.trim().length > 0
  } catch {
    return false
  }
}
