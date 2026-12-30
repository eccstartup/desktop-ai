/**
 * 扩展获取（第 4 层自生长）的独立模型成本预算。
 *
 * 反思有每日模型调用预算；获取的作者模型调用此前不受该预算约束。
 * 这里单独按身份 + 本地日期限制调用次数、token 与费用，并把每次调用的
 * usage 记录到 growth-history 的 attemptDetails，用户可以看到成本与停止原因。
 */

import fs from 'node:fs'
import path from 'node:path'
import { dataPath, getSettings, readDataJson, writeDataJson } from '../store'
import type { SelfEvolutionSettings, Usage } from '../../shared/types'

const FILE = 'growth-budget.json'
const MAX_RECENT = 200

export interface GrowthBudgetEntry {
  id: string
  recordId?: string
  at: number
  ok: boolean
  promptTokens: number
  completionTokens: number
  costUsd: number
  error?: string
}

export interface GrowthBudgetState {
  version: 1
  day: string
  calls: number
  promptTokens: number
  completionTokens: number
  costUsd: number
  recent: GrowthBudgetEntry[]
}

const FALLBACK: Required<
  Pick<
    SelfEvolutionSettings,
    'acquisitionMaxCallsPerDay' | 'acquisitionMaxTokensPerDay' | 'acquisitionMaxCostUsdPerDay'
  >
> = {
  acquisitionMaxCallsPerDay: 12,
  acquisitionMaxTokensPerDay: 500_000,
  acquisitionMaxCostUsdPerDay: 2
}

export function localDayKey(now = Date.now()): string {
  const date = new Date(now)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function fileFor(agentId: string): string {
  return path.join('extensions', agentId, FILE)
}

function limits(): typeof FALLBACK {
  let settings: SelfEvolutionSettings | undefined
  try {
    settings = getSettings().selfEvolution
  } catch {
    settings = undefined
  }
  const pick = (value: number | undefined, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
  return {
    acquisitionMaxCallsPerDay: pick(
      settings?.acquisitionMaxCallsPerDay,
      FALLBACK.acquisitionMaxCallsPerDay
    ),
    acquisitionMaxTokensPerDay: pick(
      settings?.acquisitionMaxTokensPerDay,
      FALLBACK.acquisitionMaxTokensPerDay
    ),
    acquisitionMaxCostUsdPerDay: pick(
      settings?.acquisitionMaxCostUsdPerDay,
      FALLBACK.acquisitionMaxCostUsdPerDay
    )
  }
}

function fresh(day: string): GrowthBudgetState {
  return { version: 1, day, calls: 0, promptTokens: 0, completionTokens: 0, costUsd: 0, recent: [] }
}

export function readGrowthBudget(agentId: string, now = Date.now()): GrowthBudgetState {
  const day = localDayKey(now)
  const raw = readDataJson<Partial<GrowthBudgetState>>(fileFor(agentId), {})
  if (raw?.version !== 1 || raw.day !== day || !Array.isArray(raw.recent)) return fresh(day)
  return {
    version: 1,
    day,
    calls: Number.isFinite(Number(raw.calls)) ? Math.max(0, Number(raw.calls)) : 0,
    promptTokens: Number.isFinite(Number(raw.promptTokens)) ? Math.max(0, Number(raw.promptTokens)) : 0,
    completionTokens: Number.isFinite(Number(raw.completionTokens)) ? Math.max(0, Number(raw.completionTokens)) : 0,
    costUsd: Number.isFinite(Number(raw.costUsd)) ? Math.max(0, Number(raw.costUsd)) : 0,
    recent: raw.recent
      .filter((entry): entry is GrowthBudgetEntry => Boolean(entry && typeof entry.id === 'string'))
      .slice(-MAX_RECENT)
  }
}

function save(agentId: string, budget: GrowthBudgetState): void {
  budget.recent = budget.recent.slice(-MAX_RECENT)
  writeDataJson(fileFor(agentId), budget)
}

export interface GrowthBudgetBeginResult {
  ok: boolean
  entryId?: string
  reason?: string
  budget?: GrowthBudgetState
}

/** 在模型调用前检查并占住一次配额；调用失败也计入调用次数。 */
export function beginGrowthModelCall(
  agentId: string,
  recordId: string,
  now = Date.now()
): GrowthBudgetBeginResult {
  const budget = readGrowthBudget(agentId, now)
  const max = limits()
  const tokens = budget.promptTokens + budget.completionTokens
  if (budget.calls >= max.acquisitionMaxCallsPerDay) {
    return {
      ok: false,
      budget,
      reason: `今日扩展获取模型调用已达上限（${budget.calls}/${max.acquisitionMaxCallsPerDay} 次），明日重置`
    }
  }
  if (tokens >= max.acquisitionMaxTokensPerDay) {
    return {
      ok: false,
      budget,
      reason: `今日扩展获取 token 已达上限（${tokens}/${max.acquisitionMaxTokensPerDay}）`
    }
  }
  if (budget.costUsd >= max.acquisitionMaxCostUsdPerDay) {
    return {
      ok: false,
      budget,
      reason: `今日扩展获取费用已达上限（$${budget.costUsd.toFixed(4)}/$${max.acquisitionMaxCostUsdPerDay}）`
    }
  }
  const entry: GrowthBudgetEntry = {
    id: `gb_${now}_${Math.random().toString(36).slice(2, 8)}`,
    recordId,
    at: now,
    ok: true,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0
  }
  budget.calls += 1
  budget.recent.push(entry)
  save(agentId, budget)
  return { ok: true, entryId: entry.id, budget }
}

/** 记录一次调用实际产生的 token / 费用；无 usage 时保持 0，但仍保留调用记录。 */
export function finishGrowthModelCall(
  agentId: string,
  entryId: string,
  usage?: Partial<Usage>,
  error?: string,
  now = Date.now()
): void {
  const budget = readGrowthBudget(agentId, now)
  const entry = budget.recent.find((item) => item.id === entryId)
  if (!entry) return
  entry.promptTokens = Number.isFinite(Number(usage?.promptTokens)) ? Math.max(0, Number(usage?.promptTokens)) : 0
  entry.completionTokens = Number.isFinite(Number(usage?.completionTokens))
    ? Math.max(0, Number(usage?.completionTokens))
    : 0
  entry.costUsd = Number.isFinite(Number(usage?.costUsd)) ? Math.max(0, Number(usage?.costUsd)) : 0
  entry.ok = !error
  if (error) entry.error = error.slice(0, 500)
  budget.promptTokens += entry.promptTokens
  budget.completionTokens += entry.completionTokens
  budget.costUsd += entry.costUsd
  save(agentId, budget)
}

export function growthModelUsageForRecord(
  agentId: string,
  recordId: string,
  now = Date.now()
): {
  modelCalls: number
  promptTokens: number
  completionTokens: number
  costUsd: number
  attemptDetails: Array<{
    attempt: number
    at: number
    promptTokens: number
    completionTokens: number
    costUsd: number
    error?: string
  }>
} {
  const entries = readGrowthBudget(agentId, now).recent.filter((entry) => entry.recordId === recordId)
  return {
    modelCalls: entries.length,
    promptTokens: entries.reduce((sum, entry) => sum + entry.promptTokens, 0),
    completionTokens: entries.reduce((sum, entry) => sum + entry.completionTokens, 0),
    costUsd: entries.reduce((sum, entry) => sum + entry.costUsd, 0),
    attemptDetails: entries.map((entry, index) => ({
      attempt: index + 1,
      at: entry.at,
      promptTokens: entry.promptTokens,
      completionTokens: entry.completionTokens,
      costUsd: entry.costUsd,
      ...(entry.error ? { error: entry.error } : {})
    }))
  }
}

export function growthBudgetSnapshot(agentId: string, now = Date.now()): {
  budget: GrowthBudgetState
  limits: typeof FALLBACK
} {
  return { budget: readGrowthBudget(agentId, now), limits: limits() }
}

/** 清理某个身份的成本记录（测试 / 卸载清理用）。 */
export function resetGrowthBudget(agentId: string): void {
  try {
    fs.rmSync(dataPath(fileFor(agentId)), { force: true })
  } catch {
    /* ignore */
  }
}
