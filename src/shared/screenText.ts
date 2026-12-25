/** 屏幕文字：把一条短答复以大字显示在屏幕中央，不是角落里的说话气泡。 */
export interface ScreenTextContent {
  agentId: string
  agentName: string
  agentColor: string
  text: string
  createdAt: number
  /** 毫秒；0 表示不自动收起，直到被替换或清除 */
  durationMs: number
  /** 多智能体模式下显示是谁在屏幕上说这句话 */
  showAuthor: boolean
}

/** 屏幕文字适合 1–3 行短回答；长回答仍在对话窗里。 */
export const MAX_SCREEN_TEXT_CHARS = 320
export const MIN_SCREEN_TEXT_MS = 1_500
export const MAX_SCREEN_TEXT_MS = 120_000

/** 默认按字数给足阅读时间：6–30 秒。 */
export function defaultScreenTextDuration(text: string): number {
  return Math.min(30_000, Math.max(6_000, 4_000 + text.length * 80))
}

/**
 * 把模型写的 Markdown 压成适合屏幕读的纯文字：保留换行，去掉代码围栏、
 * 标题、引用、列表符号和强调标记；太长时尽量在标点 / 换行处截断。
 */
export function normalizeScreenText(input: string): string {
  let text = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n?/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (text.length <= MAX_SCREEN_TEXT_CHARS) return text

  const cut = text.slice(0, MAX_SCREEN_TEXT_CHARS)
  const boundary = Math.max(
    cut.lastIndexOf('\n'),
    cut.lastIndexOf('。'),
    cut.lastIndexOf('！'),
    cut.lastIndexOf('？'),
    cut.lastIndexOf('.'),
    cut.lastIndexOf('!'),
    cut.lastIndexOf('?')
  )
  if (boundary >= Math.floor(MAX_SCREEN_TEXT_CHARS * 0.6)) {
    return cut.slice(0, boundary + 1).trimEnd()
  }
  return `${cut.slice(0, MAX_SCREEN_TEXT_CHARS - 1).trimEnd()}…`
}

/** durationMs 省略时按长度自动；0 表示不自动收起；其余夹在 1.5–120 秒。 */
export function normalizeScreenTextDuration(value: unknown, text: string): number {
  if (value === undefined || value === null) return defaultScreenTextDuration(text)
  const ms = Number(value)
  if (!Number.isFinite(ms) || ms < 0) return defaultScreenTextDuration(text)
  if (ms === 0) return 0
  return Math.min(MAX_SCREEN_TEXT_MS, Math.max(MIN_SCREEN_TEXT_MS, Math.round(ms)))
}

/**
 * 设置里的屏幕文字停留时间（秒）：
 * -1 不自动收起；0 按字数自动（6–30 秒）；正数固定秒数（仍夹在 1.5–120 秒）。
 */
export function screenTextDurationFromSetting(value: unknown, text: string): number {
  const seconds = Number(value)
  if (seconds === -1) return 0
  if (Number.isFinite(seconds) && seconds > 0) {
    return normalizeScreenTextDuration(seconds * 1000, text)
  }
  return defaultScreenTextDuration(text)
}
