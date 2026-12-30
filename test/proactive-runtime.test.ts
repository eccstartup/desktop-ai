import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { notificationManager } from '../src/main/proactive/notify'
import type { AskRequest, ConfirmRequest } from '../src/shared/agent'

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

function toolCall(id: string, name: string, args: string): unknown {
  return {
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, id, function: { name, arguments: args } }]
        }
      }
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 10
    }
  }
}

describe('proactive runtime attention', () => {
  it('turns a background confirmation into a high-priority attention item', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    notificationManager.clear()
    const originalFetch = globalThis.fetch
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[] }
      if (!body.tools) return sse([{ choices: [{ delta: { content: 'ok' } }] }])
      round++
      if (round === 1) {
        return sse([
          toolCall(
            'call_write',
            'fs_write',
            JSON.stringify({ path: '/tmp/zhiliao-proactive-test.txt', content: 'x' })
          )
        ])
      }
      return sse([toolCall('call_finish', 'finish', '{"summary":"已结束"}')])
    }) as typeof fetch

    let offConfirm: (() => void) | null = null
    let offDone: (() => void) | null = null
    let taskId = ''
    try {
      const confirmEvent = new Promise<{ taskId: string; callId: string; title: string }>((resolve) => {
        offConfirm = agentRuntime.onEvent((evt) => {
          if (evt['type'] !== 'agent:confirm-request') return
          const request = evt['request'] as ConfirmRequest
          resolve({
            taskId: String(evt['taskId']),
            callId: String(request.callId),
            title: String(request.title ?? '')
          })
        })
      })
      const doneEvent = new Promise<{ status: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
        offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && (!taskId || evt['taskId'] === taskId)) {
            clearTimeout(timer)
            resolve({ status: String(evt['status']) })
          }
        })
      })
      const start = await agentRuntime.startTask('写一个测试文件', {
        source: 'watch',
        watchId: 'w_test',
        requireConfirm: true,
        allowTools: ['fs_write', 'finish'],
        silentDone: true,
        observe: false,
        background: true,
        taskLabel: '测试关注'
      })
      expect(start.error).toBeUndefined()
      taskId = start.taskId
      const req = await confirmEvent
      expect(req.taskId).toBe(start.taskId)
      expect(req.title).toBe('写入文件')

      const notice = notificationManager
        .list()
        .find((n) => n.taskId === start.taskId && n.kind === 'ask')
      expect(notice).toBeTruthy()
      expect(notice?.priority).toBe('high')
      expect(notice?.question).toContain('写入文件')
      expect(notice?.watchId).toBe('w_test')

      expect(await agentRuntime.confirm(req.callId, false, start.taskId)).toEqual({ ok: true })
      const done = await doneEvent
      expect(done.status).toBe('done')
      const after = notificationManager.list().find((n) => n.id === notice!.id)
      expect(after?.status).toBe('dismissed')
    } finally {
      offConfirm?.()
      offDone?.()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
      notificationManager.clear()
    }
  })

  it('turns a background question into an attention item that resumes the same task', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    notificationManager.clear()
    const originalFetch = globalThis.fetch
    let round = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[] }
      if (!body.tools) return sse([{ choices: [{ delta: { content: 'ok' } }] }])
      round++
      if (round === 1) {
        return sse([
          toolCall(
            'call_ask',
            'ask_user',
            JSON.stringify({ question: '选哪个方案？', options: ['方案 A', '方案 B'] })
          )
        ])
      }
      return sse([toolCall('call_finish', 'finish', '{"summary":"按选择继续完成"}')])
    }) as typeof fetch

    let offAsk: (() => void) | null = null
    let offDone: (() => void) | null = null
    let taskId = ''
    try {
      const askEvent = new Promise<{ taskId: string; questionId: string }>((resolve) => {
        offAsk = agentRuntime.onEvent((evt) => {
          if (evt['type'] !== 'agent:ask') return
          const request = evt['request'] as AskRequest
          resolve({ taskId: String(evt['taskId']), questionId: String(request.questionId) })
        })
      })
      const doneEvent = new Promise<{ status: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
        offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && evt['taskId'] === taskId) {
            clearTimeout(timer)
            resolve({ status: String(evt['status']) })
          }
        })
      })
      const start = await agentRuntime.startTask('选一个方案继续', {
        source: 'watch',
        watchId: 'w_ask',
        allowTools: ['ask_user', 'finish'],
        readOnly: true,
        silentDone: true,
        observe: false,
        background: true,
        taskLabel: '测试提问',
        quietHours: { from: '00:00', to: '00:00' }
      })
      expect(start.error).toBeUndefined()
      taskId = start.taskId
      const ask = await askEvent
      expect(ask.taskId).toBe(start.taskId)

      const notice = notificationManager
        .list()
        .find((n) => n.taskId === start.taskId && n.kind === 'ask')
      expect(notice).toBeTruthy()
      expect(notice?.askType).toBe('question')
      expect(notice?.questionId).toBe(ask.questionId)
      expect(notice?.options).toEqual(['方案 A', '方案 B'])
      expect(notice?.watchId).toBe('w_ask')

      expect(await agentRuntime.answer(ask.questionId, '方案 A')).toEqual({ ok: true })
      const after = notificationManager.list().find((n) => n.id === notice!.id)
      expect(after?.status).toBe('done')
      const done = await doneEvent
      expect(done.status).toBe('done')
    } finally {
      offAsk?.()
      offDone?.()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
      notificationManager.clear()
    }
  })

  it('exposes handoff_task only to watch act mode, not read-only notify runs', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const captured: string[][] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: Array<{ name?: string; function?: { name?: string } }>
      }
      if (body.tools) {
        captured.push(
          body.tools.map((tool) => String(tool.function?.name ?? tool.name ?? ''))
        )
        return sse([toolCall('call_finish', 'finish', '{"summary":"检查完成"}')])
      }
      return sse([{ choices: [{ delta: { content: 'ok' } }] }])
    }) as typeof fetch

    const run = async (extra: Record<string, unknown>): Promise<void> => {
      let cleanup = (): void => undefined
      const done = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 5000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] !== 'agent:done') return
          clearTimeout(timer)
          off()
          resolve(String(evt['status'] ?? 'done'))
        })
        cleanup = off
      })
      try {
        const start = await agentRuntime.startTask('检查后续工作', {
          source: 'watch',
          allowTools: ['finish', 'handoff_task', 'list_peer_agents'],
          silentDone: true,
          observe: false,
          background: true,
          ...extra
        })
        expect(start.error).toBeUndefined()
        await expect(done).resolves.toBe('done')
      } finally {
        cleanup()
      }
    }

    try {
      await run({ requireConfirm: true })
      await run({ requireConfirm: false })
      expect(captured[0]).toContain('handoff_task')
      expect(captured[0]).toContain('list_peer_agents')
      expect(captured[1]).not.toContain('handoff_task')
      expect(captured[1]).not.toContain('list_peer_agents')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
  it('automatically delivers a chat task completion to the shared inbox', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    notificationManager.clear()
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      sse([toolCall('call_finish', 'finish', '{"summary":"自动投递的结果"}')])) as typeof fetch
    let offDone: (() => void) | null = null
    let taskId = ''
    try {
      const doneEvent = new Promise<{ status: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
        offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] !== 'agent:done') return
          clearTimeout(timer)
          resolve({ status: String(evt['status']) })
        })
      })
      const start = await agentRuntime.startTask('今天天气怎么样？', {
        source: 'chat',
        background: true,
        allowTools: ['finish'],
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      taskId = start.taskId
      const done = await doneEvent
      expect(done.status).toBe('done')

      const note = notificationManager
        .list(100)
        .find((n) => n.taskId === start.taskId && n.title.startsWith('任务完成'))
      expect(note).toBeTruthy()
      expect(note).toMatchObject({
        source: 'chat',
        kind: 'feed',
        status: 'new',
        sourceName: '知了'
      })
      expect(note?.summary).toContain('自动投递的结果')
    } finally {
      offDone?.()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
      notificationManager.clear()
    }
  })

  it('sends an unattended long chat task completion as a system notification', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    notificationManager.clear()
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      sse([toolCall('call_finish', 'finish', '{"summary":"长任务的结果"}')])) as typeof fetch
    let offDone: (() => void) | null = null
    let taskId = ''
    try {
      const doneEvent = new Promise<{ status: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
        offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] !== 'agent:done') return
          clearTimeout(timer)
          resolve({ status: String(evt['status']) })
        })
      })
      const start = await agentRuntime.startTask('整理一份长任务报告', {
        source: 'chat',
        background: true,
        allowTools: ['finish'],
        noMemory: true,
        taskBrief: { title: '长任务报告' }
      })
      expect(start.error).toBeUndefined()
      taskId = start.taskId
      await expect(doneEvent).resolves.toEqual({ status: 'done' })

      const note = notificationManager
        .list(100)
        .find((n) => n.taskId === start.taskId && n.title.startsWith('任务完成'))
      expect(note).toMatchObject({
        source: 'chat',
        sourceName: '知了',
        kind: 'system',
        status: 'new'
      })
      expect(note?.queuedReason).toBeUndefined()
      expect(note?.summary).toContain('长任务的结果')
    } finally {
      offDone?.()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
      notificationManager.clear()
    }
  })

})
