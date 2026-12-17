import type { ModelMessage } from './model'

/**
 * 崩溃可能留下只有 assistant tool_calls、没有 tool result 的半截上下文。
 * 对缺失的结果补一条明确的“未知”，避免把不合法消息序列交给模型，
 * 也避免恢复流程误以为副作用成功。
 */
export function sanitizeResumeMessages(messages: ModelMessage[]): ModelMessage[] {
  const out: ModelMessage[] = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]
    out.push(msg)
    i++
    if (msg.role !== 'assistant' || !msg.tool_calls?.length) continue
    const expected = new Map(msg.tool_calls.map((c) => [c.id, c.function?.name ?? 'tool']))
    const seen = new Set<string>()
    while (i < messages.length && messages[i].role === 'tool') {
      const toolMsg = messages[i]
      if (toolMsg.tool_call_id) seen.add(toolMsg.tool_call_id)
      out.push(toolMsg)
      i++
    }
    for (const [id, name] of expected) {
      if (seen.has(id)) continue
      out.push({
        role: 'tool',
        tool_call_id: id,
        name,
        content:
          '[工具调用结果未保存：进程在结果落盘前中断。不要假设这次调用成功或失败；先重新 observe/核实，不要自动重放带副作用的动作。]'
      })
    }
  }
  return out
}

