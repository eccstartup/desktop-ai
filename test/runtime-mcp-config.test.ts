import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { agentRuntime } from '../src/main/agent/runtime'
import { mcpManager } from '../src/main/mcp/manager'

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

describe('agent MCP configuration tool', () => {
  it('lets the agent add and connect an MCP server during a task', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const script = path.join(process.cwd(), 'scripts/dev/mock-mcp.cjs')
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('c1', 'mcp_config', {
          action: 'add',
          name: 'mocktmcp',
          config: { command: process.execPath, args: [script], enabled: true }
        })
      }
      return toolCall('c2', 'finish', { summary: 'MCP 配置完成' })
    }) as typeof fetch
    const toolEnds: Array<{ name: string; ok: boolean; output?: string }> = []
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:tool-end') {
        toolEnds.push({
          name: String(evt['name'] ?? ''),
          ok: Boolean(evt['ok']),
          output: evt['output'] ? String(evt['output']) : undefined
        })
      }
      if (evt['type'] === 'agent:confirm-request') {
        const request = evt['request'] as { callId: string }
        void agentRuntime.confirm(request.callId, true)
      }
    })
    try {
      const start = await agentRuntime.startTask('帮我接入 MCP', {
        source: 'chat',
        allowTools: ['mcp_config', 'finish'],
        observe: false
      })
      expect(start.taskId).toBeTruthy()
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mcp config timeout')), 8000)
        const offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
            clearTimeout(timer)
            offDone()
            resolve(evt)
          }
        })
      })
      expect(done['status']).toBe('done')
      const config = toolEnds.find((t) => t.name === 'mcp_config')
      expect(config?.ok).toBe(true)
      expect(mcpManager.rawServers()['mocktmcp']).toBeTruthy()
      const tools = await mcpManager.availableTools()
      expect(tools.some((t) => t.spec.name === 'mcp__mocktmcp__echo')).toBe(true)
    } finally {
      off()
      globalThis.fetch = originalFetch
      mcpManager.saveServers({})
      mcpManager.reload()
    }
  }, 15000)
})
