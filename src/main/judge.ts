import { getSettings } from './store'
import { resolveModelRole } from './config/models'

/**
 * Jev 是「System One」决策模型：不生成文字，只对有类型的问题返回概率/选项/框。
 * 正好用来做自动化里的高频小判断：
 *   - 这一步做完了吗（noul）
 *   - 界面现在是什么状态（choice：加载中 / 待输入 / 完成 / 出错）
 *   - 目标达成了吗（noul）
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

export async function jevDecide(
  state: string,
  questions: Record<string, unknown>
): Promise<JevResult> {
  let model
  try {
    model = resolveModelRole('judge')
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (model.requiresApiKey && !model.apiKey.trim()) return { ok: false, error: '没填判断模型 API Key' }
  const endpoint = `${model.baseUrl}${model.chatPath}`

  const body: Record<string, unknown> = {
    model: model.modelId,
    state,
    questions,
    ...(model.extraBody ?? {})
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...model.headers
        },
      body: JSON.stringify(body),
      signal: ctrl.signal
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
    const json = (await res.json()) as {
      answers?: Record<string, JevAnswer>
      usage?: { input_tokens?: number }
    }
    return { ok: true, answers: json.answers ?? {}, tokens: json.usage?.input_tokens ?? 0 }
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
