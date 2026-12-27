import crypto from 'node:crypto'
import type {
  AppNotification,
  BriefingGroup,
  BriefingItem,
  ProactiveGoal,
  Watch
} from '../../shared/agent'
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
  progress?: number | null
}

function cleanDeadline(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return undefined
  return n
}

function cleanProgress(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined
  return Math.round(Math.min(100, Math.max(0, n)))
}

const GOAL_STATUS_LABEL: Record<ProactiveGoal['status'], string> = {
  active: '进行中',
  paused: '已暂停',
  waiting: '等待中',
  done: '已完成',
  abandoned: '已放弃'
}

export interface BuiltBriefing {
  title: string
  summary: string
  count: number
  quiet?: boolean
  groups: BriefingGroup[]
}

export function buildDailyBriefing(input: {
  rows: AppNotification[]
  watches: Watch[]
  goals: ProactiveGoal[]
  now: number
  groupBy?: 'goal' | 'watch' | 'flat'
  windowLabel?: string
  quietWhenEmpty?: boolean
}): BuiltBriefing | null {
  const { rows, watches, goals, now } = input
  const groupBy = input.groupBy ?? 'goal'
  const windowLabel = input.windowLabel?.trim() || '每日简报'
  const watchById = new Map(watches.map((w) => [w.id, w]))
  const goalById = new Map(goals.map((g) => [g.id, g]))
  const sections = new Map<string, string[]>()
  const groupItems = new Map<string, BriefingItem[]>()
  const push = (heading: string, line: string, item?: BriefingItem): void => {
    const list = sections.get(heading) ?? []
    list.push(line)
    sections.set(heading, list)
    if (item) {
      const items = groupItems.get(heading) ?? []
      items.push(item)
      groupItems.set(heading, items)
    }
  }

  for (const row of rows.slice(0, 30)) {
    const watch = row.watchId ? watchById.get(row.watchId) : undefined
    const goal = watch?.goalId ? goalById.get(watch.goalId) : undefined
    const heading =
      groupBy === 'flat'
        ? '事项'
        : groupBy === 'watch'
          ? watch
            ? `任务：${watch.name}`
            : '其他'
          : goal
            ? `目标：${goal.name}`
            : watch
              ? '关注任务'
              : '其他'
    const source = watch ? `「${watch.name}」` : ''
    const detail = row.summary ? `：${row.summary.slice(0, 120)}` : ''
    push(heading, `• ${source}${row.title}${detail}`, {
      kind: 'notification',
      id: row.id,
      notificationId: row.id,
      title: row.title,
      summary: row.summary,
      reason: row.reason,
      question: row.question,
      priority: row.priority,
      source: row.source,
      sourceName: row.sourceName,
      url: row.url,
      watchId: row.watchId,
      watchName: watch?.name,
      goalId: goal?.id ?? watch?.goalId,
      ts: row.ts,
      status: row.status ?? (row.read ? 'seen' : 'new')
    })
  }

  const soon = now + 24 * 3600_000
  const commitments: string[] = []
  for (const watch of watches) {
    if (watch.kind !== 'commitment' || !watch.enabled || !watch.dueAt) continue
    if (watch.dueAt > soon) continue
    const overdue = watch.dueAt < now
    const name = watch.name.replace(/^承诺：/, '')
    const timing = `${overdue ? '已到期' : '即将到期'}：${new Date(watch.dueAt).toLocaleString('zh-CN')}`
    const line = `• ${name}（${timing}）`
    commitments.push(line)
    push('承诺', line, {
      kind: 'commitment',
      id: `commitment:${watch.id}`,
      title: name,
      summary: timing,
      watchId: watch.id,
      goalId: watch.goalId,
      dueAt: watch.dueAt,
      overdue
    })
  }

  const goalDeadlines: string[] = []
  for (const goal of goals) {
    if (goal.status !== 'active' || !goal.deadline) continue
    if (goal.deadline > now + 7 * 24 * 3600_000) continue
    const overdue = goal.deadline < now
    const timing = `${overdue ? '已到期' : '即将到期'}：${new Date(goal.deadline).toLocaleString('zh-CN')}`
    const line = `• ${goal.name}（${timing}）`
    goalDeadlines.push(line)
    push('目标截止', line, {
      kind: 'deadline',
      id: `goal:${goal.id}`,
      title: goal.name,
      summary: timing,
      goalId: goal.id,
      dueAt: goal.deadline,
      overdue
    })
  }

  if (!sections.size) {
    if (input.quietWhenEmpty) {
      return {
        title: `${windowLabel}（无新事项）`,
        summary: '目前没有需要汇报的新事项。',
        count: 0,
        quiet: true,
        groups: []
      }
    }
    return null
  }
  const order =
    groupBy === 'goal'
      ? ['目标：', '关注任务', '承诺', '目标截止', '其他']
      : groupBy === 'watch'
        ? ['任务：', '承诺', '目标截止', '其他']
        : ['事项', '承诺', '目标截止', '其他']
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
  return {
    title: `${windowLabel}（${count} 项）`,
    summary,
    count,
    groups: entries.map(([heading]) => ({ heading, items: groupItems.get(heading) ?? [] }))
  }
}

export class GoalManager {
  private store(): GoalsStore {
    return readDataJson<GoalsStore>(FILE, { goals: [] })
  }

  private save(store: GoalsStore): void {
    writeDataJson(FILE, store)
  }

  list(): ProactiveGoal[] {
    const statusRank: Record<ProactiveGoal['status'], number> = {
      active: 0,
      waiting: 1,
      paused: 2,
      done: 3,
      abandoned: 4
    }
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
    if (!Object.prototype.hasOwnProperty.call(GOAL_STATUS_LABEL, status)) {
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
      progress:
        input.progress === null
          ? undefined
          : input.progress !== undefined
            ? (cleanProgress(input.progress) ?? existing?.progress)
            : existing?.progress,
      reviews: existing?.reviews,
      completedCommitments: existing?.completedCommitments,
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
    if (!Object.prototype.hasOwnProperty.call(GOAL_STATUS_LABEL, status)) return { ok: false }
    const now = Date.now()
    const next: ProactiveGoal = {
      ...goal,
      status,
      updatedAt: now,
      ...(status === 'done' ? { progress: 100 } : {})
    }
    if (status === 'done' || status === 'abandoned') {
      next.reviews = [
        ...(goal.reviews ?? []),
        {
          ts: now,
          summary: status === 'done' ? '目标已完成' : '目标已放弃',
          progress: next.progress,
          kind: 'status' as const
        }
      ].slice(-50)
    }
    this.save({
      goals: this.list().map((g) => (g.id === id ? next : g))
    })
    return { ok: true }
  }

  /** 记录一次目标复盘，并可回写进度 */
  addReview(id: string, summary: string, progress?: number): { ok: boolean; goal?: ProactiveGoal; error?: string } {
    const goal = this.get(id)
    if (!goal) return { ok: false, error: '目标不存在' }
    const text = summary.trim().slice(0, 2000)
    if (!text) return { ok: false, error: '复盘内容不能为空' }
    const now = Date.now()
    const clean = progress !== undefined ? cleanProgress(progress) : undefined
    const next: ProactiveGoal = {
      ...goal,
      progress: clean ?? goal.progress,
      reviews: [
        ...(goal.reviews ?? []),
        { ts: now, summary: text, progress: clean ?? goal.progress, kind: 'review' as const }
      ].slice(-50),
      updatedAt: now
    }
    this.save({ goals: this.list().map((g) => (g.id === id ? next : g)) })
    return { ok: true, goal: next }
  }

  /** 完成一条挂在目标下的承诺：计数、复盘并尽量回写进度 */
  recordCommitmentDone(
    goalId: string | undefined,
    name: string,
    pendingCount: number
  ): { ok: boolean; goal?: ProactiveGoal } {
    if (!goalId) return { ok: false }
    const goal = this.get(goalId)
    if (!goal) return { ok: false }
    const now = Date.now()
    const completed = (goal.completedCommitments ?? 0) + 1
    const pending = Math.max(0, Math.floor(pendingCount))
    const computed = completed + pending > 0 ? Math.round((completed / (completed + pending)) * 100) : 100
    const progress =
      goal.progress === undefined ? computed : Math.max(goal.progress, computed)
    const next: ProactiveGoal = {
      ...goal,
      completedCommitments: completed,
      progress,
      reviews: [
        ...(goal.reviews ?? []),
        {
          ts: now,
          summary: `承诺已完成：${name.replace(/^承诺：/, '').slice(0, 160)}`,
          progress,
          kind: 'commitment' as const
        }
      ].slice(-50),
      updatedAt: now
    }
    this.save({ goals: this.list().map((g) => (g.id === goalId ? next : g)) })
    return { ok: true, goal: next }
  }

  /** 给关注任务的上下文：目标名 + 描述 + 截止时间 */
  contextFor(goalId: string | undefined): string {
    if (!goalId) return ''
    const goal = this.get(goalId)
    if (!goal) return ''
    const lines = [`所属目标：${goal.name}（${GOAL_STATUS_LABEL[goal.status]}）`]
    if (goal.description) lines.push(`目标说明：${goal.description.slice(0, 800)}`)
    if (goal.deadline) lines.push(`目标截止：${new Date(goal.deadline).toLocaleString('zh-CN')}`)
    if (goal.progress !== undefined) lines.push(`目标进度：${goal.progress}%`)
    const recent = (goal.reviews ?? []).slice(-3)
    if (recent.length) {
      lines.push(
        `最近复盘：${recent
          .map((r) => `${new Date(r.ts).toLocaleDateString('zh-CN')} ${r.summary}`)
          .join('；')}`
      )
    }
    return lines.join('\n')
  }
}

export const goalManager = new GoalManager()
