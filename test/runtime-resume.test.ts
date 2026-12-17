import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { writeDataJson } from '../src/main/store'
import { appendTaskEvent } from '../src/main/agent/tasklog'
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
})
