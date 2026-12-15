import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'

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

function toolCall(id: string, name: string, args: unknown): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id, function: { name, arguments: JSON.stringify(args) } }
            ]
          }
        }
      ]
    }
  ])
}

describe('budget pause state machine', () => {
  it('pauses at maxRounds and continues with an increased limit', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) return toolCall('c1', 'update_plan', { steps: [{ title: '步骤一', status: 'pending' }] })
      return toolCall('c2', 'finish', { summary: '预算继续后完成' })
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('预算测试', {
        source: 'watch',
        readOnly: true,
        allowTools: ['update_plan', 'finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false,
        budget: { maxRounds: 1 }
      })
      expect(start.taskId).toBeTruthy()
      let budgetEvent: Record<string, unknown> | null = null
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('budget timeout')), 6000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:budget-exceeded' && evt['taskId'] === start.taskId) {
            budgetEvent = evt
            void agentRuntime.budgetDecision(start.taskId, 'continue')
          }
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve(evt)
          }
        })
      })
      expect(budgetEvent).toBeTruthy()
      expect(budgetEvent?.['kind']).toBe('rounds')
      expect(budgetEvent?.['used']).toBe(1)
      expect(budgetEvent?.['limit']).toBe(1)
      expect(done['status']).toBe('done')
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.budget.maxRounds).toBeGreaterThan(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('stops the task when the user chooses stop at budget', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) return toolCall('c1', 'update_plan', { steps: [{ title: '步骤一', status: 'pending' }] })
      return toolCall('c2', 'finish', { summary: '不应该走到这里' })
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('预算停止测试', {
        source: 'watch',
        readOnly: true,
        allowTools: ['update_plan', 'finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false,
        budget: { maxRounds: 1 }
      })
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('budget stop timeout')), 6000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:budget-exceeded' && evt['taskId'] === start.taskId) {
            void agentRuntime.budgetDecision(start.taskId, 'stop')
          }
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve(evt)
          }
        })
      })
      expect(done['status']).toBe('stopped')
      expect(call).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 15000)
})

describe('budget extend', () => {
  it('adjusts the limit to the user provided value', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) return toolCall('c1', 'update_plan', { steps: [{ title: '步骤一', status: 'pending' }] })
      return toolCall('c2', 'finish', { summary: '调整上限后完成' })
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('预算调整测试', {
        source: 'watch',
        readOnly: true,
        allowTools: ['update_plan', 'finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false,
        budget: { maxRounds: 1 }
      })
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('extend timeout')), 6000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:budget-exceeded' && evt['taskId'] === start.taskId) {
            void agentRuntime.budgetDecision(start.taskId, 'extend', 3)
          }
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve(evt)
          }
        })
      })
      expect(done['status']).toBe('done')
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.budget.maxRounds).toBe(3)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
