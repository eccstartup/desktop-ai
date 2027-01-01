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

describe('agent capability prompt', () => {
  it('describes evidence, materials, skills, MCP OAuth and completion checks', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let system = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role?: string; content?: unknown }> }
      system = (body.messages ?? [])
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_finish',
                    function: { name: 'finish', arguments: '{"summary":"ok"}' }
                  }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('prompt test timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('检查能力提示', {
        source: 'watch',
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await done
      expect(system).toContain('可用能力与证据边界')
      expect(system).toContain('recall_observation')
      expect(system).toContain('read_artifact')
      expect(system).toContain('read_skill_file')
      expect(system).toContain('先对照 Skill 索引')
      expect(system).toContain('不要等用户提醒')
      expect(system).toContain('search_materials')
      expect(system).toContain('oauth_login')
      expect(system).toContain('finish 的 checks')
      expect(system).toContain('任务运行中引导')
      expect(system).toContain('桌面术语对齐')
      expect(system).toContain('start_script')
      expect(system).toContain('lookup_desktop_term')
      expect(system).toContain('document_read')
      expect(system).toContain('document_edit')
      expect(system).toContain('document_providers')
      expect(system).toContain('当前工作区与文件位置')
      expect(system).toContain('不要擅自写进 tmp/')
    } finally {
      globalThis.fetch = original
    }
  })
})
