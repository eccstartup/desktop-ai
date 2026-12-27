import type { TaskVerification } from './agent'

/**
 * 协作任务（Mission）是独立的一等对象：
 * - 它不是消息线程，消息 / 备注只是协作过程中的记录；
 * - 它也不是单个运行时任务，而是由多个智能体子任务按依赖关系组成的任务树。
 *
 * 生命周期由宿主确定性调度器推进，不依赖模型之间互相唤醒。
 */
export type MissionStatus =
  | 'pending'
  | 'running'
  | 'verifying'
  | 'awaiting_approval'
  | 'paused'
  | 'needs_user'
  | 'completed'
  | 'failed'
  | 'stopped'

export type MissionSubtaskStatus = 'pending' | 'running' | 'done' | 'failed' | 'stopped'

export const MISSION_TERMINAL_STATUSES: MissionStatus[] = ['completed', 'failed', 'stopped']

export function isMissionTerminal(status: MissionStatus): boolean {
  return MISSION_TERMINAL_STATUSES.includes(status)
}

export function isMissionActive(status: MissionStatus): boolean {
  return !isMissionTerminal(status)
}

export const MISSION_STATUS_LABELS: Record<MissionStatus, string> = {
  pending: '待启动',
  running: '执行中',
  verifying: '验收中',
  awaiting_approval: '待你确认',
  paused: '已暂停',
  needs_user: '需要你处理',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止'
}

export const MISSION_SUBTASK_STATUS_LABELS: Record<MissionSubtaskStatus, string> = {
  pending: '待执行',
  running: '执行中',
  done: '已完成',
  failed: '失败',
  stopped: '已停止'
}

/**
 * 宿主可直接验证的验收检查。文本验收条件（acceptanceCriteria）由汇总智能体 / 用户核对；
 * 这里的机器检查用于把“任务结束”与“目标被验收”分开，失败时不会假装完成。
 * check 的 path / artifactName 均限定在任务共享目录或共享产物内。
 */
export type MissionCheckType =
  | 'file_exists'
  | 'file_not_exists'
  | 'file_contains'
  | 'file_not_contains'
  | 'artifact_exists'
  | 'artifact_contains'

export interface MissionCheck {
  id: string
  type: MissionCheckType
  /** 相对任务共享目录的路径，例如 final-report.md 或 artifacts/xxx */
  path?: string
  /** 共享产物的名称；不填版本时检查最新版本 */
  artifactName?: string
  /** file_contains / file_not_contains / artifact_contains 使用的文本 */
  text?: string
  ignoreCase?: boolean
}

export interface MissionCheckResult {
  checkId: string
  type: MissionCheckType
  ok: boolean
  detail: string
  checkedAt: number
}

export interface MissionSubtask {
  id: string
  title: string
  instructions: string
  assigneeAgentId: string
  /** 依赖的子任务；全部 done 后才可派发 */
  dependencyIds: string[]
  /**
   * orchestrator = 只指定负责人时由宿主自动创建的统筹子任务；
   * finalizer = 全部普通子任务结束后由宿主自动创建的汇总验收子任务。
   * 两者都由宿主维护，不能当普通子任务删除或改写。
   */
  role?: 'orchestrator' | 'finalizer'
  status: MissionSubtaskStatus
  /** 已经失败的次数（暂停 / 停止不算失败） */
  attempts: number
  /** 最近一次 / 当前尝试序号，从 1 开始 */
  attempt: number
  maxAttempts?: number
  taskId?: string
  startedAt?: number
  finishedAt?: number
  summary?: string
  error?: string
  /** 失败后给下一次尝试的反馈（验收失败 / 用户退回意见） */
  feedback?: string
  /** 通过任务共享产物工具发布、且由该子任务负责的产物 id */
  artifactIds: string[]
  /** 运行时任务在智能体私有工作区里产出的路径（只作记录，不等于已交接） */
  taskArtifacts?: string[]
  verification?: TaskVerification
  createdAt: number
  updatedAt: number
}

export interface MissionBudget {
  /** 同时执行的子任务上限 */
  maxParallel: number
  /** 整项任务最多派发多少次智能体运行；0 = 不限 */
  maxAgentRuns: number
  /** 每个子任务默认最多尝试次数（含首次） */
  maxAttemptsPerSubtask: number
  /** 整项任务活跃执行时间上限；0 = 不限。暂停期间不计入 */
  maxWallMs: number
  /** 整项任务累计模型费用上限（美元）；0 = 不限 */
  maxCostUsd: number
  /** 绝对截止时间（毫秒时间戳）；不填 = 不限 */
  deadlineAt?: number
}

export interface MissionUsage {
  agentRuns: number
  doneSubtasks: number
  failedSubtasks: number
  rounds: number
  toolCalls: number
  promptTokens: number
  completionTokens: number
  costUsd: number
}

export type MissionEventType =
  | 'created'
  | 'started'
  | 'paused'
  | 'resumed'
  | 'stopped'
  | 'subtask_dispatched'
  | 'subtask_done'
  | 'subtask_failed'
  | 'subtask_retry_scheduled'
  | 'finalizing'
  | 'checks_passed'
  | 'checks_failed'
  | 'awaiting_approval'
  | 'approved'
  | 'revision_requested'
  | 'completed'
  | 'failed'
  | 'needs_user'
  | 'late_completion'
  | 'note'
  | 'artifact_published'
  | 'artifact_attached'
  | 'budget_updated'
  | 'updated'
  | 'recovered'

export interface MissionEvent {
  id: string
  ts: number
  type: MissionEventType
  message: string
  actor?: string
  subtaskId?: string
}

export interface MissionArtifact {
  id: string
  /** 逻辑文件名；同名再次发布会形成新的 version，而不是覆盖旧产物 */
  name: string
  version: number
  kind: 'file' | 'report'
  /** 相对任务共享目录的路径 */
  relativePath: string
  publisher: string
  subtaskId?: string
  bytes: number
  sha256: string
  note?: string
  createdAt: number
}

export interface MissionNote {
  id: string
  from: string
  text: string
  ts: number
  subtaskId?: string
}

export interface MissionLateCompletion {
  ts: number
  subtaskId?: string
  taskId: string
  status: string
  summary?: string
}

export interface Mission {
  id: string
  title: string
  goal: string
  /** 负责人 / 汇总者。最终汇总子任务默认派给 TA */
  ownerAgentId: string
  participantAgentIds: string[]
  /** user 或创建它的智能体 id */
  createdBy: string
  originDesktopKey: string
  status: MissionStatus
  subtasks: MissionSubtask[]
  acceptanceCriteria: string[]
  checks: MissionCheck[]
  checkResults?: MissionCheckResult[]
  /** 所有普通子任务完成后自动创建汇总与验收子任务 */
  autoFinalize: boolean
  /** 自动验收通过后仍需用户确认才能进入 completed */
  requireUserApproval: boolean
  finalizerSubtaskId?: string
  budget: MissionBudget
  usage: MissionUsage
  startedAt?: number
  pausedAt?: number
  pausedAccumMs: number
  finishedAt?: number
  approvedAt?: number
  approvedBy?: string
  revisionCount: number
  /** 如果没有显式子任务，调度器自动创建的根执行子任务 */
  rootSubtaskCreated: boolean
  finalReport?: string
  finalReportPath?: string
  needsUserReason?: string
  failureReason?: string
  stopReason?: string
  lastSchedulerNote?: string
  artifacts: MissionArtifact[]
  notes: MissionNote[]
  events: MissionEvent[]
  lateCompletions: MissionLateCompletion[]
  createdAt: number
  updatedAt: number
}

/** 带本地共享目录的视图，仅主进程生成后返回给界面。 */
export interface MissionView extends Mission {
  sharedDir: string
}

/** 任务列表只需要轻量摘要；完整的事件 / 备注 / 产物通过 missionGet 按需加载。 */
export interface MissionSummary {
  id: string
  title: string
  goal: string
  status: MissionStatus
  ownerAgentId: string
  participantAgentIds: string[]
  createdAt: number
  updatedAt: number
  startedAt?: number
  finishedAt?: number
  subtaskTotal: number
  subtaskDone: number
  subtaskFailed: number
  subtaskRunning: number
  subtaskPending: number
  needsUserReason?: string
  failureReason?: string
  requireUserApproval: boolean
}

export interface MissionSnapshot {
  missions: MissionSummary[]
  generatedAt: number
}

export interface MissionOpenTarget {
  missionId?: string
}

export interface MissionSubtaskInput {
  /** 仅在创建任务的同一次请求里用于被其他子任务通过 dependsOn 引用 */
  key?: string
  dependsOn?: string[]
  title: string
  instructions: string
  assigneeAgentId: string
  dependencyIds?: string[]
  maxAttempts?: number
}

export interface MissionCreateInput {
  title: string
  goal: string
  ownerAgentId: string
  participantAgentIds?: string[]
  subtasks?: MissionSubtaskInput[]
  acceptanceCriteria?: string[]
  checks?: Array<Omit<MissionCheck, 'id'> & { id?: string }>
  autoFinalize?: boolean
  requireUserApproval?: boolean
  budget?: Partial<MissionBudget>
  /** UI 缺省只创建不启动；智能体工具缺省创建后立即启动 */
  startImmediately?: boolean
  originDesktopKey?: string
}

export interface MissionSubtaskUpdateInput {
  title?: string
  instructions?: string
  assigneeAgentId?: string
  dependencyIds?: string[]
  maxAttempts?: number
}

export interface MissionUpdateInput {
  title?: string
  goal?: string
  ownerAgentId?: string
  participantAgentIds?: string[]
  acceptanceCriteria?: string[]
  checks?: Array<Omit<MissionCheck, 'id'> & { id?: string }>
  autoFinalize?: boolean
  requireUserApproval?: boolean
  budget?: Partial<MissionBudget>
}

export interface MissionRetryInput {
  subtaskIds?: string[]
  note?: string
}

export interface MissionActionResult {
  ok: boolean
  mission?: MissionView
  error?: string
}
