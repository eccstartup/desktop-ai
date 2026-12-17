import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

function finish(args: Record<string, unknown>): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_finish_${Math.random()}`,
                function: { name: 'finish', arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    }
  ])
}

function waitDone(taskId: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime verification timeout')), 6000)
    const off = agentRuntime.onEvent((e) => {
      if (e['type'] === 'agent:done' && e['taskId'] === taskId) {
        clearTimeout(timer)
        off()
        resolve(e)
      }
    })
  })
}

describe('agent verification', () => {
  it('runs finish checks and records verified completion', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const file = path.join(os.tmpdir(), `zhiliao-verify-runtime-${Date.now()}.txt`)
    fs.writeFileSync(file, '任务已完成', 'utf8')
    const original = globalThis.fetch
    globalThis.fetch = (async () =>
      finish({
        summary: '已写入文件',
        checks: [
          { type: 'file_exists', path: file },
          { type: 'file_contains', path: file, text: '已完成' }
        ]
      })) as typeof fetch
    try {
      const start = await agentRuntime.startTask('写入并验证', {
        source: 'watch',
        allowTools: ['finish'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const done = await waitDone(start.taskId)
      expect(done['status']).toBe('done')
      const verification = done['verification'] as { status?: string; checks?: unknown[] } | undefined
      expect(verification?.status).toBe('verified')
      expect(verification?.checks).toHaveLength(2)
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.verification?.status).toBe('verified')
    } finally {
      globalThis.fetch = original
      fs.rmSync(file, { force: true })
    }
  })

  it('returns a failed check to the model instead of marking the task complete', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const missing = path.join(os.tmpdir(), `zhiliao-verify-missing-${Date.now()}.txt`)
    const original = globalThis.fetch
    let calls = 0
    const bodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls++
      bodies.push(String(init?.body ?? ''))
      if (calls === 1) {
        return finish({
          summary: '文件已创建',
          checks: [{ type: 'file_exists', path: missing }]
        })
      }
      return finish({ summary: '失败后如实收尾' })
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('验证失败不能直接完成', {
        source: 'watch',
        allowTools: ['finish'],
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      const done = await waitDone(start.taskId)
      expect(done['status']).toBe('done')
      expect((done['verification'] as { status?: string } | undefined)?.status).toBe('unverified')
      expect(calls).toBeGreaterThanOrEqual(2)
      expect(bodies.slice(1).join('\n')).toContain('完成条件未通过')
    } finally {
      globalThis.fetch = original
    }
  })
})
