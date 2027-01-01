import { describe, expect, it } from 'vitest'
import {
  SKYDIVE_TASK_NOTE,
  shouldSteerSkydiveTask,
  skydiveView,
  type SkydiveSteerContext
} from '../src/shared/skydive'
import { buildRealtimeInstructions, buildRealtimeSessionUpdate } from '../src/main/voiceRealtime'
import { DEFAULT_VOICE_REALTIME } from '../src/shared/realtime'

describe('Skydive 边做边说', () => {
  it('asks the agent to narrate before and after each tool step', () => {
    expect(SKYDIVE_TASK_NOTE).toContain('在调用工具之前')
    expect(SKYDIVE_TASK_NOTE).toContain('口语')
    expect(SKYDIVE_TASK_NOTE).toContain('对话气泡')
    expect(SKYDIVE_TASK_NOTE).toContain('最优先的引导')
  })

  it('uses the user-realtime voice instructions when 千问实时语音 is enabled', () => {
    const instructions = buildRealtimeInstructions(undefined, true)
    expect(instructions).toContain('Skydive')
    expect(instructions).toContain('run_agent_task')
    expect(instructions).toContain('end_call')
    expect(instructions).toContain('每次说完要求')
    expect(instructions).toContain('当前任务的引导')
    expect(instructions).toContain('不要交给 run_agent_task')
    const update = buildRealtimeSessionUpdate(undefined, DEFAULT_VOICE_REALTIME, true)
    expect(update.instructions).toBe(instructions)
  })

  it('treats speech during an active Skydive task as a steer, not a restart', () => {
    const base: SkydiveSteerContext = {
      inCall: true,
      barge: true,
      skydive: true,
      hasAgentTask: true,
      voiceTask: true
    }
    expect(shouldSteerSkydiveTask(base)).toBe(true)
    expect(shouldSteerSkydiveTask({ ...base, inCall: false })).toBe(false)
    expect(shouldSteerSkydiveTask({ ...base, barge: false })).toBe(false)
    expect(shouldSteerSkydiveTask({ ...base, skydive: false })).toBe(false)
    expect(shouldSteerSkydiveTask({ ...base, hasAgentTask: false })).toBe(false)
    expect(shouldSteerSkydiveTask({ ...base, voiceTask: false })).toBe(false)
  })

  it('skydive 通话中可以露出自己的对话 / 任务界面，语音任务不结束', () => {
    expect(skydiveView(false, false, false)).toBe('none')
    expect(skydiveView(false, false, true)).toBe('none')
    expect(skydiveView(true, false, false)).toBe('call')
    expect(skydiveView(true, false, true)).toBe('chat')
    // 收起小圆点优先级最高，展开后仍回到收起前的界面
    expect(skydiveView(true, true, false)).toBe('ball')
    expect(skydiveView(true, true, true)).toBe('ball')
  })
})
