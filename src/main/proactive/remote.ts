import os from 'node:os'
import { powerMonitor } from 'electron'
import type { Watch, WatchRun } from '../../shared/agent'
import { getSettings, readDataJson, writeDataJson } from '../store'
import { notificationManager } from './notify'
import { watchManager } from './watches'
import { policyManager } from './policy'
import { channelManager } from '../channels/manager'

const LEASE_FILE = 'proactive-remote-lease.json'

interface RemoteLease {
  leaseId?: string
  endpoint?: string
  at: number
  reason?: string
}

export interface RemoteWatchResult {
  watchId: string
  taskId?: string
  status: WatchRun['status']
  summary?: string
  at?: number
  notifications?: number
}

function remoteConfig() {
  const cfg = getSettings().proactive.remote
  if (!cfg?.enabled) return null
  if (!cfg.endpoint?.trim() && !cfg.notifyViaIm) return null
  return cfg
}

function watchSnapshot(watch: Watch): Record<string, unknown> {
  return {
    id: watch.id,
    name: watch.name,
    goal: watch.goal,
    trigger: watch.trigger,
    autonomy: watch.autonomy ?? 'notify',
    notify: watch.notify,
    kind: watch.kind ?? 'watch',
    goalId: watch.goalId,
    dueAt: watch.dueAt,
    maxPerDay: watch.maxPerDay,
    quietHours: watch.quietHours,
    nextRunAt: watch.nextRunAt,
    learned: watch.learned,
    stats: watch.stats
  }
}

/**
 * 跨设备接管：本地休眠前把关注任务快照交给已配置的云端执行器（并可通过 IM 通告），
 * 恢复后回收结果。本地文件始终是权威状态，远端只读快照、只回传运行结果。
 */
export class RemoteTakeover {
  private started = false
  private busy = false

  start(): void {
    if (this.started) return
    this.started = true
    const pm = powerMonitor as unknown as
      | { on?: (event: string, cb: () => void) => void }
      | undefined
    if (pm?.on) {
      pm.on('suspend', () => void this.handoff('系统休眠'))
      pm.on('resume', () => void this.reclaim('系统唤醒'))
    }
    // 上次休眠后应用退出 / 被杀：下次启动时把遗留租约收回
    if (this.lease()) void this.reclaim('应用启动')
  }

  stop(): void {
    this.started = false
  }

  lease(): RemoteLease | null {
    return readDataJson<RemoteLease | null>(LEASE_FILE, null)
  }

  private async post(
    cfg: NonNullable<ReturnType<typeof remoteConfig>>,
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const endpoint = cfg.endpoint?.trim()
    if (!endpoint) return {}
    if (!/^https?:\/\//i.test(endpoint)) throw new Error('云端执行器地址只接受 http(s)')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), Math.max(2000, Math.min(15_000, cfg.leaseMs ?? 10_000)))
    timer.unref?.()
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {})
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      })
      if (!res.ok) throw new Error(`云端执行器返回 ${res.status}`)
      const text = await res.text()
      if (!text.trim()) return {}
      const parsed = JSON.parse(text) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
    } finally {
      clearTimeout(timer)
    }
  }

  private infoNotification(title: string, summary: string, dedupeKey: string, silent = true): void {
    notificationManager.notify({
      title,
      summary,
      kind: 'system',
      source: 'remote',
      priority: 'low',
      dedupeKey,
      quietHours: { from: '00:00', to: '00:00' },
      silent
    })
  }

  async handoff(reason = '系统休眠'): Promise<{ ok: boolean; leaseId?: string; error?: string }> {
    if (this.busy) return { ok: false, error: '接管操作正在进行' }
    const cfg = remoteConfig()
    if (!cfg) return { ok: false, error: '未启用跨设备接管' }
    const existing = this.lease()
    if (existing && Date.now() - existing.at < 30_000) {
      return { ok: true, ...(existing.leaseId ? { leaseId: existing.leaseId } : {}) }
    }
    this.busy = true
    try {
      const watches = watchManager.list().filter((w) => w.enabled)
      const payload = {
        version: 1,
        type: 'takeover',
        reason,
        at: Date.now(),
        device: os.hostname(),
        localAuthority: true,
        watches: watches.map(watchSnapshot),
        policies: policyManager.list()
      }
      if (cfg.notifyViaIm) {
        channelManager.broadcastText(
          `【知了跨设备接管】本机即将${reason}，${watches.length} 个关注任务交给跨设备执行器；本地状态仍为权威。`
        )
      }
      let leaseId: string | undefined
      if (cfg.endpoint?.trim()) {
        const res = await this.post(cfg, payload)
        leaseId = typeof res['leaseId'] === 'string' ? res['leaseId'] : undefined
      }
      const lease: RemoteLease = { leaseId, endpoint: cfg.endpoint, at: Date.now(), reason }
      writeDataJson(LEASE_FILE, lease)
      this.infoNotification(
        '主动任务已交给跨设备执行器',
        `${watches.length} 个关注任务将在本机${reason}期间由跨设备执行器接管；恢复后会回收结果。`,
        `remote-handoff:${leaseId ?? lease.at}`,
        true
      )
      return { ok: true, leaseId }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.infoNotification(
        '无法交给跨设备执行器',
        message.slice(0, 300),
        `remote-handoff-fail:${new Date().toISOString().slice(0, 13)}`,
        false
      )
      return { ok: false, error: message }
    } finally {
      this.busy = false
    }
  }

  private adoptResults(results: RemoteWatchResult[]): number {
    let adopted = 0
    for (const result of results) {
      if (!result || typeof result.watchId !== 'string') continue
      const r = watchManager.recordRemoteRun({
        watchId: result.watchId,
        taskId: result.taskId,
        status: result.status,
        summary: result.summary,
        at: result.at,
        notifications: result.notifications
      })
      if (!r.ok) continue
      adopted += 1
      const watch = watchManager.list().find((w) => w.id === result.watchId)
      if (!watch) continue
      notificationManager.notify({
        title: `跨设备接管完成：${watch.name}`,
        summary: (result.summary ?? '').slice(0, 500) || '远端执行器已回传结果',
        reason: '本机休眠期间由跨设备执行器运行，结果已写回本地任务状态。',
        kind: result.status === 'failed' || result.status === 'timeout' ? 'task' : 'watch',
        source: 'remote',
        watchId: result.watchId,
        taskId: result.taskId,
        priority: result.status === 'failed' || result.status === 'timeout' ? 'high' : 'normal',
        dedupeKey: `remote-result:${result.watchId}:${result.taskId ?? result.at ?? Date.now()}`,
        quietHours: { from: '00:00', to: '00:00' }
      })
    }
    return adopted
  }

  async reclaim(reason = '系统唤醒'): Promise<{ ok: boolean; adopted?: number; error?: string }> {
    const lease = this.lease()
    if (!lease) return { ok: false, error: '没有待回收的跨设备接管' }
    if (this.busy) return { ok: false, error: '接管操作正在进行' }
    this.busy = true
    try {
      const cfg = remoteConfig()
      let adopted = 0
      if (cfg?.endpoint?.trim()) {
        const res = await this.post(cfg, {
          version: 1,
          type: 'reclaim',
          reason,
          at: Date.now(),
          device: os.hostname(),
          leaseId: lease.leaseId,
          localAuthority: true
        })
        const results = Array.isArray(res['results']) ? (res['results'] as RemoteWatchResult[]) : []
        adopted = this.adoptResults(results)
      }
      writeDataJson(LEASE_FILE, null)
      this.infoNotification(
        '已收回主动任务',
        `${reason}后已收回本地执行${adopted ? `，并导入 ${adopted} 条远端运行结果` : ''}；本地状态仍是权威。`,
        `remote-reclaim:${Date.now()}`,
        true
      )
      return { ok: true, adopted }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.infoNotification(
        '回收远端结果失败',
        message.slice(0, 300),
        `remote-reclaim-fail:${new Date().toISOString().slice(0, 13)}`,
        false
      )
      return { ok: false, error: message }
    } finally {
      this.busy = false
    }
  }
}

export const remoteTakeover = new RemoteTakeover()
