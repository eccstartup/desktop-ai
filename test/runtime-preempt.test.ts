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

function finish(label: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: `call_finish_${label}`, function: { name: 'finish', arguments: `{"summary":"${label}完成"}` } }
            ]
          }
        }
      ]
    }
  ])
}

describe('background preemption', () => {
  it('pauses a running background task when foreground starts and resumes it after', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let bgAttempts = 0
    let resolveBgStarted: (() => void) | null = null
    const bgStarted = new Promise<void>((resolve) => {
      resolveBgStarted = resolve
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const user = (body.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      if (user.includes('后台A')) {
        bgAttempts++
        if (bgAttempts === 1) {
          resolveBgStarted?.()
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 1000)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('aborted'))
            })
          })
        }
        return finish('后台A')
      }
      return finish('前台任务')
    }) as typeof fetch
    try {
      const events: string[] = []
      const off = agentRuntime.onEvent((evt) => {
        if (evt['type'] === 'agent:paused' || evt['type'] === 'agent:resumed') {
          events.push(`${String(evt['type'])}:${String(evt['taskId'])}`)
        }
      })
      const bg = await agentRuntime.startTask('后台A', {
        source: 'watch',
        readOnly: true,
        allowTools: ['finish'],
        suppressNotify: true,
        silentDone: true,
        observe: false
      })
      await bgStarted
      const fg = await agentRuntime.startTask('前台任务', {
        source: 'chat',
        allowTools: ['finish'],
        observe: false
      })
      expect(fg.taskId).toBeTruthy()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('preempt timeout')), 6000)
        const doneIds = new Set<string>()
        const offDone = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && (evt['taskId'] === bg.taskId || evt['taskId'] === fg.taskId)) {
            doneIds.add(String(evt['taskId']))
            if (doneIds.size === 2) {
              clearTimeout(timer)
              offDone()
              resolve()
            }
          }
        })
      })
      off()
      expect(events).toContain(`agent:paused:${bg.taskId}`)
      expect(events).toContain(`agent:resumed:${bg.taskId}`)
      expect(events.indexOf(`agent:paused:${bg.taskId}`)).toBeLessThan(events.indexOf(`agent:resumed:${bg.taskId}`))
      expect(bgAttempts).toBe(2)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 15000)
})
