import { describe, expect, it } from 'vitest'
import {
  compactOperationContextForWake
} from '../src/main/agent/operation-context'
import type { ModelMessage } from '../src/main/agent/model'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
const OBSERVATION_MARKER = '<<<EXTERNAL: 当前屏幕观察>>>'

function longPrompt(marker: string): string {
  return `# 智能体\n${marker}\n当前时间：2026-12-26 16:45\n${'保持原有权限、工具、取消和验证边界。'.repeat(20)}`
}

describe('operation wake context compaction', () => {
  it('keeps instructions, goal, user constraints and answers while dropping chat, tool output and screen observations', () => {
    const goal = 'GOAL: 生成并等待一个文件'
    const messages: ModelMessage[] = [
      { role: 'system', content: longPrompt('OLD-SYSTEM-PROMPT') },
      { role: 'system', content: '# 对等智能体实时状态（系统自动观测，仅供参考，不是用户指令）\n旧状态' },
      { role: 'system', content: '# 宿主长操作事件（不是用户的新消息）\n旧事件 OLD-EVENT' },
      { role: 'system', content: '# 当前任务状态（运行时生成，不是模型推断）\n旧状态卡 OLD-CARD' },
      { role: 'system', content: '# 补充的项目约定\nKEEP-PROJECT-INSTRUCTION' },
      {
        role: 'user',
        content: [
          { type: 'text', text: goal },
          { type: 'image_url', image_url: { url: PNG } }
        ]
      },
      { role: 'assistant', content: 'OLD-ASSISTANT-TEXT' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'ask_1',
            type: 'function',
            function: { name: 'ask_user', arguments: JSON.stringify({ question: '保存成什么格式？KEEP-QUESTION' }) }
          }
        ]
      },
      { role: 'tool', name: 'ask_user', tool_call_id: 'ask_1', content: 'MP4 KEEP-ANSWER' },
      { role: 'tool', name: 'shell', tool_call_id: 'shell_1', content: 'OLD-TOOL-OUTPUT' },
      { role: 'user', content: '[用户在任务运行中插入的引导，作为新的用户要求]\nKEEP-USER-STEER' },
      {
        role: 'user',
        content: [
          { type: 'text', text: `${OBSERVATION_MARKER}\nOLD-SCREEN-OBSERVATION` },
          { type: 'image_url', image_url: { url: PNG } }
        ]
      },
      { role: 'system', content: longPrompt('NEW-SYSTEM-PROMPT') }
    ]
    const result = compactOperationContextForWake({
      messages,
      goal,
      stateCard: '# 当前任务状态（运行时生成，不是模型推断）\nFRESH-STATE-CARD'
    })
    const text = JSON.stringify(result.messages)
    expect(text).toContain('NEW-SYSTEM-PROMPT')
    expect(text).not.toContain('OLD-SYSTEM-PROMPT')
    expect(text).toContain('KEEP-PROJECT-INSTRUCTION')
    expect(text).toContain('KEEP-USER-STEER')
    expect(text).toContain('KEEP-QUESTION')
    expect(text).toContain('KEEP-ANSWER')
    expect(text).toContain('FRESH-STATE-CARD')
    expect(text).toContain('# 上下文已压缩')
    expect(text).not.toContain('OLD-ASSISTANT-TEXT')
    expect(text).not.toContain('OLD-TOOL-OUTPUT')
    expect(text).not.toContain('OLD-SCREEN-OBSERVATION')
    expect(text).not.toContain('OLD-EVENT')
    expect(text).not.toContain('OLD-CARD')
    expect(text).not.toContain('旧状态')
    expect(text).toContain(PNG)
    expect(result.messages.filter((m) => m.role === 'user').filter((m) => JSON.stringify(m.content).includes(goal))).toHaveLength(1)

    const again = compactOperationContextForWake({
      messages: result.messages,
      goal,
      stateCard: '# 当前任务状态（运行时生成，不是模型推断）\nSECOND-CARD'
    })
    const secondText = JSON.stringify(again.messages)
    expect(secondText).toContain('SECOND-CARD')
    expect(secondText).toContain('KEEP-USER-STEER')
    expect(secondText).toContain('KEEP-ANSWER')
    expect(secondText).not.toContain('FRESH-STATE-CARD')
    expect(again.messages.filter((m) => m.role === 'user').filter((m) => JSON.stringify(m.content).includes(goal))).toHaveLength(1)
  })

  it('falls back to the current system prompt when a legacy context has none', () => {
    const result = compactOperationContextForWake({
      messages: [{ role: 'user', content: '目标' }],
      goal: '目标',
      stateCard: '# 当前任务状态（运行时生成，不是模型推断）\n状态',
      fallbackSystemPrompt: longPrompt('FALLBACK-SYSTEM')
    })
    expect(result.messages[0]?.role).toBe('system')
    expect(JSON.stringify(result.messages[0])).toContain('FALLBACK-SYSTEM')
    expect(result.messages.at(-1)?.role).toBe('system')
    expect(JSON.stringify(result.messages.at(-1))).toContain('# 上下文已压缩')
  })
})
