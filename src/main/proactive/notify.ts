import crypto from 'node:crypto'
import { Notification } from 'electron'
import type { AppNotification } from '../../shared/agent'
import { appendJsonl, readDataJson, readJsonl, writeDataJson, writeJsonl } from '../store'
import { getSettings } from '../store'
import { emitAll } from '../windows'
import { refreshTray } from '../tray'

interface ProactiveState {
  notified?: Record<string, number>
  queues?: { digest?: AppNotification[] }
  lastCheck?: number
}

function parseClock(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((x) => Number(x))
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

export function inQuietHours(now: Date, quiet?: { from: string; to: string }): boolean {
  if (!quiet) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  const from = parseClock(quiet.from)
  const to = parseClock(quiet.to)
  if (from === to) return false
  if (from < to) return cur >= from && cur < to
  return cur >= from || cur < to
}

export class NotificationManager {
  private listeners = new Set<(n: AppNotification, queued: boolean) => void>()

  onNotification(cb: (n: AppNotification, queued: boolean) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emitNotification(n: AppNotification, queued: boolean): void {
    for (const cb of this.listeners) {
      try {
        cb(n, queued)
      } catch {
        /* ignore */
      }
    }
  }

  private state(): ProactiveState {
    return readDataJson<ProactiveState>('proactive-state.json', {})
  }

  private saveState(state: ProactiveState): void {
    writeDataJson('proactive-state.json', state)
  }

  list(limit = 100): AppNotification[] {
    return readJsonl<AppNotification>('notifications.jsonl').slice(-limit).reverse()
  }

  notify(input: {
    title: string
    summary?: string
    reason?: string
    priority?: string
    source?: string
    url?: string
    dedupeKey?: string
    kind?: AppNotification['kind']
    quietHours?: { from: string; to: string }
  }): { ok: boolean; duplicate?: boolean; queued?: boolean; notification?: AppNotification; error?: string } {
    const settings = getSettings()
    const title = (input.title ?? '').trim().slice(0, 160)
    if (!title) return { ok: false, error: '通知标题不能为空' }
    const dedupeKey =
      input.dedupeKey?.trim() ||
      crypto
        .createHash('sha1')
        .update(`${title}|${input.source ?? ''}|${input.url ?? ''}|${(input.summary ?? '').slice(0, 80)}`)
        .digest('hex')
        .slice(0, 16)
    const state = this.state()
    state.notified = state.notified ?? {}
    if (state.notified[dedupeKey]) {
      return { ok: true, duplicate: true }
    }
    const now = Date.now()
    const n: AppNotification = {
      id: `n_${crypto.randomBytes(4).toString('hex')}`,
      ts: now,
      title,
      summary: input.summary?.slice(0, 2000),
      reason: input.reason?.slice(0, 500),
      priority: (input.priority as AppNotification['priority']) ?? 'normal',
      source: input.source,
      url: input.url,
      dedupeKey,
      kind: input.kind ?? 'watch',
      read: false
    }
    const quiet = inQuietHours(
      new Date(now),
      input.quietHours ?? (settings.proactive.enabled ? settings.proactive.quietHours : undefined)
    )
    try {
      appendJsonl('notifications.jsonl', [n])
    } catch {
      /* ignore */
    }
    state.notified[dedupeKey] = now
    if (quiet) {
      state.queues = state.queues ?? {}
      state.queues.digest = state.queues.digest ?? []
      state.queues.digest.push(n)
      this.saveState(state)
      void emitAll({ type: 'notification:new', notification: n, queued: true })
      this.emitNotification(n, true)
      try {
        refreshTray()
      } catch {
        /* ignore */
      }
      return { ok: true, queued: true, notification: n }
    }
    this.saveState(state)
    if (settings.proactive.notifySystem && input.kind !== 'budget') {
      try {
        if (Notification.isSupported()) {
          const sys = new Notification({
            title: '知了提醒',
            body: `${title}${input.summary ? `\n${input.summary.slice(0, 200)}` : ''}`,
            silent: false
          })
          sys.on('click', () => {
            if (input.url && /^https?:\/\//i.test(input.url)) {
              void import('electron').then(({ shell }) => shell.openExternal(input.url!))
            }
          })
          sys.show()
        }
      } catch {
        /* 通知权限不可用 */
      }
    }
    void emitAll({ type: 'notification:new', notification: n })
    this.emitNotification(n, false)
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
    return { ok: true, notification: n }
  }

  markRead(id: string): void {
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    for (const r of rows) if (r.id === id) r.read = true
    writeJsonl('notifications.jsonl', rows)
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
  }

  delete(id: string): void {
    const rows = readJsonl<AppNotification>('notifications.jsonl').filter((r) => r.id !== id)
    writeJsonl('notifications.jsonl', rows)
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
  }

  clear(): void {
    writeJsonl('notifications.jsonl', [])
    const state = this.state()
    state.queues = {}
    state.notified = {}
    this.saveState(state)
  }

  drainDigest(): AppNotification[] {
    const state = this.state()
    const rows = state.queues?.digest ?? []
    state.queues = { ...(state.queues ?? {}), digest: [] }
    this.saveState(state)
    return rows
  }
}

export const notificationManager = new NotificationManager()
