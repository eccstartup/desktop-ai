import type { AgentTask } from '../../shared/agent'
import { readDataJson, writeDataJsonDurable, writeDataJsonFast } from '../store'
import { redactArgs, redactText } from './audit'
import { stripImages } from './context'
import type { ModelMessage } from './model'

export function persistTask(task: AgentTask, messages?: ModelMessage[], summary?: string): void {
  const data = { ...task, summary, observations: task.observations.slice(-5) }
  // 任务状态和上下文必须真正落盘；失败直接抛给调用方，由循环收尾为失败并报错。
  // 子代理是一次性只读辅助，快速落盘避免拖慢父任务；主任务/长任务不降级。
  const fast = task.source === 'subagent'
  if (fast) writeDataJsonFast(`tasks/${task.id}.json`, data)
  else writeDataJsonDurable(`tasks/${task.id}.json`, data)
  if (messages) saveContextCheckpoint(task.id, messages, '', !fast)
}

export function saveContextCheckpoint(
  taskId: string,
  messages: ModelMessage[],
  suffix = '',
  durable = true
): void {
  const safe = messages.map((m) => {
    const stripped = stripImages(m.content)
    const content =
      typeof stripped === 'string'
        ? redactText(stripped)
        : stripped.map((part) =>
            part.type === 'text' ? { ...part, text: redactText(part.text) } : part
          )
    return {
      ...m,
      content,
      ...(m.tool_calls
        ? {
            tool_calls: m.tool_calls.map((tc) => ({
              ...tc,
              function: {
                ...tc.function,
                arguments: redactJsonText(tc.function.arguments)
              }
            }))
          }
        : {})
    }
  })
  if (durable) writeDataJsonDurable(`contexts/${taskId}${suffix}.json`, safe)
  else writeDataJsonFast(`contexts/${taskId}${suffix}.json`, safe)
}

function redactJsonText(text: string): string {
  try {
    return JSON.stringify(redactArgs(JSON.parse(text)))
  } catch {
    return redactText(text)
  }
}

export function loadContextCheckpoint(taskId: string): ModelMessage[] {
  try {
    const messages = readDataJson<ModelMessage[]>(`contexts/${taskId}.json`, [])
    if (!Array.isArray(messages)) return []
    return messages.filter(
      (m) =>
        m &&
        typeof m === 'object' &&
        ['system', 'user', 'assistant', 'tool'].includes(String(m.role))
    )
  } catch {
    return []
  }
}
