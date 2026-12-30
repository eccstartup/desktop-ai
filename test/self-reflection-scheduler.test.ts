import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import { ensureDesktopSelfState, desktopSelfStore } from '../src/main/self/desktop-self'
import {
  REFLECTION_STATE_FILE,
  SelfReflectionScheduler,
  type ReflectionSchedulerState
} from '../src/main/self/reflection-scheduler'
import { dataPath, readDataJson } from '../src/main/store'
import { setRepoTrusted } from '../src/main/code/trust'
import { createEvolutionWorktree, removeEvolutionWorktree } from '../src/main/code/worktree'
import type { SelfEvolutionSettings } from '../src/shared/types'

// 这个测试文件使用独立的用户数据目录，避免污染真实的自我状态与预算文件。
const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-reflection-scheduler-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

const agentId = getMainAgent().id
const baseTime = new Date(2026, 0, 15, 10, 0, 0).getTime()
const IDLE_MS = 30 * 60_000
let now = baseTime

function makeRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-reflection-evolution-'))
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

function settings(overrides: Partial<SelfEvolutionSettings> = {}): SelfEvolutionSettings {
  return {
    enabled: true,
    idleMinutes: 30,
    minIntervalMinutes: 60,
    maxReflectionsPerDay: 6,
    autoExecute: false,
    autoUpdate: false,
    ...overrides
  }
}

function readReflectionState(): ReflectionSchedulerState | undefined {
  return readDataJson<ReflectionSchedulerState | undefined>(REFLECTION_STATE_FILE, undefined)
}

function evolutionJson(rung: number, title = '给任务记录增加归档能力'): string {
  return '```json\n' +
    JSON.stringify({
      evolution: {
        title,
        reason: '任务记录持续累积，最近检索变慢',
        rung,
        expectedEffect: '可以按时间归档并重新检索任务记录',
        acceptanceCriteria: ['归档后的记录仍可被检索', '归档过程可重复执行'],
        cost: '一次代码改动',
        risk: '低，只影响归档脚本'
      }
    }) +
    '\n```'
}

describe('self reflection scheduler', () => {
  beforeEach(() => {
    now = baseTime
    fs.rmSync(dataPath('self'), { recursive: true, force: true })
  })

  afterAll(() => {
    fs.rmSync(testData, { recursive: true, force: true })
  })

  it('有前台任务时不触发模型', async () => {
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings(),
      listAgentIds: () => [agentId],
      listTasks: () => [{ id: 'task-running', status: 'running' }],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return JSON.stringify({ noChange: true })
      },
      log: () => undefined
    })
    now += 2 * 60 * 60_000
    const result = await scheduler.tick()
    expect(calls).toBe(0)
    expect(result.modelCalls).toBe(0)
    expect(result.ran).toBe(false)
  })

  it('空闲不足时不触发，超过阈值后触发一次反思', async () => {
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings(),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async (input) => {
        calls += 1
        expect(input.system).toContain('真实事实')
        expect(input.system).toContain('JSON')
        expect(input.user).toContain('反思事实')
        return JSON.stringify({ noChange: true, summary: '当前方式有效' })
      },
      log: () => undefined
    })

    await scheduler.tick()
    expect(calls).toBe(0)

    now += IDLE_MS + 60_000
    const result = await scheduler.tick()
    expect(calls).toBe(1)
    expect(result.modelCalls).toBe(1)
    expect(result.reflections[0]?.outcome).toBe('no-change')
  })

  it('空闲反思会持久化意图、演化目标、自我记录与反思状态', async () => {
    let calls = 0
    let executed = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings(),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return evolutionJson(3)
      },
      executeProposal: async () => {
        executed += 1
        return { ok: true, taskId: 'should-not-run' }
      },
      log: () => undefined
    })
    now += IDLE_MS + 60_000
    const result = await scheduler.tick()
    expect(calls).toBe(1)
    expect(executed).toBe(0)
    expect(result.reflections[0]?.outcome).toBe('capability-change')
    expect(result.reflections[0]?.evolutionId).toBeTruthy()

    const read = desktopSelfStore(agentId).read()
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const evolutions = read.state.evolutions
    const intents = read.state.intents
    expect(evolutions).toHaveLength(1)
    expect(evolutions[0]?.title).toBe('给任务记录增加归档能力')
    expect(evolutions[0]?.rung).toBe(3)
    expect(evolutions[0]?.status).toBe('proposed')
    expect(intents.some((intent) => intent.title === '给任务记录增加归档能力')).toBe(true)
    expect(intents.find((intent) => intent.title === '给任务记录增加归档能力')?.status).toBe('accepted')
    expect(Array.isArray(read.state.extensions['desktopReflections'])).toBe(true)

    const persisted = readReflectionState()
    expect(persisted?.agents[agentId]?.lastReflectionAt).toBe(now)
    expect(persisted?.agents[agentId]?.totalReflections).toBe(1)
    expect(persisted?.agents[agentId]?.lastSummary).toContain('演化目标')
    expect(persisted?.modelCallsToday).toBe(1)
    expect(persisted?.agents[agentId]?.lastError).toBeUndefined()
  })

  it('反思中需要用户回答的问题会冒泡到收件箱投递入口', async () => {
    const published: Array<{ agentId: string; question: string; why: string }> = []
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings(),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () =>
        JSON.stringify({
          summary: '需要确认是否保留历史演化分支',
          askUser: {
            question: '自动演化产生的候选分支要保留多久？',
            why: '事实里没有用户的分支保留偏好'
          }
        }),
      publishQuestion: (id, question) => {
        published.push({ agentId: id, question: question.question, why: question.why })
      },
      log: () => undefined
    })
    now += IDLE_MS + 60_000
    const result = await scheduler.tick()
    expect(result.modelCalls).toBe(1)
    expect(published).toEqual([
      {
        agentId,
        question: '自动演化产生的候选分支要保留多久？',
        why: '事实里没有用户的分支保留偏好'
      }
    ])
    expect(readReflectionState()?.agents[agentId]?.lastQuestion).toBe('自动演化产生的候选分支要保留多久？')
  })

  it('每日模型调用预算用尽时不再调用模型，并按本地日期重置', async () => {
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ minIntervalMinutes: 1, maxReflectionsPerDay: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return JSON.stringify({ noChange: true })
      },
      log: () => undefined
    })

    now += IDLE_MS + 60_000
    await scheduler.tick()
    expect(calls).toBe(1)
    const firstDay = readReflectionState()?.day

    now += IDLE_MS + 60_000
    const blocked = await scheduler.tick()
    expect(calls).toBe(1)
    expect(blocked.modelCalls).toBe(0)
    expect(blocked.reason).toContain('预算')
    expect(readReflectionState()?.modelCallsToday).toBe(1)

    now += 24 * 60 * 60_000
    await scheduler.tick()
    expect(calls).toBe(2)
    const afterReset = readReflectionState()
    expect(afterReset?.modelCallsToday).toBe(1)
    expect(afterReset?.day).not.toBe(firstDay)
  })

  it('模型返回非 JSON 或调用失败只记录 lastError，不影响后续反思', async () => {
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ minIntervalMinutes: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        if (calls === 1) return '这不是 JSON'
        if (calls === 2) throw new Error('network down')
        return JSON.stringify({ noChange: true, summary: '服务恢复后确认无需改变' })
      },
      log: () => undefined
    })

    now += IDLE_MS + 60_000
    const first = await scheduler.tick()
    expect(first.modelCalls).toBe(1)
    expect(readReflectionState()?.agents[agentId]?.lastError).toContain('JSON')
    expect(readReflectionState()?.agents[agentId]?.lastReflectionAt).toBeUndefined()
    // 外部服务失败不能写成自我失败，也不能污染连续自我。
    const afterFailure = desktopSelfStore(agentId).read()
    expect(afterFailure.ok).toBe(true)
    if (afterFailure.ok) {
      expect(afterFailure.state.intents).toHaveLength(0)
      expect(afterFailure.state.evolutions).toHaveLength(0)
    }

    now += 2 * 60_000
    await scheduler.tick()
    expect(calls).toBe(2)
    expect(readReflectionState()?.agents[agentId]?.lastError).toBe('network down')

    now += 2 * 60_000
    const recovered = await scheduler.tick()
    expect(calls).toBe(3)
    expect(recovered.modelCalls).toBe(1)
    const persisted = readReflectionState()
    expect(persisted?.agents[agentId]?.lastReflectionAt).toBe(now)
    expect(persisted?.agents[agentId]?.totalReflections).toBe(1)
    expect(persisted?.agents[agentId]?.totalAttempts).toBe(3)
    // 保留最近一次错误的现场，便于诊断。
    expect(persisted?.agents[agentId]?.lastError).toBe('network down')
  })

  it('设置关闭时不触发也不写状态', async () => {
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ enabled: false }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return JSON.stringify({ noChange: true })
      },
      log: () => undefined
    })
    now += 2 * 60 * 60_000
    const result = await scheduler.tick()
    expect(calls).toBe(0)
    expect(result.reason).toBe('自主演化已关闭')
    expect(fs.existsSync(dataPath(REFLECTION_STATE_FILE))).toBe(false)
  })

  it('只有事实触发（刚完成任务）且没有模型触发时跳过模型', async () => {
    const ensured = ensureDesktopSelfState(agentId)
    expect(ensured).toBeTruthy()
    desktopSelfStore(agentId).recordResume({
      at: now,
      taskId: 'task-finished',
      note: '刚完成一个重要任务'
    })
    let calls = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings(),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      // 让调度器通过空闲门控，但距上次活动仍很短，因此内核不会产生 idle 模型触发。
      isIdle: () => true,
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return JSON.stringify({ noChange: true })
      },
      log: () => undefined
    })
    const result = await scheduler.tick()
    expect(calls).toBe(0)
    expect(result.modelCalls).toBe(0)
    expect(result.ran).toBe(false)
    expect(result.reason).toContain('不需要模型')
  })

  it('自动执行开启时第 4 层演化交给执行器并标记为执行中', async () => {
    let calls = 0
    let executions = 0
    let captured: { rung?: number; title?: string; agentId?: string; evolutionId?: string } = {}
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ autoExecute: true, minIntervalMinutes: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return evolutionJson(4, '编写任务归档扩展')
      },
      executeProposal: async (proposal, context) => {
        executions += 1
        captured = {
          rung: proposal.rung,
          title: proposal.title,
          agentId: context.agentId,
          evolutionId: proposal.evolutionId
        }
        return { ok: true, taskId: 'task-evolution' }
      },
      log: () => undefined
    })
    now += IDLE_MS + 60_000
    await scheduler.tick()
    expect(calls).toBe(1)
    expect(executions).toBe(1)
    expect(captured.rung).toBe(4)
    expect(captured.title).toBe('编写任务归档扩展')
    expect(captured.agentId).toBe(agentId)
    expect(captured.evolutionId).toBeTruthy()

    const read = desktopSelfStore(agentId).read()
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.state.evolutions[0]?.status).toBe('executing')
    expect(read.state.evolutions[0]?.attempts).toBe(1)
    expect(read.state.intents.find((intent) => intent.title === '编写任务归档扩展')?.status).toBe('executing')
    const persisted = readReflectionState()
    expect(persisted?.agents[agentId]?.lastExecution?.ok).toBe(true)
    expect(persisted?.agents[agentId]?.lastExecution?.taskId).toBe('task-evolution')
  })

  it('自动演化任务只有宿主验证通过才提交候选并完成演化', async () => {
    const repo = makeRepo()
    setRepoTrusted(repo, true, 'test')
    const created = await createEvolutionWorktree(repo, 'zhiliao')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    fs.writeFileSync(path.join(created.worktree.root, 'app.js'), 'export const answer = 2\n')
    let listener: ((event: Record<string, unknown>) => void) | undefined
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ autoExecute: true, minIntervalMinutes: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: (cb) => {
        listener = cb
        return () => undefined
      },
      callModel: async () => evolutionJson(4, '改进归档脚本'),
      executeProposal: async () => ({
        ok: true,
        taskId: 'task-evolution-verified',
        root: created.worktree.root
      }),
      log: () => undefined
    })
    try {
      scheduler.start()
      now += IDLE_MS + 60_000
      await scheduler.tick()
      expect(listener).toBeTruthy()
      listener?.({
        type: 'agent:done',
        taskId: 'task-evolution-verified',
        status: 'done',
        verification: { status: 'verified', summary: '测试通过' },
        summary: '完成'
      })

      const read = desktopSelfStore(agentId).read()
      expect(read.ok).toBe(true)
      if (!read.ok) return
      const evolution = read.state.evolutions[0]
      expect(evolution?.status).toBe('succeeded')
      expect(evolution?.candidate?.commit).toMatch(/^[a-f0-9]{40}$/)
      expect(evolution?.candidate?.branch).toMatch(/^zhiliao\/evolution-/)
      expect(evolution?.candidate?.worktree).toBe(created.worktree.root)
      expect(evolution?.verification).toContain('宿主验证通过')
      const subject = execFileSync(
        'git',
        ['-C', created.worktree.root, 'log', '-1', '--pretty=%s'],
        { encoding: 'utf8' }
      ).trim()
      expect(subject).toContain('自主演化 改进归档脚本')
      expect(readReflectionState()?.agents[agentId]?.lastExecution?.settledAt).toBe(now)
    } finally {
      scheduler.stop()
      await removeEvolutionWorktree(created.worktree.root)
      setRepoTrusted(repo, false)
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it('自动演化任务没有可机检验收时不提交改动，并记录失败原因保留现场', async () => {
    const repo = makeRepo()
    setRepoTrusted(repo, true, 'test')
    const created = await createEvolutionWorktree(repo, 'zhiliao')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    fs.writeFileSync(path.join(created.worktree.root, 'app.js'), 'export const answer = 3\n')
    let listener: ((event: Record<string, unknown>) => void) | undefined
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ autoExecute: true, minIntervalMinutes: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: (cb) => {
        listener = cb
        return () => undefined
      },
      callModel: async () => evolutionJson(4, '整理测试辅助函数'),
      executeProposal: async () => ({
        ok: true,
        taskId: 'task-evolution-unverified',
        root: created.worktree.root
      }),
      log: () => undefined
    })
    try {
      scheduler.start()
      now += IDLE_MS + 60_000
      await scheduler.tick()
      listener?.({
        type: 'agent:done',
        taskId: 'task-evolution-unverified',
        status: 'done',
        verification: { status: 'unverified' },
        summary: '没有可验证的完成条件'
      })

      const read = desktopSelfStore(agentId).read()
      expect(read.ok).toBe(true)
      if (!read.ok) return
      const evolution = read.state.evolutions[0]
      expect(evolution?.status).not.toBe('succeeded')
      expect(evolution?.failureReasons.join(' ')).toContain('verification=unverified')
      const dirty = execFileSync('git', ['-C', created.worktree.root, 'status', '--porcelain'], {
        encoding: 'utf8'
      }).trim()
      expect(dirty).toContain('app.js')
    } finally {
      scheduler.stop()
      await removeEvolutionWorktree(created.worktree.root)
      setRepoTrusted(repo, false)
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it('即使开启自动执行，能力/记忆类提案也只记录目标不执行', async () => {
    let executions = 0
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => settings({ autoExecute: true, minIntervalMinutes: 1 }),
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => evolutionJson(3, '记住归档前的检查清单'),
      executeProposal: async () => {
        executions += 1
        return { ok: true, taskId: 'should-not-run' }
      },
      log: () => undefined
    })
    now += IDLE_MS + 60_000
    await scheduler.tick()
    expect(executions).toBe(0)
    const read = desktopSelfStore(agentId).read()
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.state.evolutions[0]?.status).toBe('proposed')
    expect(read.state.evolutions[0]?.rung).toBe(3)
  })
  it('manual trigger bypasses idle and auto-enable but keeps interval, budget and counters', async () => {
    let calls = 0
    let current = settings({ enabled: false, maxReflectionsPerDay: 1 })
    const scheduler = new SelfReflectionScheduler({
      now: () => now,
      getSettings: () => current,
      listAgentIds: () => [agentId],
      listTasks: () => [],
      subscribeEvents: () => () => undefined,
      callModel: async () => {
        calls += 1
        return JSON.stringify({ noChange: true, summary: '手动触发' })
      },
      log: () => undefined
    })
    // 自动开关关闭、也还没到空闲阈值：手动触发仍可执行一次。
    const first = await scheduler.triggerNow()
    expect(first.ran).toBe(true)
    expect(calls).toBe(1)
    expect(readReflectionState()?.modelCallsToday).toBe(1)
    expect(readReflectionState()?.recentModelCalls.length).toBe(1)

    // 最短间隔内再次触发被拒绝，不调用模型。
    const second = await scheduler.triggerNow()
    expect(second.ran).toBe(false)
    expect(second.reason).toContain('最短反思间隔')
    expect(calls).toBe(1)

    // 过了最短间隔但每日调用预算已用完：仍被拒绝并说明原因。
    now += 2 * 60 * 60_000
    current = settings({ enabled: false, maxReflectionsPerDay: 1, minIntervalMinutes: 1 })
    const third = await scheduler.triggerNow()
    expect(third.ran).toBe(false)
    expect(calls).toBe(1)
    expect(third.reason).toBeTruthy()
  })

  it('把扩展 / 能力包事实交给反思，并在自动执行开启后才运行自主管理动作', async () => {
    const actions = [
      {
        action: 'restart' as const,
        reason: '扩展状态长时间不刷新'
      },
      {
        action: 'uninstall_extension' as const,
        target: 'ext:self-generated',
        reason: '自己生成的扩展持续失败'
      },
      {
        action: 'set_capability_plugin_enabled' as const,
        target: 'self-plugin',
        enabled: true,
        reason: '模型尝试代替用户启用'
      }
    ]
    let executed = 0
    let receivedActions: unknown[] = []
    const makeScheduler = (autoExecute: boolean) =>
      new SelfReflectionScheduler({
        now: () => now,
        getSettings: () => settings({ autoExecute }),
        listAgentIds: () => [agentId],
        listTasks: () => [],
        subscribeEvents: () => () => undefined,
        readSelfManagementFacts: () => ({
          extensions: [
            {
              id: 'ext:self-generated',
              name: 'self-generated',
              enabled: true,
              status: 'active',
              health: 'ready',
              generated: true,
              tools: ['hello'],
              missingPermissions: []
            }
          ],
          capabilityPlugins: [
            {
              id: 'self-plugin',
              name: 'self-plugin',
              enabled: false,
              kind: 'agent-plugin',
              health: 'disabled',
              installedBy: 'agent'
            }
          ]
        }),
        callModel: async (input) => {
          expect(input.user).toContain('selfManagement')
          expect(input.user).toContain('ext:self-generated')
          expect(input.user).toContain('installedBy')
          expect(input.system).toContain('selfActions')
          return JSON.stringify({
            noChange: true,
            summary: '发现自己的扩展持续失败',
            selfActions: actions
          })
        },
        executeSelfManagementActions: async (_agentId, proposed) => {
          executed += 1
          receivedActions = proposed
          return proposed.map((item) => ({
            action: item.action,
            ...(item.target ? { target: item.target } : {}),
            ok: true,
            at: now,
            reason: item.reason
          }))
        },
        log: () => undefined
      })

    const manual = makeScheduler(false)
    now += IDLE_MS + 60_000
    await manual.tick()
    expect(executed).toBe(0)
    const skipped = readReflectionState()?.agents[agentId]?.lastSelfActions
    expect(skipped?.autoExecute).toBe(false)
    expect(skipped?.actions.length).toBe(actions.length)
    expect(skipped?.actions.every((item) => item.ok === false)).toBe(true)
    expect(skipped?.actions[0]?.detail).toContain('自动执行已关闭')

    // 新的时间点与新的调度器状态：开启自动执行后同一批动作交给执行器。
    now += 2 * 60 * 60_000
    fs.rmSync(dataPath('self'), { recursive: true, force: true })
    const automatic = makeScheduler(true)
    now += IDLE_MS + 60_000
    await automatic.tick()
    expect(executed).toBe(1)
    expect(receivedActions).toEqual(actions)
    const recorded = readReflectionState()?.agents[agentId]?.lastSelfActions
    expect(recorded?.autoExecute).toBe(true)
    expect(recorded?.actions.length).toBe(actions.length)
    expect(readReflectionState()?.agents[agentId]?.lastSummary).toContain('自主管理')
  })

})
