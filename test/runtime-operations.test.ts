import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { operationManager } from '../src/main/agent/operations/manager'
import { scriptManager } from '../src/main/processes'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { dataPath } from '../src/main/store'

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
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
          }
        }
      ]
    }
  ])
}

function textAndToolCall(id: string, name: string, args: unknown, text: string): Response {
  return sse([
    { choices: [{ delta: { content: text } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
          }
        }
      ]
    }
  ])
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await delay(30)
  }
  throw new Error('waitFor timeout')
}

describe('long operation waits', () => {
  afterEach(() => {
    scriptManager.stopAll()
  })

  it('sleeps without calling the model until a background script exits', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.2; printf operation-ok',
          label: '等待型脚本',
          waitForCompletion: true
        })
      }
      return toolCall('call_finish', 'finish', { summary: '长操作已完成' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('等一个后台脚本', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      expect(started.error).toBeUndefined()
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId)
      )
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('waiting')
      expect(calls).toBe(1)
      const operationId = agentRuntime.getTask(started.taskId)?.waitingOperationIds?.[0]
      expect(operationId).toBeTruthy()
      await delay(120)
      expect(calls).toBe(1)
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId)
      )
      expect(calls).toBe(2)
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('done')
      const operation = operationManager.get(operationId!)
      expect(operation?.status).toBe('succeeded')
      expect(operation?.wakeCount).toBe(1)
      expect(operation?.result?.output).toContain('operation-ok')
      const wake = events.find(
        (event) => event['type'] === 'agent:operation-wake' && event['taskId'] === started.taskId
      )
      expect(wake?.['reason']).toBe('completed')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('stops monitoring a waiting task without waking it again', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async () => {
      calls += 1
      return toolCall('call_long_script', 'start_script', {
        command: 'sleep 2',
        label: '可停止的等待',
        waitForCompletion: true
      })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('停止等待中的任务', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId)
      )
      const stopped = await agentRuntime.stopTask(started.taskId)
      expect(stopped.ok).toBe(true)
      expect(calls).toBe(1)
      await delay(1100)
      expect(calls).toBe(1)
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('stopped')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('resumes a waiting checkpoint through the stored task path', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.25; printf after-restart',
          label: '模拟重启恢复',
          waitForCompletion: true
        })
      }
      return toolCall('call_finish', 'finish', { summary: '重启后继续完成' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('模拟等待中重启', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId)
      )
      // Simulate a restart: only the persisted task/checkpoint and operation remain.
      const internals = agentRuntime as unknown as {
        live: Map<string, unknown>
        foregroundByLane: Map<string, string>
      }
      internals.live.delete(started.taskId)
      internals.foregroundByLane.clear()
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('waiting')
      expect(calls).toBe(1)

      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId)
      )
      expect(calls).toBe(2)
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('done')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('keeps retrying a stored wake while another foreground task is busy', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    let calls = 0
    let releaseSecond: (() => void) | undefined
    let secondEntered: (() => void) | undefined
    const secondStarted = new Promise<void>((resolve) => {
      secondEntered = resolve
    })
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.25; printf retry-after-foreground',
          label: '重启后被前台占住',
          waitForCompletion: true
        })
      }
      if (calls === 2) {
        secondEntered?.()
        await new Promise<void>((resolve) => {
          releaseSecond = resolve
        })
        return toolCall('call_second_finish', 'finish', { summary: '前台任务完成' })
      }
      return toolCall('call_finish', 'finish', { summary: '等待任务恢复完成' })
    }) as typeof fetch
    let firstTaskId = ''
    let secondTaskId = ''
    try {
      const first = await agentRuntime.startTask('重启后的 waiting 任务', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      firstTaskId = first.taskId
      await waitFor(() =>
        events.some(
          (event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === first.taskId
        )
      )
      // 模拟重启：只剩持久化的 waiting 任务；随后另一个 chat 任务占住前台。
      const internals = agentRuntime as unknown as {
        live: Map<string, unknown>
        foregroundByLane: Map<string, string>
      }
      internals.live.delete(first.taskId)
      internals.foregroundByLane.clear()
      const second = await agentRuntime.startTask('占用前台的短任务', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      secondTaskId = second.taskId
      expect(second.error).toBeUndefined()
      await secondStarted
      await delay(800)
      expect(calls).toBe(2)
      expect(agentRuntime.getTask(first.taskId)?.status).toBe('waiting')
      releaseSecond?.()
      await waitFor(
        () =>
          events.some(
            (event) => event['type'] === 'agent:done' && event['taskId'] === first.taskId
          ),
        10000
      )
      expect(calls).toBe(3)
      expect(agentRuntime.getTask(first.taskId)?.status).toBe('done')
    } finally {
      releaseSecond?.()
      if (firstTaskId) await agentRuntime.stopTask(firstTaskId).catch(() => undefined)
      if (secondTaskId) await agentRuntime.stopTask(secondTaskId).catch(() => undefined)
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('a script that keeps producing output is not treated as stalled', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do printf x; sleep 0.1; done',
          label: '持续有输出',
          waitForCompletion: true,
          stallAfterMs: 1000
        })
      }
      return toolCall('call_finish', 'finish', { summary: '持续输出后完成' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('有输出就不算停滞', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some(
          (event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId
        )
      )
      await waitFor(
        () =>
          events.some(
            (event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId
          ),
        10000
      )
      expect(calls).toBe(2)
      expect(
        events.some(
          (event) =>
            event['type'] === 'agent:operation-wake' &&
            event['taskId'] === started.taskId &&
            event['reason'] === 'stalled'
        )
      ).toBe(false)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('wakes once on a stall and can go back to a token-free wait', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    let calls = 0
    let operationId = ''
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.7; printf stalled-then-done',
          label: '停滞后再等待',
          waitForCompletion: true,
          stallAfterMs: 80
        })
      }
      if (calls === 2) {
        return toolCall('call_rewait', 'wait_for_operation', { operationId })
      }
      return toolCall('call_finish', 'finish', { summary: '停滞判断后完成' })
    }) as typeof fetch
    const eventWatcher = agentRuntime.onEvent((event) => {
      if ((event['type'] === 'agent:operation-waiting' || event['type'] === 'agent:operation-updated') && event['operation']) {
        operationId = String((event['operation'] as { id?: string }).id ?? operationId)
      }
      if (event['type'] === 'agent:operation-waiting' && Array.isArray(event['operations'])) {
        const first = (event['operations'] as Array<{ id?: string }>)[0]
        if (first?.id) operationId = first.id
      }
    })
    try {
      const started = await agentRuntime.startTask('停滞时再唤醒', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'wait_for_operation', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId),
        10000
      )
      expect(calls).toBe(3)
      expect(events.some((event) => event['type'] === 'agent:operation-wake' && event['reason'] === 'stalled')).toBe(true)
      expect(events.filter((event) => event['type'] === 'agent:operation-waiting').length).toBeGreaterThanOrEqual(2)
    } finally {
      eventWatcher()
      off()
      globalThis.fetch = originalFetch
    }
  }, 20000)

  it('wakes a waiting task immediately when the user adds a steer', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 1.2',
          label: '等待时接收用户引导',
          waitForCompletion: true
        })
      }
      return toolCall('call_finish', 'finish', { summary: '按用户新引导继续' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('等待时接收引导', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId)
      )
      const steered = await agentRuntime.steerTask(started.taskId, '改成更快的方案', 'steer')
      expect(steered.ok).toBe(true)
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId)
      )
      expect(calls).toBe(2)
      await delay(600)
      expect(calls).toBe(2)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('can pause a sleeping task and later resume with the completion event', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.25; printf paused-ok',
          label: '暂停等待',
          waitForCompletion: true
        })
      }
      return toolCall('call_finish', 'finish', { summary: '从暂停中恢复后完成' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('暂停等待中的任务', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === started.taskId)
      )
      const paused = await agentRuntime.pauseTask(started.taskId)
      expect(paused.ok).toBe(true)
      expect(agentRuntime.getTask(started.taskId)?.status).toBe('paused')
      await delay(700)
      expect(calls).toBe(1)
      const resumed = await agentRuntime.resumeTask(started.taskId)
      expect(resumed.taskId).toBe(started.taskId)
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId)
      )
      expect(calls).toBe(2)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('frees the foreground slot while waiting and queues the wake behind a new task', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    let calls = 0
    const doneTasks = new Set<string>()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_long_script', 'start_script', {
          command: 'sleep 0.2; printf queued-wake-ok',
          label: '完成后排队的等待',
          waitForCompletion: true
        })
      }
      if (calls === 2) {
        // 第二个对话先占住前台，等第一个长操作结束时它还没完成。
        await delay(450)
        return toolCall('call_second_finish', 'finish', { summary: '短任务完成' })
      }
      return toolCall('call_first_finish', 'finish', { summary: '排队后继续完成' })
    }) as typeof fetch
    const completionWatcher = agentRuntime.onEvent((event) => {
      if (event['type'] === 'agent:done') doneTasks.add(String(event['taskId']))
    })
    try {
      const first = await agentRuntime.startTask('等待中的第一个任务', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:operation-waiting' && event['taskId'] === first.taskId)
      )
      const second = await agentRuntime.startTask('等待期间的新对话', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(second.error).toBeUndefined()
      expect(second.taskId).toBeTruthy()
      await waitFor(() => doneTasks.has(first.taskId) && doneTasks.has(second.taskId), 10000)
      expect(calls).toBe(3)
      const firstRunStart = events.filter(
        (event) => event['type'] === 'agent:start' && event['taskId'] === first.taskId
      )
      expect(firstRunStart.length).toBeGreaterThanOrEqual(1)
    } finally {
      completionWatcher()
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('wakes with a compact state-card context, dropping old chat but keeping user answers', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => {
      events.push(event)
      if (event['type'] === 'agent:ask') {
        const request = event['request'] as { questionId?: string }
        if (request.questionId) void agentRuntime.answer(request.questionId, 'MP4-ANSWER-SENTINEL')
      }
    })
    const bodies: string[] = []
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      calls += 1
      if (calls === 1) {
        return textAndToolCall(
          'call_question',
          'ask_user',
          { question: '要保存成什么格式？QUESTION-SENTINEL', options: ['MP4', 'MOV'] },
          'OLD-ASSISTANT-TEXT-SENTINEL'
        )
      }
      if (calls === 2) {
        return textAndToolCall(
          'call_long_script',
          'start_script',
          {
            command: 'sleep 0.25; printf compressed-wait-ok',
            label: '上下文压缩等待',
            waitForCompletion: true
          },
          'SECOND-ASSISTANT-TEXT-SENTINEL'
        )
      }
      return toolCall('call_finish', 'finish', { summary: '已用压缩上下文完成' })
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('任务目标 GOAL-SENTINEL：等待并完成', {
        source: 'chat',
        observe: false,
        allowTools: ['ask_user', 'start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      await waitFor(() =>
        events.some((event) => event['type'] === 'agent:done' && event['taskId'] === started.taskId)
      )
      expect(calls).toBe(3)
      expect(bodies[2]).not.toContain('OLD-ASSISTANT-TEXT-SENTINEL')
      expect(bodies[2]).not.toContain('SECOND-ASSISTANT-TEXT-SENTINEL')
      expect(bodies[2]).not.toContain('"type":"image_url"')
      expect(bodies[2]).toContain('GOAL-SENTINEL')
      expect(bodies[2]).toContain('QUESTION-SENTINEL')
      expect(bodies[2]).toContain('MP4-ANSWER-SENTINEL')
      expect(bodies[2]).toContain('# 当前任务状态（运行时生成，不是模型推断）')
      expect(bodies[2]).toContain('# 宿主长操作事件')
      expect(bodies[2]).toContain('# 上下文已压缩')
      const archived = fs.readFileSync(
        dataPath(`contexts/${started.taskId}.before-wait.json`),
        'utf8'
      )
      expect(archived).toContain('OLD-ASSISTANT-TEXT-SENTINEL')
      expect(archived).toContain('SECOND-ASSISTANT-TEXT-SENTINEL')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 15000)

  it('wakes a waiting task in its own chat session while another session is still running', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const events: Array<Record<string, unknown>> = []
    const done = new Set<string>()
    const finishOrder: string[] = []
    const off = agentRuntime.onEvent((event) => {
      events.push(event)
      if (event['type'] === 'agent:done') {
        done.add(String(event['taskId']))
        finishOrder.push(String(event['taskId']))
      }
    })
    let aRequests = 0
    const starts: Record<string, number> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const text = (body.messages ?? [])
        .map((message) => (typeof message.content === 'string' ? message.content : ''))
        .join('\n')
      if (text.includes('WAIT-LANE-A')) {
        starts['A'] = Date.now()
        aRequests += 1
        if (aRequests === 1) {
          return toolCall('call_wait_lane_script', 'start_script', {
            command: 'sleep 0.25; printf own-lane-wake',
            label: '等待后只回到自己的会话',
            waitForCompletion: true
          })
        }
        return toolCall('call_finish_lane_a', 'finish', { summary: '等待的 A 任务完成' })
      }
      if (text.includes('WAIT-LANE-B')) {
        starts['B'] = Date.now()
        // B 故意还在等模型；A 的操作完成后应只回到自己的 session lane，不用等 B。
        await delay(900)
        return toolCall('call_finish_lane_b', 'finish', { summary: '慢慢做的 B 任务完成' })
      }
      return toolCall('call_finish_unknown', 'finish', { summary: '未知任务' })
    }) as typeof fetch
    try {
      const first = await agentRuntime.startTask('WAIT-LANE-A 等一个后台脚本', {
        source: 'chat',
        sessionId: 'lane-operation-a',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      expect(first.error).toBeUndefined()
      await waitFor(() =>
        events.some(
          (event) =>
            event['type'] === 'agent:operation-waiting' && event['taskId'] === first.taskId
        )
      )
      const second = await agentRuntime.startTask('WAIT-LANE-B 慢慢做', {
        source: 'chat',
        sessionId: 'lane-operation-b',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(second.error).toBeUndefined()
      await waitFor(() => starts['B'] !== undefined)

      await waitFor(() => done.has(first.taskId))
      // 另一个 session 仍在等模型；A 没有被它堵在队列里。
      expect(done.has(second.taskId)).toBe(false)
      await waitFor(() => done.has(second.taskId))
      expect(finishOrder.indexOf(first.taskId)).toBeLessThan(finishOrder.indexOf(second.taskId))
    } finally {
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
