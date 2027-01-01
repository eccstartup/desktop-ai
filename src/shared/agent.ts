/** 主进程 Agent Runtime 与渲染层共享的类型。 */

import type { MemoryKind, MemoryScope, ToolSource, ToolRisk } from '../../vendor/zhiliao-core/src/types'
import type { ComposerReference } from './composer'
export type { ToolSource, ToolRisk, ToolSpec, ToolResult, Skill, SkillMeta } from '../../vendor/zhiliao-core/src/types'

export interface PlanStep {
  id: string
  title: string
  status: 'pending' | 'running' | 'done' | 'failed'
  note?: string
  /** 这一步应交付什么；不是“做了哪些操作” */
  outputs?: string[]
  /** 怎样算这一步完成 */
  doneWhen?: string
  /** 支撑这一步的读取、命令或文件证据（任务日志里的 callId / evidenceId） */
  evidenceIds?: string[]
}

export interface AgentBudget {
  /** 0 / 负数表示不限制 */
  maxRounds: number
  maxToolCalls: number
  maxWallMs: number
  maxConsecutiveFailures: number
  maxCostUsd: number
  /** web_search 次数上限（fetch 不计入） */
  maxWebSearches: number
}

export type BudgetKind =
  | 'rounds'
  | 'toolCalls'
  | 'wall'
  | 'failures'
  | 'cost'
  | 'webSearch'

export interface BudgetDecision {
  decision: 'continue' | 'extend' | 'stop'
  extension?: number
  limit?: number
}

export interface Observation {
  round: number
  token?: string
  app?: string
  title?: string
  treeText: string
  note?: string
  hasImage: boolean
  evidenceId?: string
  observedAt?: number
}

export type AgentTaskStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'done' | 'failed' | 'stopped'

export interface VerificationCheckInput {
  type:
    | 'file_exists'
    | 'file_not_exists'
    | 'file_contains'
    | 'file_not_contains'
    | 'file_nonempty'
    | 'file_size'
    | 'file_sha256'
    | 'file_regex'
    | 'json_valid'
    | 'json_path'
    | 'json_equals'
    | 'document_shape'
    | 'document_contains'
    | 'xlsx_table'
    | 'command'
    | 'screen_text'
    | 'screen_not_text'
    | 'screen_regex'
    | 'app'
    | 'window_title'
  path?: string
  text?: string
  cwd?: string
  /** 命令验证期望的退出码，默认 0 */
  expectedExitCode?: number
  /** 命令验证超时，受任务与工具上限约束 */
  timeoutMs?: number
  min?: number
  max?: number
  minRows?: number
  maxRows?: number
  minColumns?: number
  maxColumns?: number
  sheet?: string
  /** json_equals 的期望值；字符串也可用 text 传 JSON 文本 */
  expected?: unknown
}

export interface VerificationCheckResult {
  type: VerificationCheckInput['type']
  ok: boolean
  /** 必需检查失败会阻止完成；可选检查失败只进入报告 */
  required?: boolean
  detail?: string
  exitCode?: number | null
  durationMs?: number
  output?: string
  evidenceId?: string
}

export interface TaskVerification {
  status: 'verified' | 'unverified' | 'failed' | 'unknown'
  checkedAt: number
  checks: VerificationCheckResult[]
  summary?: string
}

export type TaskWorkKind = 'research' | 'code' | 'data' | 'document' | 'general'

export interface TaskDeliverable {
  id: string
  name: string
  /** 相对工作区路径或绝对路径；必需项必须有可检查的落点（或由验收项覆盖） */
  path?: string
  format?: string
  required: boolean
}

export type TaskAcceptanceKind = 'machine' | 'command' | 'review' | 'user_confirm'

export interface TaskAcceptance {
  id: string
  description: string
  kind: TaskAcceptanceKind
  required: boolean
  /** machine / command 验收的宿主检查；model 不能通过 finish 替换它 */
  check?: VerificationCheckInput
}

export interface TaskBriefInput {
  id: string
  label: string
  value: string
}

/**
 * 一次任务的交付契约。它是任务的一部分，不是新的 Job 对象。
 * 用户补充要求会生成新版本；旧版本留在 briefHistory 和任务事件里。
 */
export interface TaskBrief {
  version: number
  createdAt: number
  updatedAt: number
  source: 'user' | 'model' | 'host' | 'host-draft'
  updatedBy?: 'user' | 'model' | 'host'
  goal: string
  title: string
  kind: TaskWorkKind
  deliverables: TaskDeliverable[]
  constraints: string[]
  nonGoals: string[]
  inputs: TaskBriefInput[]
  acceptance: TaskAcceptance[]
  assumptions: string[]
  /** 声明希望自动写入的范围；真正生效前必须由用户确认 taskGrant */
  writeScope: string[]
  /** 初始预算快照；模型不能通过修改契约延长预算 */
  budget?: Partial<AgentBudget>
  reviewRequired: boolean
}

export interface TaskBriefVersion {
  version: number
  at: number
  source: TaskBrief['source']
  reason?: string
  brief: TaskBrief
}

export type TaskAcceptanceStatus =
  | 'pending'
  | 'passed'
  | 'failed'
  | 'unverified'
  | 'disputed'
  | 'accepted_by_user'

export interface TaskAcceptanceResult {
  id: string
  description: string
  kind: TaskAcceptanceKind
  required: boolean
  status: TaskAcceptanceStatus
  detail?: string
  checkedAt?: number
  check?: VerificationCheckResult
}

export interface TaskDecision {
  id: string
  at: number
  choice: string
  reason: string
  alternatives: string[]
  /** 这条决定何时需要重新评估；没有则沿用至任务结束 */
  expiresAt?: number
  evidenceIds: string[]
}

export interface TaskAttempt {
  id: string
  at: number
  what: string
  outcome: 'success' | 'failed' | 'unknown'
  detail?: string
  evidenceIds: string[]
}

/**
 * 用户确认的一次任务范围授权：任务结束即失效。
 * 它不是模型可自行扩大的权限，只覆盖真实路径在 writeRoots 内、可备份撤销的写入。
 */
export interface TaskGrant {
  id: string
  grantedAt: number
  writeRoots: string[]
  allowExec: boolean
  /** allowExec 只放行这些确切命令（来自用户确认或宿主预检） */
  allowedCommands: string[]
  reason?: string
  expiresAt?: number
  revokedAt?: number
  revokeReason?: string
}

/** 一次审批绑定的具体效果；文件变了、目标变了就不能拿旧同意执行。 */
export interface TaskEffectBinding {
  id: string
  taskId: string
  tool: string
  kind: 'write' | 'delete' | 'move' | 'exec' | 'external'
  target?: string
  targets?: string[]
  beforeHash?: string | null
  /** 移动/重命名的源文件前像 */
  sourceHash?: string | null
  afterHash?: string
  preview?: string
  expiresAt?: number
  oneTime: true
}

export interface TaskDeliverableReport {
  id: string
  name: string
  path?: string
  format?: string
  required: boolean
  exists: boolean
  size?: number
  sha256?: string
  detail?: string
}

export interface TaskCompletionReport {
  generatedAt: number
  status: 'complete' | 'partial' | 'failed' | 'stopped'
  summary: string
  delivered: TaskDeliverableReport[]
  missing: string[]
  verified: string[]
  unverified: string[]
  assumptions: string[]
  unresolved: string[]
  nextSteps: string[]
}

export interface TaskReviewFinding {
  severity: 'blocking' | 'advisory'
  claim: string
  evidence?: string
}

export interface TaskReviewResult {
  id: string
  at: number
  passed: boolean
  findings: TaskReviewFinding[]
  /** 复核只看到契约、交付物和宿主记录的读取/执行清单，看不到执行者全部思路 */
  evidenceManifest: Array<{ tool: string; target?: string; ok?: boolean; detail?: string }>
  digest: string
  error?: string
  rebuttal?: string
  acceptedByUser?: boolean
}

export interface TaskContextManifest {
  round: number
  at: number
  messageCount: number
  approxTokens: number
  briefVersion?: number
  includesTaskFrame: boolean
  frameHash?: string
  toolNames: string[]
  readPaths: string[]
  digest: string
}

export interface TaskPreflight {
  collectedAt: number
  projectRoot: string
  projectTypes: string[]
  testCommands: Array<{ command: string; kind: string; source: string }>
  dataSources: Array<{
    path: string
    format: string
    headers?: string[]
    rows?: number
    sheets?: Array<{ name: string; rows: number; columns: number }>
    error?: string
  }>
  lastFailure?: { taskId?: string; summary: string }
  sources: string[]
  warnings: string[]
}

export interface TaskRecovery {
  scannedAt: number
  previousStatus: AgentTaskStatus
  action: 'auto_resume' | 'resume_pending' | 'unknown_effect' | 'manual' | 'skip'
  reason?: string
  unresolvedToolCalls?: Array<{
    callId: string
    tool: string
    risk: string
    outcome: 'applied' | 'not_applied' | 'unknown'
    detail?: string
  }>
  autoResume?: boolean
  resumedAt?: number
}

export type TaskWaitingReason =
  | 'answer'
  | 'approval'
  | 'budget'
  | 'context'
  | 'ui'
  | 'peer'
  | 'operation'
  | 'user'
  | 'unknown_effect'
  | 'contract'
  | 'review'
  | 'user_confirm'

export interface AgentTask {
  /** 任务/检查点格式版本，供后续迁移 */
  schemaVersion?: number
  id: string
  sessionId: string
  /** 任务回复对应的用户回合，随检查点保存。 */
  chatUserTurnId?: string
  goal: string
  plan: PlanStep[]
  status: AgentTaskStatus
  budget: AgentBudget
  usage: AgentUsage
  observations: Observation[]
  createdAt: number
  updatedAt: number
  /** 最终摘要 / 失败原因 */
  summary?: string
  /** 任务产生的文件（Artifacts） */
  artifacts?: string[]
  /** 任务所属智能体身份；旧任务迁移时回退主身份 */
  agentId: string
  /** 发起桌面：一键停止 / 隐藏的归属 */
  originDesktopKey: string
  /** 最近一次获得 UI 资格的桌面；可以不同于发起桌面 */
  uiDesktopKey?: string
  /** 父子任务关系；子任务继承父任务的发起桌面与身份 */
  parentTaskId?: string
  /** 对等智能体会话（session） */
  threadId?: string
  /** 正在由宿主内核等待的外部操作；等待期间模型循环可以休眠。 */
  waitingOperationIds?: string[]
  /** 完成时的结果验证；没有验证时为 unverified */
  verification?: TaskVerification
  /** 进程中断后待恢复；恢复成功后清除 */
  interrupted?: boolean
  /** 最近一次观察证据 id，便于任务卡/历史回看最后画面 */
  lastEvidenceId?: string
  /** 本任务登记过的资料引用（ref 在任务内稳定；压缩/恢复后仍保留） */
  citations?: MaterialCitation[]
  /** 进程中断时仍未回答/确认的交互；重启后恢复原交互界面，不伪造回答 */
  pendingInteractions?: PendingInteraction[]
  /** 任务来源，恢复时沿用（旧任务缺省按 chat 处理） */
  source?: 'chat' | 'automation' | 'watch' | 'im' | 'subagent' | 'peer' | 'mission' | 'notification' | 'code'
  /** 代码工作台绑定；恢复任务时沿用，不因重启放宽工具范围。 */
  codeWorkspace?: CodeWorkspaceBinding
  /** 任务由哪个界面发起：消息中心发起的 chat 任务把流式事件发回消息中心。 */
  originSurface?: 'chat' | 'messages'
  /** 是否允许自动观察/截图 */
  observe?: boolean
  /** 恢复时必须沿用的执行策略，避免中断后放宽权限或改变任务语义 */
  allowTools?: string[]
  denyTools?: string[]
  readOnly?: boolean
  noMemory?: boolean
  suppressNotify?: boolean
  silentDone?: boolean
  watchId?: string
  proactiveObserve?: boolean
  notifyBudget?: number
  /** 规则或反馈学习得到的时间窗：窗口外进入摘要队列 */
  notifyWindow?: ProactiveTimeWindow
  /** 反馈学习得到的置信度门槛；低于门槛进入摘要队列 */
  minConfidence?: number
  digestOnly?: boolean
  requireConfirm?: boolean
  automationConfirmPolicy?: AutomationConfirmPolicy
  deepPlan?: boolean
  nativeTools?: boolean
  quietHours?: ProactiveTimeWindow
  taskLabel?: string
  role?: string
  avatar?: string
  subagentId?: string
  maxMessages?: number
  delivery?: 'insert' | 'queue'
  /** 交付契约；简单问答可以没有 */
  brief?: TaskBrief
  briefVersion?: number
  /** 旧版本契约，用于回看“为什么改了要求”，不用于覆盖当前契约 */
  briefHistory?: TaskBriefVersion[]
  decisions?: TaskDecision[]
  attempts?: TaskAttempt[]
  /** 当前有效的任务级范围授权；任务结束后转入 grantHistory */
  grant?: TaskGrant
  grantHistory?: TaskGrant[]
  /** 任务当前在等什么（持久状态，不依赖窗口是否在线） */
  waitingReason?: TaskWaitingReason
  waitingMessage?: string
  completionReport?: TaskCompletionReport
  reviews?: TaskReviewResult[]
  /** 最近几轮模型实际看到的上下文清单 */
  contextManifests?: TaskContextManifest[]
  preflight?: TaskPreflight
  recovery?: TaskRecovery
  /** 宿主对当前契约必需验收项的最近结果 */
  acceptanceResults?: TaskAcceptanceResult[]
  /** 用户在工作过程中对同一任务的补充/纠正 */
  userCorrections?: string[]
}

export interface AgentUsage {
  rounds: number
  toolCalls: number
  promptTokens: number
  completionTokens: number
  costUsd: number
  webSearches: number
  webFetches: number
}

export interface ConfirmRequest {
  callId: string
  taskId: string
  tool: string
  title: string
  source: ToolSource
  risk: ToolRisk
  args: unknown
  /** 这次同意绑定的具体效果；执行前必须重新核对 */
  effect?: TaskEffectBinding
  /** 普通工具审批 / 任务范围授权 */
  purpose?: 'tool' | 'task_grant'
}

export const SAVE_SKILL_TOOL = 'save_skill'

export interface SkillDraft {
  name: string
  description: string
  body: string
}

export interface AskRequest {
  questionId: string
  taskId: string
  question: string
  options?: string[]
  allowFreeText?: boolean
}

/** 代码工作台任务绑定：root 是真实项目目录；mode 区分用户改动与自主演化。 */
export interface CodeWorkspaceBinding {
  root: string
  mode?: 'user' | 'evolution'
  /** 宿主是否已确认这一次写入 / 执行权限；未确认时代码工具只展示、不可用。 */
  authorized?: boolean
}

export interface AgentStartOptions {
  sessionId?: string
  /** 聊天浮层首次建档传 createdAt，消息中心传已写入的用户回合 id。 */
  chatSession?: { createdAt?: number; userTurnId?: string }
  source?: 'chat' | 'automation' | 'watch' | 'im' | 'subagent' | 'peer' | 'mission' | 'notification' | 'code'
  /** 代码工作台任务：只暴露内核代码能力包，并绑定到真实项目目录。 */
  codeWorkspace?: CodeWorkspaceBinding
  /** 仅消息中心的直接私聊使用：把 agent 任务事件发回消息中心，而不是某个身份的聊天浮层。 */
  originSurface?: 'chat' | 'messages'
  /** 任务所属身份；不传用主身份（自动化 / 关注 / IM 仍固定用主身份） */
  agentId?: string
  /** 发起桌面；不传时前台任务取当前指针桌面，系统任务记为 system */
  originDesktopKey?: string
  /**
   * 目标忙时的投递方式。对等消息默认插进来（insert）；
   * 聊天 / 代码任务传 queue 时排到当前任务之后，不互相拒绝。
   */
  delivery?: 'insert' | 'queue'
  /** 对等线程 id（由 Peer service 创建） */
  threadId?: string
  allowTools?: string[]
  denyTools?: string[]
  budget?: Partial<AgentBudget>
  readOnly?: boolean
  background?: boolean
  taskLabel?: string
  /** 是否自动观察/附上截图 */
  observe?: boolean
  /** 内部恢复路径：从外部操作唤醒时无需自动抓屏；下一次界面动作前仍会重新 observe。 */
  skipResumeObserve?: boolean
  /** 关闭记忆写入（临时对话） */
  noMemory?: boolean
  /** 当前回答会由语音朗读 / 实时语音说出，不再自动重复显示屏幕文字 */
  suppressScreenText?: boolean
  /** 子代理模式下父任务 id */
  parentTaskId?: string
  /** 子代理自身 id（用于宠物网和消息路由） */
  subagentId?: string
  /** 子代理可发送消息上限 */
  maxMessages?: number
  /** 子代理角色名 */
  role?: string
  /** 子代理形象 */
  avatar?: string
  /** 最近对话历史（仅文本） */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  /** 随首条用户消息一起交给模型的图片（data URL） */
  imageDataUrl?: string
  /** 用户用语音提问（非通话）：气泡标记语音来源，并按设置朗读回答 */
  fromVoice?: boolean
  /** 关注任务 / 自动化附加的安静时段 */
  quietHours?: ProactiveTimeWindow
  /** 规则或反馈学习得到的时间窗：窗口外进入摘要队列 */
  notifyWindow?: ProactiveTimeWindow
  /** 反馈学习得到的置信度门槛；低于门槛进入摘要队列 */
  minConfidence?: number
  /** 运行结束后不自动发完成通知 */
  silentDone?: boolean
  /** 模型协议覆盖（测试/探测用） */
  nativeTools?: boolean
  /** 任务允许的最大上下文，仅测试覆盖 */
  contextWindow?: number
  /** 不注册/不允许 notify_user（试运行、首次基线） */
  suppressNotify?: boolean
  /** 关注任务：通知记账与反馈归属 */
  watchId?: string
  /** 观察模式：notify_user 只记录候选，不打扰用户 */
  proactiveObserve?: boolean
  /** 本次运行最多发多少条提醒；超出后转入摘要队列 */
  notifyBudget?: number
  /** 提醒直接进入摘要队列，不立即系统通知 */
  digestOnly?: boolean
  /** 关注任务的执行模式：写入 / 执行 / 界面动作逐次请求确认 */
  requireConfirm?: boolean
  /** 自动化的工具确认策略，子任务和恢复任务沿用。 */
  automationConfirmPolicy?: AutomationConfirmPolicy
  /** 深度规划：首轮尝试启用 thinking（模型不支持时自动回退） */
  deepPlan?: boolean
  /** 附加给模型的上下文说明（如上次运行摘要、基线） */
  contextNote?: string
  /** 输入框里用 @ / 指令显式添加的参考资料（主进程负责读取与校验） */
  references?: ComposerReference[]
  /** 界面里显示的原文（如 /call 小美 …）；与发给模型的目标可以不同 */
  displayText?: string
  /** 调用方已经确定的契约（测试、基准或宿主 UI 可直接传入） */
  taskBrief?: Partial<TaskBrief>
  /** 用户在任务开始前确认的有限范围授权 */
  taskGrant?: {
    writeRoots: string[]
    allowExec?: boolean
    allowedCommands?: string[]
    reason?: string
  }
  /** 强制要求独立只读复核 */
  requireReview?: boolean
}

/** `agent:start` 直接拒绝（或排队）时，告诉界面是谁占着这个身份。 */
export interface AgentStartBusy {
  taskId: string
  source?: string
  goal: string
}

/**
 * 启动任务的结果：
 * - taskId 有值且没有 queued：任务已开始（或恢复）；
 * - taskId 有值且 queued=true：已排到当前任务之后，启动时再发 agent:start；
 * - taskId 为空且 busy 有值：身份正在别处执行，界面可以选择排队 / 打断 / 取消。
 */
export interface AgentStartResult {
  taskId: string
  error?: string
  queued?: boolean
  position?: number
  busy?: AgentStartBusy
}

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

/* ---------------------------- Memory ---------------------------- */

export type { MemoryKind, MemoryRecord, MemoryScope, MemorySearchOpts } from '../../vendor/zhiliao-core/src/types'

/** 子智能体等暂存写入：确认前不是长期记忆。 */
export interface MemoryCandidate {
  id: string
  agentId: string
  kind: MemoryKind
  scope: MemoryScope
  scopeKey?: string
  content: string
  tags: string[]
  importance: number
  confidence: number
  source: string
  sourceTaskId?: string
  parentTaskId?: string
  createdAt: number
  status: 'pending' | 'accepted' | 'dismissed'
  decidedAt?: number
  decidedBy?: string
  acceptedRecordId?: string
  decisionNote?: string
  /** add：新增记忆；merge：合并进 targetMemoryId；forget：建议让 targetMemoryId 失效。 */
  action?: 'add' | 'merge' | 'forget'
  targetMemoryId?: string
}

/** 可撤销的共享活链接：读取时始终取所有者的当前版本。 */
export interface MemoryShare {
  id: string
  memoryId: string
  ownerAgentId: string
  granteeAgentId: string
  access: 'read'
  note?: string
  createdAt: number
  createdBy?: string
  expiresAt?: number
  revokedAt?: number
  revokedBy?: string
  memoryContent?: string
  memoryKind?: MemoryKind
  memoryVersion?: number
  active?: boolean
}

/** 某个记忆的历史版本（含当前版本，current=true 时 content 为当前值）。 */
export interface MemoryVersion {
  memoryId: string
  version: number
  current: boolean
  changedBy?: string
  taskId?: string
  reason?: string
  createdAt: number
  content: string
  tags: string[]
}

/* ---------------------------- Skills ---------------------------- */

export interface ReviewCandidate {
  id: string
  taskId: string
  /** 这条教训属于哪个身份；接受后只写进该身份自己的长期记忆。 */
  agentId?: string
  goal: string
  lesson: string
  evidence?: string
  kind: 'failure' | 'critic' | 'preference'
  /** 只有能归因到具体层的失败才生成教训；偏好候选不带失败层 */
  failureLayer?: 'task_environment' | 'context' | 'plan' | 'tool' | 'acceptance' | 'permission'
  /** 偏好候选建议的作用范围 */
  scope?: 'global' | 'agent'
  createdAt: number
}

export interface PreferenceRuleVersion {
  version: number
  text: string
  updatedAt: number
  reason?: string
  sourceTaskIds: string[]
}

export interface PreferenceRule {
  id: string
  agentId?: string
  scope: 'global' | 'agent'
  text: string
  active: boolean
  version: number
  createdAt: number
  updatedAt: number
  reason?: string
  sourceTaskIds: string[]
  history: PreferenceRuleVersion[]
}

export interface MaterialSource {
  kind: 'file' | 'web' | 'text'
  path?: string
  url?: string
}

export interface MaterialChunk {
  id: string
  ordinal: number
  /** 该块所属的不可变快照 */
  snapshotId?: string
  /** 标题路径（从一级标题到当前章节） */
  headingPath?: string[]
  /** 块在归一化快照正文中的字符区间，用于原文定位 */
  charStart?: number
  charEnd?: number
  heading?: string
  text: string
}

/** 资料的不可变版本；刷新产生新快照，旧引用仍指向旧快照。 */
export interface MaterialSnapshot {
  id: string
  materialId: string
  contentHash: string
  createdAt: number
  sourceUpdatedAt?: number
  extractor: string
  extractorVersion: number
  chars: number
  chunkCount: number
  metadata?: { title?: string; pages?: number; license?: string }
}

export interface MaterialMeta {
  id: string
  title: string
  source: MaterialSource
  ownerAgentId?: string
  tags: string[]
  enabled: boolean
  contentHash: string
  chars: number
  chunkCount: number
  /** 最新快照；旧快照仍可通过 citation 的 snapshotId 核对 */
  latestSnapshotId?: string
  snapshotCount?: number
  status?: 'ready' | 'failed' | 'stale'
  createdAt: number
  updatedAt: number
}

export interface MaterialSearchHit {
  materialId: string
  snapshotId?: string
  chunkId: string
  title: string
  heading?: string
  headingPath?: string[]
  charStart?: number
  charEnd?: number
  snippet: string
  score: number
  source?: MaterialSource
  snapshotCreatedAt?: number
}

/** 任务内的结构化资料引用；卡片的 excerpt 是引用当时的摘录。 */
export interface MaterialCitation {
  ref: string
  materialId: string
  snapshotId: string
  title: string
  source: MaterialSource
  chunkId?: string
  heading?: string
  headingPath?: string[]
  charStart?: number
  charEnd?: number
  excerpt: string
  checkedAt: number
  snapshotCreatedAt?: number
}

export type MaterialCitationState = 'current' | 'outdated' | 'missing' | 'disabled'

export interface MaterialCitationStatus {
  state: MaterialCitationState
  materialExists: boolean
  snapshotExists: boolean
  latestSnapshotId?: string
  latestCreatedAt?: number
  currentTitle?: string
  snapshotCreatedAt?: number
}

export interface MaterialCitationDetail {
  ok: boolean
  status?: MaterialCitationStatus
  text?: string
  snapshotId?: string
  snapshotCreatedAt?: number
  source?: MaterialSource
  error?: string
}

/** 进程中断时仍等待用户回答/确认的交互，重启恢复时按这个形状重新显示。 */
export interface PendingInteraction {
  kind: 'ask' | 'confirm'
  /** ask 用 questionId；confirm 用 callId */
  id: string
  createdAt: number
  question?: string
  options?: string[]
  allowFreeText?: boolean
  tool?: string
  title?: string
  source?: ToolSource
  risk?: ToolRisk
  args?: unknown
  effect?: TaskEffectBinding
  purpose?: 'tool' | 'task_grant'
}

export interface EvidenceSummary {
  id: string
  taskId: string
  createdAt: number
  app?: string
  title?: string
  round?: number
  hasImage: boolean
  treePreview?: string
}

export interface SkillCandidate {
  id: string
  name: string
  description: string
  body: string
  taskId: string
  goal: string
  createdAt: number
}

/* ---------------------------- Subagents ---------------------------- */

/** 子代理可选形象 id（与 renderer 的 AVATARS 保持一致，不含主宠物「知了」）。 */
export const SUBAGENT_AVATAR_IDS = [
  'xiaoyi',
  'xiaoqing',
  'xiaopiao',
  'xiaohu',
  'xiaosong',
  'xiaomi',
  'xiaozhu',
  'xiaoying',
  'xiaobian',
  'xiaofu',
  'xiaoge',
  'xiaoxiao',
  'xiaogui',
  'xiaoying2',
  'xiaotang'
] as const

export interface SubagentSpec {
  title: string
  taskLabel: string
  instructions: string
  mode: 'research' | 'review' | 'worker'
  tools?: string[]
  budget?: Partial<AgentBudget>
  includeMemory?: boolean
  avatar?: string
  allowPeerMessages?: boolean
}

export interface SubagentResult {
  ok: boolean
  summary: string
  findings: Array<{ claim: string; evidence?: string }>
  files?: string[]
  usage: {
    rounds: number
    toolCalls: number
    promptTokens: number
    completionTokens: number
  }
  error?: string
}

/* ---------------------------- Proactive ---------------------------- */

export type WatchTrigger =
  | { type: 'schedule'; cron: string }
  | { type: 'interval'; everyMs: number }
  | { type: 'manual' }
  | { type: 'app'; app: string; event?: 'activate' | 'launch' }
  | { type: 'file'; path: string }
  | { type: 'web'; url: string; everyMs?: number }
  | { type: 'mcp'; tool: string; args?: Record<string, unknown>; everyMs?: number }
  | { type: 'calendar'; calendar?: string; lookaheadMs?: number; everyMs?: number }
  | {
      type: 'mail'
      mailbox?: string
      fromContains?: string
      subjectContains?: string
      everyMs?: number
    }
  | { type: 'clipboard'; contains?: string; everyMs?: number }
  | { type: 'window'; app?: string; titleContains?: string; everyMs?: number }
  | { type: 'im'; channelId?: string; chatId?: string; chatType?: 'group' | 'private'; contains?: string }
  | { type: 'once'; at: number }

/** 关注任务的自治级别：观察只记录候选，通知只读，执行可在确认下调用写入工具 */
export type WatchAutonomy = 'observe' | 'notify' | 'act'

/** watch 是持续关注；commitment 是从对话里记下的、到点要跟进的承诺 */
export type WatchKind = 'watch' | 'commitment'

/** 主动打扰时间窗；days 使用 0=周日 … 6=周六，缺省每天 */
export interface ProactiveTimeWindow {
  from: string
  to: string
  days?: number[]
}

/** 从反馈里学到的任务级约束；运行时叠加在显式配置之上 */
export interface WatchLearned {
  minConfidence?: number
  allowedHours?: { from: string; to: string }
  allowedDays?: number[]
  maxPerDay?: number
  updatedAt: number
  reason?: string
}

export interface GoalReview {
  ts: number
  summary: string
  progress?: number
  kind?: 'review' | 'commitment' | 'status'
}

/** 长期目标：把零散的关注任务与承诺聚在一起，并在每日简报里分组 */
export interface ProactiveGoal {
  id: string
  name: string
  description?: string
  status: 'active' | 'paused' | 'waiting' | 'done' | 'abandoned'
  /** 0~100；没有手动设置时，会按承诺完成比例自动回写 */
  progress?: number
  reviews?: GoalReview[]
  completedCommitments?: number
  deadline?: number
  createdAt: number
  updatedAt: number
}

export interface WatchRun {
  ts: number
  taskId?: string
  status: 'done' | 'failed' | 'paused' | 'stopped' | 'timeout'
  outcome: 'baseline' | 'observed' | 'notified' | 'quiet' | 'failed' | 'paused'
  summary?: string
  durationMs?: number
  trigger?: string
  notifications?: number
  /** 这次运行是不是停机/睡眠后对错过计划的补跑 */
  catchUp?: boolean
}

export interface WatchHealth {
  consecutiveFailures: number
  lastSuccessAt?: number
  autoPausedAt?: number
  autoPauseReason?: string
}

export interface WatchStats {
  useful: number
  notUseful: number
  consecutiveNotUseful: number
  notifications: number
  lastFeedbackAt?: number
}

export interface Watch {
  id: string
  name: string
  enabled: boolean
  goal: string
  trigger: WatchTrigger
  allowTools: string[]
  notify: 'important-only' | 'always' | 'digest'
  quietHours?: ProactiveTimeWindow
  digestAt?: string
  firstRun: 'silent-baseline' | 'notify'
  /** 缺省按 notify：兼容旧版本创建的任务 */
  autonomy?: WatchAutonomy
  /** 缺省 watch；commitment 会从对话中的承诺产生 */
  kind?: WatchKind
  /** 所属长期目标 */
  goalId?: string
  /** 承诺的截止时间（可选） */
  dueAt?: number
  /** 每个自然日最多立即提醒的次数；超出进入摘要队列 */
  maxPerDay?: number
  lastRun?: { ts: number; ok: boolean; taskId?: string; summary?: string }
  /** 以下为运行时从调度状态合并的只读字段 */
  nextRunAt?: number
  health?: WatchHealth
  stats?: WatchStats
  runs?: WatchRun[]
  /** 从反馈自动学出的提醒约束 */
  learned?: WatchLearned
}

export type NotificationStatus = 'new' | 'seen' | 'done' | 'dismissed' | 'snoozed' | 'candidate'

export interface NotificationAction {
  id: string
  label: string
  kind:
    | 'open'
    | 'complete'
    | 'dismiss'
    | 'snooze'
    /** 以这条提醒为上下文启动一个智能体任务 */
    | 'act'
    /** 承诺候选的确认 / 忽略 */
    | 'confirm-commitment'
    | 'reject-commitment'
  url?: string
}

export interface AppNotification {
  id: string
  ts: number
  title: string
  summary?: string
  reason?: string
  priority?: 'low' | 'normal' | 'high'
  source?: string
  /** 给人看的来源名，例如「每日新闻」「健身记录」；没有时界面按 source 归类 */
  sourceName?: string
  url?: string
  dedupeKey?: string
  kind?: 'watch' | 'task' | 'budget' | 'ask' | 'system' | 'commitment' | 'feed'
  read?: boolean
  /** 新模型使用 status；read 仅为旧数据兼容保留 */
  status?: NotificationStatus
  actions?: NotificationAction[]
  /** 需要用户决定的具体问题（一问一件事） */
  question?: string
  /** ask 通知的类型：确认副作用 / 回答任务问题 */
  askType?: 'confirm' | 'question'
  questionId?: string
  callId?: string
  options?: string[]
  allowFreeText?: boolean
  /** 依据：为什么此刻值得打扰用户 */
  evidence?: string
  confidence?: number
  watchId?: string
  taskId?: string
  agentId?: string
  /** 承诺候选 */
  commitmentId?: string
  /** 用户点击「让他去做」后启动的任务 */
  startedTaskId?: string
  feedback?: 'useful' | 'not-useful'
  snoozedUntil?: number
  /** 用户处理这条提醒（完成 / 忽略 / 反馈）的时间，用于计算从提醒到处理的时长 */
  resolvedAt?: number
  /** 观察模式下记录的候选，不等于已通知 */
  observed?: boolean
  /** 只写收件箱、不发系统通知与 IM（安静摘要） */
  silent?: boolean
  /** @deprecated 旧版按智能体分收件箱留下的字段；现在只保留用户收件箱，读取时隐藏 */
  recipient?: string
  /** 进入摘要队列的原因 */
  queuedReason?: 'quiet' | 'digest' | 'budget' | 'window' | 'threshold'
  /** 每日简报生成的那条通知，点击可以直接打开对应的简报 */
  briefingId?: string
}

/** 每日简报里的一条事项；notification 类型对应收件箱里的一条提醒 */
export type BriefingItemKind = 'notification' | 'commitment' | 'deadline'

export interface BriefingItem {
  kind: BriefingItemKind
  /** 简报内稳定的条目 id：通知 id、关注任务 id 或目标 id */
  id: string
  /** 对应收件箱里的提醒；承诺和目标截止没有 */
  notificationId?: string
  title: string
  summary?: string
  reason?: string
  question?: string
  priority?: 'low' | 'normal' | 'high'
  source?: string
  sourceName?: string
  url?: string
  watchId?: string
  watchName?: string
  goalId?: string
  ts?: number
  dueAt?: number
  overdue?: boolean
  /** 生成简报时的状态快照，界面会再用收件箱的最新状态覆盖 */
  status?: NotificationStatus
}

export interface BriefingGroup {
  heading: string
  items: BriefingItem[]
}

/** 一份已经生成并保存下来的每日简报，用于「今日」页和历史回看 */
export interface DailyBriefing {
  id: string
  ts: number
  /** 生成本地日期 YYYY-MM-DD */
  dateKey: string
  /** 同一天、同一窗口只生成一次 */
  windowKey: string
  windowAt: string
  windowLabel: string
  groupBy: 'goal' | 'watch' | 'flat'
  title: string
  summary: string
  count: number
  quiet?: boolean
  /** 错过后补发 */
  catchUp?: boolean
  read?: boolean
  /** 对应的收件箱提醒（摘要通知） */
  notificationId?: string
  groups: BriefingGroup[]
}

/** 对话里识别出的待确认承诺；用户确认前不会创建关注任务 */
export interface CommitmentCandidate {
  id: string
  what: string
  promisedTo?: string
  dueAt: number
  checkAt: number
  goalId?: string
  autonomy: 'observe' | 'notify'
  status: 'pending' | 'confirmed' | 'rejected'
  createdAt: number
  updatedAt: number
  watchId?: string
  notificationId?: string
}

export type ProactivePolicySource = 'chat' | 'im' | 'watch' | 'automation' | 'system'

/**
 * 可编辑的主动规则：匹配一组关注任务 / 触发来源 / 智能体身份，
 * 决定是否允许触发、是否自动接受、提醒时间、自治级别与审批要求。
 */
export interface ProactivePolicyRule {
  id: string
  name: string
  enabled: boolean
  priority: number
  match: {
    watchId?: string
    kind?: WatchKind
    triggerType?: WatchTrigger['type']
    source?: ProactivePolicySource
    agentId?: string
  }
  action: {
    /** false 表示禁止匹配到的任务触发 */
    allowTrigger?: boolean
    /** 自动接受来自匹配来源的承诺候选与推断任务 */
    autoAccept?: boolean
    autonomy?: WatchAutonomy
    notify?: Watch['notify']
    maxPerDay?: number
    /** 允许打扰的时间窗；其他时间进入摘要队列 */
    disturbHours?: ProactiveTimeWindow
    /** 有副作用的动作必须逐次确认 */
    requireApproval?: boolean
  }
  updatedAt: number
}

export interface ProactivePolicyStore {
  rules: ProactivePolicyRule[]
  updatedAt: number
}

export interface WatchMetricRow {
  watchId: string
  name: string
  useful: number
  notUseful: number
  autoPaused: boolean
  immediatePerDay: number
  queued: number
}

export interface ProactiveMetrics {
  since: number
  days: number
  notifications: number
  immediate: number
  queued: number
  candidates: number
  useful: number
  notUseful: number
  usefulRate: number
  dismissed: number
  done: number
  ignoreRate: number
  autoPaused: number
  watched: number
  autoPauseRate: number
  catchUpRuns: number
  catchUpSuccess: number
  catchUpSuccessRate: number
  avgResponseMs?: number
  perWatch: WatchMetricRow[]
}

/* ---------------------------- Automations ---------------------------- */

export type AutomationTrigger =
  | { type: 'schedule'; cron: string }
  | { type: 'interval'; everyMs: number }
  | { type: 'manual' }
  | { type: 'app'; app: string; event: 'activate' | 'launch' }
  | { type: 'hotkey'; accelerator: string }

export type AutomationConfirmPolicy = 'block' | 'notify' | 'preapproved'

export interface Automation {
  id: string
  name: string
  enabled: boolean
  trigger: AutomationTrigger
  goal: string
  skill?: string
  allowTools: string[]
  confirmPolicy: AutomationConfirmPolicy
  budget: Partial<AgentBudget>
  workspace?: string
  notify: 'always' | 'failures-only' | 'off'
  quietHours?: { from: string; to: string }
  /** 只预览计划，不产生副作用 */
  dryRun?: boolean
  lastRun?: { ts: number; status: string; taskId: string }
}

/* ---------------------------- IM Channels ---------------------------- */

export interface ChannelDeliver {
  watch: boolean
  task: boolean
  budget: boolean
  ask: boolean
}

export interface ChannelConfig {
  id: string
  enabled: boolean
  pairedChats: string[]
  deliver: ChannelDeliver
  tokenRef?: string
  readOnlyRemote?: boolean
}

export interface InboundMessage {
  channelId: string
  chatId: string
  userId: string
  messageId: string
  text: string
  /** 渠道发来的图片（data URL） */
  image?: string
  ts: number
  actionId?: string
  chatType?: 'private' | 'group'
}

export interface OutboundMessage {
  text: string
  /** 随回复发送的图片（data URL）；由支持图片的渠道决定如何发送 */
  images?: string[]
  actions?: Array<{ id: string; label: string }>
  replyTo?: string
}

export interface PendingPrompt {
  id: string
  kind: 'budget' | 'ask' | 'confirm' | 'notification'
  taskId?: string
  text: string
  options?: Array<{ id: string; label: string }>
  createdAt: number
  resolved?: boolean
}

/* ---------------------------- Pet stage ---------------------------- */

export interface StageMessage {
  from: string
  to: string
  kind: string
  preview: string
  ts: number
}

export interface StageSubagent {
  subagentId: string
  parentId: string
  /** 父任务所属身份与桌面；子智能体舞台只在父任务所在桌面出现 */
  agentId?: string
  desktopKey?: string
  role: string
  avatar: string
  title: string
  taskLabel: string
  state: 'spawning' | 'working' | 'waiting' | 'message' | 'done' | 'failed' | 'stopped'
  label?: string
  tool?: string
  step?: number
}

/** 舞台当前锚定的父身份；渲染层用它决定中心节点的形象，不再固定显示知了 */
export interface StageAnchor {
  agentId: string
  name: string
  avatar: string
  color: string
}
