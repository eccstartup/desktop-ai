import type { AgentTask } from '../../shared/agent'
import type { StoredTurn } from '../../shared/types'
import { readDataJson } from '../store'
import { stateDb, withStateTransaction } from './db'
import { finishSessionTurn } from './sessions'

/** 先暂存完整回复，只有对应的终态检查点落盘后才能交付。 */
export function stageTaskReply(
  agentId: string, sessionId: string, userTurnId: string, answer: StoredTurn
): void {
  stateDb().prepare(`
    INSERT OR REPLACE INTO pending_task_replies(agent_id, session_id, user_turn_id, task_id, answer)
    SELECT agent_id, id, ?, ?, ? FROM sessions WHERE agent_id = ? AND id = ?
  `).run(userTurnId, answer.id, JSON.stringify(answer), agentId, sessionId)
}

function discardReply(agentId: string, taskId: string): void {
  stateDb().prepare('DELETE FROM pending_task_replies WHERE agent_id = ? AND task_id = ?')
    .run(agentId, taskId)
}

export function commitTaskReply(
  agentId: string, sessionId: string, userTurnId: string, answer: StoredTurn
): boolean {
  return withStateTransaction(() => {
    const saved = finishSessionTurn(agentId, sessionId, userTurnId, answer)
    discardReply(agentId, answer.id)
    return Boolean(saved)
  })
}

/** 启动时只补写会话，不重跑工具或重发通知。 */
export function recoverTaskReplies(): void {
  const rows = stateDb().prepare('SELECT * FROM pending_task_replies').all()
  for (const row of rows) {
    const agentId = String(row.agent_id)
    const taskId = String(row.task_id)
    try {
      if (!/^[A-Za-z0-9_.-]+$/.test(taskId)) continue
      const answer = JSON.parse(String(row.answer)) as StoredTurn
      const task = readDataJson<AgentTask | null>(`tasks/${taskId}.json`, null)
      if (!task) continue
      if (
        task.id !== taskId || task.agentId !== agentId || task.sessionId !== row.session_id ||
        !task.chatUserTurnId || task.chatUserTurnId !== row.user_turn_id ||
        answer.id !== taskId || answer.taskId !== taskId || answer.role !== 'assistant' ||
        task.updatedAt !== answer.ts || task.status !== answer.taskStatus ||
        !['done', 'failed', 'stopped'].includes(task.status)
      ) {
        discardReply(agentId, taskId)
        continue
      }
      commitTaskReply(agentId, task.sessionId, task.chatUserTurnId, answer)
    } catch (err) {
      console.error('[知了] 补写任务回复失败', taskId, err)
    }
  }
}
