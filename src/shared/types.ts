import type {
  MaterialCitation,
  PlanStep,
  ProactiveTimeWindow,
  TaskBrief,
  TaskCompletionReport,
  TaskVerification
} from './agent'
import type { ExternalOperation } from './operations'
import type { ComposerReference } from './composer'

/** 应用主题：深色、浅色，或跟随系统外观 */
export type ThemeMode = 'system' | 'light' | 'dark'

/** 桌面操作方式：CUA 逐步执行、旧版快速自动执行，或完全关闭 */
export type DesktopMode = 'cua' | 'legacy' | 'off'

/** 聊天面板可拖拽缩放的边 / 角 */
export type ChatResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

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
  source?: 'selection' | 'typed' | 'image' | 'voice'
  /** 识图类请求的用途，决定提示词 */
  intent?: ShotIntent
  imageDataUrl?: string
  context?: AskContext
  history?: Turn[]
  /** 当前这轮回答会通过语音通话念给用户（普通语音链路） */
  voiceCall?: boolean
  /** 输入框里用 @ / 指令显式添加的参考资料（主进程负责读取与校验） */
  references?: ComposerReference[]
  /** 仅消息中心可以指定：这条消息发给哪个智能体身份。普通对话窗忽略此字段。 */
  agentId?: string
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

export interface AgentSettings {
  /** 总开关：关闭后回到普通问答，不启用主进程自动工具循环 */
  enabled: boolean
  /** 智能体执行中按 Enter / 发送按钮的行为：插话进入当前任务，或排队等当前任务结束。Cmd/Ctrl+Enter 用另一行为。 */
  busySend: 'insert' | 'queue'
  /** 桌面操作方式：CUA / 旧版快速自动执行 / 关闭。旧配置缺省时按 cuaEnabled 推导 */
  desktopMode?: DesktopMode
  /** 允许 Agent 使用 CUA 观察并操作桌面（抓屏、无障碍树、鼠标键盘） */
  cuaEnabled: boolean
  /** 优先使用原生 function calling，不支持时自动回退 ```actions */
  nativeTools: boolean
  /** 0 表示不限制（默认不设预算） */
  maxRounds: number
  maxToolCalls: number
  maxWallMs: number
  maxConsecutiveFailures: number
  maxCostUsd: number
  /** 任意已设预算达到上限时暂停询问是否继续 */
  pauseOnBudget: boolean
  /** 用户确认模式；默认关闭，只在安全边界确认；开启后写入 / 执行 / 联网逐次确认 */
  confirmMode: boolean
  /** 预算继续时的步长 */
  stepRounds: number
  stepToolCalls: number
  stepWallMs: number
  stepCostUsd: number
  stepWebSearches: number
  /** 任务成功后自动沉淀记忆 */
  autoMemory: boolean
  /** 轨迹记录 */
  trace: boolean
  /** MCP 工具直接声明给模型的最大数量；超过后未显式配置的 Server 改走 tool_search */
  mcpDeferThreshold: number
  /** 保留最近轮数（上下文压缩用） */
  keepRounds: number
  /** 在截图上叠加可点控件编号（Set-of-mark） */
  setOfMark: boolean
  /** AX 完全不可用时用系统 OCR 兜底 */
  ocrFallback: boolean
  /** thinking 深度：off 关闭；plan 首轮规划；all 每轮（需模型支持） */
  thinkingDepth: 'off' | 'plan' | 'all'
  /** 规划 / 摘要 / 复核角色模型；留空使用默认模型 */
  planModel: string
  summaryModel: string
  reviewModel: string
}

export interface MemorySettings {
  enabled: boolean
  /** 自动写入低风险偏好，其余询问；all 表示全部询问，manual 表示只手动写 */
  autoWrite: 'low-risk' | 'all' | 'manual'
  injectBudgetTokens: number
  topK: number
}

export interface SkillSettings {
  enabled: boolean
  /** 注入索引的最大数量与长度 */
  maxIndex: number
  confirmScripts: boolean
}

export interface WebSettings {
  enabled: boolean
  maxResults: number
  includeContent: boolean
  fetchMaxChars: number
  cacheTtlMs: number
  /** 每任务 web_search 上限（web_fetch 不计入） */
  perTaskSearchLimit: number
  confirmMode: 'auto' | 'ask'
}

export interface EvidenceSettings {
  /** 本地观察证据/工具输出 artifact 的保留天数；默认 7 天，范围 1–365，0 表示永久保存 */
  retentionDays: number
}

export interface ContextSettings {
  /** 模型上下文窗口 tokens */
  windowTokens: number
  /** 预留输出/工具调用的余量 */
  reserveTokens: number
  /** 压缩触发阈值，默认 200K；实际触发取 min(threshold, window-reserve) */
  compactThreshold: number
  /** 压缩目标比例（相对阈值） */
  targetRatio: number
  keepRounds: number
}

export interface ProactiveSettings {
  enabled: boolean
  quietHours: ProactiveTimeWindow
  digestAt: string
  /** 可选的多个简报时间窗（晨报 / 晚报）；为空时沿用 digestAt */
  digestWindows?: Array<{
    at: string
    label?: string
    groupBy?: 'goal' | 'watch' | 'flat'
  }>
  /** 默认分组规则 */
  digestGroupBy?: 'goal' | 'watch' | 'flat'
  /** 没有新事项时：跳过，或发一条不打扰的安静摘要 */
  digestWhenEmpty?: 'skip' | 'quiet'
  notifySystem: boolean
  notifyInbox: boolean
  /** 所有关注任务/自动化合计的每日立即提醒上限；0 表示不限制。提问/确认/系统提示不计入 */
  dailyLimit: number
  /** 跨设备接管：本地休眠时把任务快照交给云端执行器，恢复后回收结果，本地状态始终为权威 */
  remote?: {
    enabled: boolean
    endpoint?: string
    token?: string
    notifyViaIm?: boolean
    leaseMs?: number
  }
}

/**
 * 自主演化：空闲时由知了自己评估是否需要反思。
 * 模型失败、预算不足或没有形成改变都不算异常；自动执行代码类演化默认关闭。
 */
export interface SelfEvolutionSettings {
  /** 空闲自动反思总开关 */
  enabled: boolean
  /** 距最近一次真实用户活动 / 任务完成超过该分钟数，且没有前台任务时才反思 */
  idleMinutes: number
  /** 两次反思尝试之间的最短间隔（分钟）；失败也按此间隔重试 */
  minIntervalMinutes: number
  /** 每日模型调用上限（按本地日期重置，失败调用也计入） */
  maxReflectionsPerDay: number
  /** 扩展获取（作者模型调用）每日调用上限；默认 12，不计入反思预算但单独计数。 */
  acquisitionMaxCallsPerDay?: number
  /** 扩展获取每日 token 上限（prompt + completion）；默认 500000。 */
  acquisitionMaxTokensPerDay?: number
  /** 扩展获取每日费用上限（美元，按模型定价估算）；默认 2。 */
  acquisitionMaxCostUsdPerDay?: number
  /**
   * 是否自动执行第 4–6 层代码类演化，以及反思提出的受控自主管理动作
   * （重启、停用 / 卸载自己生成的扩展与自己安装的能力包）；默认关闭。
   */
  autoExecute: boolean
  /**
   * 验证通过后是否由宿主自动合并候选、提升版本、自签名构建并交给独立更新器。
   * 默认关闭；只作用于知了自身仓库，且不会应用签名 / 构建 / 权限边界文件改动。
   */
  autoUpdate: boolean
}

export interface PetNetSettings {
  enabled: boolean
  maxConcurrentReadonly: number
  failureHintMs: number
  showAnimations: boolean
  nodeSize: number
  allowPeerMessages: boolean
  followPet: boolean
  stageWidth: number
  stageHeight: number
}

export interface ImSettings {
  enabled: boolean
  remoteReadOnly: boolean
  writeMemory: boolean
}

export interface ProjectSettings {
  enabled: boolean
  /** 项目根目录（记忆作用域 scopeKey） */
  root: string
  /** 用户写的项目指令，只作为偏好，不覆盖安全策略 */
  instructions: string
}

export interface CollaborationSettings {
  /** 全局协作开关：关闭后对等消息 / 委托 / 工作内容读取都拒绝 */
  enabled: boolean
  /** 允许读取工作内容（目标的 shareWork 还要单独开启） */
  allowWorkAccess: boolean
  /** 任务成功后自动把摘要共享给当前活动的智能体会话；只共享摘要，不包含私有 context */
  autoShareSummary: boolean
  /** 单条对等线程最多消息数；防止两个智能体无限互发 */
  maxMessagesPerThread: number
  /** 同一对身份最多保留多少条活动线程 */
  maxThreadsPerPair: number
  /** 对等任务树最大深度；0 表示不限制深度但仍受消息预算约束 */
  maxDepth: number
  /** 已结束（done / failed / stopped）协作记录的保留天数；0 表示不自动清理 */
  finishedRetentionDays: number
}

/** 桌面招呼卡：左上 / 右上角的小弹窗，打招呼、提示新消息并给可点击的能力建议。 */
export interface GreetingSettings {
  enabled: boolean
  position: 'top-right' | 'top-left'
  /** 有新提醒时在运行列表 / 收件箱之外轻提示一次 */
  onNewInfo: boolean
  /** 显示「现在可以让我做什么」的建议芯片 */
  showSuggestions: boolean
}

export interface Settings {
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
  /** 操作电脑 / 没有语音输出时，用屏幕中央的屏幕文字回答；也允许智能体主动调用 screen_text */
  screenTextReplies: boolean
  /** 屏幕文字停留时间（秒）：0 按字数自动（6–30 秒），-1 不自动收起，正数为固定秒数 */
  screenTextDurationSec: number
  asrEnabled: boolean
  /** 点击助手外边空白处是否收起 */
  collapseOnBlur: boolean
  /** 悬浮窗置顶等级：floating 温和，screen-saver 强置顶（可盖全屏） */
  topLevel: 'floating' | 'screen-saver'
  /** 应用主题：system 跟随 macOS 外观；默认深色保持旧版观感 */
  theme: ThemeMode
  /** 用户拖拽后的完整聊天面板大小；null 用默认尺寸。单智能体 / 所有桌面一致的模式共用 */
  chatPanelSize: { width: number; height: number } | null
  openAtLogin: boolean
  showTray: boolean
  orbSize: number
  /** 打断当前桌面任务 / 所有运行中脚本 / 语音的全局快捷键（Electron accelerator） */
  stopShortcut: string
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
  agent: AgentSettings
  memory: MemorySettings
  skills: SkillSettings
  web: WebSettings
  context: ContextSettings
  evidence: EvidenceSettings
  proactive: ProactiveSettings
  petNet: PetNetSettings
  im: ImSettings
  project: ProjectSettings
  collaboration: CollaborationSettings
  greeting: GreetingSettings
  selfEvolution: SelfEvolutionSettings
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
  /** 写入时间；旧历史可能没有。 */
  ts?: number
  error?: string
  fromVoice?: boolean
  hasImage?: boolean
  /** 发送时输入框里显式添加的参考资料；文件会显示在用户气泡里并可点击预览 */
  references?: ComposerReference[]
  usage?: { costUsd: number; promptTokens: number; completionTokens: number }
  /** 联网回答的来源（可点击） */
  sources?: Array<{ id: number; title: string; url: string; date?: string; siteName?: string }>
  /** Agent 任务的完成条件验证 */
  verification?: TaskVerification
  /** 对应 Agent 任务与最后一条视觉证据，用于历史回看 */
  taskId?: string
  evidenceId?: string
  /** 本次回答引用的资料（定版快照 + 定位 + 摘录），点击可核对旧版本 */
  citations?: MaterialCitation[]
  /** 任务在等待外部长操作时保存的等待卡片状态；重载后据此恢复“等待中”并接回任务 */
  waitingOperations?: ExternalOperation[]
  /** 任务契约与完成报告：窗口重建后可从会话直接显示任务卡 */
  brief?: TaskBrief
  completionReport?: TaskCompletionReport
  agentPlan?: PlanStep[]
  taskStatus?: string
  waitingReason?: string
  waitingMessage?: string
  artifacts?: string[]
}

export interface ChatSession {
  id: string
  /** 会话属于哪个智能体身份；缺省视为主身份（兼容旧会话） */
  agentId?: string
  title: string
  createdAt: number
  updatedAt: number
  turns: StoredTurn[]
  /** 滚动摘要（会话记忆） */
  summary?: string
  topics?: string[]
  openTasks?: string[]
}

/** 窗口只提交自己改动的回合；仅本地新建的空白会话允许首次建档。 */
export interface SessionPatch {
  id: string
  create?: { title: string; createdAt: number }
  changes: Array<{
    before?: StoredTurn
    after?: StoredTurn
    replyTo?: string
  }>
}

export interface SessionMeta {
  id: string
  agentId?: string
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
  /** 屏幕坐标（点） */
  frame?: { x: number; y: number; width: number; height: number }
}

export type AgentStep =
  | { action: 'press'; id: number; note?: string }
  | { action: 'set_value'; id: number; text: string; note?: string }
  | { action: 'focus'; id: number; note?: string }
  | { action: 'click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | { action: 'double_click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | { action: 'right_click'; rx: number; ry: number; x?: number; y?: number; note?: string }
  | {
      action: 'drag'
      fromRx: number
      fromRy: number
      toRx: number
      toRy: number
      durationMs?: number
      note?: string
    }
  | { action: 'switch_desktop'; direction: 'left' | 'right'; note?: string }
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
  /** 元素在屏幕上的位置（Set-of-mark 等增强用） */
  frames?: Record<number, { x: number; y: number; width: number; height: number }>
}

export interface AgentStepResult {
  index: number
  ok: boolean
  note: string
  verified?: boolean
  output?: string
}
