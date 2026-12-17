import crypto from 'node:crypto'
import type { AppNotification, ProactiveGoal, Watch } from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'

const FILE = 'proactive-goals.json'

interface GoalsStore {
  goals?: ProactiveGoal[]
}

export interface GoalInput {
  id?: string
  name: string
  description?: string
  status?: ProactiveGoal['status']
  deadline?: number | null
}

function cleanDeadline(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return undefined
  return n
}

export function buildDailyBriefing(input: {
  rows: AppNotification[]
  watches: Watch[]
  goals: ProactiveGoal[]
  now: number
}): { title: string; summary: string; count: number } | null {
  const { rows, watches, goals, now } = input
  const watchById = new Map(watches.map((w) => [w.id, w]))
  const goalById = new Map(goals.map((g) => [g.id, g]))
  const sections = new Map<string, string[]>()
  const push = (heading: string, line: string): void => {
    const list = sections.get(heading) ?? []
    list.push(line)
    sections.set(heading, list)
  }

  for (const row of rows.slice(0, 30)) {
    const watch = row.watchId ? watchById.get(row.watchId) : undefined
    const goal = watch?.goalId ? goalById.get(watch.goalId) : undefined
    const heading = goal ? `目标：${goal.name}` : watch ? '关注任务' : '其他'
    const source = watch ? `「${watch.name}」` : ''
    const detail = row.summary ? `：${row.summary.slice(0, 120)}` : ''
    push(heading, `• ${source}${row.title}${detail}`)
  }

  const soon = now + 24 * 3600_000
  const commitments: string[] = []
  for (const watch of watches) {
    if (watch.kind !== 'commitment' || !watch.enabled || !watch.dueAt) continue
    if (watch.dueAt > soon) continue
    const overdue = watch.dueAt < now
    commitments.push(
      `• ${watch.name.replace(/^承诺：/, '')}（${overdue ? '已到期' : '即将到期'}：${new Date(
        watch.dueAt
      ).toLocaleString('zh-CN')}）`
    )
  }
  if (commitments.length) sections.set('承诺', commitments)

  const goalDeadlines: string[] = []
  for (const goal of goals) {
    if (goal.status !== 'active' || !goal.deadline) continue
    if (goal.deadline > now + 7 * 24 * 3600_000) continue
    goalDeadlines.push(
      `• ${goal.name}（${goal.deadline < now ? '已到期' : '即将到期'}：${new Date(
        goal.deadline
      ).toLocaleString('zh-CN')}）`
    )
  }
  if (goalDeadlines.length) sections.set('目标截止', goalDeadlines)

  if (!sections.size) return null
  const order = ['目标：', '关注任务', '承诺', '目标截止', '其他']
  const entries = [...sections.entries()].sort((a, b) => {
    const rank = (heading: string): number => {
      const i = order.findIndex((x) => heading.startsWith(x))
      return i === -1 ? order.length : i
    }
    return rank(a[0]) - rank(b[0])
  })
  const summary = entries
    .map(([heading, lines]) => `【${heading}】\n${lines.slice(0, 20).join('\n')}`)
    .join('\n\n')
    .slice(0, 4000)
  const count = rows.length + commitments.length + goalDeadlines.length
  return { title: `每日简报（${count} 项）`, summary, count }
}

export class GoalManager {
  private store(): GoalsStore {
    return readDataJson<GoalsStore>(FILE, { goals: [] })
  }

  private save(store: GoalsStore): void {
    writeDataJson(FILE, store)
  }

  list(): ProactiveGoal[] {
    const statusRank: Record<ProactiveGoal['status'], number> = { active: 0, paused: 1, done: 2 }
    return [...(this.store().goals ?? [])].sort(
      (a, b) =>
        statusRank[a.status] - statusRank[b.status] ||
        (a.deadline ?? Number.MAX_SAFE_INTEGER) - (b.deadline ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name)
    )
  }

  get(id: string): ProactiveGoal | null {
    return this.store().goals?.find((g) => g.id === id) ?? null
  }

  upsert(input: GoalInput): { ok: boolean; goal?: ProactiveGoal; error?: string } {
    const name = (input.name ?? '').trim().slice(0, 80)
    if (!name) return { ok: false, error: '目标名称不能为空' }
    const existing = input.id ? this.get(input.id) : null
    if (input.id && !existing) return { ok: false, error: '目标不存在' }
    const status = input.status ?? existing?.status ?? 'active'
    if (status !== 'active' && status !== 'paused' && status !== 'done') {
      return { ok: false, error: '目标状态不合法' }
    }
    const now = Date.now()
    const goal: ProactiveGoal = {
      id: existing?.id ?? input.id ?? `goal_${crypto.randomBytes(4).toString('hex')}`,
      name,
      description:
        input.description !== undefined
          ? input.description.trim().slice(0, 2000) || undefined
          : existing?.description,
      status,
      deadline:
        input.deadline === null
          ? undefined
          : input.deadline !== undefined
            ? cleanDeadline(input.deadline)
            : existing?.deadline,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }
    const next = existing
      ? this.list().map((g) => (g.id === goal.id ? goal : g))
      : [...this.list(), goal]
    this.save({ goals: next })
    return { ok: true, goal }
  }

  delete(id: string): { ok: boolean } {
    const next = this.list().filter((g) => g.id !== id)
    this.save({ goals: next })
    return { ok: true }
  }

  setStatus(id: string, status: ProactiveGoal['status']): { ok: boolean } {
    const goal = this.get(id)
    if (!goal) return { ok: false }
    this.upsert({ id, name: goal.name, status })
    return { ok: true }
  }

  /** 给关注任务的上下文：目标名 + 描述 + 截止时间 */
  contextFor(goalId: string | undefined): string {
    if (!goalId) return ''
    const goal = this.get(goalId)
    if (!goal) return ''
    const lines = [`所属目标：${goal.name}（${goal.status === 'done' ? '已完成' : goal.status === 'paused' ? '已暂停' : '进行中'}）`]
    if (goal.description) lines.push(`目标说明：${goal.description.slice(0, 800)}`)
    if (goal.deadline) lines.push(`目标截止：${new Date(goal.deadline).toLocaleString('zh-CN')}`)
    return lines.join('\n')
  }
}

export const goalManager = new GoalManager()
