import { getSettings } from './store'
import { resolveModelRole, type ResolvedModel } from './config/models'
import { callRouterPlusChat, callRouterPlusSystemOne } from './routerplusClient'
import { completeResponses, shouldUseResponses } from './responses'
import { friendlyError } from './modelSupport'

/**
 * 判断模型：对界面状态做高频小判断。
 *   - 这一步做完了吗（noul）
 *   - 界面现在是什么状态（choice：加载中 / 待输入 / 完成 / 出错）
 *   - 目标达成了吗（noul）
 *
 * 支持两种协议：
 *   - TypeSafe Jev（System One，/v1/systemone）：只下判断、不生成正文；
 *   - 任意 routerplus 模型（DeepSeek / OpenAI / Claude / Gemini / 自定义）：
 *     通过提示词要求只返回判断 JSON，协议与请求由 routerplus 适配，再解析成同一套 answers 结构。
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

async function chatJudge(
  model: ResolvedModel,
  state: string,
  questions: Record<string, unknown>,
  signal: AbortSignal
): Promise<JevResult> {
  const prompt = buildChatJudgePrompt(state, questions)
  try {
    const res = await callRouterPlusChat({
      connection: model.connection,
      model: model.modelId,
      system: prompt.system,
      user: prompt.user,
      signal,
      temperature: 0,
      omitTemperature: model.omitTemperature,
      thinkingStyle: 'none',
      maxTokens: 512,
      extraBody: model.extraBody,
      pricing: model.pricing
    })
    const text = res.text
    if (!text.trim()) return { ok: false, error: '判断模型没有返回内容' }
    const parsed = parseJsonObject(text)
    if (!parsed) return { ok: false, error: '判断模型没有返回可解析的判断 JSON' }
    const answers = normalizeChatAnswers(parsed, questions)
    if (!answers) return { ok: false, error: '判断模型返回的格式不正确（缺少 answers）' }
    return {
      ok: true,
      answers,
      tokens: res.usage ? res.usage.promptTokens + res.usage.completionTokens : 0
    }
  } catch (err) {
    return { ok: false, error: friendlyError(err) }
  }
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
  try {
    const result = await callRouterPlusSystemOne(model.connection, body, signal)
    const root =
      result && typeof result === 'object' && !Array.isArray(result)
        ? (result as Record<string, unknown>)
        : {}
    const answers = root['answers']
    const usage =
      root['usage'] && typeof root['usage'] === 'object'
        ? (root['usage'] as Record<string, unknown>)
        : {}
    return {
      ok: true,
      answers:
        answers && typeof answers === 'object' && !Array.isArray(answers)
          ? (answers as Record<string, JevAnswer>)
          : {},
      tokens: Number(usage['input_tokens'] ?? usage['prompt_tokens'] ?? 0) || 0
    }
  } catch (err) {
    return { ok: false, error: friendlyError(err) }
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
      return await typesafeJudge(model, state, questions, ctrl.signal)
    }
    if (model.protocol === 'responses') {
      return await chatJudgeResponses(model, state, questions, ctrl.signal)
    }
    const result = await chatJudge(model, state, questions, ctrl.signal)
    if (!result.ok && shouldUseResponses(result.error ?? '')) {
      return await chatJudgeResponses(model, state, questions, ctrl.signal)
    }
    return result
  } catch (err) {
    const msg = friendlyError(err)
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
