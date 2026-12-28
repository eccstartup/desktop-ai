import crypto from 'node:crypto'
import type {
  PreferenceRule,
  ReviewCandidate
} from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'

interface PreferenceFile {
  rules: PreferenceRule[]
}

const FILE = 'preference-rules.json'

function read(): PreferenceFile {
  const raw = readDataJson<PreferenceFile | null>(FILE, null)
  return raw && Array.isArray(raw.rules) ? raw : { rules: [] }
}

export function listPreferenceRules(includeRevoked = false): PreferenceRule[] {
  return read()
    .rules.filter((r) => includeRevoked || r.active)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 用户确认后才进入常驻规则。旧文本和来源保留在 history 中；
 * 自动摘要 / 一次成功不能直接调用这个函数。
 */
export function addPreferenceRule(input: {
  text: string
  agentId?: string
  scope?: 'global' | 'agent'
  sourceTaskIds?: string[]
  reason?: string
}): PreferenceRule {
  const text = input.text.trim().slice(0, 2000)
  const data = read()
  const duplicate = data.rules.find((r) => r.active && r.text === text && (r.agentId ?? '') === (input.agentId ?? ''))
  if (duplicate) {
    duplicate.sourceTaskIds = [...new Set([...duplicate.sourceTaskIds, ...(input.sourceTaskIds ?? [])])]
    duplicate.updatedAt = Date.now()
    writeDataJson(FILE, data)
    return duplicate
  }
  const now = Date.now()
  const rule: PreferenceRule = {
    id: `pref_${crypto.randomBytes(5).toString('hex')}`,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    scope: input.scope ?? (input.agentId ? 'agent' : 'global'),
    text,
    active: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...(input.reason ? { reason: input.reason.slice(0, 500) } : {}),
    sourceTaskIds: [...new Set(input.sourceTaskIds ?? [])],
    history: []
  }
  data.rules.unshift(rule)
  writeDataJson(FILE, { rules: data.rules.slice(0, 200) })
  return rule
}

export function updatePreferenceRule(
  id: string,
  text: string,
  reason?: string
): { ok: boolean; rule?: PreferenceRule; error?: string } {
  const data = read()
  const rule = data.rules.find((r) => r.id === id)
  if (!rule) return { ok: false, error: '规则不存在' }
  const next = text.trim().slice(0, 2000)
  if (!next) return { ok: false, error: '规则内容不能为空' }
  rule.history.push({
    version: rule.version,
    text: rule.text,
    updatedAt: rule.updatedAt,
    ...(rule.reason ? { reason: rule.reason } : {}),
    sourceTaskIds: [...rule.sourceTaskIds]
  })
  rule.version += 1
  rule.text = next
  rule.updatedAt = Date.now()
  if (reason) rule.reason = reason.slice(0, 500)
  rule.active = true
  writeDataJson(FILE, data)
  return { ok: true, rule }
}

export function revokePreferenceRule(id: string, reason?: string): { ok: boolean; error?: string } {
  const data = read()
  const rule = data.rules.find((r) => r.id === id)
  if (!rule) return { ok: false, error: '规则不存在' }
  if (!rule.active) return { ok: true }
  rule.history.push({
    version: rule.version,
    text: rule.text,
    updatedAt: rule.updatedAt,
    ...(rule.reason ? { reason: rule.reason } : {}),
    sourceTaskIds: [...rule.sourceTaskIds]
  })
  rule.active = false
  rule.updatedAt = Date.now()
  if (reason) rule.reason = reason.slice(0, 500)
  writeDataJson(FILE, data)
  return { ok: true }
}

export function preferenceRuleCandidate(candidate: ReviewCandidate): string {
  return `用户偏好 / 工作方法：${candidate.lesson}`
}

export function buildPreferencePrompt(agentId: string): string {
  const rules = listPreferenceRules().filter((r) => !r.agentId || r.agentId === agentId)
  if (!rules.length) return ''
  return [
    '# 用户已确认的长期工作规则（可撤销；与当前用户明确要求冲突时以当前要求为准）',
    ...rules.slice(0, 40).map((r) => `- ${r.text}（v${r.version}；来源任务：${r.sourceTaskIds.slice(0, 3).join('、') || '未记录'}）`)
  ].join('\n')
}
