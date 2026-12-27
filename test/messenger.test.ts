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
import {
  buildMessengerSnapshot,
  markMessengerRead,
  messengerUnreadCount
} from '../src/main/agents/messenger'
import { agentRuntime } from '../src/main/agent/runtime'
import { deleteSession, getSession, listSessions, saveSession } from '../src/main/store'

const DESKTOP = 'messenger-test-d'
const createdAgents: string[] = []
const createdSessions: Array<{ id: string; agentId: string }> = []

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

function setupAgent(name: string): { id: string; name: string } {
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  const id = `agent_msg_${Math.random().toString(36).slice(2, 8)}`
  const fullName = `${name}${id.slice(-3)}`
  expect(createAgent({ id, name: fullName }).ok).toBe(true)
  createdAgents.push(id)
  presenceManager.showAgent(id, DESKTOP)
  presenceManager.setCurrent(id, DESKTOP)
  return { id, name: fullName }
}

async function waitThread(id: string, ms = 6000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const thread = getPeerThread(id)
    if (thread?.status === 'done') return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`thread ${id} did not finish: ${getPeerThread(id)?.status}`)
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) await agentRuntime.stopTask(task.id)
  for (const session of createdSessions.splice(0)) {
    deleteSession(session.id, session.agentId)
  }
  for (const id of createdAgents.splice(0)) {
    presenceManager.forgetAgent(id)
    deletePeerThreadsForAgent(id)
    deletePeerTrustsForAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('message center snapshots', () => {
  it('merges user-agent sessions and peer sessions and tracks per-session unread', async () => {
    const target = setupAgent('小美')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: unknown }> }
      const text = JSON.stringify(body.messages ?? [])
      return finish(text.includes(target.name) ? '来自小美的回复' : '收到')
    }) as typeof fetch
    try {
      const sessionId = `msg_session_${Math.random().toString(36).slice(2, 8)}`
      createdSessions.push({ id: sessionId, agentId: target.id })
      const now = Date.now()
      saveSession(
        {
          id: sessionId,
          agentId: target.id,
          title: '一个日常对话',
          createdAt: now,
          updatedAt: now,
          turns: [{ id: 'u1', role: 'user', text: '你好，我是用户', ts: now }]
        },
        target.id
      )
      // 先建立已读基线（老数据不产生未读洪水）。
      expect(buildMessengerSnapshot().conversations.some((c) => c.id === `human:${target.id}`)).toBe(true)
      const draft = getSession(sessionId, target.id)!
      saveSession(
        {
          ...draft,
          updatedAt: now + 10,
          turns: [...draft.turns, { id: 'a1', role: 'assistant', text: '你好，我是小美', ts: now + 10 }]
        },
        target.id
      )
      const afterReply = buildMessengerSnapshot()
      const human = afterReply.conversations.find((c) => c.id === `human:${target.id}`)!
      const humanSession = human.sessions.find((s) => s.id === sessionId)!
      expect(humanSession.unread).toBe(1)
      expect(humanSession.preview).toContain('你好，我是小美')
      expect(human.unread).toBeGreaterThanOrEqual(1)

      expect(markMessengerRead({ kind: 'chat', id: sessionId, agentId: target.id }).ok).toBe(true)
      expect(
        buildMessengerSnapshot()
          .conversations.find((c) => c.id === `human:${target.id}`)!
          .sessions.find((s) => s.id === sessionId)!.unread
      ).toBe(0)

      const sent = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [target.id],
        text: '智能体之间的新对话'
      })
      expect(sent.ok).toBe(true)
      await waitThread(sent.threadId!)
      const thread = getPeerThread(sent.threadId!)!
      const peerSnapshot = buildMessengerSnapshot()
      const peer = peerSnapshot.conversations.find((c) => c.id === thread.conversationId)!
      expect(peer.kind).toBe('agent-agent')
      expect(peer.sessions.some((s) => s.id === thread.id)).toBe(true)
      expect(peer.sessions.find((s) => s.id === thread.id)!.unread).toBeGreaterThan(0)
      expect(markMessengerRead({ kind: 'peer', id: thread.id }).ok).toBe(true)
      expect(
        buildMessengerSnapshot()
          .conversations.find((c) => c.id === thread.conversationId)!
          .sessions.find((s) => s.id === thread.id)!.unread
      ).toBe(0)

      const followUp = await agentRuntime.sendPeerThreadUserMessage(
        thread.id,
        '用户插话：再确认一下'
      )
      expect(followUp.ok).toBe(true)
      await waitThread(thread.id)
      const unreadPeer = buildMessengerSnapshot()
        .conversations.find((c) => c.id === thread.conversationId)!
        .sessions.find((s) => s.id === thread.id)!
      expect(unreadPeer.unread).toBe(1)
      expect(typeof messengerUnreadCount()).toBe('number')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('creates user groups, renames and manages members, and lets an agent pull multiple groups', async () => {
    const a = setupAgent('小工')
    const b = setupAgent('小蜜')
    const c = setupAgent('小知')
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: unknown }> }
      const text = JSON.stringify(body.messages ?? [])
      return finish(text.includes(a.name) ? '小工收到' : text.includes(b.name) ? '小蜜收到' : '小知收到')
    }) as typeof fetch
    try {
      const created = agentRuntime.createUserGroupConversation([a.id, b.id], '周末计划')
      expect(created.ok).toBe(true)
      expect(created.threadId).toBeTruthy()
      let snapshot = buildMessengerSnapshot()
      let group = snapshot.conversations.find((item) => item.id === created.conversationId)!
      expect(group.kind).toBe('group')
      expect(group.title).toBe('周末计划')
      expect(group.createdBy).toBe('user')
      expect(group.participantAgentIds.sort()).toEqual([a.id, b.id].sort())
      expect(group.sessions).toHaveLength(1)

      const updated = agentRuntime.updateUserGroupConversation({
        conversationId: created.conversationId!,
        title: '周末计划·改',
        participantAgentIds: [a.id, b.id, c.id]
      })
      expect(updated.ok).toBe(true)
      snapshot = buildMessengerSnapshot()
      group = snapshot.conversations.find((item) => item.id === created.conversationId)!
      expect(group.title).toBe('周末计划·改')
      expect(group.participantAgentIds.sort()).toEqual([a.id, b.id, c.id].sort())

      // 用户创建的群聊也能「新会话」，session 共享群聊元数据、上下文互相隔离。
      const fresh = agentRuntime.newPeerSession(created.threadId!)
      expect(fresh.ok).toBe(true)
      expect(fresh.thread!.conversationId).toBe(created.conversationId)
      expect(fresh.thread!.sessionIndex).toBe(2)
      expect(
        buildMessengerSnapshot()
          .conversations.find((item) => item.id === created.conversationId)!
          .sessions
      ).toHaveLength(2)

      // 用户往群聊发消息：选中全体成员时每个都会处理，但不会串到别的 session。
      const message = await agentRuntime.sendPeerThreadUserMessage(
        created.threadId!,
        '大家好，这是第一条群消息',
        undefined,
        [a.id, b.id, c.id]
      )
      expect(message.ok).toBe(true)
      await waitThread(created.threadId!)
      const thread = getPeerThread(created.threadId!)!
      expect(thread.messages.slice(1).map((m) => m.from).sort()).toEqual([a.id, b.id, c.id].sort())
      expect(getPeerThread(fresh.thread!.id)!.messages).toHaveLength(0)

      // 同一个智能体可以拉多个群，即便成员完全相同，也不应被合并成一个群。
      const first = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [a.id, b.id],
        text: '第一个群',
        newGroup: true,
        title: '项目 A'
      })
      expect(first.ok).toBe(true)
      await waitThread(first.threadId!)
      const second = await agentRuntime.sendPeerConversation({
        fromAgentId: MAIN_AGENT_ID,
        targetAgentIds: [a.id, b.id],
        text: '第二个群',
        newGroup: true,
        title: '项目 B'
      })
      expect(second.ok).toBe(true)
      await waitThread(second.threadId!)
      const firstThread = getPeerThread(first.threadId!)!
      const secondThread = getPeerThread(second.threadId!)!
      expect(firstThread.conversationId).not.toBe(secondThread.conversationId)
      const groups = buildMessengerSnapshot().conversations
      expect(groups.find((item) => item.title === '项目 A')?.sessions.some((s) => s.id === firstThread.id)).toBe(true)
      expect(groups.find((item) => item.title === '项目 B')?.sessions.some((s) => s.id === secondThread.id)).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('lets an agent pull several groups from call_agent using newGroup', async () => {
    const a = setupAgent('小甲')
    const b = setupAgent('小乙')
    trustPeer(MAIN_AGENT_ID, a.id)
    trustPeer(MAIN_AGENT_ID, b.id)
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const raw = String(init?.body ?? '')
      // 调用方是知了的主任务；目标智能体的 peer 任务系统提示里带「智能体对话会话」。
      if (raw.includes('请拉两个群') && !raw.includes('智能体对话会话')) {
        if (!raw.includes('消息已发到')) {
          return toolCall('call_agent', {
            to: [a.id, b.id],
            goal: '第一组的消息',
            newGroup: true,
            title: '工具建的第一组'
          })
        }
        if (!raw.includes('工具建的第二组')) {
          return toolCall('call_agent', {
            to: [a.id, b.id],
            goal: '第二组的消息',
            newGroup: true,
            title: '工具建的第二组'
          })
        }
        return finish('两个群都拉好了')
      }
      return finish('收到群消息')
    }) as typeof fetch
    try {
      const started = await agentRuntime.startTask('请拉两个群', {
        source: 'chat',
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['call_agent', 'finish']
      })
      expect(started.error).toBeUndefined()
      const done = await agentRuntime.waitForTaskCompletion(started.taskId, 6000)
      expect(done.status).toBe('done')
      const conversationIds = new Set(
        listPeerThreads()
          .filter((thread) => thread.participantAgentIds.includes(a.id) && thread.participantAgentIds.includes(b.id))
          .map((thread) => thread.conversationId)
      )
      const snapshot = buildMessengerSnapshot()
      const groups = snapshot.conversations.filter(
        (item) =>
          item.kind === 'group' &&
          (item.title === '工具建的第一组' || item.title === '工具建的第二组')
      )
      expect(groups).toHaveLength(2)
      expect(new Set(groups.map((g) => g.id)).size).toBe(2)
      expect(conversationIds.size).toBeGreaterThanOrEqual(2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('keeps every created session listed even before its first message', () => {
    const a = setupAgent('小安')
    const created = agentRuntime.createUserGroupConversation([a.id, setupAgent('小和').id], '空群')
    expect(created.ok).toBe(true)
    const group = buildMessengerSnapshot().conversations.find(
      (item) => item.id === created.conversationId
    )!
    expect(group.sessions).toHaveLength(1)
    expect(group.sessions[0]?.preview).toBe('空白会话')
    expect(group.unread).toBe(0)
    expect(listPeerThreads().some((t) => t.id === created.threadId)).toBe(true)
    expect(listSessions(a.id)).toHaveLength(0)
  })
})
