import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { createAgent, deleteAgent, resetAgentRegistry, updateAgent } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { targetDesktopKey } from '../src/main/agents/desktop'
import {
  createPeerThread,
  deletePeerThreadsForAgent,
  getPeerThread,
  listPeerThreads,
  trustPeer
} from '../src/main/agents/peer'
import { agentRuntime } from '../src/main/agent/runtime'

const DESKTOP = 'rt-d1'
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

function requestText(init?: RequestInit): { system: string; user: string; all: string } {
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
  const user = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')
  return { system, user, all: `${system}\n${user}` }
}

function setupTarget(): string {
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  const id = `agent_rt_${Math.random().toString(36).slice(2, 8)}`
  const res = createAgent({ id, name: `目标${id.slice(-4)}` })
  expect(res.ok).toBe(true)
  created.push(id)
  presenceManager.showAgent(id, DESKTOP)
  return id
}

function collectEvents(): { events: Array<Record<string, unknown>>; waitFor: (p: (e: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>; off: () => void } {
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
      // 防止恰好在检查与订阅之间完成
      const late = events.find(predicate)
      if (late) {
        clearTimeout(timer)
        offProbe()
        resolve(late)
      }
    })
  return { events, waitFor, off }
}

async function waitThread(id: string, status: string, ms = 6000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const t = getPeerThread(id)
    if (t?.status === status) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`thread ${id} did not reach ${status}; state=${JSON.stringify(getPeerThread(id)?.status)}`)
}

afterEach(async () => {
  for (const t of agentRuntime.listTasks()) {
    await agentRuntime.stopTask(t.id)
  }
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deletePeerThreadsForAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('per-identity runtime', () => {
  it('uses the target identity prompt and does not send its private context', async () => {
    const targetId = setupTarget()
    const targetName = `目标${targetId.slice(-4)}`
    updateAgent(targetId, { identity: { extraInstructions: '这是目标身份的私有指令' } })
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let system = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (!system) system = requestText(init).system
      return finish('身份任务完成')
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('身份测试目标', {
        source: 'chat',
        agentId: targetId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(start.error).toBeUndefined()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('done timeout')), 6000)
        const off = agentRuntime.onEvent((e) => {
          if (e['type'] === 'agent:done' && e['taskId'] === start.taskId) {
            clearTimeout(timer)
            off()
            resolve()
          }
        })
      })
      expect(system).toContain('这是目标身份的私有指令')
      expect(system).toContain(targetName)
      const task = agentRuntime.getTask(start.taskId)
      expect(task?.agentId).toBe(targetId)
      const work = JSON.stringify(agentRuntime.getWorkContent(targetId))
      expect(work).not.toContain('workspaceRoot')
      expect(work).not.toContain('permissionProfile')
      expect(work).not.toContain('这是目标身份的私有指令')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('routes peer messages through the tool surface, records the reply, and keeps the work-content boundary', async () => {
    const targetId = setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let callerCalls = 0
    let targetCalls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { all, user } = requestText(init)
      if (user.includes('测试对等消息')) {
        callerCalls++
        if (callerCalls === 1) return toolCall('message_agent', { to: targetId, text: '帮我看一下这件事' })
        return finish('消息已发出')
      }
      if (user.includes('帮我看一下这件事')) {
        targetCalls++
        return finish('目标回复：看完了')
      }
      if (all.includes('目标')) {
        targetCalls++
        return finish('目标回复：看完了')
      }
      return finish('其他任务完成')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const caller = await agentRuntime.startTask('测试对等消息', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['message_agent', 'finish']
      })
      expect(caller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === caller.taskId)
      const thread = listPeerThreads().find(
        (t) => t.callerAgentId === MAIN_AGENT_ID && t.targetAgentId === targetId
      )
      expect(thread).toBeTruthy()
      await waitThread(thread!.id, 'done')
      const done = getPeerThread(thread!.id)!
      expect(done.messages.some((m) => m.kind === 'response' && m.from === targetId)).toBe(true)
      expect(done.messages.some((m) => m.text.includes('目标回复'))).toBe(true)
      expect(done.taskId).toBeTruthy()
      const targetTask = agentRuntime.getTask(done.taskId!)
      expect(targetTask?.agentId).toBe(targetId)
      expect(targetTask?.originDesktopKey).toBe(DESKTOP)
      expect(targetTask?.parentTaskId).toBe(caller.taskId)
      expect(callerCalls).toBeGreaterThanOrEqual(1)
      expect(targetCalls).toBeGreaterThanOrEqual(1)
      // 目标用自己的环境执行，但工作内容只返回任务摘要 / 状态 / 产物
      const work = agentRuntime.getWorkContent(targetId)
      expect(work.status).toBe('idle')
      expect(work.tasks.some((t) => t.summary?.includes('看完了'))).toBe(true)
      expect(JSON.stringify(work)).not.toContain('permissionProfileId')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('inserts a peer message at a safe boundary and resumes the paused work', async () => {
    const targetId = setupTarget()
    trustPeer(MAIN_AGENT_ID, targetId)
    const createdThread = createPeerThread({
      callerAgentId: MAIN_AGENT_ID,
      targetAgentId: targetId,
      participantAgentIds: [MAIN_AGENT_ID, targetId],
      originDesktopKey: DESKTOP,
      status: 'done',
      allowEmpty: true
    })
    expect(createdThread.ok).toBe(true)
    const threadId = createdThread.thread?.id as string
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let longAttempts = 0
    let longStartedResolve: (() => void) | null = null
    const longStarted = new Promise<void>((resolve) => {
      longStartedResolve = resolve
    })
    let callerCalls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (user.includes('请发送插队消息')) {
        callerCalls++
        if (callerCalls === 1) {
          return toolCall('message_agent', {
            to: targetId,
            text: '插队消息',
            threadId,
            delivery: 'insert'
          })
        }
        return finish('插队消息已发送')
      }
      if (user.includes('插队消息')) {
        return finish('插队已完成')
      }
      if (user.includes('长时间任务')) {
        longAttempts++
        if (longAttempts === 1) {
          longStartedResolve?.()
          await new Promise<void>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('aborted')), 4000)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('aborted'))
            })
          })
        }
        return finish('长任务完成')
      }
      return finish('其他任务完成')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const long = await agentRuntime.startTask('长时间任务', {
        source: 'peer',
        agentId: targetId,
        threadId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(long.error).toBeUndefined()
      await longStarted

      const caller = await agentRuntime.startTask('请发送插队消息', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['message_agent', 'finish']
      })
      expect(caller.error).toBeUndefined()
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === long.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === caller.taskId)
      const thread = listPeerThreads().find(
        (t) => t.id === threadId
      )
      expect(thread).toBeTruthy()
      await waitThread(thread!.id, 'done')
      expect(longAttempts).toBeGreaterThanOrEqual(2)
      const done = getPeerThread(thread!.id)!
      expect(done.messages.some((m) => m.text.includes('插队已完成'))).toBe(true)
      // 插入前后目标任务经历 paused → resumed
      expect(events.some((e) => e['type'] === 'agent:paused' && e['taskId'] === long.taskId)).toBe(true)
      expect(events.some((e) => e['type'] === 'agent:resumed' && e['taskId'] === long.taskId)).toBe(true)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('pauses UI tools for an active identity that is not the current pet and never executes them', async () => {
    const targetId = setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (!user.includes('尝试界面操作')) return finish('其他')
      calls++
      if (calls === 1) return toolCall('click', { rx: 0.5, ry: 0.5 })
      return finish('守卫拒绝后收尾')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const start = await agentRuntime.startTask('尝试界面操作', {
        source: 'chat',
        agentId: targetId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['click', 'finish']
      })
      expect(start.error).toBeUndefined()
      const waiting = await waitFor(
        (e) => e['type'] === 'agent:ui-waiting' && e['taskId'] === start.taskId
      )
      expect(waiting['agentId']).toBe(targetId)
      await new Promise((r) => setTimeout(r, 400))
      expect(events.some((e) => e['type'] === 'agent:tool-start' && e['name'] === 'click')).toBe(false)
      expect(agentRuntime.getTask(start.taskId)?.status).toBe('paused')
      await agentRuntime.stopTask(start.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId)
      expect(events.some((e) => e['type'] === 'agent:tool-start' && e['name'] === 'click')).toBe(false)
      expect(agentRuntime.getTask(start.taskId)?.uiDesktopKey).toBeUndefined()
      expect(agentRuntime.getTask(start.taskId)?.status).toBe('stopped')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('prefers the starting desktop when the pet is the current pet on several desktops', async () => {
    const targetId = setupTarget()
    presenceManager.registerDesktop('rt-d2')
    presenceManager.showAgent(targetId, 'rt-d2')
    presenceManager.setCurrent(targetId, DESKTOP)
    presenceManager.setCurrent(targetId, 'rt-d2')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (!user.includes('多桌面界面操作')) return finish('其他')
      calls++
      if (calls === 1) return toolCall('click', { rx: 0.5, ry: 0.5 })
      return finish('完成')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const start = await agentRuntime.startTask('多桌面界面操作', {
        source: 'chat',
        agentId: targetId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['click', 'finish']
      })
      expect(start.error).toBeUndefined()
      const lease = await waitFor(
        (e) => e['type'] === 'agent:ui-lease' && e['taskId'] === start.taskId
      )
      expect(lease['desktopKey']).toBe(DESKTOP)
      expect(agentRuntime.getTask(start.taskId)?.uiDesktopKey).toBe(DESKTOP)
      expect(
        events.some((e) => e['type'] === 'agent:ui-desktop' && e['taskId'] === start.taskId)
      ).toBe(false)
      await agentRuntime.stopTask(start.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('asks which desktop to use when the starting desktop is not one where the pet is current', async () => {
    const targetId = setupTarget()
    presenceManager.registerDesktop('rt-d2')
    presenceManager.showAgent(targetId, 'rt-d2')
    presenceManager.setCurrent(targetId, DESKTOP)
    presenceManager.setCurrent(targetId, 'rt-d2')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (!user.includes('多桌面界面操作')) return finish('其他')
      calls++
      if (calls === 1) return toolCall('click', { rx: 0.5, ry: 0.5 })
      return finish('不应该执行到这里')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const start = await agentRuntime.startTask('多桌面界面操作', {
        source: 'chat',
        agentId: targetId,
        originDesktopKey: 'rt-origin-not-current',
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['click', 'finish']
      })
      expect(start.error).toBeUndefined()
      const choice = await waitFor(
        (e) => e['type'] === 'agent:ui-desktop' && e['taskId'] === start.taskId
      )
      const options = choice['options'] as Array<{ desktopKey: string }>
      expect(options.length).toBeGreaterThanOrEqual(2)
      expect(options.some((o) => o.desktopKey === DESKTOP)).toBe(true)
      await agentRuntime.stopTask(start.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId)
      expect(events.some((e) => e['type'] === 'agent:tool-start' && e['name'] === 'click')).toBe(false)
      expect(agentRuntime.getTask(start.taskId)?.status).toBe('stopped')
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('uses the current pointer desktop by default instead of asking again', async () => {
    const targetId = setupTarget()
    const pointer = targetDesktopKey()
    presenceManager.registerDesktop(pointer)
    presenceManager.showAgent(targetId, pointer)
    presenceManager.setCurrent(targetId, pointer)
    presenceManager.setMode('multi-sync')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (!user.includes('多桌面界面操作')) return finish('其他')
      calls++
      if (calls === 1) return toolCall('click', { rx: 0.5, ry: 0.5 })
      return finish('完成')
    }) as typeof fetch
    const { events, waitFor, off } = collectEvents()
    try {
      const start = await agentRuntime.startTask('多桌面界面操作', {
        source: 'chat',
        agentId: targetId,
        originDesktopKey: 'rt-origin-not-current',
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['click', 'finish']
      })
      expect(start.error).toBeUndefined()
      const lease = await waitFor(
        (e) => e['type'] === 'agent:ui-lease' && e['taskId'] === start.taskId
      )
      expect(lease['desktopKey']).toBe(pointer)
      expect(
        events.some((e) => e['type'] === 'agent:ui-desktop' && e['taskId'] === start.taskId)
      ).toBe(false)
      await agentRuntime.stopTask(start.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === start.taskId)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })

  it('stops only tasks from the target desktop and starts the queued background task from another desktop', async () => {
    setupTarget()
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const started = new Map<string, () => void>()
    const startedPromises = new Map<string, Promise<void>>()
    const hang = async (label: string, init?: RequestInit): Promise<Response> => {
      started.get(label)?.()
      await new Promise<void>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('aborted')), 4000)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new Error('aborted'))
        })
      })
      return finish(`${label}完成`)
    }
    for (const label of ['桌面A任务', '桌面B任务']) {
      startedPromises.set(
        label,
        new Promise<void>((resolve) => {
          started.set(label, resolve)
        })
      )
    }
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { user } = requestText(init)
      if (user.includes('桌面A任务')) return hang('桌面A任务', init)
      if (user.includes('桌面B任务')) return hang('桌面B任务', init)
      return finish('其他')
    }) as typeof fetch
    const { waitFor, off } = collectEvents()
    try {
      const a = await agentRuntime.startTask('桌面A任务', {
        source: 'watch',
        originDesktopKey: 'dA',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      const b = await agentRuntime.startTask('桌面B任务', {
        source: 'watch',
        originDesktopKey: 'dB',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      await startedPromises.get('桌面A任务')
      const stoppedA = await agentRuntime.stopWorkForDesktop('dA')
      expect(stoppedA).toContain(a.taskId)
      expect(stoppedA).not.toContain(b.taskId)
      await startedPromises.get('桌面B任务')
      const stoppedB = await agentRuntime.stopWorkForDesktop('dB')
      expect(stoppedB).toContain(b.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === a.taskId)
      await waitFor((e) => e['type'] === 'agent:done' && e['taskId'] === b.taskId)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  })
})
