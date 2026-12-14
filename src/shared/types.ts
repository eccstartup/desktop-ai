export type AnswerMode = 'quick' | 'explain' | 'expand'

export type ChatRole = 'user' | 'assistant'

export interface Turn {
  role: ChatRole
  text: string
}

export interface AskContext {
  appName?: string
  url?: string
}

export interface AskPayload {
  id: string
  text: string
  mode: AnswerMode
  source?: 'selection' | 'typed' | 'image' | 'voice'
  /** 识图类请求的用途，决定提示词 */
  intent?: ShotIntent
  imageDataUrl?: string
  context?: AskContext
  history?: Turn[]
}

export interface Usage {
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  costUsd: number
  peak: boolean
}

export interface StreamDone {
  id: string
  usage?: Usage
  error?: string
}

export interface Settings {
  mode: AnswerMode
  model: string
  baseUrl: string
  /** say 语音名称，如 Tingting */
  voice: string
  /** say 语速，词/分钟 */
  rate: number
  ttsEnabled: boolean
  /** 朗读引擎：macOS 系统语音，或 DeepSeek 语音 */
  ttsEngine: 'say' | 'deepseek'
  /** DeepSeek 音色：stella 女声 / tide 男声 */
  dsVoice: 'stella' | 'tide'
  /** 用语音提问后，是否自动读出回答 */
  autoRead: boolean
  asrEnabled: boolean
  /** 点击助手外边空白处是否收起 */
  collapseOnBlur: boolean
  /** 悬浮窗置顶等级：floating 温和，screen-saver 强置顶（可盖全屏） */
  topLevel: 'floating' | 'screen-saver'
  openAtLogin: boolean
  showTray: boolean
  orbSize: number
  /** 自动执行时每步之间的等待（毫秒） */
  stepDelay: number
  /** 自动执行时每轮之间（重新抓屏前）的等待（毫秒） */
  roundDelay: number
  /** 用 Jev 判断模型做「做完了吗 / 还在加载吗」 */
  jevEnabled: boolean
  jevModel: string
  /** 官方端点，默认 https://api.typesafe.ai */
  jevBaseUrl: string
  /** 折叠时小球位置 */
  position: { x: number; y: number } | null
}

export interface Permissions {
  accessibility: boolean
  screen: string
  microphone: string
}

export interface VoiceInfo {
  name: string
  locale: string
  sample: string
}

export interface StatsRow {
  date: string
  count: number
  promptTokens: number
  completionTokens: number
  costUsd: number
}

export interface Stats {
  today: StatsRow
  month: StatsRow
  total: StatsRow
}

export interface HistoryItem {
  ts: number
  mode: AnswerMode
  question: string
  answer: string
  appName?: string
  hasImage?: boolean
}

export type ShotIntent = 'ask' | 'ocr' | 'translate' | 'table' | 'screen'

export interface ShotResult {
  dataUrl: string
  width: number
  height: number
  /** 用户标记点的坐标（相对裁剪图，图片像素） */
  marker: { x: number; y: number } | null
  /** 框完想干什么：提问 / 提取文字 / 翻译 / 提取表格 */
  intent?: ShotIntent
}


/* ---------------- 对话历史 ---------------- */

export interface StoredTurn {
  id: string
  role: 'user' | 'assistant'
  text: string
  error?: string
  fromVoice?: boolean
  hasImage?: boolean
  usage?: { costUsd: number; promptTokens: number; completionTokens: number }
}

export interface ChatSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  turns: StoredTurn[]
}

export interface SessionMeta {
  id: string
  title: string
  updatedAt: number
  count: number
}


/* ---------------- 动手能力 ---------------- */

export interface AxNode {
  id: number
  role: string
  title: string
  value: string
  actions: string[]
}

export type AgentStep =
  | { action: 'press'; id: number; note?: string }
  | { action: 'set_value'; id: number; text: string; note?: string }
  | { action: 'focus'; id: number; note?: string }
  | { action: 'click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | { action: 'double_click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | { action: 'right_click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | { action: 'type'; text: string; note?: string }
  | { action: 'key'; key: string; note?: string }
  | { action: 'scroll'; dy: number; note?: string }
  | { action: 'wait'; ms: number; note?: string }
  | { action: 'open'; target: string; note?: string }
  | { action: 'activate'; app: string; note?: string }
  | { action: 'shell'; command: string; cwd?: string; note?: string }

export interface ScreenMap {
  pixelWidth: number
  pixelHeight: number
  screenWidth: number
  screenHeight: number
  /** 这块屏幕在全局坐标系里的原点（多点屏幕时必须加） */
  originX: number
  originY: number
}

export interface AgentCapture extends ScreenMap {
  token: string
  dataUrl: string
  app?: string
  title?: string
  nodes: AxNode[]
  /** 元素列表的文本形式，直接拼进提示词 */
  treeText: string
}

export interface AgentStepResult {
  index: number
  ok: boolean
  note: string
  verified?: boolean
  output?: string
}
