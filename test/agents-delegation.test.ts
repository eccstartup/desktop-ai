import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import type { ConfirmRequest } from '../src/shared/agent'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import {
  deletePeerThreadsForAgent,
  deletePeerTrustsForAgent,
  getPeerThread,
  isPeerTrusted,
  listPeerThreads,
  trustPeer
} from '../src/main/agents/peer'
import { notificationManager } from '../src/main/proactive/notify'
import { agentRuntime } from '../src/main/agent/runtime'
import { getSettings, setSettings } from '../src/main/store'

const DESKTOP = 'deleg-d'
const created: string[] = []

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

function toolCall(name: string, args: unknown, id = `call_${name}_${Math.random().toString(36).slice(2)}`): Response {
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

function finish(summary: string): Response {
  return toolCall('finish', { summary })
}

function parseRequest(init?: RequestInit): { system: string; firstUser: string } {
  const body = JSON.parse(String(init?.body ?? '{}')) as {
    messages?: Array<{ role?: string; content?: unknown }>
  }
  const textOf = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text?: string }).text ?? '') : ''))
            .join('\n')
        : ''
  const messages = body.messages ?? []
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n')
  const firstUser = messages.find((m) => m.role === 'user')?.content
  return { system, firstUser: textOf(firstUser) }
}

function setupTarget(): { id: string; name: string } {
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  const id = `agent_dlg_${Math.random().toString(36).slice(2, 8)}`
  const name = `目标${id.slice(-4)}`
  expect(createAgent({ id, name }).ok).toBe(true)
  created.push(id)
  presenceManager.showAgent(id, DESKTOP)
  return { id, name }
}

function collect(): {
  events: Array<Record<string, unknown>>
  waitFor: (p: (e: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>
  off: () => void
} {
  const events: Array<Record<string, unknown>> = []
  const off = agentRuntime.onEvent((e) => events.push(e))
  const waitFor = (predicate: (e: Record<string, unknown>) => boolean, ms = 6000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const existing = events.find(predicate)
      if (existing) return resolve(existing)
      const timer = setTimeout(() => {
        offProbe()
        reject(new Error(`event wait timeout; events=${events.map((e) => String(e['type'])).join(',')}`))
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function waitThread(id: string, status: string, ms = 6000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    if (getPeerThread(id)?.status === status) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`thread ${id} did not reach ${status}; state=${getPeerThread(id)?.status}`)
}

afterEach(async () => {
  for (const t of agentRuntime.listTasks()) await agentRuntime.stopTask(t.id)
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deletePeerThreadsForAgent(id)
    deletePeerTrustsForAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('peer delegation lifecycle', () => {
  it('waits for a synchronous call_agent result and remembers trust after the first confirmation', async () => {
    const target = setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const callerCounts = new Map<string, number>()
    let confirmCount = 0
    const offConfirm = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:confirm-request') return
      const request = evt['request'] as ConfirmRequest | undefined
      if (request?.tool !== 'call_agent') return
      confirmCount++
      void agentRuntime.confirm(request.callId, true, request.taskId)
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        return finish(firstUser.includes('二') ? '子任务二完成' : '子任务完成')
      }
      const n = (callerCounts.get(firstUser) ?? 0) + 1
      callerCounts.set(firstUser, n)
      if (firstUser.includes('测试同步委托')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '执行同步子任务' })
        return finish('第一次委托完成')
      }
      if (firstUser.includes('第二次委托')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '执行同步子任务二' })
        return finish('第二次委托完成')
      }
      return finish('其他完成')
    }) as typeof fetch
    const { waitFor, off } = collect()
    try {
      const first = await agentRuntime.startTask('测试同步委托', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(first.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === first.taskId)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id && t.kind === 'delegation'
      )
      expect(thread).toBeTruthy()
      expect(thread?.status).toBe('done')
      expect(thread?.callerTaskId).toBe(first.taskId)
      expect(thread?.result?.ok).toBe(true)
      expect(thread?.result?.summary).toBe('子任务完成')
      expect(thread?.deliverResult).not.toBe(true)
      expect(confirmCount).toBe(1)
      expect(isPeerTrusted(MAIN_AGENT_ID, target.id)).toBe(true)

      const second = await agentRuntime.startTask('第二次委托', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(second.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === second.taskId)
      expect(confirmCount).toBe(1)
      const threads = listPeerThreads().filter((t) => t.targetAgentId === target.id)
      expect(threads.some((t) => t.result?.summary === '子任务二完成')).toBe(true)
      const targetTasks = agentRuntime.listStoredTasks(50).filter((t) => t.agentId === target.id)
      expect(targetTasks.some((t) => t.summary === '子任务二完成')).toBe(true)
    } finally {
      off()
      offConfirm()
      globalThis.fetch = originalFetch
    }
  })

  it('pushes an async result into a running caller and uses the inbox when the caller has ended', async () => {
    const target = setupTarget()
    trustPeer(MAIN_AGENT_ID, target.id)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const callerCounts = new Map<string, number>()
    const gates = new Map<string, ReturnType<typeof deferred>>()
    gates.set('快速任务', deferred())
    gates.set('收件箱任务', deferred())
    const targetFinished = new Map<string, ReturnType<typeof deferred>>()
    targetFinished.set('快速任务', deferred())
    const offTarget = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:done' || evt['agentId'] !== target.id) return
      const goal = String(evt['summary'] ?? '')
      for (const [label, d] of targetFinished) {
        if (label === '快速任务' && goal === '快速任务完成') d.resolve()
      }
    })
    let inboxReleased = false
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        if (firstUser.includes('快速任务')) {
          await gates.get('快速任务')!.promise
          return finish('快速任务完成')
        }
        if (firstUser.includes('收件箱任务')) {
          if (!inboxReleased) {
            // 等测试确认调用者已经结束再释放
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 120)
            })
            inboxReleased = true
          }
          await gates.get('收件箱任务')!.promise
          return finish('收件箱结果')
        }
        return finish('目标其他完成')
      }
      const n = (callerCounts.get(firstUser) ?? 0) + 1
      callerCounts.set(firstUser, n)
      if (firstUser.includes('异步委托运行中')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '快速任务', async: true })
        gates.get('快速任务')!.resolve()
        await targetFinished.get('快速任务')!.promise
        return finish('调用者继续完成')
      }
      if (firstUser.includes('异步委托结束后收件')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '收件箱任务', async: true })
        return finish('调用者先结束')
      }
      return finish('其他完成')
    }) as typeof fetch
    const { events, waitFor, off } = collect()
    try {
      const running = await agentRuntime.startTask('异步委托运行中', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(running.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === running.taskId)
      const pushed = events.find(
        (e) => e['type'] === 'agent:peer-result' && e['taskId'] === running.taskId
      )
      expect(pushed).toBeTruthy()
      const pushedResult = pushed?.['result'] as { summary?: string; status?: string } | undefined
      expect(pushedResult?.summary).toBe('快速任务完成')
      const runningThread = listPeerThreads().find(
        (t) => t.callerTaskId === running.taskId && t.targetAgentId === target.id
      )
      expect(runningThread?.status).toBe('done')
      expect(runningThread?.deliverResult).not.toBe(true)

      const ended = await agentRuntime.startTask('异步委托结束后收件', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(ended.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === ended.taskId)
      await new Promise((r) => setTimeout(r, 180))
      gates.get('收件箱任务')!.resolve()
      await waitFor(
        (e) =>
          e['type'] === 'agent:done' &&
          e['agentId'] === target.id &&
          e['summary'] === '收件箱结果'
      )
      await new Promise((r) => setTimeout(r, 60))
      const inbox = notificationManager.list(200).some((n) => n.summary?.includes('收件箱结果'))
      expect(inbox).toBe(true)
      const endedThread = listPeerThreads().find(
        (t) => t.callerTaskId === ended.taskId && t.targetAgentId === target.id
      )
      expect(endedThread?.status).toBe('done')
      expect(endedThread?.deliverResult).not.toBe(true)
    } finally {
      off()
      offTarget()
      globalThis.fetch = originalFetch
    }
  })

  it('supports observe, wait, and cancel tools on delegated peer tasks', async () => {
    const target = setupTarget()
    trustPeer(MAIN_AGENT_ID, target.id)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const callerCounts = new Map<string, number>()
    const gate = deferred()
    const started = deferred()
    const cancelStarted = deferred()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        if (firstUser.includes('等待闸门')) {
          started.resolve()
          await gate.promise
          return finish('闸门完成')
        }
        if (firstUser.includes('取消我')) {
          cancelStarted.resolve()
          await new Promise<void>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('aborted')), 5000)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('aborted'))
            })
          })
        }
        return finish('目标其他完成')
      }
      const n = (callerCounts.get(firstUser) ?? 0) + 1
      callerCounts.set(firstUser, n)
      if (firstUser.includes('启动异步任务')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '等待闸门', async: true })
        return finish('已启动')
      }
      if (firstUser.includes('观察并等待')) {
        if (n === 1) {
          const thread = listPeerThreads().find(
            (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id && t.taskId
          )
          return toolCall('observe_agent_task', { threadId: thread?.id })
        }
        if (n === 2) {
          const thread = listPeerThreads().find(
            (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id && t.taskId
          )
          return toolCall('wait_agent_task', { threadId: thread?.id, timeoutMs: 5000 })
        }
        return finish('观察并等待完成')
      }
      if (firstUser.includes('启动可取消任务')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '取消我', async: true })
        return finish('可取消任务已启动')
      }
      if (firstUser.includes('取消对等任务')) {
        if (n === 1) {
          const thread = listPeerThreads().find(
            (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id && t.kind === 'delegation' && t.status !== 'done' && t.status !== 'failed' && t.status !== 'stopped'
          )
          return toolCall('cancel_agent_task', { threadId: thread?.id })
        }
        return finish('已执行取消')
      }
      return finish('其他完成')
    }) as typeof fetch
    const { events, waitFor, off } = collect()
    try {
      const starter = await agentRuntime.startTask('启动异步任务', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(starter.error).toBeUndefined()
      await started.promise
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === starter.taskId)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id && t.taskId
      )
      expect(thread?.taskId).toBeTruthy()

      const watcher = await agentRuntime.startTask('观察并等待', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['observe_agent_task', 'wait_agent_task', 'finish']
      })
      expect(watcher.error).toBeUndefined()
      const observeEnd = await waitFor(
        (e) =>
          e['type'] === 'agent:tool-end' &&
          e['name'] === 'observe_agent_task' &&
          e['taskId'] === watcher.taskId
      )
      expect(observeEnd['ok']).toBe(true)
      expect(String(observeEnd['output'] ?? '')).toContain('running')
      gate.resolve()
      const waitEnd = await waitFor(
        (e) =>
          e['type'] === 'agent:tool-end' &&
          e['name'] === 'wait_agent_task' &&
          e['taskId'] === watcher.taskId
      )
      expect(waitEnd['ok']).toBe(true)
      expect(String(waitEnd['output'] ?? '')).toContain('闸门完成')
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === watcher.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === starter.taskId)

      const starter2 = await agentRuntime.startTask('启动可取消任务', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(starter2.error).toBeUndefined()
      await cancelStarted.promise
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === starter2.taskId)
      const thread2 = listPeerThreads().find(
        (t) =>
          t.callerAgentId === MAIN_AGENT_ID &&
          t.targetAgentId === target.id &&
          t.kind === 'delegation' &&
          ['queued', 'running'].includes(t.status)
      )
      expect(thread2?.id).toBeTruthy()
      const canceller = await agentRuntime.startTask('取消对等任务', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['cancel_agent_task', 'finish']
      })
      expect(canceller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === canceller.taskId)
      await waitThread(thread2!.id, 'stopped')
      const stoppedTask = agentRuntime.getTask(thread2!.taskId!)
      expect(stoppedTask?.status).toBe('stopped')
      expect(events.some((e) => e['type'] === 'agent:done' && e['taskId'] === canceller.taskId)).toBe(true)
    } finally {
      gate.resolve()
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('asks the user to choose insert / queue when the target is busy', async () => {
    const target = setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const started = deferred()
    let callerCalls = 0
    let deliveryEvent: Record<string, unknown> | null = null
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        started.resolve()
        await new Promise<void>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('aborted')), 5000)
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          })
        })
        return finish('忙碌目标结束')
      }
      if (firstUser.includes('向忙碌目标发消息')) {
        callerCalls++
        if (callerCalls === 1) {
          return toolCall('message_agent', { to: target.id, text: '给忙碌目标的消息' })
        }
        return finish('消息已排队')
      }
      return finish('其他完成')
    }) as typeof fetch
    const offDelivery = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:peer-delivery') return
      deliveryEvent = evt
      void agentRuntime.peerDelivery(String(evt['requestId']), 'queue')
    })
    const { waitFor, off } = collect()
    try {
      const longTask = await agentRuntime.startTask('忙碌目标', {
        source: 'chat',
        agentId: target.id,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(longTask.error).toBeUndefined()
      await started.promise
      const caller = await agentRuntime.startTask('向忙碌目标发消息', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['message_agent', 'finish']
      })
      expect(caller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === caller.taskId)
      expect(deliveryEvent).toBeTruthy()
      expect(String(deliveryEvent?.['targetName'] ?? '')).toContain('目标')
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id
      )
      expect(thread?.delivery).toBe('queue')
      expect(thread?.status).toBe('queued')
      await agentRuntime.stopTask(longTask.taskId)
    } finally {
      offDelivery()
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('shares only the explicitly selected context after confirmation', async () => {
    const target = setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let callerCalls = 0
    let confirmCount = 0
    const offConfirm = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:confirm-request') return
      const request = evt['request'] as ConfirmRequest | undefined
      if (request?.tool !== 'share_context') return
      confirmCount++
      void agentRuntime.confirm(request.callId, true, request.taskId)
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        return finish(firstUser.includes('用户选中的一段话') ? '已收到共享上下文' : '目标其他完成')
      }
      if (firstUser.includes('共享上下文测试')) {
        callerCalls++
        if (callerCalls === 1) {
          return toolCall('share_context', {
            to: target.id,
            items: ['用户选中的一段话', '文件引用：/tmp/example.txt'],
            note: '供参考'
          })
        }
        return finish('共享上下文已发送')
      }
      return finish('其他完成')
    }) as typeof fetch
    const { waitFor, off } = collect()
    try {
      const caller = await agentRuntime.startTask('共享上下文测试', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['share_context', 'finish']
      })
      expect(caller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === caller.taskId)
      expect(confirmCount).toBe(1)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id
      )
      expect(thread?.sharedContext).toBe(true)
      expect(thread?.messages[0]?.text).toContain('用户选中的一段话')
      await waitThread(thread!.id, 'done')
      const targetTask = agentRuntime.getTask(thread!.taskId!)
      expect(targetTask?.goal).toContain('用户选中的一段话')
      expect(targetTask?.summary).toBe('已收到共享上下文')
    } finally {
      off()
      offConfirm()
      globalThis.fetch = originalFetch
    }
  })

  it('auto-shares task summaries to active collaboration threads only when enabled', async () => {
    const target = setupTarget()
    trustPeer(MAIN_AGENT_ID, target.id)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const previousCollaboration = getSettings().collaboration
    const targetStarted = deferred()
    const gate = deferred()
    const callerCounts = new Map<string, number>()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        if (firstUser.includes('保持忙碌')) {
          targetStarted.resolve()
          await gate.promise
          return new Promise<Response>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('aborted')), 5000)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('aborted'))
            })
          })
        }
        return finish('目标其他完成')
      }
      const n = (callerCounts.get(firstUser) ?? 0) + 1
      callerCounts.set(firstUser, n)
      if (firstUser.includes('创建活动线程')) {
        if (n === 1) return toolCall('call_agent', { to: target.id, goal: '保持忙碌', async: true })
        return finish('线程已创建')
      }
      if (firstUser.includes('生成摘要')) return finish('主任务摘要')
      if (firstUser.includes('关闭自动共享')) return finish('不该被自动共享的摘要')
      return finish('其他完成')
    }) as typeof fetch
    const { waitFor, off } = collect()
    try {
      const starter = await agentRuntime.startTask('创建活动线程', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(starter.error).toBeUndefined()
      await targetStarted.promise
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === starter.taskId)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id
      )
      expect(['queued', 'running']).toContain(thread?.status)

      const summaryTask = await agentRuntime.startTask('生成摘要', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(summaryTask.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === summaryTask.taskId)
      const withSummary = getPeerThread(thread!.id)
      expect(withSummary?.messages.some((m) => m.text.includes('[摘要自动共享]') && m.text.includes('主任务摘要'))).toBe(true)

      setSettings({ collaboration: { ...previousCollaboration, autoShareSummary: false } })
      const hiddenTask = await agentRuntime.startTask('关闭自动共享', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(hiddenTask.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === hiddenTask.taskId)
      const withoutSummary = getPeerThread(thread!.id)
      expect(withoutSummary?.messages.some((m) => m.text.includes('不该被自动共享的摘要'))).toBe(false)
    } finally {
      gate.resolve()
      setSettings({ collaboration: previousCollaboration })
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('requires a separate confirmation before a peer task can hand off UI actions', async () => {
    const target = setupTarget()
    trustPeer(MAIN_AGENT_ID, target.id)
    presenceManager.setCurrent(target.id, DESKTOP)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let callerCalls = 0
    let targetCalls = 0
    let confirmCount = 0
    const offConfirm = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:confirm-request') return
      const request = evt['request'] as ConfirmRequest | undefined
      if (request?.tool !== 'click') return
      confirmCount++
      void agentRuntime.confirm(request.callId, false, request.taskId)
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { system, firstUser } = parseRequest(init)
      if (system.includes(`你是「${target.name}」`)) {
        targetCalls++
        if (firstUser.includes('点击测试') && targetCalls === 1) {
          return toolCall('click', { rx: 0.5, ry: 0.5 })
        }
        return finish('界面操作被拒绝后收尾')
      }
      if (firstUser.includes('启动对等界面任务')) {
        callerCalls++
        if (callerCalls === 1) return toolCall('call_agent', { to: target.id, goal: '点击测试', async: true })
        return finish('对等界面任务已启动')
      }
      return finish('其他完成')
    }) as typeof fetch
    const { events, waitFor, off } = collect()
    try {
      const caller = await agentRuntime.startTask('启动对等界面任务', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(caller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === caller.taskId)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === target.id
      )
      expect(thread?.taskId).toBeTruthy()
      await waitThread(thread!.id, 'done')
      expect(confirmCount).toBe(1)
      expect(events.some((e) => e['type'] === 'agent:tool-start' && e['name'] === 'click')).toBe(false)
      expect(agentRuntime.getTask(thread!.taskId!)?.summary).toContain('界面操作被拒绝')
    } finally {
      off()
      offConfirm()
      globalThis.fetch = originalFetch
    }
  })
})
