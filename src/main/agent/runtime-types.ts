import type {
  AgentStartOptions,
  AgentTask,
  AskRequest,
  ConfirmRequest,
  PendingInteraction,
  ToolSpec
} from '../../shared/agent'
import type {
  PeerDelivery,
  ResolvedAgentEnvironment
} from '../../shared/agents'
import type { AgentSession } from '../../../vendor/zhiliao-core/src/session'
import type { ScreenSnapshot } from './hooks'
import type { ToolRegistry } from './tools/registry'
import type { MaterialCitationRegistry } from '../materials/citations'
import type { TaskCapabilityPlan } from '../../shared/capability'
import type { SelfModel } from '../../../vendor/zhiliao-core/src/self/self-model'

export type Source = AgentStartOptions['source']

export interface SourceRef {
  id: number
  title: string
  url: string
  date?: string
  siteName?: string
}

export interface PendingAsk {
  request: AskRequest
  resolve: (text: string) => void
  timer?: NodeJS.Timeout
}

export interface PendingConfirm {
  request: ConfirmRequest
  resolve: (allow: boolean) => void
  timer?: NodeJS.Timeout
}

export interface LiveTask {
  task: AgentTask
  abort: AbortController
  opts: AgentStartOptions
  env: ResolvedAgentEnvironment
  /** 本任务启动时的「使用 CUA」开关；中途改设置不会改变正在运行的任务 */
  cuaEnabled: boolean
  /** 本任务启动时是否启用旧版快速桌面执行器（JEV + actions 批量执行） */
  legacyDesktopEnabled: boolean
  /** 最近成功的 UI 动作摘要，供 JEV 判断目标完成 / 加载状态 */
  uiActionLog: string[]
  /** 任务开始时（或显式能力变更后）解析的能力计划；工具与提示都从这里消费。 */
  capabilityPlan: TaskCapabilityPlan
  /** 由内核根据宿主观察自动生成、并持续刷新 / 持久化的自我模型。 */
  selfModel?: SelfModel
  /** 本次任务是否已经把身份镜像作为图片消息放进模型上下文。 */
  identityMirrorInjected?: boolean
  /** 启动时 MCP availableTools 的快照（含 deferred 工具），供计划解析时建目录。 */
  mcpToolSnapshot?: Array<{ spec: ToolSpec; server: string; original: string }>
  /** 运行中按文件操作目标动态读过的 AGENTS.md 目录链；重算计划时合并去重。 */
  agentsMdTargets: string[]
  /** 刚执行完 UI 动作、还没等界面稳定；下一次 observe / UI 动作 / 界面检查接手等待 */
  pendingUiSettle: boolean
  /** 上一个 UI 动作名，用来选对应动作的稳定阈值 */
  pendingUiAction?: string
  registry: ToolRegistry
  context: AgentSession
  screen: ScreenSnapshot | null
  sources: Map<number, SourceRef>
  pendingAsks: Map<string, PendingAsk>
  pendingConfirms: Map<string, PendingConfirm>
  budgetWaiters: Map<string, { resolve: (d: import('../../shared/agent').BudgetDecision) => void }>
  pendingPeerDeliveries: Map<string, { resolve: (delivery: PeerDelivery) => void; timer: NodeJS.Timeout }>
  pendingUiChoices: Map<string, { resolve: (desktopKey: string | null) => void; timer: NodeJS.Timeout }>
  finish?: { summary: string; evidence?: string }
  consecutiveFailures: number
  lastSignature: string
  repeatCount: number
  startedAt: number
  finalSummary?: string
  finalStatus?: AgentTask['status']
  messagesSent: number
  peerMessages: Array<{ from: string; fromName: string; kind: string; text: string; ts: number }>
  /** 上一次注入过的对等智能体实时状态签名；变化时才补发状态更新 */
  peerAwarenessSignature?: string
  artifacts: string[]
  /** 本次任务要随回复发给用户的图片（data URL） */
  images: string[]
  /** 工具通过 meta.contextImages 交回的图片（如 PDF 页面）；下一轮模型请求前并入视觉上下文 */
  pendingContextImages: string[]
  lastObservationLines: string[]
  pauseRequested: boolean
  manualPaused: boolean
  /** 本轮工具执行完成后进入外部操作等待，不再请求模型。 */
  waitRequested?: boolean
  /** 避免宿主监控的同一个候选重复排入唤醒。 */
  operationWakeScheduled?: boolean
  steerQueue: string[]
  followUpQueue: string[]
  lastObservationAt?: number
  lastObservationText?: string
  lastEvidenceId?: string
  needsReobserve: boolean
  returnedMessages?: string[]
  /** 资料引用登记表；不随上下文压缩清空 */
  citations: MaterialCitationRegistry
  /** 恢复任务时待重新显示给用户的交互；用户回答/确认后才继续模型循环 */
  pendingRestore: PendingInteraction[]
  /** 恢复的确认经用户允许后，对同一工具+参数的一次性放行（仍需重新 observe） */
  approvedCalls: Map<string, import('../../shared/agent').TaskEffectBinding | null>
  /** 跨重启恢复的批准：按效果绑定匹配，恢复后文件或目标变化则失效 */
  approvedEffects: import('../../shared/agent').TaskEffectBinding[]
  /** 确认被拒绝/失效时的具体原因，避免把“文件已变化”误报成“用户拒绝” */
  confirmFailures: Map<string, string>
  /** 本轮是否已经向用户发起过验收/复核确认，防止重复打断 */
  acceptancePrompted?: boolean
  /** 模型只输出文本、没有按契约 finish 时的重试次数 */
  finishReminderCount?: number
  /** 本任务挂载的可执行扩展工具解绑函数；任务结束时调用。 */
  extensionDetach?: () => void
}

export interface TaskCompletion {
  status: AgentTask['status']
  summary: string
  error?: string
}

export interface VoiceTaskOptions {
  /** 使用哪个身份执行；不传由 startTask 回退主身份 */
  agentId?: string
  originDesktopKey?: string
  /** 最近几轮语音对话，交给任务作为上下文参考 */
  history?: AgentStartOptions['history']
  contextNote?: string
  /** 是否在任务开始时观察屏幕；语音请求默认保留这个行为 */
  observe?: boolean
  /** 任务真正启动后得到 taskId（实时语音需要在执行中 steer 当前任务） */
  onTaskId?: (taskId: string) => void
  /** 用户开口打断 / 挂断 / 手动停止时用来取消正在执行的任务 */
  signal?: AbortSignal
  timeoutMs?: number
}

export interface VoiceTaskResult {
  ok: boolean
  status: AgentTask['status'] | 'timeout' | 'error'
  taskId?: string
  summary?: string
  error?: string
}

export interface UiAccess {
  ok: boolean
  desktopKey?: string
  error?: string
  retryable?: boolean
  needsChoice?: boolean
  options?: Array<{ desktopKey: string; label: string }>
}
