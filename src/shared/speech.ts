/** 智能体在桌面角落弹出的一两句「说话气泡」。 */
export interface SpeechBubbleContent {
  agentId: string
  agentName: string
  agentAvatar: string
  agentColor: string
  text: string
  createdAt: number
  /** 气泡尾巴相对窗口左边的位置，窗口贴边时仍指向发言的智能体。 */
  tailX?: number
  /** 这条话属于哪个智能体会话，点击后直接打开它。 */
  threadId?: string
  /** 这条话是给谁说的；不填时仍是说给用户。 */
  recipientNames?: string[]
}

/** 一句话的长度上限；长回答应该在对话窗口里，不是贴在桌面上的气泡里。 */
export const MAX_SPEECH_BUBBLE_CHARS = 120
/** 从菜单 / 设置手动试说话气泡时用的示例文字。 */
export const SPEECH_PREVIEW_TEXT = '我在这儿。点一下这个气泡，就能打开我们的对话。'

/**
 * 清掉换行和多余空白，并把过长的话截在标点处。
 * 保留 PDF 文本中常见的英文句点与中文句末标点，方便模型写一两句自然的口语。
 */
export function normalizeSpeechBubbleText(input: string): string {
  const clean = String(input ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length <= MAX_SPEECH_BUBBLE_CHARS) return clean
  const cut = clean.slice(0, MAX_SPEECH_BUBBLE_CHARS)
  const stop = Math.max(
    cut.lastIndexOf('。'),
    cut.lastIndexOf('！'),
    cut.lastIndexOf('？'),
    cut.lastIndexOf('.' ),
    cut.lastIndexOf('!'),
    cut.lastIndexOf('?')
  )
  if (stop >= 40) return cut.slice(0, stop + 1).trim()
  return `${cut.slice(0, MAX_SPEECH_BUBBLE_CHARS - 1).trimEnd()}…`
}
