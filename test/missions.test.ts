import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStartOptions } from '../src/shared/agent'
import { createAgent, deleteAgent } from '../src/main/agents/identity-registry'
import { dataDir } from '../src/main/store'
import {
  MissionManager,
  type MissionRuntimeAdapter
} from '../src/main/missions/manager'
import { clearAllMissions, listMissions } from '../src/main/missions/store'
import { artifactAbsolutePath } from '../src/main/missions/artifacts'

interface FakeTask {
  goal: string
  opts: AgentStartOptions
}

class FakeRuntime implements MissionRuntimeAdapter {
  tasks = new Map<string, FakeTask>()
  private listeners = new Set<(event: Record<string, unknown>) => void>()
  private counter = 0

  async startTask(
    goal: string,
    opts: AgentStartOptions,
    _resumeFrom?: undefined,
    onTaskCreated?: (taskId: string) => void
  ): Promise<{ taskId: string; error?: string }> {
    const taskId = `task_fake_${++this.counter}`
    this.tasks.set(taskId, { goal, opts })
    onTaskCreated?.(taskId)
    return { taskId }
  }

  async stopTask(taskId: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.tasks.has(taskId)) return { ok: true }
    this.tasks.delete(taskId)
    this.emit({
      type: 'agent:done',
      taskId,
      status: 'stopped',
      summary: 'stopped'
    })
    return { ok: true }
  }

  async stopTaskTree(taskId: string): Promise<string[]> {
    await this.stopTask(taskId)
    return [taskId]
  }

  onEvent(cb: (event: Record<string, unknown>) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  emit(event: Record<string, unknown>): void {
    for (const listener of [...this.listeners]) listener(event)
  }

  complete(
    taskId: string,
    status: 'done' | 'failed' | 'stopped' = 'done',
    summary = '完成',
    extra: Record<string, unknown> = {}
  ): void {
    this.tasks.delete(taskId)
    this.emit({
      type: 'agent:done',
      taskId,
      status,
      summary,
      ...(status === 'failed' ? { error: summary } : {}),
      usage: {
        rounds: 1,
        toolCalls: 2,
        promptTokens: 100,
        completionTokens: 50,
        costUsd: 0.01
      },
      ...extra
    })
  }

  taskFor(agentId: string): { taskId: string; task: FakeTask } | null {
    for (const [taskId, task] of this.tasks) {
      if (task.opts.agentId === agentId) return { taskId, task }
    }
    return null
  }
}

const workspaces: string[] = []
const agents: string[] = []

function makeAgent(label: string): { id: string; workspace: string } {
  const id = `mission_${label}_${Math.random().toString(36).slice(2, 8)}`
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `zhiliao-mission-${label}-`))
  workspaces.push(workspace)
  const created = createAgent({ id, name: `协作${label}${agents.length}`, environment: { workspaceRoot: workspace } })
  expect(created.ok).toBe(true)
  agents.push(id)
  return { id, workspace }
}

let runtime: FakeRuntime
let manager: MissionManager
let owner: { id: string; workspace: string }
let workerA: { id: string; workspace: string }
let workerB: { id: string; workspace: string }

beforeEach(() => {
  clearAllMissions()
  fs.rmSync(path.join(dataDir(), 'missions'), { recursive: true, force: true })
  ownersCleanup()
  owner = makeAgent('owner')
  workerA = makeAgent('a')
  workerB = makeAgent('b')
  runtime = new FakeRuntime()
  manager = new MissionManager(() => undefined)
  manager.attachRuntime(runtime)
})

afterEach(() => {
  manager.shutdown()
  for (const id of agents.splice(0)) deleteAgent(id)
  clearAllMissions()
  fs.rmSync(path.join(dataDir(), 'missions'), { recursive: true, force: true })
  for (const workspace of workspaces.splice(0)) {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})

function ownersCleanup(): void {
  for (const id of agents.splice(0)) deleteAgent(id)
}

function createBasicMission(input: {
  subtasks?: Array<{
    key?: string
    dependsOn?: string[]
    title: string
    instructions?: string
    assigneeAgentId: string
  }>
  checks?: Array<Record<string, unknown>>
  autoFinalize?: boolean
  requireUserApproval?: boolean
  budget?: Record<string, number>
  startImmediately?: boolean
} = {}): string {
  const result = manager.createMission({
    title: '复杂交付',
    goal: '产出一份经过验收的最终交付',
    ownerAgentId: owner.id,
    subtasks: (
      input.subtasks ?? [
        { key: 'research', title: '调研', instructions: '调研并发布结果', assigneeAgentId: workerA.id },
        {
          key: 'write',
          title: '撰写',
          instructions: '基于调研撰写交付',
          assigneeAgentId: workerB.id,
          dependsOn: ['research']
        }
      ]
    ).map((item) => ({ ...item, instructions: item.instructions ?? item.title })),
    ...(input.checks ? { checks: input.checks as never } : {}),
    ...(input.autoFinalize !== undefined ? { autoFinalize: input.autoFinalize } : {}),
    ...(input.requireUserApproval !== undefined
      ? { requireUserApproval: input.requireUserApproval }
      : {}),
    ...(input.budget ? { budget: input.budget as never } : {}),
    startImmediately: input.startImmediately !== false
  })
  expect(result.ok).toBe(true)
  return result.mission?.id as string
}

async function completeTask(
  agent: { id: string },
  extra: Record<string, unknown> = {},
  summary = '完成'
): Promise<void> {
  const active = runtime.taskFor(agent.id)
  expect(active).toBeTruthy()
  runtime.complete(active?.taskId as string, 'done', summary, extra)
  await manager.flush()
}

describe('协作任务模型', () => {
  it('创建后校验身份、依赖和检查定义', () => {
    const badOwner = manager.createMission({
      title: 'x',
      goal: 'y',
      ownerAgentId: 'not_exists'
    })
    expect(badOwner.ok).toBe(false)
    const cycle = manager.createMission({
      title: 'x',
      goal: 'y',
      ownerAgentId: owner.id,
      subtasks: [
        { key: 'a', title: 'A', instructions: 'A', assigneeAgentId: owner.id, dependsOn: ['b'] },
        { key: 'b', title: 'B', instructions: 'B', assigneeAgentId: workerA.id, dependsOn: ['a'] }
      ]
    })
    expect(cycle.ok).toBe(false)
    const badCheck = manager.createMission({
      title: 'x',
      goal: 'y',
      ownerAgentId: owner.id,
      checks: [{ type: 'file_exists' }]
    })
    expect(badCheck.ok).toBe(false)
  })

  it('按依赖和并发上限调度，最后自动汇总并完成', async () => {
    const id = createBasicMission()
    await manager.flush()
    let mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(runtime.tasks.size).toBe(1)
    expect(runtime.taskFor(workerA.id)).toBeTruthy()
    expect(runtime.taskFor(workerB.id)).toBeNull()

    await completeTask(workerA, {}, '调研完成')
    mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(runtime.taskFor(workerB.id)).toBeTruthy()
    expect(runtime.taskFor(workerA.id)).toBeNull()

    await completeTask(workerB, {}, '交付完成')
    mission = manager.get(id)
    expect(mission?.status).toBe('verifying')
    expect(mission?.finalizerSubtaskId).toBeTruthy()
    expect(runtime.taskFor(owner.id)).toBeTruthy()

    await completeTask(owner, {}, '最终验收报告')
    mission = manager.get(id)
    expect(mission?.status).toBe('completed')
    expect(mission?.finalReport).toContain('最终验收报告')
    expect(mission?.finalReportPath).toBe('final-report.md')
    expect(fs.existsSync(path.join(mission?.sharedDir as string, 'final-report.md'))).toBe(true)
    expect(mission?.usage.agentRuns).toBe(3)
    expect(mission?.usage.toolCalls).toBe(6)
  })

  it('只指定负责人也能委派；负责人自行组队，全部工作验收通过才结束', async () => {
    const result = manager.createMission({
      title: '只交给负责人',
      goal: '完成一份需要多方协作的交付',
      ownerAgentId: owner.id,
      startImmediately: true
    })
    expect(result.ok).toBe(true)
    const id = result.mission?.id as string
    await manager.flush()
    let mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(mission?.participantAgentIds).toEqual([owner.id])
    expect(mission?.subtasks).toHaveLength(1)
    const orchestrator = mission?.subtasks[0]
    expect(orchestrator?.role).toBe('orchestrator')
    expect(orchestrator?.assigneeAgentId).toBe(owner.id)

    const ownerTask = runtime.taskFor(owner.id)
    expect(ownerTask?.task.goal).toContain('负责人自主统筹')
    expect(ownerTask?.task.goal).toContain(workerA.id)
    expect(ownerTask?.task.goal).toContain('mission_add_subtask')
    expect(
      manager.updateSubtask(id, orchestrator?.id as string, { title: '改成普通任务' }, 'user').ok
    ).toBe(false)
    expect(manager.removeSubtask(id, orchestrator?.id as string, 'user').ok).toBe(false)

    // 负责人根据自己的判断召集协作者；宿主负责派发，并把新成员纳入任务。
    const added = manager.addSubtask(
      id,
      {
        title: '协作者调研',
        instructions: '核对数据来源并交付摘要',
        assigneeAgentId: workerA.id
      },
      owner.id
    )
    expect(added.ok).toBe(true)
    await manager.flush()
    expect(runtime.taskFor(workerA.id)).toBeTruthy()
    expect(manager.get(id)?.participantAgentIds).toContain(workerA.id)

    await completeTask(workerA, {}, '调研完成')
    mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(mission?.finalizerSubtaskId).toBeUndefined()

    // 负责人本轮结束只代表“已委派 + 自己该做的部分完成”，不会提前关闭任务。
    await completeTask(owner, {}, '已拆解、组队并完成直接负责的工作')
    mission = manager.get(id)
    expect(mission?.status).toBe('verifying')
    const finalizer = mission?.subtasks.find((subtask) => subtask.role === 'finalizer')
    expect(finalizer?.assigneeAgentId).toBe(owner.id)
    expect(runtime.taskFor(owner.id)?.task.goal).toContain('汇总与验收要求')

    await completeTask(owner, {}, '核对全部交付物与验收标准，全部通过')
    mission = manager.get(id)
    expect(mission?.status).toBe('completed')
    expect(mission?.subtasks.map((subtask) => subtask.role ?? 'ordinary')).toEqual([
      'orchestrator',
      'ordinary',
      'finalizer'
    ])
    expect(mission?.finalReport).toContain('核对全部交付物与验收标准')
  })

  it('同一身份的不同子任务可以同时执行', async () => {
    const id = createBasicMission({
      subtasks: [
        { title: '一', instructions: '一', assigneeAgentId: workerA.id },
        { title: '二', instructions: '二', assigneeAgentId: workerA.id }
      ],
      autoFinalize: false
    })
    await manager.flush()
    // 一个身份不再被限制为同时只能接一个协作子任务；并发由任务自己的 maxParallel 限制。
    expect(runtime.tasks.size).toBe(2)
    expect([...runtime.tasks.values()].every((task) => task.opts.agentId === workerA.id)).toBe(true)
    await completeTask(workerA, {}, '一完成')
    expect(runtime.tasks.size).toBe(1)
    await completeTask(workerA, {}, '二完成')
    expect(manager.get(id)?.status).toBe('completed')
  })

  it('失败会自动重试；重试耗尽后任务失败，用户重试后可重新完成', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      autoFinalize: false
    })
    await manager.flush()
    runtime.complete(runtime.taskFor(workerA.id)?.taskId as string, 'failed', '第一次失败')
    await manager.flush()
    let mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(mission?.subtasks[0]?.status).toBe('running')
    expect(mission?.subtasks[0]?.attempts).toBe(1)
    expect(mission?.subtasks[0]?.attempt).toBe(2)
    expect(runtime.taskFor(workerA.id)).toBeTruthy()

    runtime.complete(runtime.taskFor(workerA.id)?.taskId as string, 'failed', '第二次失败')
    await manager.flush()
    mission = manager.get(id)
    expect(mission?.status).toBe('failed')
    expect(mission?.subtasks[0]?.status).toBe('failed')

    const retried = await manager.retryMission(id, { note: '换一个思路' })
    expect(retried.ok).toBe(true)
    await manager.flush()
    mission = manager.get(id)
    expect(mission?.status).toBe('running')
    expect(mission?.subtasks[0]?.attempts).toBe(0)
    expect(runtime.taskFor(workerA.id)).toBeTruthy()
    await completeTask(workerA, {}, '第三次成功')
    expect(manager.get(id)?.status).toBe('completed')
  })

  it('预算耗尽会停下来等待用户，而不是继续派发或假装完成', async () => {
    const id = createBasicMission({
      subtasks: [
        { title: '一', instructions: '一', assigneeAgentId: workerA.id },
        { title: '二', instructions: '二', assigneeAgentId: workerB.id }
      ],
      autoFinalize: false,
      budget: { maxAgentRuns: 1, maxParallel: 1 }
    })
    await manager.flush()
    expect(runtime.tasks.size).toBe(1)
    await completeTask(workerA, {}, '一完成')
    let mission = manager.get(id)
    expect(mission?.status).toBe('needs_user')
    expect(mission?.needsUserReason).toContain('最多派发次数')
    expect(runtime.tasks.size).toBe(0)

    const updated = manager.updateMission(id, { budget: { maxAgentRuns: 5 } })
    expect(updated.ok).toBe(true)
    expect(manager.resumeMission(id).ok).toBe(true)
    await manager.flush()
    expect(runtime.taskFor(workerB.id)).toBeTruthy()
    await completeTask(workerB, {}, '二完成')
    mission = manager.get(id)
    expect(mission?.status).toBe('completed')
  })

  it('按验收检查与最终确认关闭任务', async () => {
    fs.writeFileSync(path.join(workerA.workspace, 'out.md'), '# 成果\n最终答案 42\n')
    const id = createBasicMission({
      subtasks: [{ key: 'r', title: '调研', instructions: '调研', assigneeAgentId: workerA.id }],
      checks: [{ type: 'file_exists', path: 'final-report.md' }],
      requireUserApproval: true
    })
    await manager.flush()

    const missionBefore = manager.get(id)
    const subtaskId = missionBefore?.subtasks[0]?.id as string
    const published = manager.publishAgentArtifact({
      missionId: id,
      publisher: workerA.id,
      subtaskId,
      workspaceRoot: workerA.workspace,
      sourcePath: 'out.md',
      note: '调研产物'
    })
    expect(published.ok).toBe(true)
    expect(published.artifact?.version).toBe(1)
    const read = manager.readArtifactForAgent(id, workerA.id, { name: 'out.md' })
    expect(read.ok).toBe(true)
    expect(read.text).toContain('最终答案 42')

    await completeTask(workerA, {}, '调研完成')
    await completeTask(owner, {}, '汇总完成')
    let mission = manager.get(id)
    expect(mission?.status).toBe('awaiting_approval')
    expect(mission?.checkResults?.every((result) => result.ok)).toBe(true)
    expect(manager.approveMission(id).ok).toBe(true)
    mission = manager.get(id)
    expect(mission?.status).toBe('completed')
    expect(mission?.approvedBy).toBe('user')
  })

  it('验收检查失败会反馈重试汇总，重试耗尽则失败', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      checks: [{ type: 'artifact_exists', artifactName: 'missing.txt' }]
    })
    await manager.flush()
    await completeTask(workerA, {}, '完成')
    expect(manager.get(id)?.status).toBe('verifying')
    const finalizerId = manager.get(id)?.finalizerSubtaskId as string
    expect(manager.get(id)?.subtasks.find((s) => s.id === finalizerId)?.status).toBe('running')
    await completeTask(owner, {}, '第一次汇总')
    let mission = manager.get(id)
    expect(mission?.status).toBe('verifying')
    const finalizer = mission?.subtasks.find((s) => s.role === 'finalizer')
    expect(finalizer?.status).toBe('running')
    expect(finalizer?.attempts).toBe(1)
    expect(finalizer?.attempt).toBe(2)
    expect(finalizer?.feedback).toContain('missing.txt')
    await completeTask(owner, {}, '第二次汇总')
    mission = manager.get(id)
    expect(mission?.status).toBe('failed')
    expect(mission?.failureReason).toContain('missing.txt')
  })

  it('产物版本不覆盖旧版本，可以导入到另一个智能体的私有工作区', async () => {
    fs.writeFileSync(path.join(workerA.workspace, 'report.txt'), '第一版')
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      autoFinalize: false
    })
    await manager.flush()
    const mission = manager.get(id)
    const subtaskId = mission?.subtasks[0]?.id as string
    const first = manager.publishAgentArtifact({
      missionId: id,
      publisher: workerA.id,
      subtaskId,
      workspaceRoot: workerA.workspace,
      sourcePath: 'report.txt'
    })
    expect(first.ok).toBe(true)
    fs.writeFileSync(path.join(workerA.workspace, 'report.txt'), '第二版')
    const second = manager.publishAgentArtifact({
      missionId: id,
      publisher: workerA.id,
      subtaskId,
      workspaceRoot: workerA.workspace,
      sourcePath: 'report.txt'
    })
    expect(second.ok).toBe(true)
    expect(second.artifact?.version).toBe(2)
    expect(manager.get(id)?.artifacts).toHaveLength(2)

    const imported = manager.importArtifactForAgent({
      missionId: id,
      agentId: owner.id,
      name: 'report.txt',
      workspaceRoot: owner.workspace,
      destination: 'received/report.txt'
    })
    expect(imported.ok).toBe(true)
    expect(fs.readFileSync(path.join(owner.workspace, 'received', 'report.txt'), 'utf8')).toBe('第二版')
    const artifact = manager.get(id)?.artifacts.find((a) => a.version === 2)
    expect(fs.existsSync(artifactAbsolutePath(id, artifact!))).toBe(true)
  })

  it('暂停会停止当前子任务，继续后重新派发', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      autoFinalize: false
    })
    await manager.flush()
    const firstTask = runtime.taskFor(workerA.id)?.taskId
    expect((await manager.pauseMission(id)).ok).toBe(true)
    await manager.flush()
    expect(manager.get(id)?.status).toBe('paused')
    expect(runtime.tasks.size).toBe(0)
    expect(manager.get(id)?.subtasks[0]?.status).toBe('pending')
    expect(manager.resumeMission(id).ok).toBe(true)
    await manager.flush()
    expect(runtime.taskFor(workerA.id)?.taskId).not.toBe(firstTask)
    await completeTask(workerA, {}, '完成')
    expect(manager.get(id)?.status).toBe('completed')
  })

  it('停止后迟到结果只进入审计记录，不会重新打开任务', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      autoFinalize: false
    })
    await manager.flush()
    const taskId = runtime.taskFor(workerA.id)?.taskId as string
    expect((await manager.stopMission(id, '用户停止')).ok).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(manager.get(id)?.status).toBe('stopped')
    runtime.emit({
      type: 'agent:done',
      taskId,
      status: 'done',
      summary: '迟到的完成'
    })
    const mission = manager.get(id)
    expect(mission?.status).toBe('stopped')
    expect(mission?.lateCompletions.some((item) => item.taskId === taskId)).toBe(true)
  })

  it('任务结束后不能再追加子任务或写备注', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      autoFinalize: false
    })
    await manager.flush()
    await completeTask(workerA, {}, '完成')
    expect(manager.get(id)?.status).toBe('completed')
    expect(manager.addNote(id, { from: 'user', text: '补充' }).ok).toBe(false)
    expect(
      manager.addSubtask(id, {
        title: '追加',
        instructions: '追加',
        assigneeAgentId: workerB.id
      }).ok
    ).toBe(false)
  })

  it('用户退回修改会新增修订子任务并重新汇总', async () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      requireUserApproval: true
    })
    await manager.flush()
    await completeTask(workerA, {}, '完成')
    await completeTask(owner, {}, '第一版汇总')
    expect(manager.get(id)?.status).toBe('awaiting_approval')
    expect(manager.requestRevision(id, '补充数据来源').ok).toBe(true)
    await manager.flush()
    // 修订子任务应派给负责人
    expect(runtime.taskFor(owner.id)).toBeTruthy()
    await completeTask(owner, {}, '修订完成')
    // 再汇总一次
    await completeTask(owner, {}, '第二版汇总')
    expect(manager.get(id)?.status).toBe('awaiting_approval')
  })

  it('应用启动时不自动重放中断的协作任务', () => {
    const id = createBasicMission({
      subtasks: [{ title: '唯一任务', instructions: '唯一任务', assigneeAgentId: workerA.id }],
      startImmediately: true
    })
    // 模拟崩溃前已派发、没来得及写 taskId 的 running 子任务
    manager.shutdown()
    const raw = listMissions().find((m) => m.id === id)
    expect(raw?.status).toBe('running')
    const restarted = new MissionManager(() => undefined)
    restarted.initialize()
    const mission = restarted.get(id)
    expect(mission?.status).toBe('needs_user')
    expect(mission?.needsUserReason).toContain('应用重启')
    expect(mission?.subtasks[0]?.status).toBe('pending')
  })
})
