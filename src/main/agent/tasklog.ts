import { appendJsonl, appendJsonlDurable, dataPath } from '../store'
import fs from 'node:fs'
import { redactArgs } from './audit'

export type TaskEventType =
  | 'task_created'
  | 'user_steer'
  | 'user_followup'
  | 'plan'
  | 'model_turn'
  | 'tool_intent'
  | 'tool_result'
  | 'tool_progress'
  | 'tool_search'
  | 'observation'
  | 'awaiting_confirm'
  | 'awaiting_answer'
  | 'user_answer'
  | 'user_confirm'
  | 'paused'
  | 'resumed'
  | 'interrupted'
  | 'compact'
  | 'finish'
  | 'verification'
  | 'capability_plan'
  | 'operation_waiting'
  | 'operation_wake'
  | 'capability_revoked'
  | 'agents_md_loaded'
  | 'plugin_hooks_session_start'
  | 'plugin_hooks_post_tool_use'
  | 'brief'
  | 'decision'
  | 'attempt'
  | 'grant_requested'
  | 'grant_granted'
  | 'grant_revoked'
  | 'review'
  | 'acceptance'
  | 'task_accepted'
  | 'context_manifest'
  | 'tool_recovery'
  | 'recovery'
  | 'skill_loaded'
  | 'preference_candidate'
  | 'completion'
  | 'preflight'

export interface TaskEvent {
  schemaVersion?: number
  id: string
  ts: number
  type: TaskEventType
  [key: string]: unknown
}

function safeTask(taskId: string): string {
  return /^[A-Za-z0-9_.-]+$/.test(taskId) ? taskId : taskId.replace(/[^A-Za-z0-9_.-]/g, '_')
}

function newEventId(): string {
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const fastTaskIds = new Set<string>()

/** 只给不承载用户交付的子代理任务使用；主任务和后台长任务始终 fsync。 */
export function setTaskFastPersistence(taskId: string, fast: boolean): void {
  if (fast) fastTaskIds.add(taskId)
  else fastTaskIds.delete(taskId)
}

export function appendTaskEvent(
  taskId: string,
  type: TaskEventType,
  payload: Record<string, unknown> = {}
): void {
  // capability_plan 的 context.content 是任务的完整指令快照：只做敏感信息遮蔽，
  // 不能套用普通工具参数的 400 字截断，否则任务结束后的 getCapabilityPlan 会损坏。
  const safe = redactArgs(
    payload,
    type === 'capability_plan' ? Number.MAX_SAFE_INTEGER : 400
  ) as Record<string, unknown>
  const event: TaskEvent = { schemaVersion: 1, id: newEventId(), ts: Date.now(), type, ...safe }
  if (fastTaskIds.has(taskId)) appendJsonl(`events/${safeTask(taskId)}.jsonl`, [event])
  else appendJsonlDurable(`events/${safeTask(taskId)}.jsonl`, [event])
}

export function readTaskEvents(taskId: string, limit = 2000): TaskEvent[] {
  try {
    const file = dataPath(`events/${safeTask(taskId)}.jsonl`)
    if (!fs.existsSync(file)) return []
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as TaskEvent
        } catch {
          return null
        }
      })
      .filter((e): e is TaskEvent => Boolean(e))
      .slice(-Math.max(1, limit))
  } catch {
    return []
  }
}

/**
 * 找出“已经写下执行意图，但没有写下结果”的工具调用。
 * 这些调用在崩溃恢复时不能盲目重跑；UI / network / exec / write 尤其危险。
 */
export function unresolvedToolIntents(taskId: string): TaskEvent[] {
  const events = readTaskEvents(taskId)
  const results = new Set<string>()
  const recovered = new Set<string>()
  for (const e of events) {
    if (e.type === 'tool_result' && typeof e['callId'] === 'string') results.add(e['callId'])
    if (e.type === 'tool_recovery' && typeof e['callId'] === 'string') recovered.add(e['callId'])
  }
  return events.filter(
    (e) =>
      e.type === 'tool_intent' &&
      typeof e['callId'] === 'string' &&
      !results.has(e['callId']) &&
      !recovered.has(e['callId']) &&
      ['ui', 'write', 'exec', 'network'].includes(String(e['risk'] ?? ''))
  )
}

/**
 * 找出进程中断时仍未被回答/确认的交互。
 * 重启后不伪造用户回答，只提示模型重新询问；UI 若还在恢复任务，应显式说明。
 */
export function unresolvedInteractions(taskId: string): TaskEvent[] {
  const events = readTaskEvents(taskId)
  const pending = new Map<string, TaskEvent>()
  for (const e of events) {
    if (e.type === 'awaiting_answer' && typeof e['questionId'] === 'string') {
      pending.set(`q:${e['questionId']}`, e)
    } else if (e.type === 'awaiting_confirm' && typeof e['callId'] === 'string') {
      pending.set(`c:${e['callId']}`, e)
    } else if (e.type === 'user_answer' && typeof e['questionId'] === 'string') {
      pending.delete(`q:${e['questionId']}`)
    } else if (e.type === 'user_confirm' && typeof e['callId'] === 'string') {
      pending.delete(`c:${e['callId']}`)
    }
  }
  return [...pending.values()]
}
