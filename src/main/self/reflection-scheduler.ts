/**
 * 自主演化的空闲调度与自动模型反思。
 *
 * 内核拥有触发条件、预算、意图与演化生命周期；桌面宿主负责在用户空闲时
 * 提供时钟、真实事实、模型调用预算与执行器。一次反思有明确边界：
 * - 只有宿主判定空闲（没有前台任务，且距真实活动超过阈值）才会评估；
 * - 纯事实变化不需要模型，直接跳过模型；
 * - 模型只根据给出的事实输出一个 JSON，允许无改变；
 * - 模型 / 外部服务失败只记录到调度状态，不抛到主进程，也不改写自我模型；
 * - 结果经内核校验后落盘为意图 / 演化目标，第 4–6 层代码类演化在用户显式
 *   开启自动执行、且工作区受信任时才交给后台任务（由宿主 readiness 强制隔离工作树）。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { agentRuntime } from '../agent/runtime'
import { listAgents } from '../agents/identity-registry'
import { getSettings, readDataJson, writeDataJson } from '../store'
import {
  EvolutionManager,
  canStartReflection,
  chooseEvolutionRung,
  evaluateReflectionFromState,
  runReflection,
  type AdaptationNeed,
  type EvolutionRung,
  type ReflectionBudget,
  type ReflectionEvidence,
  type ReflectionOutcome,
  type ReflectionRunResult,
  type ReflectionTrigger,
  type SelfStateDocument,
  type SelfStateStore
} from '../../../vendor/zhiliao-core/src/self/index'
import type { SelfEvolutionSettings } from '../../shared/types'
import {
  desktopSelfStore,
  ensureDesktopSelfState,
  recordDesktopSelfReflection
} from './desktop-self'
import {
  SELF_MANAGEMENT_ACTION_KINDS,
  executeSelfManagementActions,
  readSelfManagementFacts,
  type SelfManagementActionKind,
  type SelfManagementActionProposal,
  type SelfManagementActionRecord,
  type SelfManagementFacts
} from './self-management'

/** 反思调度状态（模型调用预算、最近反思与错误）的持久化位置，相对 userData。 */
export const REFLECTION_STATE_FILE = 'self/reflection-state.json'
export const REFLECTION_STATE_VERSION = 1

const DEFAULT_TICK_INTERVAL_MS = 60_000
const DEFAULT_MODEL_TIMEOUT_MS = 60_000
const FAILURE_RETRY_GAP_MS = 60_000
const MAX_FACTS_CHARS = 14_000
const ACTIVE_INTENT_STATUSES = new Set(['proposed', 'accepted', 'executing'])
const ACTIVE_EVOLUTION_STATUSES = new Set(['proposed', 'accepted', 'executing', 'verifying'])
const BUSY_TASK_STATUSES = new Set(['running', 'waiting', 'queued', 'paused'])
const VALID_NEEDS: AdaptationNeed[] = [
  'update-self-model',
  'learn-memory',
  'declarative-capability',
  'new-extension-code',
  'kernel-source-change',
  'software-release'
]

const NEED_BY_RUNG: Record<EvolutionRung, AdaptationNeed> = {
  1: 'update-self-model',
  2: 'learn-memory',
  3: 'declarative-capability',
  4: 'new-extension-code',
  5: 'kernel-source-change',
  6: 'software-release'
}

const RUNG_LABEL: Record<EvolutionRung, string> = {
  1: '修正自我认识',
  2: '记住经验 / 固定做法',
  3: '增加或调整声明式能力',
  4: '编写扩展 / 工具代码',
  5: '修改内核或应用源码',
  6: '发布新的软件版本'
}

const FALLBACK_SETTINGS: SelfEvolutionSettings = {
  enabled: false,
  idleMinutes: 30,
  minIntervalMinutes: 60,
  maxReflectionsPerDay: 6,
  autoExecute: false,
  autoUpdate: false
}

export interface ReflectionModelInput {
  agentId: string
  system: string
  user: string
  signal: AbortSignal
  trigger: ReflectionTrigger
  budget: ReflectionBudget
  state: SelfStateDocument
}

/** 一次有边界的反思模型调用：返回模型原始文本，由调度器解析 JSON。 */
export type ReflectionModelCaller = (input: ReflectionModelInput) => Promise<string>

export interface EvolutionProposal {
  kind: 'evolution'
  agentId: string
  title: string
  reason?: string
  rung: EvolutionRung
  need: AdaptationNeed
  expectedEffect?: string
  cost?: string
  risk?: string
  acceptanceCriteria: string[]
  intentId?: string
  evolutionId?: string
}

export interface ProposalExecutionContext {
  agentId: string
  intentId?: string
  evolutionId?: string
}

export interface ProposalExecutionResult {
  ok: boolean
  taskId?: string
  /** 自动演化任务实际运行的工作树；收尾时用它提交候选改动。 */
  root?: string
  /** true 表示本次任务在应用自带的受管内核源码副本中执行。 */
  kernel?: boolean
  reason?: string
}

/** 自动执行候选改变；默认实现只调度后台任务，不直接改文件。 */
export type EvolutionProposalExecutor = (
  proposal: EvolutionProposal,
  context: ProposalExecutionContext
) => Promise<ProposalExecutionResult>

export interface EvolutionWorkspaceResolution {
  root?: string
  ready: boolean
  reason?: string
  /** true 表示这是应用自带的受管内核源码副本（不是外部 Git 仓库 / 工作树）。 */
  kernel?: boolean
}

export interface ReflectionAgentState {
  lastReflectionAt?: number
  /** 最近一次真正调用模型的尝试时间（成功或失败），用于最短间隔与失败重试。 */
  lastAttemptAt?: number
  totalReflections: number
  totalAttempts: number
  lastSummary?: string
  lastOutcome?: string
  lastTrigger?: string
  lastError?: string
  lastErrorAt?: number
  lastQuestion?: string
  lastExecution?: {
    at: number
    ok: boolean
    reason?: string
    taskId?: string
    evolutionId?: string
    title?: string
    root?: string
    kernel?: boolean
    /** 已经根据任务结果完成 / 失败标记的时间，避免重复收尾。 */
    settledAt?: number
  }
  /** 最近一次反思产生的自主管理动作及真实结果（是否执行、失败原因）。 */
  lastSelfActions?: {
    at: number
    autoExecute: boolean
    actions: SelfManagementActionRecord[]
  }
}

export interface ReflectionSchedulerState {
  version: number
  /** 最近一次计数的本地日期 YYYY-MM-DD。 */
  day: string
  modelCallsToday: number
  /** 最近调用时间戳；供内核 canStartReflection 的小时窗口预算使用。 */
  recentModelCalls: number[]
  agents: Record<string, ReflectionAgentState>
}

export interface ReflectionSchedulerDeps {
  now?: () => number
  /** 注入设置（只取自主演化部分）；默认读取 store 的 selfEvolution。 */
  getSettings?: () => SelfEvolutionSettings
  listAgentIds?: () => string[]
  stateStore?: (agentId: string) => SelfStateStore
  ensureState?: (agentId: string) => SelfStateDocument | undefined
  listTasks?: () => Array<{ id?: string; status?: string }>
  /**
   * 完整的空闲判定（测试 / 宿主可覆盖）。默认要求：没有运行 / 等待 / 排队 / 暂停的
   * 前台任务，并且距上一次真实活动或任务完成超过 idleMinutes。
   */
  isIdle?: (now: number, idleMs: number) => boolean
  subscribeEvents?: (cb: (evt: Record<string, unknown>) => void) => () => void
  callModel?: ReflectionModelCaller
  executeProposal?: EvolutionProposalExecutor
  /** 反思模型可见的扩展 / 能力包事实；默认读取当前身份的真实状态。 */
  readSelfManagementFacts?: (
    agentId: string
  ) => Promise<SelfManagementFacts> | SelfManagementFacts
  /** 反思决定后的自主管理动作执行器；默认执行受控的重启 / 停用 / 卸载。 */
  executeSelfManagementActions?: (
    agentId: string,
    actions: SelfManagementActionProposal[]
  ) => Promise<SelfManagementActionRecord[]>
  /** 默认执行器在启动演化任务前确认工作区已受信任且可建独立工作树。 */
  resolveWorkspace?: (
    agentId: string,
    proposal: EvolutionProposal
  ) => Promise<EvolutionWorkspaceResolution>
  recordSelfReflection?: (
    agentId: string,
    input: {
      summary: string
      corrections: Array<{ target: string; correction: string }>
      at: number
      trigger?: string
    }
  ) => void
  /**
   * 反思中提出的“需要用户回答的问题”的投递入口；默认写入知了的收件箱。
   * 测试或其它宿主可以注入自己的实现。
   */
  publishQuestion?: (
    agentId: string,
    question: { question: string; why: string; at: number }
  ) => void
  readState?: () => unknown
  writeState?: (state: ReflectionSchedulerState) => void
  log?: (message: string, detail?: unknown) => void
  tickIntervalMs?: number
  modelTimeoutMs?: number
  /** 反思模型角色；默认 summary（未配置时由内核回退到 agent / chat）。 */
  modelRole?: 'agent' | 'summary'
}

export interface ReflectionAttemptRecord {
  agentId: string
  trigger?: string
  outcome?: string
  summary?: string
  intentId?: string
  evolutionId?: string
}

export interface ReflectionTickResult {
  ran: boolean
  modelCalls: number
  reason?: string
  reflections: ReflectionAttemptRecord[]
}

interface ParsedNewIntent {
  title: string
  description?: string
  priority?: number
  rung?: EvolutionRung
}

interface ParsedEvolution {
  title: string
  reason?: string
  description?: string
  rung: EvolutionRung
  need: AdaptationNeed
  expectedEffect?: string
  cost?: string
  risk?: string
  acceptanceCriteria: string[]
}

interface ParsedSelfAction {
  action: SelfManagementActionKind
  target?: string
  enabled?: boolean
  reason: string
  evidence?: string
}

interface ParsedReflection {
  noChange: boolean
  summary?: string
  updates: Array<{ target: string; correction: string }>
  newIntents: ParsedNewIntent[]
  evolution?: ParsedEvolution
  selfActions: ParsedSelfAction[]
  askUser?: { question: string; why: string }
  warnings: string[]
}

interface ReflectionForAgentResult {
  modelCalled: boolean
  record?: ReflectionAttemptRecord
  reason?: string
}

const REFLECTION_SYSTEM_PROMPT = [
  '你是知了（桌面智能体）的反思器。此刻没有用户对话，你只根据宿主提供的真实事实，审慎判断是否需要改变对自己的认识或做法。',
  '',
  '必须遵守：',
  '1. 只使用下面给出的事实，不得编造经历、用户偏好、任务结果、能力或时间。事实不足时保持 noChange 或提出 askUser。',
  '2. 没有改变是正常且可接受的结果，不要为了显得在进化而制造改变。',
  '3. 先选择最低、最可逆、足够解决问题的一层：1 修正自我认识，2 记住经验或固定做法，3 增加或调整声明式能力 / 技能，4 编写新的扩展或工具代码，5 修改内核或应用源码，6 发布新的软件版本。',
  '4. 能力 / 技能类提案只记录目标，宿主不会自动安装；代码类提案由宿主在受信任仓库的独立工作树中执行并验证。你的输出不会直接修改任何文件。',
  '5. 不提出绕过用户权限、预算、确认流程或修改用户当前工作区的建议。',
  '6. 你可以通过 selfActions 对自己做事：restart（重启自己）、set_extension_enabled / uninstall_extension（停用 / 卸载由知了自己生成的扩展）、set_capability_plugin_enabled / uninstall_capability_plugin（停用 / 卸载由知了自己安装的能力包）。只能处理事实清单里标记为 generated=true 或 installedBy=agent 的对象，且只能停用（enabled=false），不能代替用户重新启用；用户安装的扩展 / 能力包只能建议用户处理，不能放进 selfActions。只有事实里的 selfManagement.autoExecute=true 时宿主才会执行，否则只记录；不要为了清缓存频繁重启。',
  '7. 只输出一个 JSON 对象，不要输出 markdown 代码围栏或任何额外文字。',
  '',
  'JSON 结构（字段都可以省略，但至少给出 noChange 或一个具体结果）：',
  '{',
  '  "noChange": true,',
  '  "summary": "一句话说明判断",',
  '  "updates": [{ "target": "被修正的认识对象", "correction": "更准确的说法" }],',
  '  "newIntents": [{ "title": "意图标题", "description": "说明", "priority": 1, "rung": 1 }],',
  '  "evolution": { "title": "演化标题", "reason": "依据的事实与理由", "rung": 1, "expectedEffect": "预期效果", "acceptanceCriteria": ["可检查的验收标准"], "cost": "代价", "risk": "风险" },',
  '  "selfActions": [{ "action": "uninstall_extension", "target": "扩展 id 或名称", "enabled": false, "reason": "依据的事实与理由", "evidence": "来自事实的具体证据" }],',
  '  "askUser": { "question": "确实需要用户回答的问题", "why": "为什么无法从事实判断" }',
  '}',
  'priority 取 1（最高）到 5（最低），rung 取 1 到 6；evolution 必须给出至少一条 acceptanceCriteria。'
].join('\n')

function clip(text: string, max: number): string {
  const value = text.trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalString(value: unknown, max = 800): string | undefined {
  return typeof value === 'string' && value.trim() ? clip(value, max) : undefined
}

function localDayKey(now: number): string {
  const d = new Date(now)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

function emptyAgentState(): ReflectionAgentState {
  return { totalReflections: 0, totalAttempts: 0 }
}

function sanitizeSettings(raw: SelfEvolutionSettings | undefined): SelfEvolutionSettings {
  if (!raw || typeof raw !== 'object') return { ...FALLBACK_SETTINGS }
  const number = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = finiteNumber(value, fallback)
    return Math.min(max, Math.max(min, n))
  }
  return {
    enabled: raw.enabled !== false,
    idleMinutes: number(raw.idleMinutes, FALLBACK_SETTINGS.idleMinutes, 0, 24 * 60),
    minIntervalMinutes: number(raw.minIntervalMinutes, FALLBACK_SETTINGS.minIntervalMinutes, 0, 24 * 60),
    maxReflectionsPerDay: Math.round(
      number(raw.maxReflectionsPerDay, FALLBACK_SETTINGS.maxReflectionsPerDay, 0, 200)
    ),
    autoExecute: raw.autoExecute === true,
    autoUpdate: raw.autoUpdate === true
  }
}

function normalizeAgentState(raw: unknown): ReflectionAgentState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyAgentState()
  const item = raw as Record<string, unknown>
  const lastReflectionAt = optionalNumber(item['lastReflectionAt'])
  const lastAttemptAt = optionalNumber(item['lastAttemptAt'])
  const lastErrorAt = optionalNumber(item['lastErrorAt'])
  const lastSummary = optionalString(item['lastSummary'], 600)
  const lastOutcome = optionalString(item['lastOutcome'], 80)
  const lastTrigger = optionalString(item['lastTrigger'], 80)
  const lastError = optionalString(item['lastError'], 600)
  const lastQuestion = optionalString(item['lastQuestion'], 600)
  const lastExecutionRaw = item['lastExecution']
  let lastExecution: ReflectionAgentState['lastExecution']
  if (lastExecutionRaw && typeof lastExecutionRaw === 'object' && !Array.isArray(lastExecutionRaw)) {
    const e = lastExecutionRaw as Record<string, unknown>
    const at = optionalNumber(e['at'])
    if (at !== undefined) {
      lastExecution = {
        at,
        ok: e['ok'] === true,
        ...(optionalString(e['reason'], 400) ? { reason: optionalString(e['reason'], 400) } : {}),
        ...(optionalString(e['taskId'], 200) ? { taskId: optionalString(e['taskId'], 200) } : {}),
        ...(optionalString(e['evolutionId'], 200)
          ? { evolutionId: optionalString(e['evolutionId'], 200) }
          : {}),
        ...(optionalString(e['title'], 200) ? { title: optionalString(e['title'], 200) } : {}),
        ...(optionalString(e['root'], 600) ? { root: optionalString(e['root'], 600) } : {}),
        ...(e['kernel'] === true ? { kernel: true } : {}),
        ...(optionalNumber(e['settledAt']) !== undefined
          ? { settledAt: optionalNumber(e['settledAt']) }
          : {})
      }
    }
  }
  const lastSelfActionsRaw = item['lastSelfActions']
  let lastSelfActions: ReflectionAgentState['lastSelfActions']
  if (
    lastSelfActionsRaw &&
    typeof lastSelfActionsRaw === 'object' &&
    !Array.isArray(lastSelfActionsRaw)
  ) {
    const raw = lastSelfActionsRaw as Record<string, unknown>
    const at = optionalNumber(raw['at'])
    const rawActions = Array.isArray(raw['actions']) ? raw['actions'] : []
    const actions: SelfManagementActionRecord[] = []
    for (const entry of rawActions) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      const action = typeof record['action'] === 'string' ? record['action'] : ''
      if (!SELF_MANAGEMENT_ACTION_KINDS.includes(action as SelfManagementActionKind)) continue
      const recordAt = optionalNumber(record['at'])
      const reason = optionalString(record['reason'], 600)
      if (recordAt === undefined || !reason) continue
      actions.push({
        action: action as SelfManagementActionKind,
        ok: record['ok'] === true,
        at: recordAt,
        reason,
        ...(optionalString(record['target'], 300)
          ? { target: optionalString(record['target'], 300) }
          : {}),
        ...(optionalString(record['detail'], 600)
          ? { detail: optionalString(record['detail'], 600) }
          : {})
      })
    }
    if (at !== undefined) {
      lastSelfActions = {
        at,
        autoExecute: raw['autoExecute'] === true,
        actions: actions.slice(-10)
      }
    }
  }
  return {
    ...(lastReflectionAt !== undefined ? { lastReflectionAt } : {}),
    ...(lastAttemptAt !== undefined ? { lastAttemptAt } : {}),
    totalReflections: Math.max(0, Math.floor(finiteNumber(item['totalReflections'], 0))),
    totalAttempts: Math.max(0, Math.floor(finiteNumber(item['totalAttempts'], 0))),
    ...(lastSummary ? { lastSummary } : {}),
    ...(lastOutcome ? { lastOutcome } : {}),
    ...(lastTrigger ? { lastTrigger } : {}),
    ...(lastError ? { lastError } : {}),
    ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
    ...(lastQuestion ? { lastQuestion } : {}),
    ...(lastExecution ? { lastExecution } : {}),
    ...(lastSelfActions ? { lastSelfActions } : {})
  }
}

/**
 * 把磁盘上的状态规整到当前时钟与本地日期。跨天只重置每日模型调用计数；
 * 每个身份的 lastReflectionAt / 错误 / 摘要继续保留，便于诊断。
 */
export function normalizeReflectionSchedulerState(
  raw: unknown,
  now: number
): ReflectionSchedulerState {
  const day = localDayKey(now)
  const base: ReflectionSchedulerState = {
    version: REFLECTION_STATE_VERSION,
    day,
    modelCallsToday: 0,
    recentModelCalls: [],
    agents: {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const item = raw as Record<string, unknown>
  const rawDay = typeof item['day'] === 'string' ? item['day'] : day
  const sameDay = rawDay === day
  const calls = Math.max(0, Math.floor(finiteNumber(item['modelCallsToday'], 0)))
  const recentRaw = Array.isArray(item['recentModelCalls']) ? item['recentModelCalls'] : []
  const recentModelCalls = recentRaw
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .filter((value) => value > now - 24 * 60 * 60_000)
  const agents: Record<string, ReflectionAgentState> = {}
  const rawAgents = item['agents']
  if (rawAgents && typeof rawAgents === 'object' && !Array.isArray(rawAgents)) {
    for (const [id, value] of Object.entries(rawAgents as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      agents[id] = normalizeAgentState(value)
    }
  }
  return {
    version: REFLECTION_STATE_VERSION,
    day,
    modelCallsToday: sameDay ? calls : 0,
    recentModelCalls: sameDay ? recentModelCalls : [],
    agents
  }
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenced && fenced[1] && fenced[1].trim()) return fenced[1].trim()
  return trimmed
}

/** 解析模型输出：容忍 ```json 围栏与前后少量文字，但结果必须是 JSON 对象。 */
export function parseReflectionJson(text: string): Record<string, unknown> {
  const candidate = stripCodeFence(text)
  const attempts = [candidate]
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first >= 0 && last > first) attempts.push(candidate.slice(first, last + 1))
  for (const attempt of attempts) {
    try {
      const parsed: unknown = JSON.parse(attempt)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* 尝试下一个候选 */
    }
  }
  throw new Error('反思模型返回的不是合法 JSON 对象')
}

function parseUpdates(value: unknown): Array<{ target: string; correction: string }> {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const out: Array<{ target: string; correction: string }> = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ target: 'self', correction: clip(item, 500) })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const correction = optionalString(record['correction'], 500) ?? optionalString(record['update'], 500)
    if (!correction) continue
    out.push({ target: optionalString(record['target'], 120) ?? 'self', correction })
  }
  return out.slice(0, 8)
}

function parseNewIntents(value: unknown): ParsedNewIntent[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const out: ParsedNewIntent[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ title: clip(item, 200) })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const title = optionalString(record['title'], 200)
    if (!title) continue
    const description = optionalString(record['description'], 600)
    const priorityRaw = optionalNumber(record['priority'])
    const rungRaw = optionalNumber(record['rung'])
    out.push({
      title,
      ...(description ? { description } : {}),
      ...(priorityRaw !== undefined
        ? { priority: Math.min(5, Math.max(1, Math.round(priorityRaw))) }
        : {}),
      ...(rungRaw !== undefined && rungRaw >= 1 && rungRaw <= 6
        ? { rung: Math.round(rungRaw) as EvolutionRung }
        : {})
    })
  }
  return out.slice(0, 6)
}

function parseEvolution(value: unknown, warnings: string[]): ParsedEvolution | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const title = optionalString(record['title'], 200)
  if (!title) {
    warnings.push('演化目标缺少标题，已忽略')
    return undefined
  }
  const rungRaw = optionalNumber(record['rung'])
  const needRaw = typeof record['need'] === 'string' ? record['need'] : undefined
  let rung: EvolutionRung = 3
  if (rungRaw !== undefined && rungRaw >= 1 && rungRaw <= 6) {
    rung = Math.round(rungRaw) as EvolutionRung
  } else if (needRaw && VALID_NEEDS.includes(needRaw as AdaptationNeed)) {
    rung = chooseEvolutionRung(needRaw as AdaptationNeed)
  } else if (record['rung'] !== undefined || record['need'] !== undefined) {
    warnings.push(`演化目标「${title}」的阶梯无效，按第 3 层保守记录`)
  }
  const acceptanceRaw = record['acceptanceCriteria']
  const acceptance = (Array.isArray(acceptanceRaw)
    ? acceptanceRaw
    : typeof acceptanceRaw === 'string'
      ? [acceptanceRaw]
      : []
  )
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => clip(item, 300))
    .slice(0, 8)
  if (!acceptance.length) {
    warnings.push(`演化目标「${title}」缺少验收标准，已忽略`)
    return undefined
  }
  const reason = optionalString(record['reason'], 800)
  const description = optionalString(record['description'], 800) ?? reason
  const expectedEffect = optionalString(record['expectedEffect'], 500)
  const cost = optionalString(record['cost'], 300)
  const risk = optionalString(record['risk'], 300)
  const need =
    needRaw && VALID_NEEDS.includes(needRaw as AdaptationNeed) ? (needRaw as AdaptationNeed) : NEED_BY_RUNG[rung]
  return {
    title,
    ...(reason ? { reason } : {}),
    ...(description ? { description } : {}),
    rung,
    need,
    ...(expectedEffect ? { expectedEffect } : {}),
    ...(cost ? { cost } : {}),
    ...(risk ? { risk } : {}),
    acceptanceCriteria: acceptance
  }
}

function parseAskUser(value: unknown): { question: string; why: string } | undefined {
  if (typeof value === 'string' && value.trim()) {
    return { question: clip(value, 400), why: '' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const question = optionalString(record['question'], 400)
  if (!question) return undefined
  return { question, why: optionalString(record['why'], 400) ?? '' }
}

function parseSelfActions(value: unknown, warnings: string[]): ParsedSelfAction[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const out: ParsedSelfAction[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      warnings.push('自主管理动作不是对象，已忽略')
      continue
    }
    const record = item as Record<string, unknown>
    const actionRaw = typeof record['action'] === 'string' ? record['action'].trim() : ''
    if (!SELF_MANAGEMENT_ACTION_KINDS.includes(actionRaw as SelfManagementActionKind)) {
      warnings.push(`未知的自主管理动作「${actionRaw || '(空)'}」，已忽略`)
      continue
    }
    const action = actionRaw as SelfManagementActionKind
    const reason = optionalString(record['reason'], 400)
    if (!reason) {
      warnings.push(`自主管理动作「${action}」缺少理由，已忽略`)
      continue
    }
    const target = optionalString(record['target'], 300)
    if (action !== 'restart' && !target) {
      warnings.push(`自主管理动作「${action}」缺少目标，已忽略`)
      continue
    }
    const needsEnabled =
      action === 'set_extension_enabled' || action === 'set_capability_plugin_enabled'
    if (needsEnabled && typeof record['enabled'] !== 'boolean') {
      warnings.push(`自主管理动作「${action}」缺少 enabled，已忽略`)
      continue
    }
    const evidence = optionalString(record['evidence'], 400)
    out.push({
      action,
      ...(target ? { target } : {}),
      ...(needsEnabled ? { enabled: record['enabled'] === true } : {}),
      reason,
      ...(evidence ? { evidence } : {})
    })
    if (out.length >= 5) break
  }
  return out
}

function parseReflectionOutput(text: string): ParsedReflection {
  const raw = parseReflectionJson(text)
  const warnings: string[] = []
  const updates = parseUpdates(raw['updates'])
  const newIntents = parseNewIntents(raw['newIntents'])
  const evolution = parseEvolution(raw['evolution'], warnings)
  const selfActions = parseSelfActions(raw['selfActions'], warnings)
  const askUser = parseAskUser(raw['askUser'])
  const noChange = raw['noChange'] === true
  const summary = optionalString(raw['summary'], 500) ?? optionalString(raw['reason'], 500)
  if (raw['evolution'] !== undefined && !evolution) {
    warnings.push('演化提案不完整，未记录为演化目标')
  }
  return { noChange, ...(summary ? { summary } : {}), updates, newIntents, selfActions, ...(evolution ? { evolution } : {}), ...(askUser ? { askUser } : {}), warnings }
}

function outcomeFromParsed(
  parsed: ParsedReflection,
  trigger: ReflectionTrigger,
  now: number
): { outcome: ReflectionOutcome; used: 'evolution' | 'new-intent' | 'update' | 'ask-user' | 'no-change' } {
  const baseEvidence: ReflectionEvidence[] = trigger.evidence.length
    ? trigger.evidence
    : [{ kind: 'reflection', summary: trigger.reason, at: now }]
  if (parsed.evolution) {
    const evolution = parsed.evolution
    return {
      used: 'evolution',
      outcome: {
        kind: 'capability-change',
        title: evolution.title,
        ...(evolution.description || evolution.reason
          ? { description: evolution.description ?? evolution.reason }
          : {}),
        need: evolution.need,
        evidence: [],
        expectedEffect: evolution.expectedEffect ?? '',
        cost: evolution.cost ?? '',
        risk: evolution.risk ?? '',
        acceptanceCriteria: evolution.acceptanceCriteria
      }
    }
  }
  const intent = parsed.newIntents[0]
  if (intent) {
    return {
      used: 'new-intent',
      outcome: {
        kind: 'new-intent',
        title: intent.title,
        ...(intent.description ? { description: intent.description } : {}),
        evidence: baseEvidence,
        ...(intent.priority !== undefined ? { priority: intent.priority } : {}),
        ...(intent.rung !== undefined ? { rung: intent.rung } : {})
      }
    }
  }
  if (parsed.updates.length) {
    return {
      used: 'update',
      outcome: {
        kind: 'update-self-model',
        summary: parsed.summary ?? '根据真实事实修正对自己的认识',
        corrections: parsed.updates.map((update) => ({
          target: update.target,
          correction: update.correction,
          evidence: baseEvidence
        }))
      }
    }
  }
  if (parsed.askUser) {
    return {
      used: 'ask-user',
      outcome: {
        kind: 'ask-user',
        question: parsed.askUser.question,
        why: parsed.askUser.why || '模型无法从现有事实判断'
      }
    }
  }
  const summary = parsed.summary ?? '评估后认为当前不需要改变'
  return {
    used: 'no-change',
    outcome: { kind: 'no-change', summary, reason: summary }
  }
}

function summarizeReflection(
  result: ReflectionRunResult,
  trigger: ReflectionTrigger,
  parsed: ParsedReflection | undefined
): string {
  if (result.outcome?.kind === 'no-change' && parsed?.selfActions.length) {
    return clip(
      `自主管理：${parsed.selfActions
        .map((action) => `${action.action}${action.target ? `(${action.target})` : ''}`)
        .join('、')}`,
      600
    )
  }
  if (result.evolution) {
    return clip(`提出演化目标：${result.evolution.title}（第 ${result.evolution.rung} 层）`, 600)
  }
  if (result.intent) return clip(`提出新意图：${result.intent.title}`, 600)
  const outcome = result.outcome
  if (!outcome) return clip(`触发 ${trigger.kind}，但没有结构化结果`, 600)
  switch (outcome.kind) {
    case 'no-change':
      return clip(`无改变：${outcome.summary}`, 600)
    case 'ask-user':
      return clip(`需要用户回答：${outcome.question}`, 600)
    case 'update-self-model':
      return clip(`更新自我认识：${outcome.summary}`, 600)
    case 'adjust-commitment':
      return clip(`调整承诺 ${outcome.commitmentId}：${outcome.reason}`, 600)
    case 'new-intent':
      return clip(`提出新意图：${parsed?.newIntents[0]?.title ?? outcome.title}`, 600)
    default:
      return clip(`完成反思：${trigger.kind}`, 600)
  }
}

function triggerPriority(kind: ReflectionTrigger['kind']): number {
  switch (kind) {
    case 'manual':
      return 11
    case 'repeated-failure':
      return 10
    case 'capability-gap':
      return 9
    case 'stalled-commitment':
      return 8
    case 'unknown-or-uncertain':
      return 7
    case 'idle':
      return 6
    case 'environment-change':
      return 5
    case 'important-action':
      return 4
    case 'before-update':
      return 3
    case 'after-update':
      return 2
    case 'first-contact':
      return 1
    default:
      return 0
  }
}

function pickTrigger(triggers: ReflectionTrigger[]): ReflectionTrigger {
  const severity: Record<ReflectionTrigger['severity'], number> = { high: 3, medium: 2, low: 1 }
  return [...triggers].sort(
    (a, b) =>
      severity[b.severity] - severity[a.severity] || triggerPriority(b.kind) - triggerPriority(a.kind)
  )[0]
}

function buildModelInput(input: {
  agentId: string
  document: SelfStateDocument
  triggers: ReflectionTrigger[]
  now: number
  management?: SelfManagementFacts
  autoExecute: boolean
  autoUpdate: boolean
}): string {
  const { agentId, document, triggers, now, management } = input
  const model = document.selfModelHistory.at(-1)?.model
  const usable = (model?.capabilities ?? []).filter(
    (capability) => capability.state.available && capability.state.authorized && !capability.state.disabled
  )
  const unavailable = (model?.capabilities ?? []).filter(
    (capability) =>
      capability.kind !== 'context' &&
      (!capability.state.available || !capability.state.authorized || capability.state.disabled)
  )
  const unverifiedTools = usable.filter(
    (capability) => capability.kind === 'tool' && !capability.state.verified
  )
  const recentFailures = (model?.state.recentFailures ?? []).slice(0, 8).map((failure) => ({
    message: clip(failure.message ?? '失败', 200),
    ...(failure.name ? { name: failure.name } : {}),
    ...(failure.capabilityId ? { capabilityId: failure.capabilityId } : {}),
    ...(failure.code ? { code: failure.code } : {}),
    ...(failure.taskId ? { taskId: failure.taskId } : {}),
    at: new Date(failure.at).toISOString()
  }))
  const capabilityFailures = (model?.capabilities ?? [])
    .filter((capability) => capability.lastFailure)
    .slice(0, 8)
    .map((capability) => ({
      capability: capability.name,
      message: clip(capability.lastFailure?.message ?? '失败', 200),
      ...(capability.lastFailure?.code ? { code: capability.lastFailure.code } : {}),
      at: capability.lastFailure ? new Date(capability.lastFailure.at).toISOString() : undefined
    }))
  const facts: Record<string, unknown> = {
    now: { epochMs: now, iso: new Date(now).toISOString() },
    identity: {
      id: document.identity.id,
      name: document.identity.name,
      purpose: document.identity.purpose,
      values: document.identity.values,
      ...(document.identity.role ? { role: document.identity.role } : {}),
      ...(document.identity.preferences.length
        ? { preferences: document.identity.preferences }
        : {})
    },
    selfModel: model
      ? {
          revision: model.revision,
          generatedAt: new Date(model.generatedAt).toISOString(),
          capabilities: {
            usableCount: usable.length,
            usableNames: usable.slice(0, 16).map((capability) => capability.name),
            unavailable: unavailable.slice(0, 12).map((capability) => ({
              name: capability.name,
              reason: clip(capability.reason ?? capability.healthReason ?? '不可用', 160)
            })),
            unverifiedTools: unverifiedTools.slice(0, 10).map((capability) => capability.name)
          },
          boundaries: model.boundaries.slice(0, 12).map((boundary) => ({
            kind: boundary.kind,
            ...(boundary.capability ? { capability: boundary.capability } : {}),
            description: clip(boundary.description, 240)
          })),
          unknowns: model.unknowns.slice(0, 10).map((item) => clip(item, 240)),
          issues: model.issues.slice(0, 6).map((item) => clip(item, 240)),
          recentFailures,
          capabilityFailures
        }
      : null,
    commitments: document.commitments
      .filter((commitment) => commitment.status === 'open' || commitment.status === 'paused')
      .slice(0, 12)
      .map((commitment) => ({
        id: commitment.id,
        title: clip(commitment.title, 200),
        status: commitment.status,
        priority: commitment.priority,
        ...(commitment.progress ? { progress: clip(commitment.progress, 300) } : {}),
        ...(commitment.nextStep ? { nextStep: clip(commitment.nextStep, 300) } : {}),
        ...(commitment.lastBlockedReason
          ? { lastBlockedReason: clip(commitment.lastBlockedReason, 300) }
          : {}),
        ...(commitment.blockedCount ? { blockedCount: commitment.blockedCount } : {})
      })),
    intents: document.intents
      .filter((intent) => ACTIVE_INTENT_STATUSES.has(intent.status))
      .slice(0, 10)
      .map((intent) => ({
        id: intent.id,
        title: clip(intent.title, 200),
        status: intent.status,
        priority: intent.priority,
        ...(intent.description ? { description: clip(intent.description, 300) } : {})
      })),
    evolutions: document.evolutions
      .filter((evolution) => ACTIVE_EVOLUTION_STATUSES.has(evolution.status))
      .slice(0, 8)
      .map((evolution) => ({
        id: evolution.id,
        title: clip(evolution.title, 200),
        status: evolution.status,
        rung: evolution.rung,
        attempts: evolution.attempts,
        ...(evolution.expectedEffect ? { expectedEffect: clip(evolution.expectedEffect, 300) } : {}),
        ...(evolution.failureReasons.length
          ? { failureReasons: evolution.failureReasons.slice(-3).map((reason) => clip(reason, 200)) }
          : {})
      })),
    ...(document.lastCompleted
      ? {
          lastCompleted: {
            at: new Date(document.lastCompleted.at).toISOString(),
            ...(document.lastCompleted.taskId ? { taskId: document.lastCompleted.taskId } : {}),
            ...(document.lastCompleted.summary
              ? { summary: clip(document.lastCompleted.summary, 400) }
              : {})
          }
        }
      : {}),
    ...(document.resume
      ? {
          resume: {
            at: new Date(document.resume.at).toISOString(),
            ...(document.resume.taskId ? { taskId: document.resume.taskId } : {}),
            ...(document.resume.note ? { note: clip(document.resume.note, 400) } : {}),
            ...(document.resume.nextStep ? { nextStep: clip(document.resume.nextStep, 300) } : {})
          }
        }
      : {}),
    triggers: triggers.map((trigger) => ({
      kind: trigger.kind,
      reason: trigger.reason,
      requiresModel: trigger.requiresModel,
      severity: trigger.severity,
      evidence: trigger.evidence.slice(0, 4).map((evidence) => ({
        kind: evidence.kind,
        summary: clip(evidence.summary, 300),
        ...(evidence.at ? { at: new Date(evidence.at).toISOString() } : {}),
        ...(evidence.count ? { count: evidence.count } : {})
      }))
    })),
    selfManagement: {
      autoExecute: input.autoExecute,
      autoUpdate: input.autoUpdate,
      extensions: (management?.extensions ?? []).slice(0, 20),
      capabilityPlugins: (management?.capabilityPlugins ?? []).slice(0, 20)
    }
  }
  const json = JSON.stringify(facts, null, 2)
  const body =
    json.length > MAX_FACTS_CHARS ? `${json.slice(0, MAX_FACTS_CHARS)}\n…（事实摘要过长已截断）` : json
  return [
    `身份 ${document.identity.name}（${agentId}）的反思事实如下。事实只来自宿主观察与连续自我记录，请不要推断未给出的内容。`,
    '',
    body,
    '',
    '请判断是否需要改变；可以保持 noChange。只输出一个 JSON 对象。'
  ].join('\n')
}

async function defaultCallModel(input: ReflectionModelInput): Promise<string> {
  const [{ resolveModelRole }, { streamModel }] = await Promise.all([
    import('../config/models'),
    import('../agent/model')
  ])
  const model = resolveModelRole('summary')
  if (model.requiresApiKey && !model.apiKey.trim()) {
    throw new Error('没有为反思配置可用的模型或密钥')
  }
  const result = await streamModel({
    apiKey: model.apiKey,
    baseUrl: model.baseUrl,
    model: model.modelId,
    messages: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.user }
    ],
    signal: input.signal,
    headers: model.headers,
    pricing: model.pricing,
    chatPath: model.chatPath,
    connection: model.connection,
    thinkingStyle: model.thinkingStyle,
    extraBody: model.extraBody,
    temperature: model.temperature,
    omitTemperature: model.omitTemperature,
    reasoningEffort: model.reasoningEffort
  })
  return result.text
}

async function kernelSourceWorkspace(reason: string): Promise<EvolutionWorkspaceResolution> {
  try {
    const { kernelManager } = await import('../kernel/manager')
    const status = kernelManager().status()
    if (!status.sourceExists) {
      return {
        ready: false,
        reason: `${reason}；应用也没有携带可写的受管内核源码副本，只记录演化目标`
      }
    }
    return {
      root: status.sourcePath,
      ready: true,
      kernel: true,
      reason: `${reason}；改用应用自带的内核源码副本 ${status.sourcePath}`
    }
  } catch (err) {
    return {
      ready: false,
      reason: `${reason}；无法准备受管内核源码：${err instanceof Error ? err.message : String(err)}`
    }
  }
}

async function defaultResolveWorkspace(
  agentId: string
): Promise<EvolutionWorkspaceResolution> {
  const [{ resolveAgentEnvironment }, { isRepoOrWorktreeTrusted }, { createEvolutionWorktree }] =
    await Promise.all([
      import('../agents/identity-registry'),
      import('../code/trust'),
      import('../code/worktree')
    ])
  let root = ''
  try {
    root = resolveAgentEnvironment(agentId).workspaceRoot
  } catch (err) {
    return kernelSourceWorkspace(
      `无法解析身份 ${agentId} 的工作区：${err instanceof Error ? err.message : String(err)}`
    )
  }
  if (!root) return kernelSourceWorkspace('身份没有配置源码工作区')
  if (!isRepoOrWorktreeTrusted(root)) {
    return kernelSourceWorkspace('工作区未登记为受信任仓库')
  }
  try {
    if (!fs.existsSync(path.join(root, '.git'))) {
      return kernelSourceWorkspace('工作区不是 Git 仓库')
    }
  } catch {
    return { root, ready: false, reason: '无法检查工作区' }
  }
  // 自动演化永远在新建的独立工作树和分支里运行，不直接改用户当前工作区。
  const created = await createEvolutionWorktree(root, agentId)
  if (!created.ok) {
    return { root, ready: false, reason: created.error }
  }
  return { root: created.worktree.root, ready: true }
}

function buildEvolutionGoal(proposal: EvolutionProposal, kernel = false): string {
  const lines = [
    `【自主演化】${proposal.title}`,
    `这是用户开启自动演化后，由知了在空闲反思中提出的第 ${proposal.rung} 层演化目标（${RUNG_LABEL[proposal.rung]}）。${kernel ? '请在应用自带的受管内核源码副本中完成并验证。' : '请在独立工作树中完成并验证。'}`,
    ...(proposal.reason ? [`依据：${proposal.reason}`] : []),
    ...(proposal.expectedEffect ? [`预期效果：${proposal.expectedEffect}`] : []),
    `验收标准：\n${proposal.acceptanceCriteria.map((item) => `- ${item}`).join('\n')}`,
    ...(proposal.cost ? [`代价：${proposal.cost}`] : []),
    ...(proposal.risk ? [`风险：${proposal.risk}`] : []),
    ...(kernel
      ? [
          '可用工具：kernel_status 查看版本槽与受管源码路径；kernel_list / kernel_read / kernel_write 读写受管内核源码；kernel_build 用应用自带离线工具链编译、运行内核全部测试并本地签名；kernel_activate 登记候选并重启进入观察期；kernel_rollback 回滚。',
          '约束：只修改受管内核源码副本；不要依赖开发仓库路径、全局 npm / Node 或手工打包；不要修改签名 / 打包 / 权限边界文件；构建或测试失败时根据诊断继续修复，不要假装成功。',
          '收尾：完成源码修改后必须实际调用 kernel_build 并确认测试通过，再调用 finish 报告版本槽与测试结果。'
        ]
      : [
          '约束：只在宿主提供的隔离工作树中改动和验证；不要直接修改用户当前工作区；不要安装、发布或覆盖用户版本；权限、预算与确认规则始终有效。完成后报告改动文件、验证结果与剩余风险。',
          '收尾要求：调用 finish 完成声明时必须附带可机检的 checks（例如实际运行相关测试 / 类型检查 / 构建的 command），由宿主在工作树中核对；没有可验证的 checks 不会被当作演化成功，也不会自动提交。'
        ])
  ]
  return lines.join('\n')
}

async function defaultExecuteProposal(
  proposal: EvolutionProposal,
  context: ProposalExecutionContext,
  resolveWorkspace: (
    agentId: string,
    proposal: EvolutionProposal
  ) => Promise<EvolutionWorkspaceResolution>
): Promise<ProposalExecutionResult> {
  let settings: SelfEvolutionSettings
  try {
    settings = sanitizeSettings(getSettings().selfEvolution)
  } catch (err) {
    return {
      ok: false,
      reason: `读取自主演化设置失败：${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (!settings.autoExecute) return { ok: false, reason: '自动执行已关闭' }
  if (proposal.rung < 4) {
    return { ok: false, reason: '能力 / 记忆类演化只记录目标，不自动安装' }
  }
  if (proposal.rung === 4) {
    // 第 4 层是可执行扩展获取：走与最小运行时相同的自生长闭环，
    // 在预授权范围内自动安装启用；新增权限 / 凭据会停下来等用户决定。
    const evolutionId = context.evolutionId ?? proposal.evolutionId
    if (!evolutionId) return { ok: false, reason: '缺少第 4 层演化目标标识' }
    const { growDesktopExtension } = await import('../extensions/growth')
    const grown = await growDesktopExtension(context.agentId, {
      evolutionId,
      source: 'auto'
    })
    if (grown.ok) {
      return { ok: true, reason: `已获得扩展 ${grown.extensionId ?? ''}` }
    }
    return {
      ok: false,
      reason: grown.reason ?? grown.errors?.join('；') ?? '扩展获取未完成'
    }
  }
  const workspace = await resolveWorkspace(context.agentId, proposal)
  if (!workspace.ready || !workspace.root) {
    return { ok: false, reason: workspace.reason ?? '工作区未准备好' }
  }
  const goal = buildEvolutionGoal(proposal, workspace.kernel === true)
  const { agentRuntime: runtime } = await import('../agent/runtime')
  type OptionsWithCodeWorkspace = Parameters<typeof runtime.startTask>[1] & {
    codeWorkspace?: { root: string; mode: 'user' | 'evolution'; authorized?: boolean }
  }
  const options: OptionsWithCodeWorkspace = {
    source: 'code',
    agentId: context.agentId,
    silentDone: true,
    taskLabel: `自主演化：${proposal.title}`.slice(0, 80),
    codeWorkspace: { root: workspace.root, mode: 'evolution', authorized: true }
  }
  const started = await runtime.startTask(goal, options)
  if (started.error) return { ok: false, reason: started.error }
  return {
    ok: true,
    taskId: started.taskId,
    root: workspace.root,
    ...(workspace.kernel === true ? { kernel: true } : {})
  }
}

/**
 * 空闲反思调度器。注入全部外部依赖，测试不需要真实网络或 Electron。
 * 定时器只负责调用 tick；tick 内部用 busy 锁避免重叠，所有失败都被隔离。
 */
export class SelfReflectionScheduler {
  private readonly deps: ReflectionSchedulerDeps
  private timer: NodeJS.Timeout | undefined
  private unsubscribe: (() => void) | undefined
  private lastActivityAt: number
  private busy = false
  private activeAbort: AbortController | undefined
  private started = false

  constructor(deps: ReflectionSchedulerDeps = {}) {
    this.deps = deps
    this.lastActivityAt = this.now()
  }

  /** app ready 后启动：订阅真实任务事件、设置 60 秒定时器（unref，不阻止退出）。 */
  start(): void {
    if (this.started) return
    this.started = true
    this.lastActivityAt = this.now()
    try {
      const subscribe = this.deps.subscribeEvents ?? ((cb) => agentRuntime.onEvent(cb))
      this.unsubscribe = subscribe((event) => this.onAgentEvent(event))
    } catch (err) {
      this.log('[知了] 自主反思事件订阅失败', err)
    }
    const interval = Math.max(1_000, finiteNumber(this.deps.tickIntervalMs, DEFAULT_TICK_INTERVAL_MS))
    this.timer = setInterval(() => {
      void this.tick()
    }, interval)
    this.timer.unref?.()
  }

  /** before-quit / 用户停止：停止定时器与订阅，并取消正在进行的模型调用。 */
  stop(): void {
    this.started = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    try {
      this.unsubscribe?.()
    } catch {
      /* ignore */
    }
    this.unsubscribe = undefined
    this.activeAbort?.abort()
  }

  /** 外部可直接补记一次真实用户活动（例如普通对话未创建任务时）。 */
  noteActivity(at?: number): void {
    this.lastActivityAt = at ?? this.now()
  }

  /** 用户主动停止全局工作时调用：刷新活动时间并取消正在进行的反思。 */
  userStopped(): void {
    this.lastActivityAt = this.now()
    this.activeAbort?.abort()
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private log(message: string, detail?: unknown): void {
    if (this.deps.log) {
      this.deps.log(message, detail)
      return
    }
    if (detail !== undefined) console.warn(message, detail)
    else console.warn(message)
  }

  private onAgentEvent(event: Record<string, unknown>): void {
    const type = typeof event['type'] === 'string' ? event['type'] : ''
    if (!type.startsWith('agent:')) return
    // 任务启动 / 轮次 / 消息 / 完成 / 用户停止都是真实活动。
    this.lastActivityAt = this.now()
    if (type === 'agent:done') {
      // 自动演化任务结束时由宿主验证结果并推进演化生命周期，不依赖下一次反思。
      void this.settleEvolutionExecution(event)
    }
    if (type === 'agent:stopped') {
      // 用户主动停止任务时，不让正在进行的自主反思继续消耗或落盘。
      this.activeAbort?.abort()
    }
  }

  /**
   * 自动演化任务的宿主收尾：
   * - 只有任务完成且运行时验收为 verified 才提交候选分支并标记成功；
   * - 未验证、失败、停止或提交失败都记录失败原因，保留工作树现场；
   * - 只处理调度器自己记录的 taskId，不接受模型自述。
   */
  private async settleEvolutionExecution(event: Record<string, unknown>): Promise<void> {
    const taskId = typeof event['taskId'] === 'string' ? event['taskId'] : ''
    if (!taskId) return
    const now = this.now()
    const schedulerState = this.loadState(now)
    let found:
      | { agentId: string; execution: NonNullable<ReflectionAgentState['lastExecution']> }
      | undefined
    for (const [agentId, agentState] of Object.entries(schedulerState.agents)) {
      const execution = agentState.lastExecution
      if (
        execution &&
        execution.taskId === taskId &&
        execution.evolutionId &&
        execution.settledAt === undefined
      ) {
        found = { agentId, execution }
        break
      }
    }
    if (!found) return
    const { agentId, execution } = found
    const evolutionId = execution.evolutionId
    if (!evolutionId) return
    const status = typeof event['status'] === 'string' ? event['status'] : ''
    const rawVerification = event['verification']
    const verification =
      rawVerification && typeof rawVerification === 'object' && !Array.isArray(rawVerification)
        ? (rawVerification as Record<string, unknown>)
        : undefined
    const verificationStatus =
      typeof verification?.['status'] === 'string' ? verification['status'] : 'unknown'
    const verificationSummary =
      typeof verification?.['summary'] === 'string' ? verification['summary'].slice(0, 400) : ''
    const verified = status === 'done' && verificationStatus === 'verified'

    let candidate:
      | {
          commit?: string
          branch?: string
          worktree?: string
          expectedChange?: string
          build?: string
          installPath?: string
        }
      | undefined
    let failureReason: string | undefined
    let kernelSlotId: string | undefined
    let hostVerification = verificationSummary
    if (execution.kernel === true) {
      if (status === 'done') {
        try {
          const { kernelManager } = await import('../kernel/manager')
          const built = await kernelManager().build()
          if (!built.ok || !built.slotId) {
            failureReason = `内核构建 / 验证失败（${built.stage}）：${built.reason ?? '未知原因'}`
          } else {
            kernelSlotId = built.slotId
            candidate = {
              build: built.slotId,
              ...(execution.root ? { worktree: execution.root } : {}),
              ...(execution.title ? { expectedChange: execution.title } : {})
            }
            hostVerification = `受管内核源码已由应用自身编译、测试并签名：${built.slotId}${
              built.tests ? `（${built.tests.passed}/${built.tests.total} 测试通过）` : ''
            }`
          }
        } catch (err) {
          failureReason = `内核构建 / 验证失败：${err instanceof Error ? err.message : String(err)}`
        }
      } else {
        const summary = typeof event['summary'] === 'string' ? event['summary'].slice(0, 300) : ''
        failureReason = `内核演化任务未成功完成（${status || 'unknown'}）${summary ? `：${summary}` : ''}`
      }
    } else if (verified) {
      try {
        if (!execution.root) throw new Error('缺少演化工作树位置，无法确认并提交候选改动')
        const committed = this.commitEvolutionCandidate(
          execution.root,
          execution.title ?? evolutionId
        )
        candidate = {
          commit: committed.commit,
          ...(committed.branch ? { branch: committed.branch } : {}),
          worktree: execution.root,
          ...(execution.title ? { expectedChange: execution.title } : {})
        }
      } catch (err) {
        failureReason = `宿主提交候选失败：${err instanceof Error ? err.message : String(err)}`
      }
    } else {
      const summary = typeof event['summary'] === 'string' ? event['summary'].slice(0, 300) : ''
      failureReason =
        status === 'done'
          ? `任务完成但没有可机检的验收结果（verification=${verificationStatus}）：本次改动不提交`
          : `演化任务未成功完成（${status || 'unknown'}）${summary ? `：${summary}` : ''}`
    }

    try {
      const manager = new EvolutionManager({
        store: this.stateStore(agentId),
        clock: () => this.now()
      })
      if (candidate) {
        manager.completeEvolution(evolutionId, {
          ok: true,
          verification:
            execution.kernel === true
              ? `宿主验证通过：${hostVerification || '内核构建与测试通过'}`
              : `宿主验证通过${hostVerification ? `：${hostVerification}` : ''}`,
          candidate
        })
      } else {
        manager.completeEvolution(evolutionId, {
          ok: false,
          failureReason: failureReason ?? '演化结果未通过宿主验证'
        })
      }
      execution.settledAt = now
      if (!candidate && failureReason) execution.reason = failureReason
      this.saveState(schedulerState)
      if (candidate && execution.kernel === true) {
        // 内核候选已经由应用自身构建并签名。默认只留下版本槽等待用户 / 下次对话决定
        // 是否激活；只有用户显式开启 autoUpdate 时才自动切换并重启。
        if (kernelSlotId && this.readSettings().autoUpdate) {
          void import('../kernel/manager')
            .then((module) => module.kernelManager().activate(kernelSlotId))
            .then((result) => {
              if (!result.ok) this.log('[知了] 内核候选自动激活失败', result.reason)
            })
            .catch((err) => this.log('[知了] 内核候选自动激活失败', err))
        }
      } else if (candidate) {
        // 用户显式开启「自动完成自我更新」时，宿主才继续合并 / 自签名构建 / 更新；
        // 默认只留下候选，等用户在设置页审查。失败只记宿主记录，不影响演化结果。
        void import('./self-update')
          .then((module) => module.maybeAutoSelfUpdate(agentId, evolutionId))
          .catch((err) => this.log('[知了] 自动自我更新失败', err))
      }
    } catch (err) {
      this.log('[知了] 收尾自动演化任务失败', err)
    }
  }

  /** 只在已验证的演化工作树里提交改动；不推送、不覆盖用户当前工作区。 */
  private commitEvolutionCandidate(
    root: string,
    title: string
  ): { commit: string; branch?: string } {
    if (!fs.existsSync(path.join(root, '.git'))) {
      throw new Error(`演化工作树没有 .git：${root}`)
    }
    const git = (args: string[]): string =>
      execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    const gitDir = git(['rev-parse', '--absolute-git-dir'])
    const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
    if (!gitDir || !commonDir || gitDir === commonDir) {
      throw new Error('候选目录不是独立工作树，拒绝自动提交')
    }
    const status = git(['status', '--porcelain'])
    if (!status) throw new Error('工作树没有任何改动，不能作为候选版本')
    git(['add', '-A'])
    git(['commit', '-m', `zhiliao: 自主演化 ${title}`.slice(0, 200)])
    const commit = git(['rev-parse', 'HEAD'])
    const branch = git(['branch', '--show-current'])
    if (!commit) throw new Error('提交后无法读取候选提交')
    return { commit, ...(branch ? { branch } : {}) }
  }

  private readSettings(): SelfEvolutionSettings {
    try {
      const raw = this.deps.getSettings ? this.deps.getSettings() : getSettings().selfEvolution
      return sanitizeSettings(raw)
    } catch (err) {
      this.log('[知了] 读取自主演化设置失败', err)
      return { ...FALLBACK_SETTINGS }
    }
  }

  private listAgentIds(): string[] {
    try {
      const ids = this.deps.listAgentIds
        ? this.deps.listAgentIds()
        : listAgents().map((agent) => agent.id)
      const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()))]
      return unique
    } catch (err) {
      this.log('[知了] 读取智能体身份失败', err)
      return []
    }
  }

  private stateStore(agentId: string): SelfStateStore {
    return this.deps.stateStore ? this.deps.stateStore(agentId) : desktopSelfStore(agentId)
  }

  private ensureState(agentId: string): SelfStateDocument | undefined {
    if (this.deps.ensureState) return this.deps.ensureState(agentId)
    return ensureDesktopSelfState(agentId)
  }

  private hasBusyForegroundTasks(): boolean {
    if (this.deps.listTasks) {
      try {
        return this.deps.listTasks().some((task) => BUSY_TASK_STATUSES.has(String(task.status ?? '')))
      } catch (err) {
        // 无法确认空闲时按忙碌处理，宁可错过一次反思。
        this.log('[知了] 读取任务状态失败，按忙碌处理', err)
        return true
      }
    }
    try {
      return agentRuntime
        .listTasks()
        .some((task) => BUSY_TASK_STATUSES.has(String(task.status ?? '')))
    } catch (err) {
      this.log('[知了] 读取任务状态失败，按忙碌处理', err)
      return true
    }
  }

  private loadState(now: number): ReflectionSchedulerState {
    let raw: unknown
    try {
      raw = this.deps.readState
        ? this.deps.readState()
        : readDataJson<unknown>(REFLECTION_STATE_FILE, {})
    } catch (err) {
      this.log('[知了] 读取反思调度状态失败，使用空状态', err)
      raw = undefined
    }
    return normalizeReflectionSchedulerState(raw, now)
  }

  private saveState(state: ReflectionSchedulerState): void {
    try {
      if (this.deps.writeState) this.deps.writeState(state)
      else writeDataJson(REFLECTION_STATE_FILE, state)
    } catch (err) {
      this.log('[知了] 写入反思调度状态失败', err)
    }
  }

  private recordSelfReflection(
    agentId: string,
    input: {
      summary: string
      corrections: Array<{ target: string; correction: string }>
      at: number
      trigger?: string
    }
  ): void {
    try {
      if (this.deps.recordSelfReflection) this.deps.recordSelfReflection(agentId, input)
      else recordDesktopSelfReflection(agentId, input)
    } catch (err) {
      this.log('[知了] 写入反思记录失败', err)
    }
  }

  /** 把“需要用户回答的问题”投递到收件箱，而不是只留在调度状态里。 */
  private publishQuestion(
    agentId: string,
    ask: { question: string; why: string },
    at: number
  ): void {
    try {
      if (this.deps.publishQuestion) {
        this.deps.publishQuestion(agentId, { ...ask, at })
        return
      }
      const digest = crypto
        .createHash('sha1')
        .update(`${agentId}\n${ask.question}`)
        .digest('hex')
        .slice(0, 16)
      void import('../proactive/inbox-feed')
        .then(({ pushInboxMessage }) => {
          const pushed = pushInboxMessage({
            title: '知了想问你一个问题',
            summary: ask.question,
            reason: ask.why,
            source: 'self-reflection',
            sourceName: '知了 · 自我反思',
            priority: 'normal',
            dedupeKey: `self-reflection-question:${agentId}:${digest}`,
            agentId
          })
          if (!pushed.ok) {
            this.log('[知了] 反思提问写入收件箱失败', pushed.error)
          }
        })
        .catch((err) => {
          this.log('[知了] 反思提问写入收件箱失败', err)
        })
    } catch (err) {
      this.log('[知了] 反思提问写入收件箱失败', err)
    }
  }

  private async invokeModel(input: ReflectionModelInput): Promise<string> {
    const method = this.deps.callModel ?? defaultCallModel
    if (input.signal.aborted) throw new Error('反思模型调用已取消')
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('反思模型调用超时或已取消'))
      input.signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([method(input), aborted])
    } finally {
      if (onAbort) input.signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * 一次 tick：读取设置 -> 检查空闲 -> 逐个身份评估触发 -> 预算 -> 有边界反思 -> 落盘。
   * 永远不向调用方抛出模型 / 外部错误。
   */
  async tick(): Promise<ReflectionTickResult> {
    if (this.busy) return { ran: false, modelCalls: 0, reason: '上一次反思尚未结束', reflections: [] }
    const now = this.now()
    const settings = this.readSettings()
    if (!settings.enabled) {
      return { ran: false, modelCalls: 0, reason: '自主演化已关闭', reflections: [] }
    }
    const idleMs = Math.max(0, settings.idleMinutes) * 60_000
    if (this.deps.isIdle) {
      if (!this.deps.isIdle(now, idleMs)) {
        return { ran: false, modelCalls: 0, reason: '当前不空闲', reflections: [] }
      }
    } else {
      if (this.hasBusyForegroundTasks()) {
        // 有前台任务时把“真实活动”刷新到现在，任务结束后重新等待空闲阈值。
        this.lastActivityAt = now
        return {
          ran: false,
          modelCalls: 0,
          reason: '有前台任务正在运行 / 等待 / 排队',
          reflections: []
        }
      }
      if (now - this.lastActivityAt < idleMs) {
        return { ran: false, modelCalls: 0, reason: '尚未达到空闲阈值', reflections: [] }
      }
    }
    this.busy = true
    const reflections: ReflectionAttemptRecord[] = []
    let modelCalls = 0
    let reason: string | undefined
    try {
      for (const agentId of this.listAgentIds()) {
        const result = await this.reflectForAgent(agentId, now, settings)
        if (result.modelCalled) modelCalls += 1
        if (result.record) reflections.push(result.record)
        if (!result.modelCalled && result.reason) reason = result.reason
      }
    } catch (err) {
      // 防御性兜底：未预期错误同样不能到达主进程。
      this.log('[知了] 自主反思调度异常', err)
      reason = err instanceof Error ? err.message : String(err)
    } finally {
      this.busy = false
    }
    return {
      ran: modelCalls > 0,
      modelCalls,
      ...(reason && !reflections.length ? { reason } : {}),
      reflections
    }
  }

  /**
   * 设置页 / 宿主手动请求一次立即反思。不等待空闲阈值、也不要求自动反思开关打开，
   * 但仍走与自动反思完全相同的执行路径：最短间隔、每日模型调用预算、运行中任务检查、
   * 模型配置 / 权限错误、记录与计数都不会绕过。
   */
  async triggerNow(agentIdInput?: string): Promise<ReflectionTickResult> {
    if (this.busy) return { ran: false, modelCalls: 0, reason: '上一次反思尚未结束', reflections: [] }
    const now = this.now()
    const settings = this.readSettings()
    if (this.hasBusyForegroundTasks()) {
      return {
        ran: false,
        modelCalls: 0,
        reason: '有前台任务正在运行 / 等待 / 排队，暂时不能反思',
        reflections: []
      }
    }
    const allAgents = this.listAgentIds()
    const agents = agentIdInput ? allAgents.filter((id) => id === agentIdInput) : allAgents
    if (!agents.length) return { ran: false, modelCalls: 0, reason: '没有可反思的身份', reflections: [] }
    this.busy = true
    const reflections: ReflectionAttemptRecord[] = []
    let modelCalls = 0
    let reason: string | undefined
    try {
      for (const agentId of agents) {
        const result = await this.reflectForAgent(agentId, now, settings, true)
        if (result.modelCalled) modelCalls += 1
        if (result.record) reflections.push(result.record)
        if (!result.modelCalled && result.reason) reason = result.reason
      }
    } catch (err) {
      this.log('[知了] 手动反思异常', err)
      reason = err instanceof Error ? err.message : String(err)
    } finally {
      this.busy = false
    }
    return {
      ran: modelCalls > 0,
      modelCalls,
      ...(reason && !reflections.length ? { reason } : {}),
      reflections
    }
  }

  private async reflectForAgent(
    agentId: string,
    now: number,
    settings: SelfEvolutionSettings,
    manual = false
  ): Promise<ReflectionForAgentResult> {
    const store = this.stateStore(agentId)
    let document: SelfStateDocument
    try {
      const read = store.read()
      if (read.ok) {
        document = read.state
      } else if (read.code === 'missing') {
        const ensured = this.ensureState(agentId)
        if (!ensured) return { modelCalled: false, reason: '连续自我状态不可用' }
        document = ensured
      } else {
        return { modelCalled: false, reason: `连续自我状态不可读：${read.message}` }
      }
    } catch (err) {
      this.log('[知了] 读取连续自我失败', err)
      return { modelCalled: false, reason: '读取连续自我失败' }
    }

    const schedulerState = this.loadState(now)
    const agentState = schedulerState.agents[agentId] ?? emptyAgentState()
    schedulerState.agents[agentId] = agentState

    const minIntervalMs = Math.max(0, settings.minIntervalMinutes) * 60_000
    if (
      agentState.lastAttemptAt !== undefined &&
      now - agentState.lastAttemptAt < Math.max(minIntervalMs, FAILURE_RETRY_GAP_MS)
    ) {
      return { modelCalled: false, reason: '未到最短反思间隔' }
    }

    const latestModel = document.selfModelHistory.at(-1)?.model
    const lastCompleted = document.lastCompleted
    const completedAction =
      lastCompleted &&
      (agentState.lastReflectionAt === undefined || lastCompleted.at > agentState.lastReflectionAt)
        ? {
            ...(lastCompleted.taskId ? { taskId: lastCompleted.taskId } : {}),
            summary: lastCompleted.summary ?? '最近完成了一项任务（没有摘要）',
            at: lastCompleted.at
          }
        : undefined
    const idleSinceLastReflectionMs =
      agentState.lastReflectionAt !== undefined
        ? Math.max(0, now - agentState.lastReflectionAt)
        : Math.max(0, now - this.lastActivityAt)

    const triggers = evaluateReflectionFromState(document, {
      ...(latestModel
        ? {
            model: {
              capabilities: latestModel.capabilities.map((capability) => ({
                id: capability.id,
                name: capability.name,
                kind: capability.kind,
                state: {
                  available: capability.state.available,
                  authorized: capability.state.authorized,
                  verified: capability.state.verified,
                  degraded: capability.state.degraded
                }
              })),
              unknowns: latestModel.unknowns,
              state: {
                commitments: document.commitments.map((commitment) => ({
                  id: commitment.id,
                  title: commitment.title,
                  status: commitment.status
                })),
                recentFailures: latestModel.state.recentFailures.map((failure) => ({
                  ...(failure.message ? { message: failure.message } : {}),
                  ...(failure.name ? { name: failure.name } : {}),
                  ...(failure.capabilityId ? { capabilityId: failure.capabilityId } : {}),
                  ...(failure.taskId ? { taskId: failure.taskId } : {}),
                  at: failure.at,
                  ...(failure.code ? { code: failure.code } : {})
                }))
              }
            }
          }
        : {}),
      ...(completedAction ? { completedAction } : {}),
      idleSinceLastReflectionMs,
      idleThresholdMs: settings.idleMinutes * 60_000,
      now
    })

    let modelTriggers = triggers.filter((trigger) => trigger.requiresModel)
    if (manual) {
      // 手动触发也必须形成可核对的事实依据，不绕过模型、预算或权限检查。
      modelTriggers = [
        {
          kind: 'manual',
          reason: '用户从设置页手动请求立即反思一次',
          evidence: [{ kind: 'manual', summary: '用户显式请求立即反思', at: now }],
          requiresModel: true,
          severity: 'high'
        },
        ...modelTriggers
      ]
    }
    if (!modelTriggers.length) {
      // 纯事实变化（例如刚完成任务）由宿主自我模型记录，不需要调用模型。
      return { modelCalled: false, reason: '只有事实变化，不需要模型' }
    }
    const trigger = pickTrigger(modelTriggers)

    const remainingBudget = Math.max(
      0,
      settings.maxReflectionsPerDay - schedulerState.modelCallsToday
    )
    const recentReflections = schedulerState.recentModelCalls.filter(
      (at) => at > now - 60 * 60_000
    )
    const budget: ReflectionBudget = {
      maxPerHour: Math.max(1, settings.maxReflectionsPerDay),
      modelCallsRemaining: remainingBudget,
      ...(agentState.lastReflectionAt !== undefined
        ? { lastReflectionAt: agentState.lastReflectionAt }
        : {}),
      recentReflections,
      maxDurationMs: finiteNumber(this.deps.modelTimeoutMs, DEFAULT_MODEL_TIMEOUT_MS)
    }
    const decision = canStartReflection(budget, now)
    if (!decision.allowed) {
      return { modelCalled: false, reason: decision.reason }
    }

    const system = REFLECTION_SYSTEM_PROMPT
    let management: SelfManagementFacts | undefined
    try {
      const readManagement = this.deps.readSelfManagementFacts ?? readSelfManagementFacts
      management = await readManagement(agentId)
    } catch (err) {
      this.log('[知了] 读取自主管理事实失败（本次反思不提供扩展清单）', err)
    }
    const user = buildModelInput({
      agentId,
      document,
      triggers,
      now,
      ...(management ? { management } : {}),
      autoExecute: settings.autoExecute,
      autoUpdate: settings.autoUpdate
    })
    const controller = new AbortController()
    this.activeAbort = controller
    const timeout = setTimeout(
      () => controller.abort(),
      Math.max(1_000, finiteNumber(this.deps.modelTimeoutMs, DEFAULT_MODEL_TIMEOUT_MS))
    )
    timeout.unref?.()
    let modelInvoked = false
    let parsed: ParsedReflection | undefined
    try {
      const result = await runReflection({
        trigger,
        state: document,
        budget,
        now,
        reflect: async (context) => {
          modelInvoked = true
          const text = await this.invokeModel({
            agentId,
            system,
            user,
            signal: controller.signal,
            trigger: context.trigger,
            budget: context.budget,
            state: context.state
          })
          parsed = parseReflectionOutput(text)
          if (parsed.warnings.length) {
            this.log('[知了] 自主反思结果有被忽略的字段', parsed.warnings.join('；'))
          }
          return outcomeFromParsed(parsed, trigger, now).outcome
        }
      })
      if (modelInvoked) {
        schedulerState.modelCallsToday += 1
        schedulerState.recentModelCalls.push(now)
        agentState.totalAttempts += 1
        agentState.lastAttemptAt = now
      }
      if (!result.ran) {
        this.saveState(schedulerState)
        return { modelCalled: modelInvoked, reason: result.reason }
      }

      const manager = new EvolutionManager({ store, clock: () => this.now() })
      manager.recordReflection(result)

      // 内核只把一条 new-intent 作为本次结果；模型给出的其余意图在这里补记。
      if (parsed) {
        const extras =
          result.outcome?.kind === 'new-intent'
            ? parsed.newIntents.slice(1)
            : parsed.newIntents
        for (const extra of extras) {
          if (result.evolution && extra.title === result.evolution.title) continue
          const evidence: ReflectionEvidence[] = [
            { kind: 'reflection', summary: trigger.reason, at: now },
            ...trigger.evidence.slice(0, 4).map((item) => ({
              kind: item.kind,
              summary: clip(item.summary, 300),
              ...(item.at !== undefined ? { at: item.at } : {})
            }))
          ]
          const revision = document.selfModelHistory.at(-1)?.revision
          try {
            manager.proposeIntent({
              title: extra.title,
              ...(extra.description ? { description: extra.description } : {}),
              evidence,
              trigger: trigger.kind,
              ...(extra.rung !== undefined ? { rung: extra.rung } : {}),
              ...(extra.priority !== undefined ? { priority: extra.priority } : {}),
              ...(revision !== undefined ? { basedOnRevision: revision } : {})
            })
          } catch (err) {
            this.log('[知了] 写入额外意图失败', err)
          }
        }
      }

      const summary = summarizeReflection(result, trigger, parsed)
      agentState.totalReflections += 1
      agentState.lastReflectionAt = now
      agentState.lastOutcome = result.outcome?.kind
      agentState.lastSummary = summary
      agentState.lastTrigger = trigger.kind
      if (parsed?.askUser) {
        agentState.lastQuestion = parsed.askUser.question
        this.publishQuestion(
          agentId,
          {
            question: parsed.askUser.question,
            why: parsed.askUser.why || '模型无法从现有事实判断'
          },
          now
        )
      }
      // 自我认识更新作为待核对的记录保存，不在没有验证时改写能力事实。
      this.recordSelfReflection(agentId, {
        summary,
        corrections: parsed?.updates ?? [],
        at: now,
        trigger: trigger.kind
      })

      // 自主管理动作只在用户显式开启自动执行后运行；目标归属与动作范围由
      // self-management 再严格校验（不自主启用、不处理用户安装的扩展 / 能力包）。
      if (parsed?.selfActions.length) {
        const current = this.readSettings()
        if (!current.enabled || !current.autoExecute) {
          agentState.lastSelfActions = {
            at: now,
            autoExecute: false,
            actions: parsed.selfActions.map((action) => ({
              action: action.action,
              ...(action.target ? { target: action.target } : {}),
              ok: false,
              at: now,
              reason: action.reason,
              detail: current.enabled
                ? '自动执行已关闭，只记录自主管理提案'
                : '自主演化已关闭，只记录自主管理提案'
            }))
          }
        } else {
          try {
            const execute =
              this.deps.executeSelfManagementActions ?? executeSelfManagementActions
            const actions = await execute(agentId, parsed.selfActions)
            agentState.lastSelfActions = { at: now, autoExecute: true, actions }
            for (const action of actions) {
              if (!action.ok) {
                this.log(
                  `[知了] 自主管理动作未完成：${action.action} ${action.target ?? ''} ${action.detail ?? ''}`
                )
              }
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            agentState.lastSelfActions = {
              at: now,
              autoExecute: true,
              actions: parsed.selfActions.map((action) => ({
                action: action.action,
                ...(action.target ? { target: action.target } : {}),
                ok: false,
                at: now,
                reason: action.reason,
                detail: `自主管理动作执行失败：${message}`
              }))
            }
            this.log('[知了] 自主管理动作执行失败', err)
          }
        }
      }

      // 自动执行只针对第 4–6 层代码类演化，并且必须重新读取设置，防止反思期间被关闭。
      if (parsed?.evolution && result.evolution && result.evolution.rung >= 4) {
        const current = this.readSettings()
        if (!current.enabled) {
          agentState.lastExecution = {
            at: now,
            ok: false,
            reason: '反思完成后自主演化已被关闭，只记录演化目标',
            evolutionId: result.evolution.id
          }
        } else if (!current.autoExecute) {
          agentState.lastExecution = {
            at: now,
            ok: false,
            reason: '自动执行已关闭，只记录演化目标',
            evolutionId: result.evolution.id
          }
        } else {
          const proposal: EvolutionProposal = {
            kind: 'evolution',
            agentId,
            title: result.evolution.title,
            ...(parsed.evolution.reason ? { reason: parsed.evolution.reason } : {}),
            rung: result.evolution.rung,
            need: parsed.evolution.need,
            ...(result.evolution.expectedEffect
              ? { expectedEffect: result.evolution.expectedEffect }
              : {}),
            ...(result.evolution.cost ? { cost: result.evolution.cost } : {}),
            ...(result.evolution.risk ? { risk: result.evolution.risk } : {}),
            acceptanceCriteria: [...result.evolution.acceptanceCriteria],
            ...(result.intent?.id ? { intentId: result.intent.id } : {}),
            evolutionId: result.evolution.id
          }
          const execute =
            this.deps.executeProposal ??
            ((candidate, context) =>
              defaultExecuteProposal(candidate, context, (id, item) =>
                this.deps.resolveWorkspace
                  ? this.deps.resolveWorkspace(id, item)
                  : defaultResolveWorkspace(id)
              ))
          try {
            const execution = await execute(proposal, {
              agentId,
              ...(result.intent?.id ? { intentId: result.intent.id } : {}),
              evolutionId: result.evolution.id
            })
            if (execution.ok) {
              // 自生长闭环会自己开始并结算演化目标；只有仍需外部任务执行的
              // 第 5–6 层目标在这里标记为执行中。
              const latest = manager.get(result.evolution.id)
              if (
                latest &&
                latest.status !== 'succeeded' &&
                latest.status !== 'failed' &&
                latest.status !== 'abandoned'
              ) {
                try {
                  manager.startEvolution(result.evolution.id)
                } catch (err) {
                  this.log('[知了] 标记演化目标为执行中失败', err)
                }
              }
              agentState.lastExecution = {
                at: now,
                ok: true,
                ...(execution.taskId ? { taskId: execution.taskId } : {}),
                evolutionId: result.evolution.id,
                title: result.evolution.title,
                ...(execution.root ? { root: execution.root } : {}),
                ...(execution.kernel === true ? { kernel: true } : {})
              }
            } else {
              agentState.lastExecution = {
                at: now,
                ok: false,
                reason: execution.reason ?? '执行器未受理',
                evolutionId: result.evolution.id
              }
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            agentState.lastExecution = {
              at: now,
              ok: false,
              reason: message,
              evolutionId: result.evolution.id
            }
            this.log('[知了] 自动执行演化提案失败，保留演化目标', err)
          }
        }
      }

      this.saveState(schedulerState)
      return {
        modelCalled: modelInvoked,
        record: {
          agentId,
          trigger: trigger.kind,
          ...(result.outcome?.kind ? { outcome: result.outcome.kind } : {}),
          summary,
          ...(result.intent?.id ? { intentId: result.intent.id } : {}),
          ...(result.evolution?.id ? { evolutionId: result.evolution.id } : {})
        }
      }
    } catch (err) {
      // 模型失败 / 非 JSON / 持久化异常：只记录 lastError 与日志，不抛出、不改写自我模型。
      const message = err instanceof Error ? err.message : String(err)
      if (modelInvoked) {
        schedulerState.modelCallsToday += 1
        schedulerState.recentModelCalls.push(now)
        agentState.totalAttempts += 1
      }
      agentState.lastAttemptAt = now
      agentState.lastError = clip(message, 600)
      agentState.lastErrorAt = now
      this.saveState(schedulerState)
      this.log('[知了] 自主反思失败（已记录，稍后按间隔重试）', err)
      return { modelCalled: modelInvoked, reason: `反思失败：${message}` }
    } finally {
      clearTimeout(timeout)
      if (this.activeAbort === controller) this.activeAbort = undefined
    }
  }
}

/** app 内共享的单例；index.ts 在 ready 时启动、退出时停止。 */
export const selfReflectionScheduler = new SelfReflectionScheduler()
