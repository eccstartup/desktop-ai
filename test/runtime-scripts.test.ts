import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { scriptManager } from '../src/main/processes'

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
              {
                index: 0,
                id,
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          }
        }
      ]
    }
  ])
}

function finishResponse(): Response {
  return toolCall('call_finish', 'finish', { summary: '完成' })
}

async function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await delay(25)
  }
  throw new Error('waitFor timeout')
}

describe('agent runtime managed scripts', () => {
  afterEach(() => {
    scriptManager.stopAll()
  })

  it('runs the shell tool through the managed script registry', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) return toolCall('call_shell', 'shell', { command: 'printf runtime-shell' })
      return finishResponse()
    }) as typeof fetch
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('runtime timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('运行一条命令', {
        source: 'chat',
        observe: false,
        allowTools: ['shell', 'finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await done
      const record = scriptManager
        .list()
        .find((s) => s.taskId === start.taskId && s.command.includes('runtime-shell'))
      expect(record).toBeDefined()
      expect(record?.status).toBe('exited')
      expect(record?.outputTail).toContain('runtime-shell')
    } finally {
      globalThis.fetch = original
    }
  })

  it('starts a looping script with start_script and keeps it killable', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall('call_script', 'start_script', {
          command: 'sleep 5',
          label: '测试循环',
          repeatEveryMs: 1000,
          maxRuns: 5
        })
      }
      return finishResponse()
    }) as typeof fetch
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('runtime timeout')), 6000)
      const off = agentRuntime.onEvent((e) => {
        if (e['type'] === 'agent:done') {
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })
    try {
      const start = await agentRuntime.startTask('起一个循环脚本', {
        source: 'chat',
        observe: false,
        allowTools: ['start_script', 'finish'],
        silentDone: true,
        noMemory: true
      })
      expect(start.error).toBeUndefined()
      await done
      const record = scriptManager
        .list()
        .find((s) => s.taskId === start.taskId && s.loop?.maxRuns === 5)
      expect(record).toBeDefined()
      expect(record?.status).toBe('running')
      expect(record?.kind).toBe('loop')
      expect(scriptManager.stop(record!.id).ok).toBe(true)
      await waitFor(() => scriptManager.get(record!.id)?.endedAt !== undefined)
      expect(scriptManager.get(record!.id)?.status).toBe('stopped')
    } finally {
      globalThis.fetch = original
    }
  })
})
