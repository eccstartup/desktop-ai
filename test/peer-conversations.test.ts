import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import {
  deletePeerThreadsForAgent,
  deletePeerTrustsForAgent,
  getPeerThread,
  listPeerThreads,
  trustPeer
} from '../src/main/agents/peer'
import { agentRuntime } from '../src/main/agent/runtime'

const DESKTOP = 'peer-conversation-d'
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

function finish(summary: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_finish_${Math.random().toString(36).slice(2)}`,
                function: { name: 'finish', arguments: JSON.stringify({ summary }) }
              }
            ]
          }
        }
      ]
    }
  ])
}

function toolCall(name: string, args: unknown): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${name}_${Math.random().toString(36).slice(2)}`,
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    }
  ])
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
            .map((part) =>
              part && typeof part === 'object' && 'text' in part
                ? String((part as { text?: string }).text ?? '')
                : ''
            )
            .join('\n')
        : ''
  const messages = body.messages ?? []
  return {
    system: messages
      .filter((message) => message.role === 'system')
      .map((message) => textOf(message.content))
      .join('\n'),
    firstUser: textOf(messages.find((message) => message.role === 'user')?.content)
  }
}

function setupAgent(name: string): { id: string; name: string } {
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  const id = `agent_conv_${Math.random().toString(36).slice(2, 8)}`
  const fullName = `${name}${id.slice(-3)}`
  expect(createAgent({ id, name: fullName }).ok).toBe(true)
  created.push(id)
  presenceManager.showAgent(id, DESKTOP)
  presenceManager.setCurrent(id, DESKTOP)
  return { id, name: fullName }
}

async function waitThread(id: string, status = 'done', ms = 6000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const thread = getPeerThread(id)
    if (thread?.status === status) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`thread ${id} did not become ${status}: ${getPeerThread(id)?.status}`)
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) await agentRuntime.stopTask(task.id)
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

describe('agent conversation sessions', () => {
  it('reuses the latest session, starts isolated sessions, and carries only this session history', async () => {
    const target = setupAgent('小蜜')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const targetRequests: Array<{ system: string; firstUser: string }> = []
    const events: Array<Record<string, unknown>> = []
    const offEvents = agentRuntime.onEvent((event) => events.push(event))
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const request = parseRequest(init)
      if (request.system.includes(`你是「${target.name}」`)) {
        targetRequests.push(request)
        return finish(request.firstUser.includes('第二条') ? '收到第二条' : request.firstUser.includes('新话题') ? '新会话回复' : '收到第一条')
      }
      return finish('其他')
    }) as typeof fetch
    try {
      const first = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [target.id],
        text: '第一条：只记得西瓜'
      })
      expect(first.ok).toBe(true)
      await waitThread(first.threadId!)

      const firstThread = getPeerThread(first.threadId!)!
      const { showPeerConversationWindow } = await import('../src/main/windows')
      expect(showPeerConversationWindow(first.threadId!)).toBe(true)
      expect(firstThread.conversationKind).toBe('direct')
      expect(firstThread.participantAgentIds.sort()).toEqual([MAIN_AGENT_ID, target.id].sort())
      expect(firstThread.messages.map((message) => message.from)).toEqual([
        MAIN_AGENT_ID,
        target.id
      ])
      expect(firstThread.messages[1]?.text).toBe('收到第一条')
      expect(
        events.some(
          (event) =>
            event['type'] === 'agent:done' &&
            event['agentId'] === target.id &&
            event['threadId'] === first.threadId
        )
      ).toBe(true)

      const second = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [target.id],
        text: '第二条：接着刚才说'
      })
      expect(second.threadId).toBe(first.threadId)
      await waitThread(second.threadId!)
      const reused = getPeerThread(second.threadId!)!
      expect(reused.messages).toHaveLength(4)
      expect(reused.messages.at(-1)?.text).toBe('收到第二条')
      expect(targetRequests[1]?.system).toContain('第一条：只记得西瓜')

      const fresh = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [target.id],
        text: '新话题：完全不提西瓜',
        newSession: true
      })
      expect(fresh.threadId).not.toBe(first.threadId)
      await waitThread(fresh.threadId!)
      const freshThread = getPeerThread(fresh.threadId!)!
      expect(freshThread.conversationId).toBe(firstThread.conversationId)
      expect(freshThread.sessionIndex).toBe(2)
      expect(freshThread.messages).toHaveLength(2)
      expect(targetRequests[2]?.system).not.toContain('第一条：只记得西瓜')
      expect(targetRequests[2]?.system).not.toContain('第二条：接着刚才说')
      expect(listPeerThreads().filter((thread) => thread.conversationId === firstThread.conversationId)).toHaveLength(2)
    } finally {
      offEvents()
      globalThis.fetch = originalFetch
    }
  })

  it('creates a group chat, triggers only mentioned members, and accepts a mentioned newcomer', async () => {
    const a = setupAgent('小美')
    const b = setupAgent('小工')
    const c = setupAgent('小蜜')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const calls = new Map<string, number>()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const request = parseRequest(init)
      for (const member of [a, b, c]) {
        if (request.system.includes(`你是「${member.name}」`)) {
          calls.set(member.id, (calls.get(member.id) ?? 0) + 1)
          return finish(`${member.name} 收到：${request.firstUser.includes('只请小工') ? '只回这一条' : request.firstUser.includes('加入') ? '新成员加入' : '群聊问候'}`)
        }
      }
      return finish('其他')
    }) as typeof fetch
    try {
      const group = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [a.id, b.id],
        text: '大家好，先见个面'
      })
      expect(group.ok).toBe(true)
      await waitThread(group.threadId!)
      const thread = getPeerThread(group.threadId!)!
      expect(thread.conversationKind).toBe('group')
      expect(thread.participantAgentIds.sort()).toEqual([MAIN_AGENT_ID, a.id, b.id].sort())
      expect(calls.get(a.id)).toBe(1)
      expect(calls.get(b.id)).toBe(1)
      expect(thread.messages.filter((message) => message.kind === 'response')).toHaveLength(2)

      const targeted = await agentRuntime.sendPeerThreadUserMessage(
        thread.id,
        `@${b.name} 只请小工回答一下`
      )
      expect(targeted.ok).toBe(true)
      await waitThread(thread.id)
      expect(calls.get(a.id)).toBe(1)
      expect(calls.get(b.id)).toBe(2)
      expect(getPeerThread(thread.id)?.messages.at(-1)?.from).toBe(b.id)

      const join = await agentRuntime.sendPeerThreadUserMessage(
        thread.id,
        `@${c.name} 加入这个群聊`
      )
      expect(join.ok).toBe(true)
      await waitThread(thread.id)
      const joined = getPeerThread(thread.id)!
      expect(joined.participantAgentIds).toContain(c.id)
      expect(joined.messages.at(-1)?.from).toBe(c.id)
      expect(calls.get(c.id)).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('keeps call_agent asynchronous by default and lets the caller finish before the target', async () => {
    const target = setupAgent('小美')
    trustPeer(MAIN_AGENT_ID, target.id)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let releaseTarget!: () => void
    const targetGate = new Promise<void>((resolve) => {
      releaseTarget = resolve
    })
    const callerCounts = new Map<string, number>()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const request = parseRequest(init)
      if (request.system.includes(`你是「${target.name}」`)) {
        await targetGate
        return finish('慢任务完成')
      }
      const n = (callerCounts.get(request.firstUser) ?? 0) + 1
      callerCounts.set(request.firstUser, n)
      if (n === 1) {
        return toolCall('call_agent', {
          to: target.id,
          goal: '慢任务',
          newSession: true,
          title: '不阻塞调用者的会话'
        })
      }
      return finish('已经发出，不用等对方')
    }) as typeof fetch
    try {
      const caller = await agentRuntime.startTask('异步会话消息', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(caller.error).toBeUndefined()
      const callerDone = await agentRuntime.waitForTaskCompletion(caller.taskId, 3000)
      expect(callerDone.status).toBe('done')
      expect(callerDone.summary).toBe('已经发出，不用等对方')
      const thread = listPeerThreads().find((item) => item.targetAgentId === target.id)
      expect(thread?.conversationKind).toBe('direct')
      // 目标仍被闸门挡着：默认异步时调用者不会卡在这里
      const beforeRelease = getPeerThread(thread!.id)!
      expect(beforeRelease.status).not.toBe('done')
      releaseTarget()
      await waitThread(thread!.id)
      expect(getPeerThread(thread!.id)?.result?.summary).toBe('慢任务完成')
    } finally {
      releaseTarget()
      globalThis.fetch = originalFetch
    }
  })
})
