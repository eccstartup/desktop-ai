import crypto from 'node:crypto'
import type { CommitmentCandidate, WatchAutonomy } from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'
import { notificationManager } from './notify'
import { WatchManager } from './watches'

const FILE = 'proactive-commitments.json'

interface CommitmentsStore {
  candidates?: CommitmentCandidate[]
}

export interface CommitmentInput {
  what: string
  promisedTo?: string
  dueAt: number
  checkAt: number
  goalId?: string
  autonomy: 'observe' | 'notify'
}

export function commitmentGoalText(input: {
  what: string
  promisedTo?: string
}): string {
  const promisedTo = input.promisedTo ? `（对 ${input.promisedTo}）` : ''
  return `跟进用户的一个承诺：${input.what}${promisedTo}。到检查时间先确认是否已经完成；如果没有完成或不确定，就提醒用户跟进并给出下一步。除非用户明确授权，否则不要替用户发送消息或做承诺。`
}

/**
 * 对话里识别出的承诺先进入待确认候选；用户确认后才创建关注任务。
 * 候选会以一条低打扰的注意力项出现在收件箱，不会自动创建后台任务。
 */
export class CommitmentManager {
  private store(): CommitmentsStore {
    return readDataJson<CommitmentsStore>(FILE, { candidates: [] })
  }

  private save(store: CommitmentsStore): void {
    writeDataJson(FILE, store)
  }

  list(status?: CommitmentCandidate['status']): CommitmentCandidate[] {
    const rows = this.store().candidates ?? []
    return [...(status ? rows.filter((c) => c.status === status) : rows)].sort(
      (a, b) => b.createdAt - a.createdAt
    )
  }

  get(id: string): CommitmentCandidate | null {
    return this.store().candidates?.find((c) => c.id === id) ?? null
  }

  private update(id: string, patch: Partial<CommitmentCandidate>): CommitmentCandidate | null {
    const store = this.store()
    let found: CommitmentCandidate | null = null
    const next = (store.candidates ?? []).map((c) => {
      if (c.id !== id) return c
      found = { ...c, ...patch, id: c.id, createdAt: c.createdAt, updatedAt: Date.now() }
      return found
    })
    if (!found) return null
    this.save({ ...store, candidates: next })
    return found
  }

  private notifyCandidate(candidate: CommitmentCandidate): string | undefined {
    const n = notificationManager.notify({
      title: `待确认承诺：${candidate.what.slice(0, 60)}`,
      summary: `检查时间：${new Date(candidate.checkAt).toLocaleString(
        'zh-CN'
      )}；截止：${new Date(candidate.dueAt).toLocaleString('zh-CN')}${
        candidate.promisedTo ? `；承诺对象：${candidate.promisedTo}` : ''
      }`,
      reason: '这是从对话里推断出的承诺；确认后才会创建关注任务，忽略则不会后台跟踪。',
      kind: 'commitment',
      source: 'commitment',
      commitmentId: candidate.id,
      priority: 'low',
      dedupeKey: `commitment:${candidate.id}`,
      quietHours: { from: '00:00', to: '00:00' },
      actions: [
        { label: '确认转为关注', kind: 'confirm-commitment' },
        { label: '忽略', kind: 'reject-commitment' }
      ],
      silent: true
    })
    return n.notification?.id
  }

  create(
    input: CommitmentInput,
    opts: { notify?: boolean } = {}
  ): { ok: boolean; candidate?: CommitmentCandidate; error?: string } {
    const what = input.what.trim().slice(0, 200)
    if (!what) return { ok: false, error: '承诺内容不能为空' }
    const now = Date.now()
    const candidate: CommitmentCandidate = {
      id: `cm_${crypto.randomBytes(4).toString('hex')}`,
      what,
      promisedTo: input.promisedTo?.trim().slice(0, 80) || undefined,
      dueAt: input.dueAt,
      checkAt: input.checkAt,
      goalId: input.goalId,
      autonomy: input.autonomy,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    }
    if (opts.notify !== false) {
      candidate.notificationId = this.notifyCandidate(candidate)
    }
    this.save({ candidates: [...(this.store().candidates ?? []), candidate] })
    return { ok: true, candidate }
  }

  confirm(id: string): {
    ok: boolean
    candidate?: CommitmentCandidate
    watchId?: string
    error?: string
  } {
    const candidate = this.get(id)
    if (!candidate) return { ok: false, error: '承诺候选不存在' }
    if (candidate.status === 'confirmed' && candidate.watchId) {
      return { ok: true, candidate, watchId: candidate.watchId }
    }
    if (candidate.status !== 'pending') return { ok: false, error: '这个承诺候选已经被处理' }
    const wm = new WatchManager()
    const r = wm.upsert({
      name: `承诺：${candidate.what.slice(0, 60)}`,
      goal: commitmentGoalText(candidate),
      trigger: { type: 'once', at: candidate.checkAt },
      kind: 'commitment',
      dueAt: candidate.dueAt,
      goalId: candidate.goalId,
      autonomy: candidate.autonomy as WatchAutonomy,
      firstRun: 'notify',
      notify: 'important-only',
      allowTools: []
    })
    if (!r.ok || !r.watch) {
      return { ok: false, error: r.error ?? '创建关注任务失败' }
    }
    const updated = this.update(id, { status: 'confirmed', watchId: r.watch.id })
    if (candidate.notificationId) {
      notificationManager.patch(candidate.notificationId, {
        status: 'done',
        read: true,
        watchId: r.watch.id,
        resolvedAt: Date.now()
      })
    }
    return { ok: true, candidate: updated ?? candidate, watchId: r.watch.id }
  }

  reject(id: string): { ok: boolean; candidate?: CommitmentCandidate; error?: string } {
    const candidate = this.get(id)
    if (!candidate) return { ok: false, error: '承诺候选不存在' }
    if (candidate.status === 'rejected') return { ok: true, candidate }
    if (candidate.status !== 'pending') return { ok: false, error: '这个承诺候选已经被处理' }
    const updated = this.update(id, { status: 'rejected' })
    if (candidate.notificationId) {
      notificationManager.patch(candidate.notificationId, {
        status: 'dismissed',
        read: true,
        resolvedAt: Date.now()
      })
    }
    return { ok: true, candidate: updated ?? candidate }
  }

  /**
   * 收件箱一键完成时，把还没确认的承诺候选全部按「忽略」收尾。
   * 不创建关注任务，只让它们离开待处理列表；对应的提醒标为已忽略。
   */
  rejectAllPending(): number {
    const store = this.store()
    const pending = (store.candidates ?? []).filter((c) => c.status === 'pending')
    if (!pending.length) return 0
    const now = Date.now()
    const pendingIds = new Set(pending.map((c) => c.id))
    this.save({
      ...store,
      candidates: (store.candidates ?? []).map((c) =>
        pendingIds.has(c.id) ? { ...c, status: 'rejected' as const, updatedAt: now } : c
      )
    })
    for (const candidate of pending) {
      if (!candidate.notificationId) continue
      notificationManager.patch(candidate.notificationId, {
        status: 'dismissed',
        read: true,
        resolvedAt: now
      })
    }
    return pending.length
  }

  /** 清理很久以前已处理的候选，避免文件无限增长 */
  prune(maxAgeMs = 30 * 24 * 3600_000): number {
    const cutoff = Date.now() - maxAgeMs
    const store = this.store()
    const rows = store.candidates ?? []
    const next = rows.filter((c) => c.status === 'pending' || c.updatedAt >= cutoff)
    if (next.length !== rows.length) this.save({ ...store, candidates: next })
    return rows.length - next.length
  }
}

export const commitmentManager = new CommitmentManager()
