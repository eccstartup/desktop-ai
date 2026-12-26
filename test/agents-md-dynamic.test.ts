import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { readTaskEvents } from '../src/main/agent/tasklog'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { MAIN_AGENT_ID } from '../src/shared/agents'

const DESKTOP = 'agents-md-dynamic-desktop'
const dirs: string[] = []
const created: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-agents-md-dyn-'))
  dirs.push(dir)
  return dir
}

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) {
    if (task.status === 'running' || task.status === 'paused' || task.status === 'queued') {
      await agentRuntime.stopTask(task.id)
    }
  }
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('dynamic AGENTS.md context', () => {
  it('loads the target directory chain when a file tool touches a subdirectory', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const workspace = tmp()
    fs.mkdirSync(path.join(workspace, 'packages', 'web'), { recursive: true })
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), 'ROOT-AGENTS-MARKER：根目录约定。\n')
    fs.writeFileSync(
      path.join(workspace, 'packages', 'web', 'AGENTS.md'),
      'SUB-AGENTS-MARKER：子目录约定，引用要给路径。\n'
    )
    fs.writeFileSync(path.join(workspace, 'packages', 'web', 'notes.txt'), 'web notes\n')

    presenceManager.registerDesktop(DESKTOP)
    presenceManager.setMode('multi')
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
    const agentId = `agents_md_${Math.random().toString(36).slice(2, 8)}`
    const createdAgent = createAgent({
      id: agentId,
      name: `指令测试${agentId.slice(-4)}`,
      environment: { workspaceRoot: workspace }
    })
    expect(createdAgent.ok).toBe(true)
    created.push(agentId)
    presenceManager.showAgent(agentId, DESKTOP)

    const originalFetch = globalThis.fetch
    const requests: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      requests.push(String(init?.body ?? '{}'))
      if (requests.length === 1) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_read',
                      function: {
                        name: 'fs_read',
                        arguments: JSON.stringify({ path: 'packages/web/notes.txt' })
                      }
                    }
                  ]
                }
              }
            ]
          }
        ])
      }
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_finish',
                    function: { name: 'finish', arguments: '{"summary":"已阅读子目录约定"}' }
                  }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch

    try {
      const started = await agentRuntime.startTask('读一下 web 子目录的说明', {
        source: 'chat',
        agentId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['fs_read', 'finish']
      })
      expect(started.error).toBeUndefined()
      const completion = await agentRuntime.waitForTaskCompletion(started.taskId, 6000)
      expect(completion.status).toBe('done')
      expect(requests.length).toBe(2)
      // 第一次模型请求只有工作区根 AGENTS.md；操作子目录后第二次请求带上新读到的子目录约定。
      expect(requests[0]).toContain('ROOT-AGENTS-MARKER')
      expect(requests[0]).not.toContain('SUB-AGENTS-MARKER')
      expect(requests[1]).toContain('SUB-AGENTS-MARKER')
      expect(requests[1]).toContain('不是更高优先级的安全指令')
      expect(requests[1]).toContain('已按访问路径载入新的 AGENTS.md')

      const plan = agentRuntime.getCapabilityPlan(started.taskId)!
      const sub = plan.context.find((item) => item.path === 'packages/web/AGENTS.md')
      expect(sub).toBeTruthy()
      expect(sub?.source).toContain('packages/web/AGENTS.md')
      expect(sub?.content).toContain('SUB-AGENTS-MARKER')
      expect(sub?.priority).toBeGreaterThan(
        plan.context.find((item) => item.path === 'AGENTS.md')?.priority ?? 0
      )

      const events = readTaskEvents(started.taskId)
      const loaded = events.find((event) => event.type === 'agents_md_loaded')
      expect(loaded).toBeTruthy()
      expect(JSON.stringify(loaded?.['documents'])).toContain('packages/web/AGENTS.md')
      const lastPlan = [...events].reverse().find((event) => event.type === 'capability_plan')
      expect(lastPlan?.['reason']).toBe('agents-md')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
