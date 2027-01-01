import type { AgentStep, AgentStepResult, ScreenMap, StoredTurn } from '../../../shared/types'
import type { AgentTask, MaterialCitation, PlanStep, TaskBrief, TaskCompletionReport, TaskVerification } from '../../../shared/agent'
import type { ComposerReference } from '../../../shared/composer'
import type { ExternalOperation } from '../../../shared/operations'

export interface Msg {
  id: string
  role: 'user' | 'assistant'
  text: string
  ts?: number
  image?: string
  hasImage?: boolean
  /** 发送时输入框里显式添加的参考资料；文件会显示在用户气泡里并可点击预览 */
  references?: ComposerReference[]
  note?: string
  fromVoice?: boolean
  /** 语音通话里被打断：只把 spoken（真正念出来的部分）带进下一轮上下文 */
  interrupted?: boolean
  /** 真正被念出来的文字；没被打断的回答不设置 */
  spoken?: string
  error?: string
  pending?: boolean
  /** 当前任务这一轮开始的时间（用于思考过程的用时显示） */
  startedAt?: number
  /** 任务结束时的总用时；重启恢复的旧回合没有这个值 */
  elapsedMs?: number
  usage?: { costUsd: number; promptTokens: number; completionTokens: number }
  /** 模型给的操作计划（需要用户点确认） */
  plan?: AgentStep[]
  map?: ScreenMap
  /** 这次截图对应的无障碍快照 token */
  token?: string
  /** 界面元素 id → 标题，用来把「#12」翻译成人话 */
  nodeTitles?: Record<number, string>
  /** 用户当时的原话，复核用 */
  goal?: string
  /** 执行结果 */
  results?: AgentStepResult[]
  /** 主进程 Runtime 的计划步骤 */
  agentPlan?: PlanStep[]
  /** 工具时间线 */
  tools?: Array<{
    callId: string
    name: string
    title?: string
    source?: string
    risk?: string
    args?: unknown
    ok?: boolean
    output?: string
    error?: string
    pending: boolean
  }>
  /** 上下文压缩提示 */
  compaction?: string
  /** 联网来源 */
  sources?: Array<{ id: number; title: string; url: string; date?: string; siteName?: string }>
  /** 任务状态 */
  taskStatus?: string
  /** 宿主正在等待的外部长操作；由内核事件更新，不需要模型参与 */
  waitingOperations?: ExternalOperation[]
  /** 任务产物文件 */
  artifacts?: string[]
  /** Agent 回复附带的图片 */
  images?: string[]
  /** 完成条件验证结果 */
  verification?: TaskVerification
  /** 当前任务的契约与完成报告（任务卡只读持久状态） */
  brief?: TaskBrief
  completionReport?: TaskCompletionReport
  waitingReason?: string
  waitingMessage?: string
  /** 最后一条观察证据，可点开查看当时画面 */
  evidenceId?: string
  evidenceImage?: string
  /** Agent 任务 id（用于打开完整视觉历史） */
  taskId?: string
  /** 资料引用的定版快照、定位与摘录 */
  citations?: MaterialCitation[]
}

export function msgsFromStored(turns: StoredTurn[]): Msg[] {
  return turns.map((t) => ({
    id: t.id,
    role: t.role,
    text: t.text,
    ts: t.ts,
    hasImage: t.hasImage,
    error: t.error,
    fromVoice: t.fromVoice,
    references: t.references,
    usage: t.usage,
    sources: t.sources,
    verification: t.verification,
    brief: t.brief,
    completionReport: t.completionReport,
    agentPlan: t.agentPlan,
    taskStatus: t.taskStatus,
    waitingReason: t.waitingReason,
    waitingMessage: t.waitingMessage,
    artifacts: t.artifacts,
    evidenceId: t.evidenceId,
    taskId: t.taskId,
    citations: t.citations,
    ...(t.waitingOperations?.length
      ? { pending: true, waitingOperations: t.waitingOperations }
      : {})
  }))
}

export function savedTurnsOf(turns: Msg[]): StoredTurn[] {
  return turns
    .filter(
      (m) =>
        (!m.pending || Boolean(m.waitingOperations?.length)) &&
        (m.text.trim() || m.error || m.image || m.hasImage || Boolean(m.references?.length) || Boolean(m.waitingOperations?.length))
    )
    .map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      ts: m.ts,
      error: m.error,
      fromVoice: m.fromVoice,
      hasImage: m.image ? true : m.hasImage,
      references: m.references,
      usage: m.usage,
      sources: m.sources,
      verification: m.verification,
      brief: m.brief,
      completionReport: m.completionReport,
      agentPlan: m.agentPlan,
      taskStatus: m.taskStatus,
      waitingReason: m.waitingReason,
      waitingMessage: m.waitingMessage,
      artifacts: m.artifacts,
      evidenceId: m.evidenceId,
      taskId: m.taskId ?? (m.role === 'assistant' && m.id.startsWith('task_') ? m.id : undefined),
      citations: m.citations,
      ...(m.waitingOperations?.length ? { waitingOperations: m.waitingOperations } : {})
    }))
}

/** 从持久任务重建会话里的任务回合；窗口关闭期间没有收到的流式事件也能补回来。 */
export function taskToMsg(task: AgentTask): Msg {
  return {
    id: task.id,
    role: 'assistant',
    text: task.summary ?? '',
    ts: task.updatedAt,
    error: task.status === 'failed' ? task.summary : undefined,
    pending: task.status === 'running' || task.status === 'queued',
    taskStatus: task.status,
    ...(task.status === 'running' ? { startedAt: task.createdAt } : {}),
    taskId: task.id,
    brief: task.brief,
    completionReport: task.completionReport,
    agentPlan: task.plan,
    verification: task.verification,
    artifacts: task.artifacts,
    waitingReason: task.waitingReason,
    waitingMessage: task.waitingMessage,
    ...(task.lastEvidenceId ? { evidenceId: task.lastEvidenceId } : {}),
    ...(task.citations?.length ? { citations: task.citations } : {})
  }
}
