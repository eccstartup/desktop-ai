import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID, type PeerThread } from '../src/shared/agents'
import {
  LINE_AFTERGLOW_MS,
  buildLineEdges
} from '../src/main/agents/line-activity'
import {
  isPeerThreadActive,
  peerAwarenessSignature,
  renderPeerAwareness,
  type PeerAwarenessEntry,
  type PeerAwarenessThread
} from '../src/main/agent/runtime-peer-awareness'
import { agentRuntime } from '../src/main/agent/runtime'
import {
  createAgent,
  deleteAgent,
  resetAgentRegistry
} from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'

const DESKTOP = 'peer-awareness-d1'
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

function thread(patch: Partial<PeerThread> = {}): PeerThread {
  return {
    id: 'th_1',
    callerAgentId: 'zhiliao',
    targetAgentId: 'xiaomei',
    originDesktopKey: 'space:1',
    delivery: 'insert',
    kind: 'message',
    status: 'running',
    messages: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...patch
  }
}

function peer(patch: Partial<PeerAwarenessEntry> = {}): PeerAwarenessEntry {
  return {
    id: 'xiaomei',
    name: '小美',
    description: '读文档、查资料的搭档',
    callable: true,
    shareWork: true,
    currentDesktopKeys: ['space:1'],
    busy: true,
    activity: 'working',
    currentGoal: '整理供应商资料',
    ...patch
  }
}

function awarenessThread(patch: Partial<PeerAwarenessThread> = {}): PeerAwarenessThread {
  return {
    id: 'th_1',
    callerAgentId: 'zhiliao',
    callerName: '知了',
    targetAgentId: 'xiaomei',
    targetName: '小美',
    kind: 'delegation',
    status: 'running',
    updatedAt: 1000,
    ...patch
  }
}

afterEach(async () => {
  for (const t of agentRuntime.listTasks()) await agentRuntime.stopTask(t.id)
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('collaboration line edges', () => {
  const nodes = new Set(['zhiliao', 'xiaomei'])

  it('shows active threads and hides unrelated endpoints', () => {
    expect(buildLineEdges([thread()], nodes, 5000)).toEqual([
      {
        id: 'xiaomei|zhiliao|message',
        from: 'zhiliao',
        to: 'xiaomei',
        kind: 'message',
        status: 'running',
        label: '消息'
      }
    ])
    expect(buildLineEdges([thread()], new Set(['zhiliao']), 5000)).toEqual([])
  })

  it('keeps a finished line briefly so short interactions are visible', () => {
    const finished = thread({ status: 'done', updatedAt: 10_000 })
    expect(buildLineEdges([finished], nodes, 12_000)[0]?.status).toBe('done')
    expect(
      buildLineEdges([finished], nodes, 10_000 + LINE_AFTERGLOW_MS + 1)
    ).toEqual([])
    expect(buildLineEdges([finished], nodes, 12_000, 0)).toEqual([])
  })

  it('groups multiple threads by pair and kind and prefers an active status', () => {
    const edges = buildLineEdges(
      [
        thread({ id: 'th_done', status: 'done', updatedAt: 1500 }),
        thread({ id: 'th_run', status: 'running', updatedAt: 1000 })
      ],
      nodes,
      2000
    )
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ status: 'running', label: '消息 ×2' })

    const shared = buildLineEdges(
      [thread({ sharedContext: true, status: 'done', updatedAt: 2000 })],
      nodes,
      2000
    )
    expect(shared[0]).toMatchObject({ kind: 'shared', label: '共享' })
  })
})

describe('peer live awareness', () => {
  it('renders presence, activity, allowed goal, and active thread direction', () => {
    const text = renderPeerAwareness([peer()], [awarenessThread()], 'zhiliao')
    expect(text).toContain('「小美」（id: xiaomei）')
    expect(text).toContain('正在工作')
    expect(text).toContain('当前是 1 个桌面的当前宠物')
    expect(text).toContain('当前目标：「整理供应商资料」')
    expect(text).toContain('你 → 小美：委托 · 进行中')
    expect(text).toContain('可被呼叫')
  })

  it('handles no visible peers and more than eight active threads', () => {
    expect(renderPeerAwareness([], [], 'zhiliao')).toContain('此刻没有可见的对等智能体')
    const many = Array.from({ length: 10 }, (_, i) =>
      awarenessThread({ id: `th_${i}`, updatedAt: i })
    )
    const text = renderPeerAwareness([peer()], many, 'zhiliao')
    expect(text).toContain('还有 2 条正在进行的线程')
  })

  it('changes the signature when a peer becomes busy or a thread changes state', () => {
    const p = peer()
    const t = awarenessThread()
    const base = peerAwarenessSignature([p], [t])
    expect(peerAwarenessSignature([p], [t])).toBe(base)
    expect(peerAwarenessSignature([{ ...p, busy: false, activity: 'idle' }], [t])).not.toBe(base)
    expect(peerAwarenessSignature([p], [{ ...t, status: 'waiting-user' }])).not.toBe(base)
    expect(peerAwarenessSignature([p], [{ ...t, updatedAt: 2000 }])).not.toBe(base)
  })

  it('agrees which peer thread states are active', () => {
    expect(isPeerThreadActive('running')).toBe(true)
    expect(isPeerThreadActive('waiting-user')).toBe(true)
    expect(isPeerThreadActive('done')).toBe(false)
    expect(isPeerThreadActive('stopped')).toBe(false)
  })
})

describe('peer awareness in a live runtime task', () => {
  it('injects the live peer status into the model context', async () => {
    presenceManager.registerDesktop(DESKTOP)
    presenceManager.setMode('multi')
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
    const peerId = `peer_aware_${Math.random().toString(36).slice(2, 8)}`
    expect(createAgent({ id: peerId, name: '小美测试' }).ok).toBe(true)
    created.push(peerId)
    presenceManager.showAgent(peerId, DESKTOP)

    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const bodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_finish_peers',
                    function: { name: 'finish', arguments: '{"summary":"看到了其他智能体"}' }
                  }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    try {
      const result = await agentRuntime.runVoiceTask('现在桌面上还有谁', {
        observe: false,
        timeoutMs: 5_000
      })
      expect(result.ok).toBe(true)
      const prompts = bodies.join('\n')
      expect(prompts).toContain('对等智能体实时状态')
      expect(prompts).toContain('小美测试')
      expect(prompts).toContain('此刻空闲')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
