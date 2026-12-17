import crypto from 'node:crypto'
import type {
  ProactivePolicyRule,
  ProactivePolicySource,
  ProactiveTimeWindow,
  Watch,
  WatchAutonomy,
  WatchKind,
  WatchTrigger
} from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'
import { notificationManager } from './notify'
import { MAIN_AGENT_ID } from '../../shared/agents'

const FILE = 'proactive-policy.json'

interface PolicyStore {
  rules?: ProactivePolicyRule[]
  updatedAt?: number
}

export interface PolicyQuery {
  watchId?: string
  kind?: WatchKind
  triggerType?: WatchTrigger['type']
  source?: ProactivePolicySource
  agentId?: string
}

export interface PolicyInput {
  id?: string
  name: string
  enabled?: boolean
  priority?: number
  match?: Partial<ProactivePolicyRule['match']>
  action?: Partial<ProactivePolicyRule['action']>
}

export interface PolicyResolution {
  rule?: ProactivePolicyRule
  action: ProactivePolicyRule['action']
}

function cleanHours(value: unknown): ProactiveTimeWindow | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  const from = String(v['from'] ?? '').trim()
  const to = String(v['to'] ?? '').trim()
  if (!/^\d{2}:\d{2}$/.test(from) || !/^\d{2}:\d{2}$/.test(to)) return undefined
  const days = Array.isArray(v['days'])
    ? v['days']
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : undefined
  return { from, to, ...(days?.length ? { days } : {}) }
}

function cleanRule(input: PolicyInput, existing?: ProactivePolicyRule | null): { ok: boolean; rule?: ProactivePolicyRule; error?: string } {
  const name = input.name?.trim().slice(0, 80)
  if (!name) return { ok: false, error: '规则名称不能为空' }
  const matchIn = input.match ?? existing?.match ?? {}
  const actionIn = input.action ?? existing?.action ?? {}
  const triggerType = matchIn.triggerType
  const match: ProactivePolicyRule['match'] = {
    ...(matchIn.watchId ? { watchId: String(matchIn.watchId).trim() } : {}),
    ...(matchIn.kind ? { kind: matchIn.kind } : {}),
    ...(triggerType ? { triggerType } : {}),
    ...(matchIn.source ? { source: matchIn.source } : {}),
    ...(matchIn.agentId ? { agentId: String(matchIn.agentId).trim() } : {})
  }
  const autonomy = actionIn.autonomy
  if (autonomy && !['observe', 'notify', 'act'].includes(autonomy)) {
    return { ok: false, error: '自治级别不合法' }
  }
  const notify = actionIn.notify
  if (notify && !['important-only', 'always', 'digest'].includes(notify)) {
    return { ok: false, error: '提醒策略不合法' }
  }
  const action: ProactivePolicyRule['action'] = {
    ...(actionIn.allowTrigger !== undefined ? { allowTrigger: actionIn.allowTrigger } : {}),
    ...(actionIn.autoAccept !== undefined ? { autoAccept: actionIn.autoAccept } : {}),
    ...(autonomy ? { autonomy: autonomy as WatchAutonomy } : {}),
    ...(notify ? { notify } : {}),
    ...(typeof actionIn.maxPerDay === 'number' && Number.isFinite(actionIn.maxPerDay)
      ? { maxPerDay: Math.min(50, Math.max(1, Math.floor(actionIn.maxPerDay))) }
      : {}),
    ...(cleanHours(actionIn.disturbHours) ? { disturbHours: cleanHours(actionIn.disturbHours) } : {}),
    ...(actionIn.requireApproval !== undefined
      ? { requireApproval: actionIn.requireApproval }
      : {})
  }
  const now = Date.now()
  const rule: ProactivePolicyRule = {
    id: existing?.id ?? input.id ?? `rule_${crypto.randomBytes(4).toString('hex')}`,
    name,
    enabled: input.enabled ?? existing?.enabled ?? true,
    priority:
      typeof input.priority === 'number' && Number.isFinite(input.priority)
        ? Math.round(input.priority)
        : existing?.priority ?? 0,
    match,
    action,
    updatedAt: now
  }
  return { ok: true, rule }
}

export class PolicyManager {
  private store(): PolicyStore {
    return readDataJson<PolicyStore>(FILE, { rules: [], updatedAt: 0 })
  }

  private saveStore(store: PolicyStore): void {
    writeDataJson(FILE, { rules: store.rules ?? [], updatedAt: Date.now() })
  }

  list(): ProactivePolicyRule[] {
    return [...(this.store().rules ?? [])].sort(
      (a, b) => b.priority - a.priority || a.name.localeCompare(b.name)
    )
  }

  get(id: string): ProactivePolicyRule | null {
    return this.store().rules?.find((r) => r.id === id) ?? null
  }

  resolve(query: PolicyQuery): PolicyResolution {
    const matches = this.list().filter((rule) => {
      if (!rule.enabled) return false
      const m = rule.match
      if (m.watchId && m.watchId !== query.watchId) return false
      if (m.kind && m.kind !== query.kind) return false
      if (m.triggerType && m.triggerType !== query.triggerType) return false
      if (m.source && m.source !== query.source) return false
      if (m.agentId && m.agentId !== query.agentId) return false
      return true
    })
    const rule = matches[0]
    return { rule, action: rule?.action ?? {} }
  }

  private watchConfigs(): Watch[] {
    return readDataJson<{ watches?: Watch[] }>('proactive.json', { watches: [] }).watches ?? []
  }

  private affected(before: ProactivePolicyRule[], after: ProactivePolicyRule[]): Watch[] {
    const beforeStore = { rules: before, updatedAt: 0 }
    const afterStore = { rules: after, updatedAt: 0 }
    const resolveWith = (store: PolicyStore, watch: Watch): string => {
      const rows = [...(store.rules ?? [])].sort(
        (a, b) => b.priority - a.priority || a.name.localeCompare(b.name)
      )
      const rule = rows.find((r) => {
        if (!r.enabled) return false
        const m = r.match
        if (m.watchId && m.watchId !== watch.id) return false
        if (m.kind && m.kind !== (watch.kind ?? 'watch')) return false
        if (m.triggerType && m.triggerType !== watch.trigger.type) return false
        if (m.source && m.source !== 'watch') return false
        if (m.agentId && m.agentId !== MAIN_AGENT_ID) return false
        return true
      })
      return JSON.stringify(rule?.action ?? {})
    }
    return this.watchConfigs().filter(
      (w) => resolveWith(beforeStore, w) !== resolveWith(afterStore, w)
    )
  }

  upsert(input: PolicyInput): { ok: boolean; rule?: ProactivePolicyRule; affected?: Watch[]; error?: string } {
    const before = this.store().rules ?? []
    const existing = input.id ? before.find((r) => r.id === input.id) : null
    if (input.id && !existing) return { ok: false, error: '规则不存在' }
    const cleaned = cleanRule(input, existing)
    if (!cleaned.ok || !cleaned.rule) return { ok: false, error: cleaned.error ?? '规则不合法' }
    const after = existing
      ? before.map((r) => (r.id === existing.id ? cleaned.rule! : r))
      : [...before, cleaned.rule]
    this.saveStore({ rules: after })
    const affected = this.affected(before, after)
    if (affected.length) {
      notificationManager.notify({
        title: `主动规则已更新：${cleaned.rule.name}`,
        summary: `受影响的任务：${affected.map((w) => w.name).join('、')}`,
        reason: '规则变更会从下一次运行开始生效；本地状态仍是权威。',
        kind: 'system',
        source: 'policy',
        dedupeKey: `policy:${cleaned.rule.id}:${Date.now()}`,
        quietHours: { from: '00:00', to: '00:00' }
      })
    }
    return { ok: true, rule: cleaned.rule, affected }
  }

  delete(id: string): { ok: boolean; affected?: Watch[]; error?: string } {
    const before = this.store().rules ?? []
    if (!before.some((r) => r.id === id)) return { ok: false, error: '规则不存在' }
    const after = before.filter((r) => r.id !== id)
    const affected = this.affected(before, after)
    this.saveStore({ rules: after })
    if (affected.length) {
      notificationManager.notify({
        title: '主动规则已删除',
        summary: `受影响的任务：${affected.map((w) => w.name).join('、')}`,
        kind: 'system',
        source: 'policy',
        dedupeKey: `policy-delete:${id}:${Date.now()}`,
        quietHours: { from: '00:00', to: '00:00' }
      })
    }
    return { ok: true, affected }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean; affected?: Watch[]; error?: string } {
    const rule = this.get(id)
    if (!rule) return { ok: false, error: '规则不存在' }
    return this.upsert({ id, name: rule.name, enabled, priority: rule.priority, match: rule.match, action: rule.action })
  }

  describe(rule: ProactivePolicyRule): string {
    const parts: string[] = []
    const m = rule.match
    const who = [
      m.watchId ? `任务 ${m.watchId}` : '',
      m.kind ? (m.kind === 'commitment' ? '承诺' : '关注任务') : '',
      m.triggerType ? `触发 ${m.triggerType}` : '',
      m.source ? `来源 ${m.source}` : '',
      m.agentId ? `身份 ${m.agentId}` : ''
    ].filter(Boolean)
    parts.push(who.length ? `匹配：${who.join(' / ')}` : '匹配：全部')
    const a = rule.action
    const effects: string[] = []
    if (a.allowTrigger === false) effects.push('禁止触发')
    if (a.autoAccept) effects.push('自动接受推断')
    if (a.autonomy) effects.push(`自治 ${a.autonomy}`)
    if (a.notify) effects.push(`提醒 ${a.notify}`)
    if (a.maxPerDay) effects.push(`每日上限 ${a.maxPerDay}`)
    if (a.disturbHours) effects.push(`可打扰 ${a.disturbHours.from}-${a.disturbHours.to}`)
    if (a.requireApproval) effects.push('副作用必须审批')
    parts.push(effects.length ? effects.join('，') : '无动作')
    return parts.join(' · ')
  }
}

export const policyManager = new PolicyManager()
