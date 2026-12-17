import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { writeDataJson } from '../src/main/store'
import { appendTaskEvent, unresolvedInteractions } from '../src/main/agent/tasklog'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import type { AgentTask } from '../src/shared/agent'

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function finish(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_finish',
                function: { name: 'finish', arguments: '{"summary":"检查点恢复完成"}' }
              }
            ]
          }
        }
      ]
    }
  ])
}

describe('stored task resume', () => {
  it('reuses the same task id, restores context, and reports unresolved side effects', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const taskId = `task_resume_${Date.now()}`
    const task: AgentTask = {
      id: taskId,
      sessionId: 'sess_resume',
      goal: '从检查点继续',
      plan: [{ id: 'p1', title: '完成剩余工作', status: 'running' }],
      status: 'paused',
      budget: {
        maxRounds: 8,
        maxToolCalls: 20,
        maxWallMs: 0,
        maxConsecutiveFailures: 3,
        maxCostUsd: 0,
        maxWebSearches: 20
      },
      usage: {
        rounds: 2,
        toolCalls: 3,
        promptTokens: 100,
        completionTokens: 50,
        costUsd: 0.01,
        webSearches: 0,
        webFetches: 0
      },
      observations: [],
      artifacts: [],
      agentId: MAIN_AGENT_ID,
      originDesktopKey: 'system',
      source: 'watch',
      observe: false,
      allowTools: ['finish'],
      readOnly: true,
      silentDone: true,
      noMemory: true,
      createdAt: Date.now() - 5000,
      updatedAt: Date.now() - 1000,
      interrupted: true
    }
    writeDataJson(`tasks/${taskId}.json`, task)
    writeDataJson(`contexts/${taskId}.json`, [
      { role: 'system', content: '历史系统提示' },
      { role: 'user', content: '原始任务' },
      { role: 'assistant', content: '之前完成了一半' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_lost',
            type: 'function',
            function: { name: 'click', arguments: '{"id":8}' }
          }
        ]
      }
    ])
    appendTaskEvent(taskId, 'tool_intent', {
      callId: 'call_unknown',
      tool: 'click',
      risk: 'ui',
      args: { id: 8 }
    })
    const original = globalThis.fetch
    let requestText = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      requestText = String(init?.body ?? '')
      return finish()
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('resume timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done' && e['taskId'] === taskId) {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const resumed = await agentRuntime.resumeTask(taskId, false)
      expect(resumed.taskId).toBe(taskId)
      const result = await done
      expect(result['status']).toBe('done')
      expect(requestText).toContain('之前完成了一半')
      expect(requestText).toContain('副作用工具调用')
      expect(requestText).toContain('工具调用结果未保存')
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.id).toBe(taskId)
      expect(stored?.interrupted).toBe(false)
      expect(stored?.source).toBe('watch')
      expect(stored?.allowTools).toEqual(['finish'])
      expect(stored?.readOnly).toBe(true)
      expect(stored?.usage.rounds).toBeGreaterThan(2)
    } finally {
      globalThis.fetch = original
    }
  })

  function baseTask(taskId: string): AgentTask {
    return {
      id: taskId,
      sessionId: 'sess_pending',
      goal: '恢复待回答问题',
      plan: [],
      status: 'paused',
      budget: {
        maxRounds: 8,
        maxToolCalls: 20,
        maxWallMs: 0,
        maxConsecutiveFailures: 3,
        maxCostUsd: 0,
        maxWebSearches: 20
      },
      usage: {
        rounds: 1,
        toolCalls: 0,
        promptTokens: 0,
        completionTokens: 0,
        costUsd: 0,
        webSearches: 0,
        webFetches: 0
      },
      observations: [],
      artifacts: [],
      agentId: MAIN_AGENT_ID,
      originDesktopKey: 'system',
      source: 'watch',
      observe: false,
      allowTools: ['finish'],
      silentDone: true,
      noMemory: true,
      createdAt: Date.now() - 5000,
      updatedAt: Date.now() - 1000,
      interrupted: true
    }
  }

  it('restores the original ask card after restart and waits for a real answer', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const taskId = `task_pending_ask_${Date.now()}`
    const task = baseTask(taskId)
    task.pendingInteractions = [
      {
        kind: 'ask',
        id: 'q_restore',
        createdAt: Date.now(),
        question: '选 A 还是 B？',
        options: ['A', 'B'],
        allowFreeText: true
      }
    ]
    writeDataJson(`tasks/${taskId}.json`, task)
    appendTaskEvent(taskId, 'awaiting_answer', {
      questionId: 'q_restore',
      question: '选 A 还是 B？',
      options: ['A', 'B'],
      allowFreeText: true
    })
    const original = globalThis.fetch
    let calls = 0
    let requestText = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      requestText = String(init?.body ?? '')
      return finish()
    }) as typeof fetch
    let off = (): void => undefined
    try {
      const askEvent = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ask restore timeout')), 6000)
        off = agentRuntime.onEvent((e) => {
          if (e['type'] === 'agent:ask' && e['taskId'] === taskId) {
            clearTimeout(timer)
            resolve(e)
          }
        })
      })
      const resumed = await agentRuntime.resumeTask(taskId, false)
      expect(resumed.taskId).toBe(taskId)
      const evt = await askEvent
      const request = evt['request'] as { questionId: string; question: string; options?: string[] }
      expect(request.questionId).toBe('q_restore')
      expect(request.question).toBe('选 A 还是 B？')
      expect(request.options).toEqual(['A', 'B'])
      // 用户尚未回答时，模型不能被调用，也不能伪造回答
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(calls).toBe(0)
      const done = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ask resume done timeout')), 6000)
        const offDone = agentRuntime.onEvent((e) => {
          if (e['type'] === 'agent:done' && e['taskId'] === taskId) {
            clearTimeout(timer)
            offDone()
            resolve(e)
          }
        })
      })
      const answered = await agentRuntime.answer('q_restore', 'A')
      expect(answered.ok).toBe(true)
      const result = await done
      expect(result['status']).toBe('done')
      expect(requestText).toContain('用户回答：A')
      expect(unresolvedInteractions(taskId)).toEqual([])
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.pendingInteractions).toBeUndefined()
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('restores the original confirm card after restart and records the real decision', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const taskId = `task_pending_confirm_${Date.now()}`
    const task = baseTask(taskId)
    task.pendingInteractions = [
      {
        kind: 'confirm',
        id: 'call_restore',
        createdAt: Date.now(),
        tool: 'fs_write',
        title: '写入测试文件',
        source: 'builtin',
        risk: 'write',
        args: { path: '/tmp/demo.txt' }
      }
    ]
    writeDataJson(`tasks/${taskId}.json`, task)
    appendTaskEvent(taskId, 'awaiting_confirm', {
      callId: 'call_restore',
      tool: 'fs_write',
      title: '写入测试文件',
      risk: 'write',
      args: { path: '/tmp/demo.txt' }
    })
    const original = globalThis.fetch
    let calls = 0
    let requestText = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      requestText = String(init?.body ?? '')
      return finish()
    }) as typeof fetch
    let off = (): void => undefined
    try {
      const confirmEvent = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('confirm restore timeout')), 6000)
        off = agentRuntime.onEvent((e) => {
          if (e['type'] === 'agent:confirm-request' && e['taskId'] === taskId) {
            clearTimeout(timer)
            resolve(e)
          }
        })
      })
      const resumed = await agentRuntime.resumeTask(taskId, false)
      expect(resumed.taskId).toBe(taskId)
      const evt = await confirmEvent
      const request = evt['request'] as { callId: string; title: string; args?: unknown }
      expect(request.callId).toBe('call_restore')
      expect(request.title).toBe('写入测试文件')
      expect(request.args).toEqual({ path: '/tmp/demo.txt' })
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(calls).toBe(0)
      const done = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('confirm resume done timeout')), 6000)
        const offDone = agentRuntime.onEvent((e) => {
          if (e['type'] === 'agent:done' && e['taskId'] === taskId) {
            clearTimeout(timer)
            offDone()
            resolve(e)
          }
        })
      })
      const confirmed = await agentRuntime.confirm('call_restore', true, taskId)
      expect(confirmed.ok).toBe(true)
      const result = await done
      expect(result['status']).toBe('done')
      expect(requestText).toContain('用户允许了上次等待确认的 fs_write')
      expect(unresolvedInteractions(taskId)).toEqual([])
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.pendingInteractions).toBeUndefined()
    } finally {
      off()
      globalThis.fetch = original
    }
  })
})
