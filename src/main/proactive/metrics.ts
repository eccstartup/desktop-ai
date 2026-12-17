import type { AppNotification, ProactiveMetrics, WatchMetricRow } from '../../shared/agent'
import { notificationManager, startOfDay } from './notify'
import { watchManager } from './watches'

function isImmediate(x: AppNotification): boolean {
  return (
    x.status !== 'candidate' &&
    !x.observed &&
    !x.queuedReason &&
    x.kind !== 'ask' &&
    x.kind !== 'system' &&
    x.kind !== 'budget' &&
    x.kind !== 'commitment' &&
    x.source !== 'digest'
  )
}

function rate(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 1000 : 0
}

/** 汇总最近 N 天的主动智能体表现；只用于展示，不影响任何调度与提醒决策 */
export function computeProactiveMetrics(now = Date.now(), days = 7): ProactiveMetrics {
  const span = Math.max(1, Math.floor(days))
  const since = startOfDay(now - (span - 1) * 24 * 3600_000)
  const rows = notificationManager
    .list(5000)
    .filter((n) => n.ts >= since)
  const watches = watchManager.detailed()

  const immediate = rows.filter(isImmediate)
  const queued = rows.filter((n) => Boolean(n.queuedReason))
  const candidates = rows.filter((n) => n.status === 'candidate' || n.observed)
  const useful = rows.filter((n) => n.feedback === 'useful').length
  const notUseful = rows.filter((n) => n.feedback === 'not-useful').length
  const dismissed = rows.filter((n) => n.status === 'dismissed').length
  const done = rows.filter((n) => n.status === 'done').length
  const autoPaused = watches.filter((w) => w.health?.autoPausedAt).length

  const allRuns = watches.flatMap((w) => w.runs ?? [])
  const catchUpRuns = allRuns.filter((r) => r.catchUp === true)
  const catchUpSuccess = catchUpRuns.filter((r) => r.status === 'done').length

  const responseTimes = rows
    .filter((n) => n.resolvedAt && n.resolvedAt >= n.ts && (n.status === 'done' || n.status === 'dismissed' || n.feedback))
    .map((n) => (n.resolvedAt as number) - n.ts)
  const avgResponseMs = responseTimes.length
    ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
    : undefined

  const byWatch = new Map<string, { immediate: number; queued: number }>()
  for (const n of rows) {
    if (!n.watchId) continue
    const cur = byWatch.get(n.watchId) ?? { immediate: 0, queued: 0 }
    if (isImmediate(n)) cur.immediate += 1
    if (n.queuedReason) cur.queued += 1
    byWatch.set(n.watchId, cur)
  }

  const perWatch: WatchMetricRow[] = watches.map((w) => {
    const counts = byWatch.get(w.id) ?? { immediate: 0, queued: 0 }
    return {
      watchId: w.id,
      name: w.name,
      useful: w.stats?.useful ?? 0,
      notUseful: w.stats?.notUseful ?? 0,
      autoPaused: Boolean(w.health?.autoPausedAt),
      immediatePerDay: Math.round((counts.immediate / span) * 10) / 10,
      queued: counts.queued
    }
  })

  return {
    since,
    days: span,
    notifications: rows.length,
    immediate: immediate.length,
    queued: queued.length,
    candidates: candidates.length,
    useful,
    notUseful,
    usefulRate: rate(useful, useful + notUseful),
    dismissed,
    done,
    ignoreRate: rate(dismissed, dismissed + done),
    autoPaused,
    watched: watches.length,
    autoPauseRate: rate(autoPaused, watches.length),
    catchUpRuns: catchUpRuns.length,
    catchUpSuccess,
    catchUpSuccessRate: rate(catchUpSuccess, catchUpRuns.length),
    ...(avgResponseMs !== undefined ? { avgResponseMs } : {}),
    perWatch
  }
}
