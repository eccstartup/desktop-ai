/**
 * 外部长操作与等待唤醒的共享契约。
 *
 * 这些对象只描述事实和事件，不包含定时器、网络请求或模型调用。
 * 一个操作属于某个任务，但它的等待时间不占用模型循环。
 */

export type OperationStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'

export type OperationWakeReason =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'stalled'
  | 'deadline'
  | 'attention'

export interface OperationResult {
  summary?: string
  output?: string
  artifacts?: string[]
  url?: string
}

export interface OperationSourceRef {
  scriptId?: string
  externalId?: string
}

export interface ExternalOperation {
  id: string
  taskId: string
  agentId?: string
  kind: string
  provider?: string
  label: string
  /** 提交时写清怎样算成功，供宿主验证，而不是每次让模型重问。 */
  completionContract?: string
  sourceRef?: OperationSourceRef
  status: OperationStatus
  progress?: number
  message?: string
  result?: OperationResult
  error?: string
  createdAt: number
  startedAt: number
  updatedAt: number
  completedAt?: number
  expectedDurationMs?: number
  deadlineAt?: number
  stallAfterMs?: number
  lastProgressAt: number
  lastCheckedAt?: number
  checkCount: number
  consecutiveCheckFailures: number
  lastCheckError?: string
  checkIntervalMs: number
  maxCheckIntervalMs: number
  nextCheckDelayMs?: number
  nextCheckAt?: number
  /** 事实版本；仅在状态、进度、结果等真正变化时递增。 */
  version: number
  maxWakeups: number
  wakeCount: number
  lastWakeAt?: number
  terminalHandledVersion?: number
  attentionHandledVersion?: number
  stalledAt?: number
  stallHandled?: boolean
  deadlineHandled?: boolean
}

export interface OperationObservation {
  status?: OperationStatus
  progress?: number
  message?: string
  result?: OperationResult
  error?: string
}

export interface OperationWake {
  operationId: string
  taskId: string
  reason: OperationWakeReason
  version: number
  createdAt: number
}

export interface ExternalOperationInput {
  taskId: string
  agentId?: string
  kind: string
  provider?: string
  label: string
  completionContract?: string
  sourceRef?: OperationSourceRef
  expectedDurationMs?: number
  deadlineAt?: number
  stallAfterMs?: number
  checkIntervalMs?: number
  maxCheckIntervalMs?: number
  maxWakeups?: number
}
