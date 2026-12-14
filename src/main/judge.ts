import { getJevKey, getSettings } from './store'

/**
 * Jev 是「System One」决策模型：不生成文字，只对有类型的问题返回概率/选项/框。
 * 正好用来做自动化里的高频小判断：
 *   - 这一步做完了吗（noul）
 *   - 界面现在是什么状态（choice：加载中 / 待输入 / 完成 / 出错）
 *   - 目标达成了吗（noul）
 */

const ENDPOINT = 'https://jevmodel.org/v1/systemone'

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

function dataUrlToAsset(dataUrl: string): { format: string; data_base64: string } | null {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl)
  if (!m) return null
  return { format: m[1].toLowerCase().replace('jpg', 'jpeg') === 'jpeg' ? 'jpg' : 'png', data_base64: m[2] }
}

export async function jevDecide(
  state: string,
  questions: Record<string, unknown>,
  imageDataUrl?: string
): Promise<JevResult> {
  const key = getJevKey().trim()
  if (!key) return { ok: false, error: '没填 Jev API Key' }

  const body: Record<string, unknown> = {
    model: getSettings().jevModel || 'jev-latest',
    state,
    questions
  }

  if (imageDataUrl) {
    const asset = dataUrlToAsset(imageDataUrl)
    if (asset) {
      body['assets'] = { 'screen-1': { type: 'image', ...asset } }
      body['state'] = `${state}\n\n当前屏幕截图：screen-1`
    }
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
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
    return { ok: false, error: `连不上 jevmodel.org：${msg.slice(0, 120)}` }
  } finally {
    clearTimeout(timer)
  }
}

const QUESTIONS = {
  completed: {
    type: 'noul',
    instructions:
      '用户的这个目标是否已经完成了？看 screen-1 判断。目标：{GOAL}。只有明确完成才算完成；还在加载、还没点、刚填了但没提交都不算。'
  },
  state: {
    type: 'choice',
    instructions: 'screen-1 这个界面现在处于什么状态？',
    criteria: {
      loading: '还在加载、转圈、页面没出来',
      waiting: '等着用户输入或点击',
      done: '目标已经完成，界面显示出结果',
      error: '出现了错误提示、报错、失败'
    }
  }
}

export interface RoundJudgement {
  ok: boolean
  completed: number
  state: string
  confidence: number
  error?: string
}

/** 一轮动作做完后：目标完成了吗 / 界面什么状态 */
export async function judgeRound(goal: string, imageDataUrl: string): Promise<RoundJudgement> {
  const qs = JSON.parse(JSON.stringify(QUESTIONS).replace('{GOAL}', goal.slice(0, 300)))
  const res = await jevDecide('自动执行中的桌面截图。', qs, imageDataUrl)
  if (!res.ok || !res.answers) {
    return { ok: false, completed: 0, state: 'unknown', confidence: 0, error: res.error }
  }
  const completed = res.answers['completed']?.noul ?? 0
  const state = res.answers['state']?.choice ?? 'unknown'
  const confidence = res.answers['state']?.confidence ?? 0
  return { ok: true, completed, state, confidence }
}

export function isJevReady(): boolean {
  return getSettings().jevEnabled && getJevKey().trim().length > 0
}
