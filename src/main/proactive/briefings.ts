import crypto from 'node:crypto'
import type {
  AppNotification,
  DailyBriefing,
  ProactiveGoal,
  Watch
} from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'
import { buildDailyBriefing } from './goals'

const FILE = 'briefings.json'
const MAX_BRIEFINGS = 60

interface BriefingsStore {
  version?: number
  briefings?: DailyBriefing[]
}

export interface CreateBriefingInput {
  dateKey: string
  windowKey: string
  windowAt: string
  windowLabel: string
  groupBy: 'goal' | 'watch' | 'flat'
  rows: AppNotification[]
  watches: Watch[]
  goals: ProactiveGoal[]
  now: number
  quietWhenEmpty?: boolean
  catchUp?: boolean
}

/** 本地日期，避免 UTC 日期在晚上把同一份简报算成两天 */
export function localDateKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}

export function localClockMinutes(date = new Date()): number {
  return date.getHours() * 60 + date.getMinutes()
}

export function clockMinutes(value: string): number {
  const [h, m] = String(value ?? '').split(':').map((x) => Number(x))
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

export function normalizeClock(value: string): string {
  const [h, m] = String(value ?? '').split(':')
  return `${String(Number(h) || 0).padStart(2, '0')}:${String(Number(m) || 0).padStart(2, '0')}`
}

export class BriefingManager {
  private store(): BriefingsStore {
    const raw = readDataJson<BriefingsStore>(FILE, {})
    return {
      version: 1,
      briefings: Array.isArray(raw.briefings) ? raw.briefings.filter(Boolean) : []
    }
  }

  private save(store: BriefingsStore): void {
    writeDataJson(FILE, {
      version: 1,
      briefings: (store.briefings ?? [])
        .slice()
        .sort((a, b) => b.ts - a.ts)
        .slice(0, MAX_BRIEFINGS)
    })
  }

  list(limit = 30): DailyBriefing[] {
    const n = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 30))
    return this.store()
      .briefings!.slice()
      .sort((a, b) => b.ts - a.ts)
      .slice(0, n)
  }

  get(id: string): DailyBriefing | null {
    return this.store().briefings!.find((b) => b.id === id) ?? null
  }

  findByWindow(windowKey: string): DailyBriefing | null {
    return this.store().briefings!.find((b) => b.windowKey === windowKey) ?? null
  }

  latest(): DailyBriefing | null {
    return this.list(1)[0] ?? null
  }

  latestToday(dateKey = localDateKey()): DailyBriefing | null {
    return this.store()
      .briefings!.filter((b) => b.dateKey === dateKey)
      .sort((a, b) => b.ts - a.ts)[0] ?? null
  }

  /** 未读且不是安静空摘要的简报；用于宠物、托盘和面板的徽标 */
  latestUnread(dateKey?: string): DailyBriefing | null {
    return (
      this.store()
        .briefings!.filter(
          (b) => !b.read && !b.quiet && (dateKey ? b.dateKey === dateKey : true)
        )
        .sort((a, b) => b.ts - a.ts)[0] ?? null
    )
  }

  unreadCount(dateKey?: string): number {
    return this.store().briefings!.filter(
      (b) => !b.read && !b.quiet && (dateKey ? b.dateKey === dateKey : true)
    ).length
  }

  create(input: CreateBriefingInput): DailyBriefing | null {
    const existing = this.findByWindow(input.windowKey)
    if (existing) return existing
    const built = buildDailyBriefing({
      rows: input.rows,
      watches: input.watches,
      goals: input.goals,
      now: input.now,
      groupBy: input.groupBy,
      windowLabel: input.windowLabel,
      quietWhenEmpty: input.quietWhenEmpty
    })
    if (!built) return null
    const record: DailyBriefing = {
      id: `b_${crypto.randomBytes(5).toString('hex')}`,
      ts: input.now,
      dateKey: input.dateKey,
      windowKey: input.windowKey,
      windowAt: input.windowAt,
      windowLabel: input.windowLabel,
      groupBy: input.groupBy,
      title: built.title,
      summary: built.summary,
      count: built.count,
      quiet: built.quiet === true || undefined,
      catchUp: input.catchUp === true || undefined,
      read: false,
      groups: built.groups
    }
    const store = this.store()
    store.briefings = [record, ...(store.briefings ?? [])]
    this.save(store)
    return record
  }

  attachNotification(id: string, notificationId: string): DailyBriefing | null {
    const store = this.store()
    let found: DailyBriefing | null = null
    store.briefings = (store.briefings ?? []).map((b) => {
      if (b.id !== id) return b
      found = { ...b, notificationId }
      return found
    })
    if (!found) return null
    this.save(store)
    return found
  }

  markRead(id: string): DailyBriefing | null {
    const store = this.store()
    let found: DailyBriefing | null = null
    store.briefings = (store.briefings ?? []).map((b) => {
      if (b.id !== id) return b
      found = b.read ? b : { ...b, read: true }
      return found
    })
    if (!found) return null
    this.save(store)
    return found
  }
}

export const briefingManager = new BriefingManager()
