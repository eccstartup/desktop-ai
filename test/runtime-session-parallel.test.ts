import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentRuntime } from '../src/main/agent/runtime'
import { codeWorkspace } from '../src/main/code/service'
import { setRepoTrusted } from '../src/main/code/trust'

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
                id: `call_${summary}`,
                function: { name: 'finish', arguments: JSON.stringify({ summary: `${summary} 完成` }) }
              }
            ]
          },
          usage: { prompt_tokens: 4, completion_tokens: 2, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 4 }
        }
      ]
    }
  ])
}

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('waitFor timeout')
}

describe('parallel chat tasks in different sessions', () => {
  it('runs two chat tasks of the same identity at the same time and keeps same-session sends exclusive', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const startedAt: Record<string, number> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const user = (body.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      const label = user.includes('并行任务甲') ? 'A' : user.includes('并行任务乙') ? 'B' : '?'
      startedAt[label] = Date.now()
      // A 比 B 晚结束很多；如果是串行队列，B 不会在 A 结束前开始。
      await new Promise((resolve) => setTimeout(resolve, label === 'A' ? 500 : 80))
      return finish(label)
    }) as typeof fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    const common = {
      source: 'chat' as const,
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['finish']
    }
    try {
      const first = await agentRuntime.startTask('并行任务甲', { ...common, sessionId: 'session-a' })
      expect(first.error).toBeUndefined()
      expect(first.queued).toBeUndefined()

      const second = await agentRuntime.startTask('并行任务乙', { ...common, sessionId: 'session-b' })
      expect(second.error).toBeUndefined()
      expect(second.queued).toBeUndefined()

      const conflict = await agentRuntime.startTask('同一会话再来一条', {
        ...common,
        sessionId: 'session-a'
      })
      expect(conflict.taskId).toBe('')
      expect(conflict.error).toContain('当前有任务正在执行')
      expect(conflict.busy?.taskId).toBe(first.taskId)

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('parallel task timeout')), 6000)
        const check = (): boolean =>
          [first.taskId, second.taskId].every((taskId) =>
            events.some((event) => event['type'] === 'agent:done' && event['taskId'] === taskId)
          )
        const probe = (): void => {
          if (!check()) return
          clearTimeout(timer)
          offDone()
          resolve()
        }
        const offDone = agentRuntime.onEvent(probe)
        probe()
      })

      expect(startedAt['A']).toBeTruthy()
      expect(startedAt['B']).toBeTruthy()
      // 第二个会话的任务在第一个任务完成前就已经开始。
      expect(startedAt['B'] - startedAt['A']).toBeLessThan(400)
      expect(events.some((e) => e['type'] === 'agent:start' && e['taskId'] === second.taskId)).toBe(true)
      // 同会话被拒绝的那条没有启动。
      expect(events.some((e) => e['taskId'] === conflict.taskId)).toBe(false)
    } finally {
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
    }
  }, 15000)
})

function makeRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-parallel-code-'))
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { test: 'node -e "process.exit(0)"' } })
  )
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const answer = 1\n')
  const git = (args: string[]): void => {
    execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  }
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test'])
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'init'])
  return fs.realpathSync(repo)
}

describe('queued follow-up for a code task', () => {
  it('starts the follow-up as a code task in the same code session after the current task finishes', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const repo = makeRepo()
    setRepoTrusted(repo, true, 'test')
    codeWorkspace.authorize(repo, 'user')
    const sessionId = `code-session-${Date.now()}`
    codeWorkspace.ensureSession(repo, sessionId, 'user')
    codeWorkspace.appendSessionMessage(sessionId, { role: 'user', text: '写第一版' })

    const originalFetch = globalThis.fetch
    const startedAt: Record<string, number> = {}
    const prompts: Record<string, string> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const text = (body.messages ?? [])
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      const label = text.includes('改成第二版') ? 'second' : 'first'
      startedAt[label] = Date.now()
      prompts[label] = (body.messages ?? [])
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      await new Promise((resolve) => setTimeout(resolve, label === 'first' ? 350 : 20))
      return finish(label)
    }) as typeof fetch
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => events.push(event))
    try {
      const first = await agentRuntime.startTask('写第一版', {
        source: 'code',
        sessionId,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish'],
        codeWorkspace: { root: repo, mode: 'user', authorized: true }
      })
      expect(first.error).toBeUndefined()
      const steer = await agentRuntime.steerTask(first.taskId, '改成第二版', 'followup')
      expect(steer.ok).toBe(true)

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `code follow-up timeout: ${JSON.stringify(
                  events.slice(-12).map((event) => ({
                    type: event['type'],
                    taskId: event['taskId'],
                    source: event['source'],
                    error: event['error']
                  }))
                )}`
              )
            ),
          8000
        )
        const probe = (): void => {
          const firstDone = events.some(
            (event) => event['type'] === 'agent:done' && event['taskId'] === first.taskId
          )
          const secondStart = events.find(
            (event) =>
              event['type'] === 'agent:start' &&
              event['taskId'] !== first.taskId &&
              event['sessionId'] === sessionId
          )
          const secondDone =
            secondStart &&
            events.some(
              (event) => event['type'] === 'agent:done' && event['taskId'] === secondStart['taskId']
            )
          if (!firstDone || !secondDone) return
          clearTimeout(timer)
          offDone()
          resolve()
        }
        const offDone = agentRuntime.onEvent(probe)
        probe()
      })

      expect(startedAt['first']).toBeTruthy()
      expect(startedAt['second']).toBeTruthy()
      // 第二版必须等第一版结束之后才开始，并接在同一个代码会话上。
      expect(startedAt['second'] - startedAt['first']).toBeGreaterThanOrEqual(300)
      const secondStart = events.find(
        (event) =>
          event['type'] === 'agent:start' &&
          event['taskId'] !== first.taskId &&
          event['sessionId'] === sessionId
      )
      expect(secondStart?.['source']).toBe('code')
      expect(String(secondStart?.['goal'] ?? '')).toContain('改成第二版')
      expect(prompts['second']).toContain('代码工作台模式')
      const state = await codeWorkspace.state(repo, sessionId)
      const messages = state.session?.messages ?? []
      expect(messages.some((m) => m.role === 'user' && m.text.includes('改成第二版'))).toBe(true)
    } finally {
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
      setRepoTrusted(repo, false)
    }
  }, 15000)
})

describe('code workspace lanes', () => {
  it('queues the same workspace behind its current task but starts another workspace in parallel', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const repoA = makeRepo()
    const repoB = makeRepo()
    for (const repo of [repoA, repoB]) {
      setRepoTrusted(repo, true, 'test')
      codeWorkspace.authorize(repo, 'user')
    }
    const originalFetch = globalThis.fetch
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let firstStarted: (() => void) | undefined
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    const starts: Record<string, number> = {}
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const user = (body.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      const label = user.includes('代码任务甲')
        ? 'A'
        : user.includes('代码任务乙')
          ? 'B'
          : user.includes('代码任务丙')
            ? 'C'
            : '?'
      starts[label] = Date.now()
      if (label === 'A') {
        firstStarted?.()
        await firstGate
      }
      return finish(label)
    }) as typeof fetch
    const done = new Set<string>()
    const events: Array<Record<string, unknown>> = []
    const off = agentRuntime.onEvent((event) => {
      events.push(event)
      if (event['type'] === 'agent:done') done.add(String(event['taskId']))
    })
    const common = {
      source: 'code' as const,
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['finish']
    }
    const sessionIds = {
      A: `code-lane-a-${Date.now()}`,
      B: `code-lane-b-${Date.now()}`,
      C: `code-lane-c-${Date.now()}`
    }
    try {
      codeWorkspace.ensureSession(repoA, sessionIds.A, 'user')
      codeWorkspace.ensureSession(repoA, sessionIds.B, 'user')
      codeWorkspace.ensureSession(repoB, sessionIds.C, 'user')
      const first = await agentRuntime.startTask('代码任务甲', {
        ...common,
        sessionId: sessionIds.A,
        codeWorkspace: { root: repoA, mode: 'user', authorized: true }
      })
      expect(first.error).toBeUndefined()
      await firstStartedPromise

      const second = await agentRuntime.startTask('代码任务乙', {
        ...common,
        delivery: 'queue',
        sessionId: sessionIds.B,
        codeWorkspace: { root: repoA, mode: 'user', authorized: true }
      })
      expect(second.error).toBeUndefined()
      expect(second.queued).toBe(true)

      // 同一身份的另一处代码工作区不受 repoA 的排队影响，可以在 A 还没结束时完成。
      const other = await agentRuntime.startTask('代码任务丙', {
        ...common,
        sessionId: sessionIds.C,
        codeWorkspace: { root: repoB, mode: 'user', authorized: true }
      })
      expect(other.error).toBeUndefined()
      expect(other.queued).toBeUndefined()
      await waitFor(() => done.has(other.taskId))
      expect(done.has(first.taskId)).toBe(false)
      expect(starts['B']).toBeUndefined()

      releaseFirst?.()
      await waitFor(() => done.has(first.taskId) && done.has(second.taskId))
      expect(starts['A']).toBeTruthy()
      expect(starts['B']).toBeTruthy()
      expect(starts['C']).toBeTruthy()
      expect(
        events.some(
          (event) =>
            event['type'] === 'agent:queued' &&
            event['taskId'] === second.taskId &&
            event['delivery'] === 'queue'
        )
      ).toBe(true)
    } finally {
      releaseFirst?.()
      off()
      agentRuntime.stopAll()
      globalThis.fetch = originalFetch
      setRepoTrusted(repoA, false)
      setRepoTrusted(repoB, false)
    }
  }, 15000)
})
