import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { materialManager } from '../src/main/materials/manager'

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

describe('materials runtime tools', () => {
  it('advertises the library and lets the agent search it', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const token = `资料检索令牌-${Date.now()}`
    const imported = materialManager.importText({
      title: `合同-${Date.now()}`,
      text: `# 付款\n${token} 是付款条件。`,
      source: { kind: 'text' }
    })
    expect(imported.ok).toBe(true)
    const original = globalThis.fetch
    let calls = 0
    let secondBody = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      if (calls === 1) return toolCall('call_search', 'search_materials', { query: token })
      secondBody = String(init?.body ?? '')
      return toolCall('call_finish', 'finish', { summary: '已查到付款条件' })
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('material runtime timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('查一下付款条件', {
        source: 'watch',
        allowTools: ['search_materials', 'read_material', 'finish'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const result = await done
      expect(result['status']).toBe('done')
      expect(secondBody).toContain(token)
    } finally {
      globalThis.fetch = original
      if (imported.material) materialManager.delete(imported.material.id)
    }
  })

  it('registers stable citation refs and returns the cited snapshot on finish', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const token = `引用登记令牌-${Date.now()}`
    const imported = materialManager.importText({
      title: `合同-${Date.now()}`,
      text: `# 付款\n${token} 是付款条件。`,
      source: { kind: 'text' }
    })
    expect(imported.ok).toBe(true)
    const original = globalThis.fetch
    let calls = 0
    let citedBody = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      if (calls === 1) return toolCall('call_search', 'search_materials', { query: token })
      citedBody = String(init?.body ?? '')
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_finish',
                    function: {
                      name: 'finish',
                      arguments: JSON.stringify({
                        summary: `付款条件是 ${token} [资料 M1]。`
                      })
                    }
                  }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('citation runtime timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('引用付款条件', {
        source: 'watch',
        allowTools: ['search_materials', 'read_material', 'finish'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      expect(citedBody).toBe('')
      const result = await done
      expect(result['status']).toBe('done')
      // 第二轮请求里模型能看到并引用工具返回的稳定标识
      expect(citedBody).toContain('[资料 M1]')
      const citations = result['citations'] as Array<Record<string, unknown>>
      expect(citations).toHaveLength(1)
      expect(citations[0]['ref']).toBe('M1')
      expect(citations[0]['materialId']).toBe(imported.material!.id)
      expect(citations[0]['snapshotId']).toBe(imported.material!.latestSnapshotId)
      expect(String(citations[0]['excerpt'])).toContain(token)
      expect(String(citations[0]['title'])).toContain('合同')
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.citations).toHaveLength(1)
    } finally {
      globalThis.fetch = original
      if (imported.material) materialManager.delete(imported.material.id)
    }
  })
})
