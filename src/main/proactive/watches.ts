import crypto from 'node:crypto'
import type { Watch } from '../../shared/agent'
import { agentRuntime } from '../agent/runtime'
import { nextCronTime, validateCron } from '../automation/cron'
import { MAX_TIMER_MS } from '../automation/cron'
import { notificationManager } from './notify'
import { getSettings, readDataJson, writeDataJson } from '../store'

interface WatchState {
  baseline?: string
  baselineTs?: number
  lastRun?: { ts: number; ok: boolean; taskId?: string; summary?: string }
}

interface ProactiveStore {
  watches?: Record<string, WatchState>
  pausedAll?: boolean
  lastDigest?: string
  [key: string]: unknown
}

export class WatchManager {
  private timers = new Map<string, NodeJS.Timeout>()
  private digestTimer: NodeJS.Timeout | null = null
  private running = new Set<string>()

  list(): Watch[] {
    return readDataJson<{ watches?: Watch[] }>('proactive.json', { watches: [] }).watches ?? []
  }

  private save(list: Watch[]): void {
    writeDataJson('proactive.json', { watches: list })
  }

  private store(): ProactiveStore {
    return readDataJson<ProactiveStore>('proactive-state.json', {})
  }

  private saveStore(s: ProactiveStore): void {
    writeDataJson('proactive-state.json', s)
  }

  setPausedAll(paused: boolean): void {
    const s = this.store()
    s.pausedAll = paused
    this.saveStore(s)
    this.reschedule()
  }

  pausedAll(): boolean {
    return Boolean(this.store().pausedAll)
  }

  upsert(input: Partial<Watch> & { name: string; goal: string }): { ok: boolean; watch?: Watch; error?: string } {
    if (!input.name?.trim()) return { ok: false, error: '名称不能为空' }
    if (!input.goal?.trim()) return { ok: false, error: '目标不能为空' }
    const trigger = input.trigger ?? { type: 'manual' as const }
    if (trigger.type === 'schedule' && !validateCron(trigger.cron ?? '')) {
      return { ok: false, error: 'cron 表达式需要 5 个字段（分 时 日 月 周）' }
    }
    if (trigger.type === 'interval' && !(Number(trigger.everyMs) >= 60_000)) {
      return { ok: false, error: '关注任务间隔至少 1 分钟' }
    }
    const list = this.list()
    const existing = input.id ? list.find((w) => w.id === input.id) : undefined
    const watch: Watch = {
      id: existing?.id ?? input.id ?? `watch_${crypto.randomBytes(4).toString('hex')}`,
      name: input.name.trim().slice(0, 80),
      enabled: input.enabled ?? existing?.enabled ?? true,
      goal: input.goal.trim(),
      trigger,
      allowTools: Array.isArray(input.allowTools) ? input.allowTools : (existing?.allowTools ?? []),
      notify: input.notify ?? existing?.notify ?? 'important-only',
      quietHours: input.quietHours ?? existing?.quietHours ?? getSettings().proactive.quietHours,
      digestAt: input.digestAt ?? existing?.digestAt ?? getSettings().proactive.digestAt,
      firstRun: input.firstRun ?? existing?.firstRun ?? 'silent-baseline',
      lastRun: existing?.lastRun
    }
    const next = existing ? list.map((w) => (w.id === watch.id ? watch : w)) : [...list, watch]
    this.save(next)
    this.reschedule()
    return { ok: true, watch }
  }

  delete(id: string): { ok: boolean } {
    this.save(this.list().filter((w) => w.id !== id))
    this.reschedule()
    return { ok: true }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean } {
    this.save(this.list().map((w) => (w.id === id ? { ...w, enabled } : w)))
    this.reschedule()
    return { ok: true }
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id)
    if (t) clearTimeout(t)
    this.timers.delete(id)
  }

  reschedule(): void {
    for (const id of [...this.timers.keys()]) this.clearTimer(id)
    if (this.pausedAll()) return
    for (const w of this.list()) {
      if (!w.enabled || w.trigger.type === 'manual' || this.running.has(w.id)) continue
      let delay: number | null = null
      if (w.trigger.type === 'interval') delay = Math.max(60_000, Number(w.trigger.everyMs) || 3600_000)
      if (w.trigger.type === 'schedule') {
        const next = nextCronTime(w.trigger.cron ?? '')
        if (next === null) continue
        delay = Math.max(1000, next - Date.now())
      }
      if (delay === null) continue
      const dueAt = Date.now() + delay
      const timer = setTimeout(() => {
        this.timers.delete(w.id)
        if (Date.now() < dueAt - 500) {
          this.reschedule()
          return
        }
        void this.runNow(w.id).finally(() => this.reschedule())
      }, Math.min(delay, MAX_TIMER_MS))
      timer.unref?.()
      this.timers.set(w.id, timer)
    }
  }

  start(): void {
    this.reschedule()
    if (!this.digestTimer) {
      this.digestTimer = setInterval(() => this.checkDigest(), 60_000)
      this.digestTimer.unref?.()
    }
  }

  stop(): void {
    for (const id of [...this.timers.keys()]) this.clearTimer(id)
    if (this.digestTimer) clearInterval(this.digestTimer)
    this.digestTimer = null
  }

  private checkDigest(): void {
    const settings = getSettings()
    if (!settings.proactive.enabled) return
    const d = new Date()
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    if (hhmm !== settings.proactive.digestAt) return
    const key = `${d.toISOString().slice(0, 10)} ${hhmm}`
    const state = this.store()
    if (state.lastDigest === key) return
    state.lastDigest = key
    this.saveStore(state)
    const rows = notificationManager.drainDigest()
    if (!rows.length) return
    const summary = rows
      .slice(0, 20)
      .map((r) => `• ${r.title}${r.summary ? `：${r.summary.slice(0, 80)}` : ''}`)
      .join('\n')
    notificationManager.notify({
      title: `关注任务摘要（${rows.length} 条）`,
      summary,
      kind: 'watch',
      source: 'digest',
      dedupeKey: `digest:${key}`,
      quietHours: undefined
    })
  }

  async runNow(
    id: string,
    opts: { preview?: boolean } = {}
  ): Promise<{ ok: boolean; taskId?: string; summary?: string; error?: string }> {
    if (this.running.has(id)) return { ok: false, error: '这个关注任务还在运行' }
    this.running.add(id)
    try {
      return await this.executeWatch(id, opts)
    } finally {
      this.running.delete(id)
      this.reschedule()
    }
  }

  private async executeWatch(
    id: string,
    opts: { preview?: boolean } = {}
  ): Promise<{ ok: boolean; taskId?: string; summary?: string; error?: string }> {
    const watch = this.list().find((w) => w.id === id)
    if (!watch) return { ok: false, error: '关注任务不存在' }
    if (!watch.enabled && !opts.preview) return { ok: false, error: '关注任务已暂停' }
    if (this.pausedAll() && !opts.preview) return { ok: false, error: '所有关注任务已暂停' }
    if (!getSettings().proactive.enabled) return { ok: false, error: '主动智能体已关闭' }
    const state = this.store()
    const wstate = state.watches?.[id] ?? {}
    const firstBaseline = watch.firstRun === 'silent-baseline' && !wstate.baselineTs
    const suppress = opts.preview || firstBaseline
    const notes: string[] = []
    if (wstate.lastRun?.ts) {
      notes.push(
        `上次运行时间：${new Date(wstate.lastRun.ts).toLocaleString('zh-CN')}。上次摘要：${(wstate.lastRun.summary ?? wstate.baseline ?? '').slice(0, 1200)}。只报告新出现的或仍然重要的事项。`
      )
    } else if (suppress) {
      notes.push('这是首次运行：只建立基线，不发送通知。把看到的关键内容总结下来。')
    }
    const res = await agentRuntime.startTask(watch.goal, {
      source: 'watch',
      readOnly: true,
      allowTools: watch.allowTools.length ? watch.allowTools : undefined,
      suppressNotify: suppress,
      silentDone: true,
      observe: false,
      quietHours: watch.quietHours,
      contextNote: notes.join('\n')
    })
    if (res.error || !res.taskId) return { ok: false, error: res.error ?? '任务启动失败' }
    const taskId = res.taskId
    const done = await new Promise<{ status: string; summary: string }>((resolve) => {
      const off = agentRuntime.onEvent((evt) => {
        if (evt['type'] === 'agent:done' && evt['taskId'] === taskId) {
          off()
          resolve({ status: String(evt['status'] ?? 'done'), summary: String(evt['summary'] ?? '') })
        }
      })
    })
    if (!opts.preview && done.status !== 'done') {
      notificationManager.notify({
        title: `关注任务「${watch.name}」运行失败`,
        summary: done.summary.slice(0, 300),
        kind: 'task',
        source: 'watch',
        dedupeKey: `watch-fail:${id}:${taskId}`,
        quietHours: watch.quietHours
      })
    }
    if (!opts.preview) {
      const next = this.store()
      next.watches = next.watches ?? {}
      const cur = next.watches[id] ?? {}
      if (firstBaseline) {
        cur.baseline = done.summary
        cur.baselineTs = Date.now()
      }
      cur.lastRun = { ts: Date.now(), ok: done.status === 'done', taskId, summary: done.summary.slice(0, 1500) }
      next.watches[id] = cur
      this.saveStore(next)
      this.save(this.list().map((w) => (w.id === id ? { ...w, lastRun: cur.lastRun } : w)))
    }
    return { ok: true, taskId, summary: done.summary }
  }
}

export const watchManager = new WatchManager()
