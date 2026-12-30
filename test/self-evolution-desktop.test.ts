import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { getMainAgent } from '../src/main/agents/identity-registry'
import { desktopSelfStore } from '../src/main/self/desktop-self'
import { prepareDesktopUpdateHandoff, recoverDesktopUpdate } from '../src/main/self/update-handoff'
import { runDesktopStartupSelfCheck } from '../src/main/self/startup-check'

// 这个测试文件使用独立的用户数据目录，避免与其它运行时测试互相污染自我状态。
const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-self-desktop-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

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

function finishStream(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"完成"}' } }
            ]
          }
        }
      ]
    }
  ])
}

async function run(goal: string, allowTools: string[]): Promise<void> {
  const start = await agentRuntime.startTask(goal, {
    source: 'chat',
    observe: false,
    silentDone: true,
    noMemory: true,
    allowTools
  })
  expect(start.error).toBeUndefined()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
        clearTimeout(timer)
        off()
        resolve()
      }
    })
  })
}

describe('desktop self context and continuity', () => {
  const originalFetch = globalThis.fetch
  afterAll(() => {
    globalThis.fetch = originalFetch
    fs.rmSync(testData, { recursive: true, force: true })
  })

  it('injects generated self context without manually authored tool introductions', async () => {
    const systems: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const system = (body.messages ?? []).find((m) => m.role === 'system')
      systems.push(typeof system?.content === 'string' ? system.content : '')
      return finishStream()
    }) as typeof fetch
    await run('整理一下当前情况', ['finish'])
    expect(systems[0]).toContain('# 自我上下文')
    expect(systems[0]).toContain('我现在能做什么')
    expect(systems[0]).toContain('我在哪里')
    expect(systems[0]).toContain('身份镜像')
    expect(systems[0]).toContain('不提供可点击坐标')
    const store = desktopSelfStore(getMainAgent().id)
    const read = store.read()
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.state.selfModelHistory.length).toBeGreaterThan(0)
    expect(read.state.lastCompleted?.summary).toContain('完成')
    // 第二次任务读取连续历史，并保留真实调用得到的“最近验证过”。
    systems.length = 0
    await run('再看一下', ['finish'])
    expect(systems[0]).toContain('# 自我上下文')
    expect(systems[0]).toContain('最近验证过')
  })

  it('writes update handoff with identity and commitments and recovers after restart', async () => {
    const id = getMainAgent().id
    const store = desktopSelfStore(id)
    store.addCommitment({
      id: 'commit-self-awareness',
      title: '让知了能感知自己',
      status: 'open',
      priority: 5,
      source: 'user',
      nextStep: '继续补宿主测试'
    })
    const prepared = prepareDesktopUpdateHandoff({
      version: '99.0.0',
      expectedChange: '升级后继续原有承诺'
    })
    expect(prepared.ok).toBe(true)
    const main = prepared.written.find((item) => item.agentId === id)
    expect(main).toBeDefined()
    expect(main?.handoff.identity.id).toBe(id)
    expect(main?.handoff.selfState.commitments.some((c) => c.id === 'commit-self-awareness')).toBe(true)
    expect(fs.existsSync(main!.path)).toBe(true)

    const recovered = await recoverDesktopUpdate()
    const report = recovered.reports.find((item) => item.agentId === id)?.report
    expect(report).toBeDefined()
    expect(report?.identityContinuous).toBe(true)
    expect(report?.resumedCommitments).toContain('让知了能感知自己')
    expect(report?.expectedChange?.ok).toBe(false)
    // 恢复完成后交接归档，后续启动不再重复恢复同一次交接。
    expect(recovered.reports.filter((item) => item.agentId === id).length).toBe(1)
    expect(fs.existsSync(main!.path)).toBe(false)
    const again = await recoverDesktopUpdate()
    expect(again.reports.some((item) => item.agentId === id)).toBe(false)
  })

  it('reports layered startup health without treating optional capability gaps as version failure', () => {
    const check = runDesktopStartupSelfCheck()
    expect(check.rollbackRecommended).toBe(false)
    expect(['healthy', 'degraded']).toContain(check.verdict)
    expect(check.layers.process.ok).toBe(true)
    expect(check.layers.self.ok).toBe(true)
  })
})
