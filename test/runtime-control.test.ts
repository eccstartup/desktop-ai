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

function finish(summary = '完成'): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_finish',
                function: { name: 'finish', arguments: JSON.stringify({ summary }) }
              }
            ]
          }
        }
      ]
    }
  ])
}

function text(content: string): Response {
  return sse([{ choices: [{ delta: { content } }] }])
}

function abortableHang(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal
    if (!signal) return
    const abort = (): void => {
      const err = new Error('aborted')
      err.name = 'AbortError'
      reject(err)
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

function collect(): {
  events: Array<Record<string, unknown>>
  waitFor: (predicate: (e: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>
  off: () => void
} {
  const events: Array<Record<string, unknown>> = []
  const off = agentRuntime.onEvent((e) => events.push(e))
  const waitFor = (
    predicate: (e: Record<string, unknown>) => boolean,
    ms = 6000
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const found = events.find(predicate)
      if (found) return resolve(found)
      const timer = setTimeout(() => {
        offProbe()
        reject(new Error(`event timeout: ${events.map((e) => String(e['type'])).join(',')}`))
      }, ms)
      const probe = (e: Record<string, unknown>): void => {
        if (!predicate(e)) return
        clearTimeout(timer)
        offProbe()
        resolve(e)
      }
      const offProbe = agentRuntime.onEvent(probe)
      const late = events.find(predicate)
      if (late) {
        clearTimeout(timer)
        offProbe()
        resolve(late)
      }
    })
  return { events, waitFor, off }
}

describe('agent runtime user control', () => {
  it('pauses at a safe boundary and resumes the same task', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let calls = 0
    let startedResolve: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      if (calls === 1) {
        startedResolve?.()
        return abortableHang(init)
      }
      return finish('恢复后完成')
    }) as typeof fetch
    const c = collect()
    try {
      const start = await agentRuntime.startTask('暂停并恢复', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await started
      const paused = await agentRuntime.pauseTask(start.taskId)
      expect(paused.ok).toBe(true)
      const pauseEvent = await c.waitFor(
        (e) =>
          e['type'] === 'agent:paused' &&
          e['taskId'] === start.taskId &&
          e['reason'] === 'user'
      )
      expect(pauseEvent['reason']).toBe('user')
      expect(agentRuntime.getTask(start.taskId)?.status).toBe('paused')

      const resumed = await agentRuntime.resumeTask(start.taskId)
      expect(resumed).toEqual({ taskId: start.taskId })
      const done = await c.waitFor(
        (e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId
      )
      expect(done['status']).toBe('done')
      expect(agentRuntime.getTask(start.taskId)?.status).toBe('done')
    } finally {
      c.off()
      globalThis.fetch = original
    }
  })

  it('injects a running task steer at the next safe boundary without starting another task', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let calls = 0
    let startedResolve: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    const bodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      bodies.push(String(init?.body ?? ''))
      if (calls === 1) {
        startedResolve?.()
        await new Promise((resolve) => setTimeout(resolve, 150))
        return text('先给出一个初步结论')
      }
      return finish('已按引导继续')
    }) as typeof fetch
    const c = collect()
    try {
      const start = await agentRuntime.startTask('先做 A', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await started
      const steered = await agentRuntime.steerTask(start.taskId, '改用 B 方案', 'steer')
      expect(steered.ok).toBe(true)
      const done = await c.waitFor(
        (e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId
      )
      expect(done['status']).toBe('done')
      const starts = c.events.filter((e) => e['type'] === 'agent:start')
      expect(starts).toHaveLength(1)
      expect(calls).toBeGreaterThanOrEqual(2)
      expect(bodies.slice(1).join('\n')).toContain('改用 B 方案')
    } finally {
      c.off()
      globalThis.fetch = original
    }
  })

  it('runs a queued follow-up after the current task finishes', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let calls = 0
    let startedResolve: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    globalThis.fetch = (async () => {
      calls++
      if (calls === 1) {
        startedResolve?.()
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      return finish(`第 ${calls} 个任务完成`)
    }) as typeof fetch
    const c = collect()
    try {
      const start = await agentRuntime.startTask('先做 A', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await started
      const queued = await agentRuntime.steerTask(start.taskId, '后续任务 B', 'followup')
      expect(queued.ok).toBe(true)
      await c.waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId)
      const secondStart = await c.waitFor(
        (e) => e['type'] === 'agent:start' && e['goal'] === '后续任务 B'
      )
      expect(secondStart['taskId']).not.toBe(start.taskId)
      const secondDone = await c.waitFor(
        (e) => e['type'] === 'agent:done' && e['taskId'] === secondStart['taskId']
      )
      expect(secondDone['status']).toBe('done')
    } finally {
      c.off()
      globalThis.fetch = original
    }
  })

  it('returns queued user messages when a task is stopped', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let startedResolve: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      startedResolve?.()
      return abortableHang(init)
    }) as typeof fetch
    const c = collect()
    try {
      const start = await agentRuntime.startTask('将被停止', {
        source: 'chat',
        observe: false,
        allowTools: ['finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await started
      await agentRuntime.steerTask(start.taskId, '引导一', 'steer')
      await agentRuntime.steerTask(start.taskId, '后续二', 'followup')
      const stopped = await agentRuntime.stopTask(start.taskId)
      expect(stopped.ok).toBe(true)
      const event = c.events.find(
        (e) => e['type'] === 'agent:stopped' && e['taskId'] === start.taskId
      )
      expect(event?.['returnedMessages']).toEqual(['引导一', '后续二'])
    } finally {
      c.off()
      globalThis.fetch = original
    }
  })
})
