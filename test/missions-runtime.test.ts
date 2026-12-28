import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { agentRuntime } from '../src/main/agent/runtime'
import { missionManager } from '../src/main/missions/manager'
import { clearAllMissions } from '../src/main/missions/store'
import { dataDir } from '../src/main/store'

const DESKTOP = 'mission-runtime-desktop'
const created: string[] = []
const dirs: string[] = []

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

function toolCall(name: string, args: unknown, id: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
          }
        }
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 10,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 20
      }
    }
  ])
}

async function waitUntil(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('等待协作任务运行时超时')
}

beforeEach(() => {
  clearAllMissions()
  fs.rmSync(path.join(dataDir(), 'missions'), { recursive: true, force: true })
  resetAgentRegistry()
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
})

afterEach(() => {
  for (const id of created.splice(0)) deleteAgent(id)
  clearAllMissions()
  fs.rmSync(path.join(dataDir(), 'missions'), { recursive: true, force: true })
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  resetAgentRegistry()
})

describe('协作任务与真实 Agent Runtime 的集成', () => {
  it('从调度器启动的任务可以发布共享产物，经机器验收后自动完成', async () => {
    const previousKey = process.env['DEEPSEEK_API_KEY']
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-mission-runtime-'))
    dirs.push(workspace)
    fs.writeFileSync(path.join(workspace, 'deliverable.txt'), '已被验收的成果')
    const agentId = `mission_rt_${Math.random().toString(36).slice(2, 8)}`
    const createdAgent = createAgent({
      id: agentId,
      name: `任务执行者${agentId.slice(-4)}`,
      environment: { workspaceRoot: workspace }
    })
    expect(createdAgent.ok).toBe(true)
    created.push(agentId)
    presenceManager.showAgent(agentId, DESKTOP)

    const originalFetch = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call += 1
      if (call === 1) {
        return toolCall(
          'mission_publish_artifact',
          { path: 'deliverable.txt', note: '第一版交付' },
          'call_publish'
        )
      }
      return toolCall('finish', { summary: '已发布交付物并通过自检' }, 'call_finish')
    }) as typeof fetch
    try {
      const createdMission = missionManager.createMission({
        title: '真实运行时交付',
        goal: '在任务共享目录发布一个可验收的交付物',
        ownerAgentId: agentId,
        subtasks: [
          {
            title: '发布交付物',
            instructions: '把 deliverable.txt 发布为共享产物。',
            assigneeAgentId: agentId
          }
        ],
        checks: [{ type: 'artifact_exists', artifactName: 'deliverable.txt' }],
        autoFinalize: false,
        startImmediately: true
      })
      expect(createdMission.ok).toBe(true)
      const id = createdMission.mission?.id as string
      await missionManager.flush()
      await waitUntil(() => missionManager.get(id)?.status === 'completed')
      const mission = missionManager.get(id)
      expect(mission?.status).toBe('completed')
      expect(mission?.artifacts).toHaveLength(1)
      expect(mission?.artifacts[0]?.name).toBe('deliverable.txt')
      expect(mission?.checkResults?.every((result) => result.ok)).toBe(true)
      expect(mission?.finalReport).toContain('已发布交付物并通过自检')
      expect(mission?.usage.agentRuns).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
      if (previousKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = previousKey
    }
  }, 30000)

  it('子任务可以在真实运行时中报告无法完成并立即停止当前工作', async () => {
    const previousKey = process.env['DEEPSEEK_API_KEY']
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const agentId = `mission_fail_${Math.random().toString(36).slice(2, 8)}`
    expect(createAgent({ id: agentId, name: `失败报告者${agentId.slice(-4)}` }).ok).toBe(true)
    created.push(agentId)
    presenceManager.showAgent(agentId, DESKTOP)
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      toolCall(
        'mission_fail_subtask',
        { reason: '缺少必要的源数据，无法继续' },
        'call_fail_subtask'
      )) as typeof fetch
    try {
      const createdMission = missionManager.createMission({
        title: '失败报告',
        goal: '验证子任务失败路径',
        ownerAgentId: agentId,
        subtasks: [
          { title: '无法完成的任务', instructions: '直接报告无法完成。', assigneeAgentId: agentId }
        ],
        autoFinalize: false,
        startImmediately: true,
        budget: { maxAttemptsPerSubtask: 1 }
      })
      const id = createdMission.mission?.id as string
      await missionManager.flush()
      await waitUntil(() => missionManager.get(id)?.status === 'failed')
      const mission = missionManager.get(id)
      expect(mission?.subtasks[0]?.status).toBe('failed')
      expect(mission?.subtasks[0]?.error).toContain('缺少必要的源数据')
      expect(mission?.failureReason).toContain('无法完成的任务')
    } finally {
      globalThis.fetch = originalFetch
      if (previousKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = previousKey
    }
  }, 30000)

  it('普通对话中的 mission_create 经确认后创建任务，并在当前对话结束后调度协作子任务', async () => {
    const previousKey = process.env['DEEPSEEK_API_KEY']
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return toolCall(
          'mission_create',
          {
            title: '聊出来的协作任务',
            goal: '通过普通对话创建并完成',
            subtasks: [
              { title: '执行', instructions: '给出简要结论', assignee: MAIN_AGENT_ID }
            ],
            autoFinalize: false,
            startImmediately: true
          },
          'call_mission_create'
        )
      }
      return toolCall('finish', { summary: '完成' }, `call_finish_${calls}`)
    }) as typeof fetch
    const off = agentRuntime.onEvent((event) => {
      if (event['type'] === 'agent:confirm-request') {
        const request = event['request'] as { callId?: string } | undefined
        const taskId = typeof event['taskId'] === 'string' ? event['taskId'] : undefined
        if (request?.callId) void agentRuntime.confirm(request.callId, true, taskId)
      }
    })
    try {
      const started = await agentRuntime.startTask('帮我建一个协作任务', {
        source: 'chat',
        agentId: MAIN_AGENT_ID,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true
      })
      expect(started.error).toBeUndefined()
      await waitUntil(
        () => missionManager.list().some((mission) => mission.title === '聊出来的协作任务')
      )
      const mission = missionManager.list().find((item) => item.title === '聊出来的协作任务')
      await waitUntil(() => missionManager.get(mission?.id as string)?.status === 'completed')
      expect(missionManager.get(mission?.id as string)?.subtasks[0]?.status).toBe('done')
      expect(missionManager.get(mission?.id as string)?.subtasks[0]?.summary).toContain('完成')
      expect(calls).toBeGreaterThanOrEqual(3)
    } finally {
      off()
      globalThis.fetch = originalFetch
      if (previousKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = previousKey
    }
  }, 30000)
})
