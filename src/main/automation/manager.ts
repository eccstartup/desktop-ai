import crypto from 'node:crypto'
import type { Automation } from '../../shared/agent'
import { globalShortcut } from 'electron'
import { agentRuntime } from '../agent/runtime'
import { onForegroundChange } from '../agent'
import { notificationManager } from '../proactive/notify'
import { readDataJson, writeDataJson } from '../store'
import { MAX_TIMER_MS, nextCronTime, validateCron } from './cron'

export interface AutomationSaveInput extends Partial<Automation> {
  name: string
  goal: string
  trigger: Automation['trigger']
}

export class AutomationManager {
  private timers = new Map<string, { timeout: NodeJS.Timeout; schedule: string }>()
  private running = new Set<string>()
  private hotkeys: string[] = []
  private fgUnsub: (() => void) | null = null

  list(): Automation[] {
    return readDataJson<Automation[]>('automations.json', [])
  }

  private save(list: Automation[]): void {
    writeDataJson('automations.json', list)
  }

  upsert(input: AutomationSaveInput): { ok: boolean; automation?: Automation; error?: string } {
    if (!input.name?.trim()) return { ok: false, error: '名称不能为空' }
    if (!input.goal?.trim()) return { ok: false, error: '目标不能为空' }
    if (!input.trigger || !['schedule', 'interval', 'manual', 'app', 'hotkey'].includes(input.trigger.type)) {
      return { ok: false, error: '触发方式不合法' }
    }
    if (input.trigger.type === 'schedule' && !validateCron(input.trigger.cron ?? '')) {
      return { ok: false, error: 'cron 表达式需要 5 个字段（分 时 日 月 周）' }
    }
    if (input.trigger.type === 'interval') {
      const interval = Number(input.trigger.everyMs)
      if (!Number.isFinite(interval) || interval < 1000) {
        return { ok: false, error: '间隔必须是至少 1 秒的有限数值' }
      }
    }
    if (input.confirmPolicy !== undefined && !['block', 'notify', 'preapproved'].includes(input.confirmPolicy)) {
      return { ok: false, error: '确认策略不合法' }
    }
    const list = this.list()
    const existing = input.id ? list.find((a) => a.id === input.id) : undefined
    const automation: Automation = {
      id: existing?.id ?? input.id ?? `auto_${crypto.randomBytes(4).toString('hex')}`,
      name: input.name.trim().slice(0, 80),
      enabled: input.enabled ?? existing?.enabled ?? true,
      trigger: input.trigger,
      goal: input.goal.trim(),
      skill: input.skill,
      allowTools: Array.isArray(input.allowTools) ? input.allowTools : (existing?.allowTools ?? []),
      confirmPolicy: input.confirmPolicy ?? existing?.confirmPolicy ?? 'preapproved',
      budget: input.budget ?? existing?.budget ?? {},
      workspace: input.workspace,
      notify: input.notify ?? existing?.notify ?? 'always',
      quietHours: input.quietHours,
      lastRun: existing?.lastRun,
      dryRun: input.dryRun ?? existing?.dryRun
    }
    const next = existing ? list.map((a) => (a.id === automation.id ? automation : a)) : [...list, automation]
    this.save(next)
    this.reschedule()
    return { ok: true, automation }
  }

  delete(id: string): { ok: boolean } {
    this.save(this.list().filter((a) => a.id !== id))
    this.reschedule()
    return { ok: true }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean } {
    this.save(this.list().map((a) => (a.id === id ? { ...a, enabled } : a)))
    this.reschedule()
    return { ok: true }
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id)
    if (t) clearTimeout(t.timeout)
    this.timers.delete(id)
  }

  private clearHotkeys(): void {
    for (const acc of this.hotkeys) {
      try {
        globalShortcut.unregister(acc)
      } catch {
        /* ignore */
      }
    }
    this.hotkeys = []
  }

  private refreshHotkeys(automations: Automation[]): void {
    this.clearHotkeys()
    for (const a of automations) {
      if (!a.enabled || a.trigger.type !== 'hotkey' || !a.trigger.accelerator) continue
      try {
        if (globalShortcut.register(a.trigger.accelerator, () => void this.runNow(a.id))) {
          this.hotkeys.push(a.trigger.accelerator)
        }
      } catch {
        /* ignore invalid accelerator */
      }
    }
  }

  private armTimer(id: string, schedule: string, dueAt: number): void {
    const timeout = setTimeout(() => {
      if (Date.now() < dueAt) {
        this.armTimer(id, schedule, dueAt)
        return
      }
      this.timers.delete(id)
      void this.runNow(id)
    }, Math.max(1, Math.min(dueAt - Date.now(), MAX_TIMER_MS)))
    timeout.unref?.()
    this.timers.set(id, { timeout, schedule })
  }

  private reschedule(refreshHotkeys = true): void {
    if (!this.fgUnsub) return
    const automations = this.list()
    if (refreshHotkeys) this.refreshHotkeys(automations)
    const scheduled = new Set<string>()
    for (const { id, enabled, trigger } of automations) {
      if (!enabled || this.running.has(id)) continue
      if (trigger.type !== 'interval' && trigger.type !== 'schedule') continue
      const schedule = trigger.type === 'interval' ? `interval:${trigger.everyMs}` : `cron:${trigger.cron}`
      scheduled.add(id)
      if (this.timers.get(id)?.schedule === schedule) continue
      this.clearTimer(id)
      const now = Date.now()
      const interval = trigger.type === 'interval' ? Number(trigger.everyMs) : 0
      const dueAt = trigger.type === 'schedule'
        ? nextCronTime(trigger.cron, now)
        : now + (Number.isFinite(interval) && interval >= 1000 ? interval : 60_000)
      if (dueAt !== null) this.armTimer(id, schedule, dueAt)
    }
    for (const id of this.timers.keys()) {
      if (!scheduled.has(id)) this.clearTimer(id)
    }
  }

  start(): void {
    if (this.fgUnsub) return
    this.fgUnsub = onForegroundChange((fg) => {
      for (const a of this.list()) {
        if (!a.enabled || a.trigger.type !== 'app') continue
        if (a.trigger.app && a.trigger.app.toLowerCase() === fg.name.toLowerCase()) {
          void this.runNow(a.id)
        }
      }
    })
    this.reschedule()
  }

  stop(): void {
    for (const id of [...this.timers.keys()]) this.clearTimer(id)
    this.fgUnsub?.()
    this.fgUnsub = null
    this.clearHotkeys()
  }

  async runNow(id: string, opts: { dryRun?: boolean } = {}): Promise<{ ok: boolean; taskId?: string; error?: string }> {
    const a = this.list().find((x) => x.id === id)
    if (!a) return { ok: false, error: '自动化不存在' }
    if (a.enabled === false) return { ok: false, error: '自动化未启用' }
    if (this.running.has(a.id)) return { ok: false, error: '这个自动化还在运行' }
    this.running.add(a.id)
    this.clearTimer(a.id)
    try {
      const dryRun = opts.dryRun ?? a.dryRun === true
      const goal = a.skill ? `${a.goal}\n\n（优先参考 Skill：${a.skill}，用 load_skill 加载）` : a.goal
      const res = await agentRuntime.startTask(goal, {
        source: 'automation',
        allowTools: a.allowTools ?? [],
        budget: a.budget,
        background: true,
        automationConfirmPolicy: dryRun ? 'block' : a.confirmPolicy ?? 'preapproved',
        observe: false,
        silentDone: true,
        quietHours: a.quietHours,
        readOnly: dryRun,
        noMemory: dryRun,
        suppressNotify: dryRun,
        contextNote: dryRun
          ? '这是自动化的 dry-run 试运行：只阅读信息和制定计划，不调用任何有副作用的工具；最后给出将要执行的动作清单和风险提示，等待用户确认后再正式运行。'
          : undefined
      })
      if (res.error || !res.taskId) return { ok: false, error: res.error ?? '任务启动失败' }
      const taskId = res.taskId
      const done = await agentRuntime.waitForTaskCompletion(taskId)
      this.save(
        this.list().map((x) =>
          x.id === a.id ? { ...x, lastRun: { ts: Date.now(), status: dryRun ? `${done.status} (dry-run)` : done.status, taskId } } : x
        )
      )
      if (!dryRun && (a.notify === 'always' || (a.notify === 'failures-only' && done.status !== 'done'))) {
        notificationManager.notify({
          title: `自动化「${a.name}」${done.status === 'done' ? '已完成' : '未成功'}`,
          summary: done.summary.slice(0, 300),
          kind: 'task',
          source: 'automation',
          dedupeKey: `automation:${a.id}:${taskId}`,
          quietHours: a.quietHours
        })
      }
      return { ok: true, taskId }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.running.delete(a.id)
      // 手动运行和定时器撞车时也要把定时器补回来，否则这个自动化就永远不再跑了
      this.reschedule(false)
    }
  }
}

export const automationManager = new AutomationManager()
