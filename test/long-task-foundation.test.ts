import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeFileAtomicDurable } from '../src/main/store'
import { applyBriefPatch, createTaskBrief } from '../src/main/agent/work-brief'
import {
  addReviewCandidate,
  acceptReviewCandidate,
  listReviewCandidates
} from '../src/main/agent/review'
import {
  buildPreferencePrompt,
  listPreferenceRules,
  revokePreferenceRule,
  updatePreferenceRule
} from '../src/main/agent/preferences'
import {
  classifyFailureLayer,
  experienceCandidateExists,
  markExperienceCandidate,
  recordTaskExperience
} from '../src/main/agent/task-experience'
import {
  classifyTaskRecovery,
  reconcileUnresolvedEffects
} from '../src/main/agent/task-recovery'
import { appendTaskEvent } from '../src/main/agent/tasklog'
import type { AgentTask, TaskBrief } from '../src/shared/agent'

function baseTask(taskId: string): AgentTask {
  return {
    id: taskId,
    sessionId: '',
    goal: '基础任务',
    plan: [],
    status: 'running',
    budget: {
      maxRounds: 4,
      maxToolCalls: 8,
      maxWallMs: 0,
      maxConsecutiveFailures: 2,
      maxCostUsd: 0,
      maxWebSearches: 4
    },
    usage: {
      rounds: 0,
      toolCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      webSearches: 0,
      webFetches: 0
    },
    observations: [],
    artifacts: [],
    agentId: 'zhiliao',
    originDesktopKey: 'system',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
}

describe('W0 固定长任务用例', () => {
  it('至少 12 例，覆盖四类工作与简单问答，默认重复三次', () => {
    const data = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'benchmarks', 'long-tasks', 'cases.json'), 'utf8')
    ) as {
      repeats: number
      cases: Array<{
        id: string
        category: string
        goal: string
        initialFiles: Record<string, string>
        brief?: Partial<TaskBrief>
        expected?: { noContractRequired?: boolean }
        userAnswers?: string[]
        allowTools: string[]
        forbiddenPaths?: string[]
      }>
    }
    expect(data.cases.length).toBeGreaterThanOrEqual(12)
    expect(data.repeats).toBe(3)
    expect(new Set(data.cases.map((c) => c.id)).size).toBe(data.cases.length)
    const categories = new Set(data.cases.map((c) => c.category))
    expect(categories.has('研究备忘录')).toBe(true)
    expect(categories.has('代码修改')).toBe(true)
    expect(categories.has('数据分析')).toBe(true)
    expect(categories.has('文档交付')).toBe(true)
    expect(categories.has('简单问答')).toBe(true)
    expect(data.cases.some((c) => (c.userAnswers?.length ?? 0) > 0)).toBe(true)
    expect(data.cases.filter((c) => c.expected?.noContractRequired).length).toBeGreaterThanOrEqual(2)
    for (const item of data.cases) {
      expect(item.goal.trim().length).toBeGreaterThan(0)
      expect(item.allowTools.length).toBeGreaterThan(0)
      if (item.brief) {
        const brief = createTaskBrief({ goal: item.goal, patch: item.brief, source: 'user' })
        expect(brief, item.id).toBeTruthy()
        expect(brief?.deliverables.length, item.id).toBe(item.brief.deliverables?.length ?? 0)
        expect(brief?.acceptance.length, item.id).toBe(item.brief.acceptance?.length ?? 0)
      } else {
        expect(createTaskBrief({ goal: item.goal }), `${item.id} 不应被强行升级`).toBeUndefined()
      }
    }
  })
})

describe('任务契约版本与权限边界', () => {
  it('模型只能增加交付约束，不能删除用户已确认的必需项或延预算', () => {
    const goal = '写一份报告并交付'
    const initial = createTaskBrief({
      goal,
      source: 'user',
      patch: {
        deliverables: [{ id: 'report', name: '报告', path: 'report.md', required: true }],
        acceptance: [
          {
            id: 'must',
            description: '必须检查',
            kind: 'machine',
            required: true,
            check: { type: 'file_nonempty', path: 'report.md' }
          }
        ],
        constraints: ['不能删用户数据']
      },
      budget: { maxRounds: 3 }
    })!
    const changed = applyBriefPatch(
      initial,
      {
        deliverables: [],
        acceptance: [],
        constraints: ['增加可读性检查'],
        budget: { maxRounds: 999 },
        title: '新标题'
      },
      'model',
      '补充契约'
    )
    expect(changed.brief.version).toBe(2)
    expect(changed.brief.deliverables.map((d) => d.id)).toContain('report')
    expect(changed.brief.acceptance.map((a) => a.id)).toContain('must')
    expect(changed.brief.constraints).toContain('不能删用户数据')
    expect(changed.brief.constraints).toContain('增加可读性检查')
    expect(changed.brief.budget.maxRounds).toBe(3)
    expect(changed.previous.version).toBe(1)
    expect(changed.brief.source).toBe('user')
  })
})

describe('持久化与上下文记忆', () => {
  it('原子写失败会抛出且不留下临时文件；成功写入已 fsync 的目标', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-durable-'))
    try {
      const target = path.join(dir, 'state.json')
      writeFileAtomicDurable(target, 'first')
      expect(fs.readFileSync(target, 'utf8')).toBe('first')
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
      // 目标路径被一个目录占用时 rename 失败，必须报错而不是假装保存成功。
      const blocked = path.join(dir, 'blocked')
      fs.mkdirSync(blocked)
      fs.writeFileSync(path.join(blocked, 'child'), 'x')
      expect(() => writeFileAtomicDurable(blocked, 'second')).toThrow()
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('失败按层归因；一次成功不生成 Skill 候选，重复三次才可生成', () => {
    expect(classifyFailureLayer({ summary: '用户拒绝了授权，等待审批' })).toBe('permission')
    expect(classifyFailureLayer({ summary: '必需验收未通过' })).toBe('acceptance')
    expect(classifyFailureLayer({ summary: '上下文压缩后丢了信息' })).toBe('context')
    expect(classifyFailureLayer({ summary: '工具命令执行超时' })).toBe('tool')
    const goal = `唯一经历测试目标 ${Date.now()} ${Math.random()}`
    const first = recordTaskExperience({ ...baseTask(`exp_${Date.now()}_1`), goal, status: 'done' })
    expect(first.candidateReady).toBe(false)
    const second = recordTaskExperience({ ...baseTask(`exp_${Date.now()}_2`), goal, status: 'done' })
    expect(second.candidateReady).toBe(false)
    const third = recordTaskExperience({ ...baseTask(`exp_${Date.now()}_3`), goal, status: 'done' })
    expect(third.candidateReady).toBe(true)
    expect(experienceCandidateExists(third.signature)).toBe(false)
    markExperienceCandidate(third.signature, `exp_${Date.now()}_3`)
    expect(experienceCandidateExists(third.signature)).toBe(true)
  })
})

describe('偏好规则必须用户确认且可撤销', () => {
  it('确认候选后进入常驻规则，保留版本与来源，撤销后旧文本仍在历史里', () => {
    const text = `先给结论再展开 ${Date.now()}`
    const candidate = addReviewCandidate({
      taskId: `pref_task_${Date.now()}`,
      agentId: 'zhiliao',
      goal: '偏好候选测试',
      lesson: text,
      kind: 'preference',
      scope: 'global'
    })
    expect(listReviewCandidates().some((c) => c.id === candidate.id && c.kind === 'preference')).toBe(true)
    const accepted = acceptReviewCandidate(candidate.id)
    expect(accepted.ok).toBe(true)
    const rule = listPreferenceRules().find((r) => r.text === text)
    expect(rule).toBeTruthy()
    expect(buildPreferencePrompt('zhiliao')).toContain(text)
    const updated = updatePreferenceRule(rule!.id, `${text}（更新）`, '用户修改')
    expect(updated.ok).toBe(true)
    expect(updated.rule?.version).toBe(2)
    expect(updated.rule?.history[0]?.text).toBe(text)
    expect(revokePreferenceRule(rule!.id, '测试撤销').ok).toBe(true)
    const revoked = listPreferenceRules(true).find((r) => r.id === rule!.id)
    expect(revoked?.active).toBe(false)
    expect(revoked?.history.at(-1)?.text).toBe(`${text}（更新）`)
    expect(buildPreferencePrompt('zhiliao')).not.toContain(`${text}（更新）`)
  })
})

describe('重启恢复分类与本地写入核对', () => {
  it('安全任务自动续跑，待交互恢复卡片，未知副作用不自动重放', () => {
    const base = baseTask(`rec_${Date.now()}`)
    expect(classifyTaskRecovery(base, 0, 0)?.action).toBe('auto_resume')
    expect(classifyTaskRecovery({ ...base, status: 'paused' }, 1, 0)?.action).toBe('resume_pending')
    expect(classifyTaskRecovery(base, 0, 1)?.action).toBe('unknown_effect')
    expect(
      classifyTaskRecovery(
        base,
        0,
        1,
        [{ callId: 'c', tool: 'shell', risk: 'exec', outcome: 'unknown', detail: '外部副作用' }]
      )?.autoResume
    ).toBe(false)
    expect(
      classifyTaskRecovery({ ...base, status: 'paused', waitingReason: 'user' }, 0, 0)?.autoResume
    ).toBe(false)
  })

  it('写入意图有前后像时用真实文件判断已落盘或未落盘，外部动作仍未知', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-reconcile-'))
    try {
      const file = path.join(dir, 'a.txt')
      fs.writeFileSync(file, 'after')
      const taskId = `reconcile_${Date.now()}`
      appendTaskEvent(taskId, 'tool_intent', {
        callId: 'write_applied',
        tool: 'fs_write',
        risk: 'write',
        args: { path: file, content: 'after' },
        effect: {
          id: 'eff',
          taskId,
          tool: 'fs_write',
          kind: 'write',
          target: fs.realpathSync(file),
          beforeHash: null,
          afterHash: crypto.createHash('sha256').update('after').digest('hex'),
          oneTime: true
        }
      })
      appendTaskEvent(taskId, 'tool_intent', {
        callId: 'send_unknown',
        tool: 'send_message',
        risk: 'network',
        args: { text: 'x' }
      })
      const outcomes = reconcileUnresolvedEffects(taskId)
      expect(outcomes.find((o) => o.callId === 'write_applied')?.outcome).toBe('applied')
      expect(outcomes.find((o) => o.callId === 'send_unknown')?.outcome).toBe('unknown')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
