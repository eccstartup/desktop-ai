/**
 * 桌面宿主的可执行扩展自生长。
 *
 * 与默认最小运行时共用内核的 runExtensionGrowth：能力缺口 / 第 4 层演化
 * → 模型写候选 → 宿主工作区写入 → 隔离验证 → 安装 → 在预授权范围内启用。
 * 桌面策略不自动授予新增权限；缺权限时停下并记录，用户在「可执行扩展」里
 * 批准启用后，再用运行时真实状态结算演化目标。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  ExecutableExtensionGrowthCandidateView,
  ExecutableExtensionGrowthRecordView,
  ExecutableExtensionGrowthResultView,
  ExecutableExtensionGrowthSnapshot
} from '../../shared/api'
import { streamModel, type ModelMessage } from '../agent/model'
import { resolveModelRole } from '../config/models'
import { dataPath } from '../store'
import { desktopSelfStore, ensureDesktopSelfState } from '../self/desktop-self'
import {
  EvolutionManager,
  buildExtensionAcquisitionPlan,
  type SelfEvolutionRecord
} from '../../../vendor/zhiliao-core/src/self/index'
import {
  createModelExtensionAuthor,
  reconcileExtensionGrowthApproval,
  runExtensionGrowth,
  type ExtensionAuthor,
  type ExtensionIntegrationResult
} from '../../../vendor/zhiliao-core/src/runtime/index'
import type { HandPermissionScope } from '../../../vendor/zhiliao-core/src/extensions/types'
import type { Model as CoreModel } from '../../../vendor/zhiliao-core/src/session'
import {
  desktopExtensionRuntime,
  ensureDesktopExtensions,
  normalizeExtensionAgentId,
  recordDesktopExtensionSource
} from './service'
import {
  beginGrowthModelCall,
  finishGrowthModelCall,
  growthModelUsageForRecord
} from './budget'

const GROWTH_HISTORY_VERSION = 1
const MAX_GROWTH_RECORDS = 30
const TERMINAL_EVOLUTION_STATUSES = new Set(['succeeded', 'failed', 'abandoned', 'rejected'])
const activeGrowthAgents = new Set<string>()

function growthHistoryPath(agentId: string): string {
  return dataPath('extensions', agentId, 'growth-history.json')
}

function readGrowthRecords(agentId: string): ExecutableExtensionGrowthRecordView[] {
  try {
    const raw = JSON.parse(fs.readFileSync(growthHistoryPath(agentId), 'utf8')) as {
      version?: unknown
      records?: unknown
    }
    if (raw.version !== GROWTH_HISTORY_VERSION || !Array.isArray(raw.records)) return []
    return (raw.records as ExecutableExtensionGrowthRecordView[])
      .filter((record) => record && typeof record.id === 'string' && typeof record.at === 'number')
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_GROWTH_RECORDS)
  } catch {
    return []
  }
}

function writeGrowthRecords(agentId: string, records: ExecutableExtensionGrowthRecordView[]): void {
  const file = growthHistoryPath(agentId)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(
    temporary,
    JSON.stringify({ version: GROWTH_HISTORY_VERSION, records: records.slice(0, MAX_GROWTH_RECORDS) }, null, 2),
    { mode: 0o600 }
  )
  fs.renameSync(temporary, file)
}

function upsertGrowthRecord(agentId: string, record: ExecutableExtensionGrowthRecordView): void {
  const others = readGrowthRecords(agentId).filter((item) => item.id !== record.id)
  writeGrowthRecords(agentId, [record, ...others])
}

function permissionView(
  scopes: HandPermissionScope[] | undefined
): Array<{ kind: string; scope: string; access: string; required: boolean; description?: string }> {
  return (scopes ?? []).map((scope) => ({
    kind: scope.kind,
    scope: scope.scope,
    access: scope.access,
    required: scope.required === true,
    ...(scope.description ? { description: scope.description } : {})
  }))
}

function integrationView(
  integration:
    | {
        ran: boolean
        ok: boolean
        verifiedAt: number
        checks: Array<{ name: string; tool: string; ok: boolean; message: string }>
        errors: string[]
        unverified: string[]
      }
    | undefined
):
  | {
      ran: boolean
      ok: boolean
      at: number
      checks: Array<{ name: string; tool: string; ok: boolean; message: string }>
      errors: string[]
      unverified: string[]
    }
  | undefined {
  if (!integration) return undefined
  return {
    ran: integration.ran,
    ok: integration.ok,
    at: integration.verifiedAt,
    checks: integration.checks.map((check) => ({
      name: check.name,
      tool: check.tool,
      ok: check.ok,
      message: check.message
    })),
    errors: [...integration.errors],
    unverified: [...integration.unverified]
  }
}

function verificationChecks(
  verification: { checks?: Array<{ name: string; ok: boolean; message: string }> } | undefined
): Array<{ name: string; ok: boolean; message: string }> {
  return (verification?.checks ?? []).map((check) => ({
    name: check.name,
    ok: check.ok,
    message: check.message
  }))
}

function growthCandidates(agentId: string): ExecutableExtensionGrowthCandidateView[] {
  const store = desktopSelfStore(agentId)
  if (!store.exists()) return []
  const read = store.read()
  if (!read.ok) return []
  return read.state.evolutions
    .filter(
      (evolution) =>
        evolution.rung === 4 && !TERMINAL_EVOLUTION_STATUSES.has(evolution.status)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20)
    .map((evolution) => ({
      id: evolution.id,
      title: evolution.title,
      status: evolution.status,
      rung: evolution.rung,
      attempts: evolution.attempts,
      ...(evolution.description ? { description: evolution.description } : {}),
      ...(evolution.expectedEffect ? { expectedEffect: evolution.expectedEffect } : {}),
      acceptanceCriteria: [...evolution.acceptanceCriteria],
      ...(evolution.pendingApproval ? { pendingApproval: { ...evolution.pendingApproval } } : {})
    }))
}

/** 供设置页与调度器读取：最近获取记录 + 仍未结束的第 4 层演化目标。 */
export function listDesktopExtensionGrowth(agentIdInput?: string): ExecutableExtensionGrowthSnapshot {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  return {
    records: readGrowthRecords(agentId),
    candidates: growthCandidates(agentId)
  }
}

/** 把桌面当前的「总结」模型角色适配成内核作者需要的模型调用签名。 */
function desktopExtensionAuthorModel(): CoreModel {
  const role = resolveModelRole('summary')
  if (role.requiresApiKey && !role.apiKey.trim()) {
    throw new Error('没有为扩展获取配置可用的模型或密钥')
  }
  return async (messages, tools, signal) => {
    const result = await streamModel({
      apiKey: role.apiKey,
      baseUrl: role.baseUrl,
      model: role.modelId,
      messages: messages as unknown as ModelMessage[],
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      })),
      signal,
      headers: role.headers,
      pricing: role.pricing,
      chatPath: role.chatPath,
      connection: role.connection,
      thinkingStyle: role.thinkingStyle,
      extraBody: role.extraBody,
      temperature: role.temperature,
      omitTemperature: role.omitTemperature,
      reasoningEffort: role.reasoningEffort,
      allowNativeFallback: false
    })
    return {
      text: result.text,
      toolCalls: result.toolCalls,
      ...(result.usage ? { usage: result.usage } : {})
    }
  }
}

/** 给扩展作者模型套上独立预算：调用前检查并占配额，返回后记录 usage。 */
function trackedExtensionAuthorModel(base: CoreModel, agentId: string, recordId: string): CoreModel {
  return async (messages, tools, signal) => {
    const began = beginGrowthModelCall(agentId, recordId)
    if (!began.ok || !began.entryId) throw new Error(began.reason ?? '扩展获取模型预算已用完')
    try {
      const result = await base(messages, tools, signal)
      finishGrowthModelCall(agentId, began.entryId, result.usage)
      return result
    } catch (err) {
      finishGrowthModelCall(
        agentId,
        began.entryId,
        undefined,
        err instanceof Error ? err.message : String(err)
      )
      throw err
    }
  }
}

/** 通知设置页与运行中任务：扩展的真实状态变了。 */
async function notifyExtensionGrowthChanged(): Promise<void> {
  try {
    const [{ emitAll }, { agentRuntime }] = await Promise.all([
      import('../windows'),
      import('../agent/runtime')
    ])
    emitAll({ type: 'extensions:changed' })
    emitAll({ type: 'capability:changed' })
    agentRuntime.notifyCapabilityChanged('extension-growth')
  } catch {
    /* 无窗口宿主或测试环境不需要广播 */
  }
}

export interface DesktopExtensionGrowthOptions {
  /** 由反思形成的第 4 层演化目标；与 goal 二选一。 */
  evolutionId?: string
  /** 用户直接描述想获得的能力，由宿主建立一条第 4 层演化目标。 */
  goal?: string
  source?: 'auto' | 'manual'
  /** 测试 / 其它宿主可注入作者；默认使用当前总结模型。 */
  author?: ExtensionAuthor
  signal?: AbortSignal
  /** 只有宿主 / 用户明确批准时才允许自动授予新增权限；桌面 IPC 不开放此参数。 */
  approveNewPermissions?: boolean
}

/**
 * 执行一次获得执行能力的演化。返回真实阶段结果，不抛出到调用方。
 * 桌面默认只自动启用预授权范围内的扩展；新增权限 / 凭据停在等待授权。
 */
export async function growDesktopExtension(
  agentIdInput: string | undefined,
  options: DesktopExtensionGrowthOptions = {}
): Promise<ExecutableExtensionGrowthResultView> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  if (activeGrowthAgents.has(agentId)) {
    return { ok: false, status: 'failed', reason: '这个身份已有一次扩展获取正在进行' }
  }
  activeGrowthAgents.add(agentId)
  try {
    return await runDesktopGrowth(agentId, options)
  } finally {
    activeGrowthAgents.delete(agentId)
  }
}

async function runDesktopGrowth(
  agentId: string,
  options: DesktopExtensionGrowthOptions
): Promise<ExecutableExtensionGrowthResultView> {
  const document = ensureDesktopSelfState(agentId)
  if (!document) {
    return { ok: false, status: 'failed', reason: '无法初始化连续自我状态' }
  }
  const store = desktopSelfStore(agentId)
  const manager = new EvolutionManager({ store })
  let evolution: SelfEvolutionRecord | undefined
  if (options.evolutionId) {
    evolution = manager.get(options.evolutionId)
    if (!evolution || evolution.rung !== 4) {
      return { ok: false, status: 'failed', reason: '找不到这条第 4 层演化目标' }
    }
  } else if (options.goal?.trim()) {
    const goal = options.goal.trim().slice(0, 2000)
    evolution = document.evolutions.find(
      (item) =>
        item.rung === 4 &&
        !TERMINAL_EVOLUTION_STATUSES.has(item.status) &&
        (item.expectedEffect === goal || item.description === goal)
    )
    if (!evolution) {
      const evidence = [
        { kind: 'user-request', summary: `用户要求获得能力：${goal.slice(0, 240)}` }
      ]
      const title = goal.split('\n')[0]!.slice(0, 80)
      const intent = manager.proposeIntent({
        title,
        description: goal,
        evidence,
        rung: 4,
        priority: 2,
        decidedBy: 'user'
      })
      evolution = manager.createEvolution({
        intentId: intent.id,
        title,
        description: goal,
        rung: 4,
        evidence,
        expectedEffect: goal,
        cost: '一次或多次模型调用与隔离验证',
        risk: '候选是外部执行代码；新增权限仍需用户批准',
        acceptanceCriteria: [
          `完成能力目标：${goal.slice(0, 200)}`,
          '候选通过结构、手脚一致性与隔离验证',
          '在宿主预授权范围内安装并启用'
        ],
        decidedBy: 'user',
        source: 'user-request'
      })
      manager.acceptIntent(intent.id)
    }
  } else {
    evolution = document.evolutions
      .filter(
        (item) =>
          item.rung === 4 &&
          !TERMINAL_EVOLUTION_STATUSES.has(item.status) &&
          !item.pendingApproval &&
          (item.status === 'proposed' || item.status === 'accepted' || item.status === 'executing')
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  }
  if (!evolution) {
    return { ok: false, status: 'failed', reason: '没有待获取的第 4 层演化目标' }
  }
  if (TERMINAL_EVOLUTION_STATUSES.has(evolution.status)) {
    return {
      ok: false,
      status: 'failed',
      evolutionId: evolution.id,
      reason: '这条演化目标已经结束'
    }
  }
  if (evolution.pendingApproval?.extensionId) {
    return {
      ok: false,
      status: 'needs-approval',
      evolutionId: evolution.id,
      extensionId: evolution.pendingApproval.extensionId,
      reason: '扩展已安装，正在等待授权；请在下面启用扩展'
    }
  }
  const planResult = buildExtensionAcquisitionPlan({ evolution })
  if (!planResult.ok) {
    return {
      ok: false,
      status: 'failed',
      evolutionId: evolution.id,
      reason: planResult.errors.join('；')
    }
  }
  const plan = planResult.plan
  const recordId = `growth_${crypto.randomUUID()}`
  const record: ExecutableExtensionGrowthRecordView = {
    id: recordId,
    at: Date.now(),
    source: options.source ?? 'manual',
    evolutionId: evolution.id,
    planId: plan.id,
    title: plan.title,
    goal: plan.goal,
    status: 'running',
    attempts: 0,
    errors: [],
    missing: [],
    checks: []
  }
  upsertGrowthRecord(agentId, record)
  await notifyExtensionGrowthChanged()
  try {
    const author =
      options.author ??
      createModelExtensionAuthor({
        model: trackedExtensionAuthorModel(desktopExtensionAuthorModel(), agentId, recordId),
        ...(options.signal ? { signal: options.signal } : {})
      })
    await ensureDesktopExtensions(agentId)
    const runtime = desktopExtensionRuntime(agentId)
    const result = await runExtensionGrowth({
      plan,
      runtime,
      author,
      evolution: { manager, id: evolution.id },
      approveNewPermissions: options.approveNewPermissions === true,
      ...(options.signal ? { signal: options.signal } : {})
    })
    const modelUsage = growthModelUsageForRecord(agentId, recordId)
    if (result.ok) {
      recordDesktopExtensionSource(agentId, result.extensionId, result.candidateDirectory)
      upsertGrowthRecord(agentId, {
        ...record,
        ...modelUsage,
        finishedAt: Date.now(),
        status: 'activated',
        attempts: result.attempts,
        extensionId: result.extensionId,
        version: result.version,
        candidateDirectory: result.candidateDirectory,
        checks: verificationChecks(result.verification),
        ...(integrationView(result.integration) ? { integration: integrationView(result.integration) } : {})
      })
      await notifyExtensionGrowthChanged()
      return {
        ok: true,
        status: 'activated',
        evolutionId: evolution.id,
        extensionId: result.extensionId,
        version: result.version,
        attempts: result.attempts,
        recordId
      }
    }
    if (result.status === 'needs-approval') {
      upsertGrowthRecord(agentId, {
        ...record,
        ...modelUsage,
        stopReason: result.reason,
        finishedAt: Date.now(),
        status: 'needs-approval',
        attempts: result.attempts,
        extensionId: result.extensionId,
        version: result.version,
        candidateDirectory: result.candidateDirectory,
        reason: result.reason,
        missing: permissionView(result.missing),
        checks: verificationChecks(result.verification)
      })
      await notifyExtensionGrowthChanged()
      return {
        ok: false,
        status: 'needs-approval',
        evolutionId: evolution.id,
        extensionId: result.extensionId,
        version: result.version,
        attempts: result.attempts,
        reason: result.reason,
        missing: permissionView(result.missing),
        recordId
      }
    }
    upsertGrowthRecord(agentId, {
      ...record,
      ...modelUsage,
      stopReason: result.errors.join('；'),
      nextRetryAt: Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, result.attempts - 1)),
      finishedAt: Date.now(),
      status: 'failed',
      stage: result.stage,
      attempts: result.attempts,
      ...(result.candidateDirectory ? { candidateDirectory: result.candidateDirectory } : {}),
      reason: result.errors.join('；'),
      errors: [...result.errors],
      checks: verificationChecks(result.verification),
      ...(integrationView(result.integration) ? { integration: integrationView(result.integration) } : {})
    })
    await notifyExtensionGrowthChanged()
    return {
      ok: false,
      status: 'failed',
      evolutionId: evolution.id,
      attempts: result.attempts,
      reason: result.errors.join('；'),
      errors: [...result.errors],
      recordId
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    upsertGrowthRecord(agentId, {
      ...record,
      ...growthModelUsageForRecord(agentId, recordId),
      stopReason: message,
      finishedAt: Date.now(),
      status: 'failed',
      stage: 'author',
      reason: message,
      errors: [message]
    })
    await notifyExtensionGrowthChanged()
    return {
      ok: false,
      status: 'failed',
      evolutionId: evolution.id,
      reason: message,
      errors: [message],
      recordId
    }
  }
}

/**
 * 用户 / 宿主补齐权限后，把等待中的演化目标结算为成功。
 * 只依据扩展运行时里真实的 active 状态，不因为发生了启用动作就直接记成功。
 */
export async function reconcileDesktopGrowth(
  agentIdInput?: string,
  extensionId?: string
): Promise<string[]> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const store = desktopSelfStore(agentId)
  if (!store.exists()) return []
  await ensureDesktopExtensions(agentId)
  const runtime = desktopExtensionRuntime(agentId)
  const manager = new EvolutionManager({ store })
  const read = store.read()
  if (!read.ok) return []
  const completed: string[] = []
  for (const evolution of read.state.evolutions) {
    const pending = evolution.pendingApproval
    if (!pending?.extensionId) continue
    if (extensionId && pending.extensionId !== extensionId) continue
    // 用户补齐权限 / 凭据后先在真实环境运行延迟的集成验证；失败则停用并写回原因，
    // 不把演化目标伪记为成功。
    let integration: ExtensionIntegrationResult | undefined
    const summary = runtime.list().find((item) => item.id === pending.extensionId)
    if (summary && summary.enabled && summary.status === 'active') {
      integration = await runtime.verifyActiveExtension(pending.extensionId)
      // 与内核 runExtensionGrowth 一致：集成验证整体未通过（包括未能真正运行）
      // 都说明延期行为没有被验证，不能把演化目标记为已满足。
      if (!integration.ok) {
        const failedIntegration = integration
        try {
          await runtime.disable(pending.extensionId)
        } catch {
          /* 停用失败也记录真实集成失败原因 */
        }
        const records = readGrowthRecords(agentId)
        let failedChanged = false
        const failedNext = records.map((record) => {
          if (
            record.status !== 'needs-approval' ||
            record.extensionId !== pending.extensionId ||
            record.evolutionId !== evolution.id
          ) {
            return record
          }
          failedChanged = true
          return {
            ...record,
            status: 'failed' as const,
            finishedAt: Date.now(),
            reason: `批准后的集成验证失败：${failedIntegration.errors.join('；')}`,
            errors: [...record.errors, ...failedIntegration.errors],
            ...(integrationView(failedIntegration)
              ? { integration: integrationView(failedIntegration) }
              : {})
          }
        })
        if (failedChanged) writeGrowthRecords(agentId, failedNext)
        continue
      }
    }
    const reconciled = reconcileExtensionGrowthApproval({ runtime, manager, evolution })
    if (!reconciled.ok) continue
    completed.push(evolution.id)
    const records = readGrowthRecords(agentId)
    let changed = false
    const next = records.map((record) => {
      if (
        record.status !== 'needs-approval' ||
        record.extensionId !== reconciled.extensionId ||
        record.evolutionId !== evolution.id
      ) {
        return record
      }
      changed = true
      return {
        ...record,
        status: 'activated' as const,
        finishedAt: Date.now(),
        reason: integration?.ran
          ? '用户已授权并启用；集成验证通过'
          : '用户已授权并启用',
        ...(reconciled.version ? { version: reconciled.version } : {}),
        ...(integrationView(integration) ? { integration: integrationView(integration) } : {})
      }
    })
    if (changed) writeGrowthRecords(agentId, next)
  }
  if (completed.length) await notifyExtensionGrowthChanged()
  return completed
}

/**
 * 卸载待授权 / 待配置的扩展时，把还挂在它上面的第 4 层演化目标明确放弃。
 *
 * 否则演化目标会一直记录已安装的扩展 id，界面上的「获取能力」按钮停在
 * 「等待授权」且无法操作。这里不自动重新获取：用户仍可以在之后重新提出目标。
 */
export async function abandonPendingExtensionGrowth(
  agentIdInput: string | undefined,
  extensionId: string,
  reason = '扩展已卸载，放弃等待授权'
): Promise<string[]> {
  const agentId = normalizeExtensionAgentId(agentIdInput)
  const store = desktopSelfStore(agentId)
  if (!store.exists()) return []
  const read = store.read()
  if (!read.ok) return []
  const manager = new EvolutionManager({ store })
  const abandoned: string[] = []
  for (const evolution of read.state.evolutions) {
    if (evolution.pendingApproval?.extensionId !== extensionId) continue
    try {
      manager.abandonEvolution(evolution.id, reason)
      abandoned.push(evolution.id)
    } catch {
      /* 已结束或状态不可写时不影响卸载 */
    }
  }
  if (abandoned.length) {
    const records = readGrowthRecords(agentId)
    let changed = false
    const next = records.map((record) => {
      if (
        record.status !== 'needs-approval' ||
        record.extensionId !== extensionId ||
        !record.evolutionId ||
        !abandoned.includes(record.evolutionId)
      ) {
        return record
      }
      changed = true
      return {
        ...record,
        status: 'failed' as const,
        finishedAt: Date.now(),
        reason
      }
    })
    if (changed) writeGrowthRecords(agentId, next)
    await notifyExtensionGrowthChanged()
  }
  return abandoned
}
