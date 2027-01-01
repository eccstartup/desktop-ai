import crypto from 'node:crypto'
import { Notification, shell } from 'electron'
import type {
  AppNotification,
  NotificationAction,
  NotificationStatus,
  ProactiveTimeWindow
} from '../../shared/agent'
import { appendJsonl, readDataJson, readJsonl, writeDataJson, writeJsonl } from '../store'
import { isLegacyAgentInbox } from '../../shared/inbox'
import { getSettings } from '../store'
import { emitAll, openBriefing, openInbox, showChat } from '../windows'
import { refreshTray } from '../tray'

interface ProactiveState {
  notified?: Record<string, number>
  queues?: { digest?: AppNotification[] }
  lastCheck?: number
}

export interface NotifyInput {
  title: string
  summary?: string
  reason?: string
  question?: string
  evidence?: string
  confidence?: number
  priority?: string
  source?: string
  /** 给人看的来源名，例如「每日新闻」「健身记录」 */
  sourceName?: string
  url?: string
  dedupeKey?: string
  kind?: AppNotification['kind']
  quietHours?: ProactiveTimeWindow
  /** 允许打扰的时间窗；窗口外进入摘要队列 */
  notifyWindow?: ProactiveTimeWindow
  /** 低于这个置信度就进入摘要队列 */
  minConfidence?: number
  actions?: unknown
  /** ask 通知：确认 / 回答，以及回答所需的标识 */
  askType?: 'confirm' | 'question'
  questionId?: string
  callId?: string
  options?: unknown
  allowFreeText?: boolean
  /** 关注任务归属，用于每日提醒预算与反馈学习 */
  watchId?: string
  taskId?: string
  agentId?: string
  commitmentId?: string
  /** 每个自然日最多立即提醒的次数；超出进入摘要队列 */
  maxPerDay?: number
  /** 直接进入摘要队列，不立即打扰 */
  digestOnly?: boolean
  /** 观察模式：只记录候选，不打扰用户 */
  observe?: boolean
  /** 写进收件箱但不发系统通知（安静摘要） */
  silent?: boolean
  /** 这条通知对应的每日简报，点击可直接打开 */
  briefingId?: string
}

export interface NotifyResult {
  ok: boolean
  duplicate?: boolean
  queued?: boolean
  observed?: boolean
  notification?: AppNotification
  error?: string
  reason?: string
}

function parseClock(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((x) => Number(x))
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

export function inQuietHours(now: Date, quiet?: ProactiveTimeWindow): boolean {
  if (!quiet) return false
  if (Array.isArray(quiet.days) && !quiet.days.includes(now.getDay())) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  const from = parseClock(quiet.from)
  const to = parseClock(quiet.to)
  if (from === to) return false
  if (from < to) return cur >= from && cur < to
  return cur >= from || cur < to
}

/** 是否落在允许打扰的时间窗内；没有配置时永远允许 */
export function inNotifyWindow(now: Date, window?: ProactiveTimeWindow): boolean {
  if (!window) return true
  if (Array.isArray(window.days) && !window.days.includes(now.getDay())) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  const from = parseClock(window.from)
  const to = parseClock(window.to)
  if (from === to) return true
  if (from < to) return cur >= from && cur < to
  return cur >= from || cur < to
}

/** 自然日起点：提醒预算按本地时间统计 */
export function startOfDay(now = Date.now()): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function sanitizeActions(raw: unknown): NotificationAction[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: NotificationAction[] = []
  for (let i = 0; i < raw.length && out.length < 4; i++) {
    const item = raw[i]
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const label = String(a['label'] ?? '').trim().slice(0, 40)
    if (!label) continue
    const kind = a['kind']
    if (
      kind !== 'open' &&
      kind !== 'complete' &&
      kind !== 'dismiss' &&
      kind !== 'snooze' &&
      kind !== 'act' &&
      kind !== 'confirm-commitment' &&
      kind !== 'reject-commitment'
    ) {
      continue
    }
    let url: string | undefined
    if (kind === 'open') {
      const candidate = String(a['url'] ?? '').trim()
      if (!/^https?:\/\//i.test(candidate)) continue
      url = candidate
    }
    const id = String(a['id'] ?? `a${i}`).trim().slice(0, 24) || `a${i}`
    if (out.some((x) => x.id === id)) continue
    out.push({ id, label, kind, ...(url ? { url } : {}) })
  }
  return out.length ? out : undefined
}

function withActAction(
  actions: NotificationAction[] | undefined,
  input: NotifyInput
): NotificationAction[] | undefined {
  const kind = input.kind ?? 'watch'
  if (
    input.observe ||
    kind === 'ask' ||
    kind === 'commitment' ||
    kind === 'system' ||
    kind === 'budget' ||
    input.source === 'digest'
  ) {
    return actions
  }
  if (actions?.some((a) => a.kind === 'act')) return actions
  let id = 'act'
  let suffix = 2
  while (actions?.some((a) => a.id === id)) id = `act-${suffix++}`
  return [{ id, label: '让他去做', kind: 'act' as const }, ...(actions ?? [])].slice(0, 4)
}

export class NotificationManager {
  private listeners = new Set<(n: AppNotification, queued: boolean) => void>()
  private snoozeTimer: NodeJS.Timeout | null = null
  private started = false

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

  /** 收件箱状态变化后同步托盘、宠物和所有对话窗口的徽标 / 列表 */
  private announceChange(): void {
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
    void emitAll({ type: 'notification:changed' })
  }

  private state(): ProactiveState {
    return readDataJson<ProactiveState>('proactive-state.json', {})
  }

  private saveState(state: ProactiveState): void {
    writeDataJson('proactive-state.json', state)
  }

  list(limit = 100): AppNotification[] {
    // 收件箱 / 设置 / 简报一次最多取几千条就够；不让渲染层传上限挤掉更早的待处理项。
    const n = Math.max(1, Math.min(5000, Math.floor(Number(limit)) || 100))
    return readJsonl<AppNotification>('notifications.jsonl')
      // 旧版按智能体分收件箱留下的记录不再出现在用户收件箱里。
      .filter((x) => !isLegacyAgentInbox(x))
      .slice(-n)
      .reverse()
      .map((x) => ({
        ...x,
        status: x.status ?? (x.observed ? 'candidate' : x.read ? 'seen' : 'new')
      }))
  }

  private emitNew(n: AppNotification, queued: boolean, observed = false): void {
    void emitAll({
      type: 'notification:new',
      notification: n,
      queued,
      ...(observed ? { observed: true } : {})
    })
    this.emitNotification(n, queued)
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
  }

  private systemNotify(n: AppNotification): void {
    if (!getSettings().proactive.notifySystem) return
    if (n.kind === 'budget') return
    try {
      if (!Notification.isSupported()) return
      const sys = new Notification({
        title: '知了提醒',
        body: `${n.title}${n.summary ? `\n${n.summary.slice(0, 200)}` : ''}`,
        silent: false
      })
      sys.on('click', () => {
        if (n.briefingId) {
          try {
            openBriefing(n.briefingId)
          } catch {
            /* 窗口未就绪 */
          }
          return
        }
        const target = n.url ?? n.actions?.find((a) => a.kind === 'open')?.url
        if (target && /^https?:\/\//i.test(target)) {
          void shell.openExternal(target)
        } else if (n.taskId) {
          try {
            openInbox()
          } catch {
            /* 窗口未就绪 */
          }
        } else if (n.kind === 'ask') {
          try {
            showChat('panel')
          } catch {
            /* 窗口未就绪 */
          }
        }
      })
      sys.show()
    } catch {
      /* 通知权限不可用 */
    }
  }

  notify(input: NotifyInput): NotifyResult {
    const settings = getSettings()
    const title = (input.title ?? '').trim().slice(0, 160)
    if (!title) return { ok: false, error: '通知标题不能为空' }
    const dedupeKey =
      input.dedupeKey?.trim() ||
      crypto
        .createHash('sha1')
        .update(
          `${title}|${input.source ?? ''}|${input.url ?? ''}|${(input.question ?? input.summary ?? '').slice(0, 120)}`
        )
        .digest('hex')
        .slice(0, 16)
    const state = this.state()
    state.notified = state.notified ?? {}
    if (state.notified[dedupeKey]) {
      return { ok: true, duplicate: true }
    }
    const now = Date.now()
    const observed = input.observe === true
    const countImmediate = (x: AppNotification): boolean =>
      x.status !== 'candidate' &&
      !x.observed &&
      !x.queuedReason &&
      x.kind !== 'ask' &&
      x.kind !== 'system' &&
      x.kind !== 'budget' &&
      x.kind !== 'commitment' &&
      x.kind !== 'feed' &&
      x.source !== 'digest'
    let overBudget = false
    const maxPerDay = Number(input.maxPerDay)
    if (!observed && input.watchId && Number.isFinite(maxPerDay) && maxPerDay > 0) {
      const since = startOfDay(now)
      const sent = readJsonl<AppNotification>('notifications.jsonl').filter(
        (x) => x.watchId === input.watchId && x.ts >= since && countImmediate(x)
      ).length
      overBudget = sent >= maxPerDay
    }
    // 全局每日上限：只有真正立即送达的提醒占额度；提问、确认、系统提示、承诺候选和简报都不占
    let overGlobal = false
    const globalLimit = Number(settings.proactive.dailyLimit)
    if (
      !observed &&
      input.kind !== 'ask' &&
      input.kind !== 'system' &&
      input.kind !== 'budget' &&
      input.kind !== 'commitment' &&
      input.kind !== 'feed' &&
      input.source !== 'digest' &&
      Number.isFinite(globalLimit) &&
      globalLimit > 0
    ) {
      const since = startOfDay(now)
      const sent = readJsonl<AppNotification>('notifications.jsonl').filter(
        (x) => x.ts >= since && countImmediate(x)
      ).length
      overGlobal = sent >= globalLimit
    }
    const quiet = !observed && inQuietHours(
      new Date(now),
      input.quietHours ?? (settings.proactive.enabled ? settings.proactive.quietHours : undefined)
    )
    const outsideWindow =
      !observed && Boolean(input.notifyWindow) && !inNotifyWindow(new Date(now), input.notifyWindow)
    const belowThreshold =
      !observed &&
      typeof input.minConfidence === 'number' &&
      input.minConfidence > 0 &&
      (typeof input.confidence !== 'number' || input.confidence < input.minConfidence)
    const toDigest =
      !observed &&
      (quiet ||
        outsideWindow ||
        belowThreshold ||
        input.digestOnly === true ||
        overBudget ||
        overGlobal)
    const n: AppNotification = {
      id: `n_${crypto.randomBytes(4).toString('hex')}`,
      ts: now,
      title,
      summary: input.summary?.slice(0, 2000),
      reason: input.reason?.slice(0, 500),
      question: input.question?.trim().slice(0, 300) || undefined,
      askType: input.askType,
      questionId: input.questionId,
      callId: input.callId,
      options: Array.isArray(input.options)
        ? input.options.map(String).map((x) => x.trim()).filter(Boolean).slice(0, 8)
        : undefined,
      allowFreeText: input.allowFreeText,
      evidence: input.evidence?.slice(0, 1000),
      confidence:
        typeof input.confidence === 'number' && Number.isFinite(input.confidence)
          ? Math.min(1, Math.max(0, input.confidence))
          : undefined,
      priority: (input.priority as AppNotification['priority']) ?? 'normal',
      source: input.source,
      sourceName: input.sourceName?.trim().slice(0, 60) || undefined,
      url: input.url,
      dedupeKey,
      kind: input.kind ?? 'watch',
      read: false,
      status: observed ? 'candidate' : 'new',
      actions: withActAction(sanitizeActions(input.actions), input),
      watchId: input.watchId,
      taskId: input.taskId,
      agentId: input.agentId,
      commitmentId: input.commitmentId,
      briefingId: input.briefingId,
      silent: input.silent || undefined,
      observed: observed || undefined,
      queuedReason: toDigest
        ? overBudget || overGlobal
          ? 'budget'
          : input.digestOnly
            ? 'digest'
            : belowThreshold
              ? 'threshold'
              : outsideWindow
                ? 'window'
                : 'quiet'
        : undefined
    }
    try {
      appendJsonl('notifications.jsonl', [n])
    } catch {
      /* ignore */
    }
    state.notified[dedupeKey] = now
    if (observed) {
      this.saveState(state)
      this.emitNew(n, false, true)
      return { ok: true, observed: true, notification: n }
    }
    if (toDigest) {
      state.queues = state.queues ?? {}
      state.queues.digest = state.queues.digest ?? []
      state.queues.digest.push(n)
      this.saveState(state)
      this.emitNew(n, true)
      return { ok: true, queued: true, notification: n, reason: n.queuedReason }
    }
    this.saveState(state)
    if (!input.silent) this.systemNotify(n)
    this.emitNew(n, false)
    return { ok: true, notification: n }
  }

  private update(id: string, patch: Partial<AppNotification>): AppNotification | null {
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    let found: AppNotification | null = null
    const next = rows.map((r) => {
      if (r.id !== id) return r
      const updated = { ...r, ...patch, id: r.id, ts: r.ts }
      found = updated
      return updated
    })
    if (!found) return null
    writeJsonl('notifications.jsonl', next)
    return found
  }

  markRead(id: string): void {
    const n = this.find(id)
    if (!n) return
    this.update(id, {
      read: true,
      ...(n.status === 'new' || !n.status ? { status: 'seen' as NotificationStatus } : {})
    })
    try {
      refreshTray()
    } catch {
      /* ignore */
    }
  }

  private find(id: string): AppNotification | null {
    return readJsonl<AppNotification>('notifications.jsonl').find((r) => r.id === id) ?? null
  }

  get(id: string): AppNotification | null {
    return this.find(id)
  }

  setStatus(id: string, status: 'done' | 'dismissed' | 'new'): { ok: boolean } {
    const n = this.find(id)
    if (!n) return { ok: false }
    // 观察候选被用户手动「现在提醒」：转为真正的提醒并立即通知。
    if (n.status === 'candidate') {
      if (status !== 'new') return { ok: false }
      const promoted = this.update(id, {
        status: 'new',
        observed: false,
        read: false,
        queuedReason: undefined,
        resolvedAt: undefined
      })
      if (!promoted) return { ok: false }
      this.systemNotify(promoted)
      this.emitNew(promoted, false)
      return { ok: true }
    }
    this.update(
      id,
      status === 'new'
        ? {
            status,
            read: false,
            snoozedUntil: undefined,
            queuedReason: undefined,
            resolvedAt: undefined
          }
        : { status, read: true, resolvedAt: n.resolvedAt ?? Date.now() }
    )
    this.announceChange()
    return { ok: true }
  }

  complete(id: string): { ok: boolean } {
    return this.setStatus(id, 'done')
  }

  dismiss(id: string): { ok: boolean } {
    return this.setStatus(id, 'dismissed')
  }

  /**
   * 一键完成收件箱里所有待处理提醒。
   * 与 inboxPendingCount / inboxBuckets 同一口径：只处理 new / seen；
   * 稍后提醒、观察候选、每日简报指针和旧版按智能体分收件箱的记录保持原样。
   */
  completePending(skipCommitmentIds?: Set<string>): number {
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    let changed = 0
    const now = Date.now()
    const next = rows.map((r) => {
      if (isLegacyAgentInbox(r) || r.source === 'digest') return r
      // 待确认承诺由承诺区单独列一次；一键完成时按「忽略」处理，不在这里重复计完成
      if (r.kind === 'commitment' && r.commitmentId && skipCommitmentIds?.has(r.commitmentId)) {
        return r
      }
      const status = r.status ?? (r.observed ? 'candidate' : r.read ? 'seen' : 'new')
      if (status !== 'new' && status !== 'seen') return r
      changed += 1
      return {
        ...r,
        status: 'done' as NotificationStatus,
        read: true,
        resolvedAt: r.resolvedAt ?? now
      }
    })
    if (!changed) return 0
    writeJsonl('notifications.jsonl', next)
    this.announceChange()
    return changed
  }

  /**
   * 用户已在聊天窗口看到任务结果：把同一次对话任务完成时写进收件箱的提醒一并标为完成。
   * 只认宿主自动写入的完成提醒（按 taskId + dedupeKey 精确匹配），不碰提问、承诺、
   * 稍后提醒，也不碰智能体用 inbox_send 发来的额外消息。
   */
  completeTasks(taskIds: string[]): number {
    const ids = new Set(
      (Array.isArray(taskIds) ? taskIds : []).filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0
      )
    )
    if (!ids.size) return 0
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    let changed = 0
    const now = Date.now()
    const next = rows.map((r) => {
      if (!r.taskId || !ids.has(r.taskId)) return r
      if (!(r.dedupeKey ?? '').startsWith('task-completion-shared:')) return r
      const status = r.status ?? (r.observed ? 'candidate' : r.read ? 'seen' : 'new')
      if (status !== 'new' && status !== 'seen') return r
      changed += 1
      return {
        ...r,
        status: 'done' as NotificationStatus,
        read: true,
        resolvedAt: r.resolvedAt ?? now
      }
    })
    if (!changed) return 0
    writeJsonl('notifications.jsonl', next)
    this.announceChange()
    return changed
  }

  snooze(id: string, ms: number): { ok: boolean } {
    const n = this.find(id)
    if (!n) return { ok: false }
    const duration = Math.min(7 * 24 * 3600_000, Math.max(60_000, ms))
    this.update(id, {
      status: 'snoozed',
      snoozedUntil: Date.now() + duration,
      read: true
    })
    this.announceChange()
    return { ok: true }
  }

  feedback(id: string, value: 'useful' | 'not-useful'): { ok: boolean; notification?: AppNotification; error?: string } {
    const n = this.find(id)
    if (!n) return { ok: false, error: '提醒不存在' }
    const updated = this.update(id, {
      feedback: value,
      read: true,
      resolvedAt: n.resolvedAt ?? Date.now()
    })
    if (!updated) return { ok: false, error: '提醒不存在' }
    return { ok: true, notification: updated }
  }

  /** 执行智能体给出的结构化动作，返回给界面是否需要继续处理 */
  act(id: string, actionId: string): { ok: boolean; error?: string } {
    const n = this.find(id)
    if (!n) return { ok: false, error: '提醒不存在' }
    const action = (n.actions ?? []).find((a) => a.id === actionId)
    if (!action) return { ok: false, error: '动作不存在' }
    switch (action.kind) {
      case 'open': {
        const url = action.url ?? n.url
        if (!url || !/^https?:\/\//i.test(url)) return { ok: false, error: '只能打开 http(s) 链接' }
        void shell.openExternal(url)
        this.markRead(id)
        return { ok: true }
      }
      case 'complete':
        return this.complete(id)
      case 'dismiss':
        return this.dismiss(id)
      case 'snooze':
        return this.snooze(id, 4 * 3600_000)
      default:
        return { ok: false, error: '这个动作需要主进程处理' }
    }
  }

  /** 供关联模块回写提醒上的来源 / 任务指针，不改标题和时间 */
  patch(id: string, patch: Partial<AppNotification>): AppNotification | null {
    return this.update(id, patch)
  }

  /** 稍后提醒到期后重新回到待办；不改写原通知，保持同一条记录的连续性 */
  private releaseSnoozed(): void {
    const now = Date.now()
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    let changed = false
    for (const r of rows) {
      if (r.status === 'snoozed' && r.snoozedUntil && r.snoozedUntil <= now) {
        r.status = 'new'
        r.snoozedUntil = undefined
        r.read = false
        changed = true
        this.systemNotify(r)
        void emitAll({ type: 'notification:new', notification: r })
        this.emitNotification(r, false)
      }
    }
    if (changed) {
      writeJsonl('notifications.jsonl', rows)
      try {
        refreshTray()
      } catch {
        /* ignore */
      }
    }
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.releaseSnoozed()
    this.snoozeTimer = setInterval(() => this.releaseSnoozed(), 60_000)
    this.snoozeTimer.unref?.()
  }

  stop(): void {
    this.started = false
    if (this.snoozeTimer) clearInterval(this.snoozeTimer)
    this.snoozeTimer = null
  }

  delete(id: string): void {
    const rows = readJsonl<AppNotification>('notifications.jsonl').filter((r) => r.id !== id)
    writeJsonl('notifications.jsonl', rows)
    this.announceChange()
  }

  clear(): void {
    writeJsonl('notifications.jsonl', [])
    const state = this.state()
    state.queues = {}
    state.notified = {}
    this.saveState(state)
    this.announceChange()
  }

  /**
   * 用户打开某份每日简报后，把它对应的「简报已生成」提醒一并标为已处理。
   * 否则这条例行公事的提醒会一直留在收件箱里，看起来像一件没做的事。
   */
  completeBriefingNotice(briefingId: string): number {
    if (!briefingId) return 0
    const rows = readJsonl<AppNotification>('notifications.jsonl')
    let changed = 0
    const now = Date.now()
    const next = rows.map((r) => {
      if (r.source !== 'digest' || r.briefingId !== briefingId) return r
      if (r.status === 'done' || r.status === 'dismissed') return r
      changed += 1
      return {
        ...r,
        status: 'done' as NotificationStatus,
        read: true,
        resolvedAt: r.resolvedAt ?? now
      }
    })
    if (!changed) return 0
    writeJsonl('notifications.jsonl', next)
    this.announceChange()
    return changed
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
