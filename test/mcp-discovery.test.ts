import { describe, expect, it, vi } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { mcpManager } from '../src/main/mcp/manager'
import type { ToolSpec } from '../src/shared/agent'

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

function toolCall(name: string, args: unknown): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_${name}`,
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    }
  ])
}

function toolNames(body: string): string[] {
  try {
    const data = JSON.parse(body) as { tools?: Array<{ function?: { name?: string } }>; messages?: unknown }
    return (data.tools ?? []).map((t) => t.function?.name ?? '')
  } catch {
    return []
  }
}

describe('MCP tool discovery', () => {
  it('defers large MCP tool sets and exposes matches after tool_search', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const tools = Array.from({ length: 30 }, (_, i) => {
      const spec: ToolSpec = {
        name: `mcp__big__alpha_${i}`,
        title: `big · alpha_${i}`,
        description: `alpha tool ${i}`,
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'mcp',
        server: 'big',
        risk: 'safe'
      }
      return { spec, server: 'big', original: `alpha_${i}` }
    })
    const spy = vi.spyOn(mcpManager, 'availableTools').mockResolvedValue(tools)
    const original = globalThis.fetch
    const bodies: string[] = []
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      bodies.push(String(init?.body ?? ''))
      if (calls === 1) return toolCall('tool_search', { query: 'alpha' })
      return toolCall('finish', { summary: '发现完成' })
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mcp discovery timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('查找 MCP 工具', {
        source: 'watch',
        allowTools: ['tool_search', 'finish', 'mcp__*'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const result = await done
      expect(result['status']).toBe('done')
      expect(toolNames(bodies[0] ?? '')).toContain('tool_search')
      expect(toolNames(bodies[0] ?? '')).not.toContain('mcp__big__alpha_0')
      expect(toolNames(bodies[1] ?? '')).toContain('mcp__big__alpha_0')
      expect(calls).toBeGreaterThanOrEqual(2)
    } finally {
      spy.mockRestore()
      globalThis.fetch = original
    }
  })

  it('does not reveal MCP tools excluded by allowTools through tool_search', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const tools = Array.from({ length: 30 }, (_, i) => {
      const spec: ToolSpec = {
        name: `mcp__big__alpha_${i}`,
        title: `big · alpha_${i}`,
        description: `alpha tool ${i}`,
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'mcp',
        server: 'big',
        risk: 'safe'
      }
      return { spec, server: 'big', original: `alpha_${i}` }
    })
    const spy = vi.spyOn(mcpManager, 'availableTools').mockResolvedValue(tools)
    const original = globalThis.fetch
    const bodies: string[] = []
    let calls = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      bodies.push(String(init?.body ?? ''))
      if (calls === 1) return toolCall('tool_search', { query: 'alpha' })
      return toolCall('finish', { summary: '过滤完成' })
    }) as typeof fetch
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mcp filter timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve(e)
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('只允许一个 MCP 工具', {
        source: 'watch',
        allowTools: ['tool_search', 'finish', 'mcp__big__alpha_0'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await done
      expect(toolNames(bodies[1] ?? '')).toContain('mcp__big__alpha_0')
      expect(toolNames(bodies[1] ?? '')).not.toContain('mcp__big__alpha_1')
    } finally {
      spy.mockRestore()
      globalThis.fetch = original
    }
  })
})
