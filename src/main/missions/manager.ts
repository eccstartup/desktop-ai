import fs from 'node:fs'
import path from 'node:path'
import type { AgentStartOptions } from '../../shared/agent'
import type {
  Mission,
  MissionActionResult,
  MissionArtifact,
  MissionBudget,
  MissionCheck,
  MissionCreateInput,
  MissionSubtask,
  MissionSubtaskInput,
  MissionSubtaskUpdateInput,
  MissionSummary,
  MissionUpdateInput,
  MissionView,
  MissionRetryInput,
  MissionSnapshot
} from '../../shared/mission'
import { isMissionActive, isMissionTerminal } from '../../shared/mission'
import { getAgent, listAgents } from '../agents/identity-registry'
import { emitMission } from '../windows'
import {
  deleteMissionRecord,
  defaultMissionBudget,
  emptyMissionUsage,
  appendMissionEvent,
  appendMissionNote,
  getMission,
  insertMission,
  listMissions,
  missionSharedDir,
  missionRootDir,
  newMissionCheckId,
  newMissionId,
  newMissionSubtaskId,
  updateMissionRecord
} from './store'
import {
  evaluateMissionChecks,
  importArtifact,
  publishArtifact,
  readArtifact,
  resolveInsideRoot,
  writeMissionReportFile
} from './artifacts'

export interface MissionRuntimeAdapter {
  startTask(
    goal: string,
    opts: AgentStartOptions,
    resumeFrom?: undefined,
    onTaskCreated?: (taskId: string) => void
  ): Promise<{ taskId: string; error?: string }>
  stopTask(taskId: string): Promise<{ ok: boolean; error?: string }>
  stopTaskTree?(taskId: string): Promise<string[]>
  onEvent(cb: (event: Record<string, unknown>) => void): () => void
}

export interface MissionManagerEvent {
  type: 'mission:changed'
  missionId: string
}

interface FoundSubtask {
  mission: Mission
  subtask: MissionSubtask
}

type StopKind = 'pause' | 'stop' | 'needs_user' | 'fail' | 'fail_subtask'

function uniqueStrings(values: readonly string[] | undefined, limit = 200): string[] {
  const out: string[] = []
  for (const raw of values ?? []) {
    if (typeof raw !== 'string') continue
    const value = raw.trim()
    if (!value || out.includes(value)) continue
    out.push(value.slice(0, 256))
    if (out.length >= limit) break
  }
  return out
}

function hasDependencyCycle(subtasks: readonly MissionSubtask[]): boolean {
  const byId = new Map(subtasks.map((s) => [s.id, s]))
  const state = new Map<string, 0 | 1 | 2>()
  const visit = (id: string): boolean => {
    const mark = state.get(id) ?? 0
    if (mark === 2) return false
    if (mark === 1) return true
    state.set(id, 1)
    for (const dep of byId.get(id)?.dependencyIds ?? []) {
      if (!byId.has(dep)) continue
      if (visit(dep)) return true
    }
    state.set(id, 2)
    return false
  }
  return subtasks.some((subtask) => visit(subtask.id))
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value * 1000) / 1000))
}

function mergeBudget(base: MissionBudget, patch: Partial<MissionBudget> | undefined): MissionBudget {
  if (!patch) return { ...base }
  const merged: MissionBudget = {
    maxParallel: clampNumber(patch.maxParallel, base.maxParallel, 1, 32),
    maxAgentRuns: clampNumber(patch.maxAgentRuns, base.maxAgentRuns, 0, 100000),
    maxAttemptsPerSubtask: clampNumber(
      patch.maxAttemptsPerSubtask,
      base.maxAttemptsPerSubtask,
      1,
      20
    ),
    maxWallMs: clampNumber(patch.maxWallMs, base.maxWallMs, 0, 366 * 24 * 60 * 60 * 1000),
    maxCostUsd: clampNumber(patch.maxCostUsd, base.maxCostUsd, 0, 1_000_000)
  }
  const deadline =
    patch.deadlineAt === 0
      ? undefined
      : typeof patch.deadlineAt === 'number' && Number.isFinite(patch.deadlineAt)
        ? Math.max(0, patch.deadlineAt)
        : base.deadlineAt
  if (deadline !== undefined) merged.deadlineAt = deadline
  return merged
}

function normalizeCriteria(values: readonly string[] | undefined): string[] {
  return uniqueStrings(
    (values ?? []).map((value) => String(value).trim()).filter(Boolean),
    60
  ).map((value) => value.slice(0, 2000))
}

function prepareChecks(
  values: Array<Omit<MissionCheck, 'id'> & { id?: string }> | undefined
): MissionCheck[] {
  const out: MissionCheck[] = []
  const seen = new Set<string>()
  for (const raw of values ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const type = raw.type
    if (
      ![
        'file_exists',
        'file_not_exists',
        'file_contains',
        'file_not_contains',
        'artifact_exists',
        'artifact_contains'
      ].includes(type)
    ) {
      continue
    }
    let id = typeof raw.id === 'string' && /^mc_[A-Za-z0-9_]+$/.test(raw.id) ? raw.id : newMissionCheckId()
    if (seen.has(id)) id = newMissionCheckId()
    seen.add(id)
    const check: MissionCheck = { id, type }
    if (typeof raw.path === 'string' && raw.path.trim()) check.path = raw.path.trim().slice(0, 600)
    if (typeof raw.artifactName === 'string' && raw.artifactName.trim()) {
      check.artifactName = raw.artifactName.trim().slice(0, 300)
    }
    if (typeof raw.text === 'string') check.text = raw.text.slice(0, 2000)
    if (raw.ignoreCase === true) check.ignoreCase = true
    out.push(check)
  }
  return out.slice(0, 80)
}

function checkValidationError(checks: readonly MissionCheck[]): string | null {
  for (const check of checks) {
    if (check.type.startsWith('artifact_')) {
      if (!check.artifactName) return '产物检查需要 artifactName'
      if (check.type === 'artifact_contains' && check.text === undefined) {
        return 'artifact_contains 检查需要 text'
      }
    } else {
      if (!check.path) return `${check.type} 检查需要 path`
      if (check.path.startsWith('/') || check.path.startsWith('~') || check.path.includes('..')) {
        return '检查 path 必须是任务共享目录内的相对路径'
      }
      if (
        (check.type === 'file_contains' || check.type === 'file_not_contains') &&
        check.text === undefined
      ) {
        return `${check.type} 检查需要 text`
      }
    }
  }
  return null
}

function parseNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function textOf(value: unknown, max = 20000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/**
 * 协作任务调度器。
 *
 * 它只通过 MissionRuntimeAdapter 启动 / 停止运行时任务，通过持久化的任务记录与
 * agent:done 终态事件推进状态；不依赖模型互发消息来维持协作。
 */
export class MissionManager {
  private runtime: MissionRuntimeAdapter | null = null
  private unsubscribeRuntime: (() => void) | null = null
  private readonly emitEvent: (event: Record<string, unknown>) => void
  private readonly listeners = new Set<(event: MissionManagerEvent) => void>()
  private readonly pendingSchedules = new Set<string>()
  private scheduling = false
  private scheduleWaiters: Array<() => void> = []
  private readonly suppressedTaskIds = new Map<string, StopKind>()
  /** 运行时任务 id → 协作子任务的历史映射；用于记录关闭 / 重试后迟到的终态事件。 */
  private readonly taskBindings = new Map<string, { missionId: string; subtaskId: string }>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private initialized = false

  constructor(emitEvent: (event: Record<string, unknown>) => void = emitMission) {
    this.emitEvent = emitEvent
  }

  attachRuntime(adapter: MissionRuntimeAdapter): void {
    this.runtime = adapter
    this.unsubscribeRuntime?.()
    this.unsubscribeRuntime = adapter.onEvent((event) => {
      if (event['type'] !== 'agent:done') return
      const taskId = typeof event['taskId'] === 'string' ? event['taskId'] : ''
      if (!taskId) return
      this.handleRuntimeTaskDone(taskId, event)
    })
  }

  onEvent(callback: (event: MissionManagerEvent) => void): () => void {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  /** 应用启动后调用：绝不自动重放崩溃前的副作用，先把失控边界交给用户。 */
  initialize(): void {
    if (this.initialized) return
    this.initialized = true
    for (const mission of listMissions()) {
      if (mission.status === 'running' || mission.status === 'verifying') {
        updateMissionRecord(mission.id, (m) => {
          m.status = 'needs_user'
          m.needsUserReason = '应用重启：之前正在执行的子任务被中断，请检查后继续'
          for (const subtask of m.subtasks) {
            if (subtask.status === 'running') {
              subtask.status = 'pending'
              subtask.taskId = undefined
              subtask.feedback = '应用重启中断，等待你确认后重新执行'
              subtask.updatedAt = Date.now()
            }
          }
          appendMissionEvent(
            m,
            'recovered',
            '应用重启：任务保留下来，但不会自动重放中断的子任务。'
          )
        })
        this.emitChanged(mission.id)
      }
    }
  }

  shutdown(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.unsubscribeRuntime?.()
    this.unsubscribeRuntime = null
  }

  /* ------------------------------ 查询 ------------------------------ */

  private view(mission: Mission): MissionView {
    return { ...mission, sharedDir: missionSharedDir(mission.id) }
  }

  private summary(mission: Mission): MissionSummary {
    return {
      id: mission.id,
      title: mission.title,
      goal: mission.goal,
      status: mission.status,
      ownerAgentId: mission.ownerAgentId,
      participantAgentIds: [...mission.participantAgentIds],
      createdAt: mission.createdAt,
      updatedAt: mission.updatedAt,
      ...(mission.startedAt !== undefined ? { startedAt: mission.startedAt } : {}),
      ...(mission.finishedAt !== undefined ? { finishedAt: mission.finishedAt } : {}),
      subtaskTotal: mission.subtasks.length,
      subtaskDone: mission.subtasks.filter((s) => s.status === 'done').length,
      subtaskFailed: mission.subtasks.filter((s) => s.status === 'failed').length,
      subtaskRunning: mission.subtasks.filter((s) => s.status === 'running').length,
      subtaskPending: mission.subtasks.filter((s) => s.status === 'pending').length,
      ...(mission.needsUserReason ? { needsUserReason: mission.needsUserReason } : {}),
      ...(mission.failureReason ? { failureReason: mission.failureReason } : {}),
      requireUserApproval: mission.requireUserApproval
    }
  }

  snapshot(): MissionSnapshot {
    const statusRank = (status: Mission['status']): number => {
      if (status === 'needs_user' || status === 'awaiting_approval') return 0
      if (status === 'running' || status === 'verifying') return 1
      if (status === 'pending' || status === 'paused') return 2
      return 3
    }
    const missions = listMissions()
      .slice()
      .sort((a, b) => {
        const rank = statusRank(a.status) - statusRank(b.status)
        return rank !== 0 ? rank : b.updatedAt - a.updatedAt
      })
      .map((mission) => this.summary(mission))
    return { missions, generatedAt: Date.now() }
  }

  list(): MissionView[] {
    return listMissions().map((mission) => this.view(mission))
  }

  get(missionId: string): MissionView | null {
    const mission = getMission(missionId)
    return mission ? this.view(mission) : null
  }

  listForAgent(agentId: string): MissionSummary[] {
    return listMissions()
      .filter(
        (mission) =>
          mission.ownerAgentId === agentId ||
          mission.participantAgentIds.includes(agentId) ||
          mission.createdBy === agentId
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((mission) => this.summary(mission))
  }

  getForAgent(missionId: string, agentId: string): MissionView | null {
    const mission = getMission(missionId)
    if (!mission) return null
    if (
      mission.ownerAgentId !== agentId &&
      !mission.participantAgentIds.includes(agentId) &&
      mission.createdBy !== agentId
    ) {
      return null
    }
    return this.view(mission)
  }

  contextForTask(taskId: string): { missionId: string; subtaskId: string } | null {
    const found = this.findSubtaskByTaskId(taskId)
    if (!found) return null
    return { missionId: found.mission.id, subtaskId: found.subtask.id }
  }

  deleteMission(missionId: string, removeFiles = false): { ok: boolean; error?: string } {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionActive(mission.status)) {
      return { ok: false, error: '活动中的协作任务不能删除，请先停止' }
    }
    this.clearTimer(missionId)
    if (!deleteMissionRecord(missionId)) return { ok: false, error: '删除任务失败' }
    for (const [taskId, binding] of this.taskBindings) {
      if (binding.missionId === missionId) this.taskBindings.delete(taskId)
    }
    if (removeFiles) {
      try {
        fs.rmSync(missionRootDir(missionId), { recursive: true, force: true })
      } catch {
        /* 元数据已删除；文件清理失败不应让删除失败 */
      }
    }
    this.emitChanged(missionId)
    return { ok: true }
  }

  /* ------------------------------ 创建 / 更新 ------------------------------ */

  createMission(
    input: MissionCreateInput,
    createdBy = 'user',
    originDesktopKey = 'system'
  ): MissionActionResult {
    const title = textOf(input.title, 300).trim()
    const goal = textOf(input.goal, 12000).trim()
    if (!title) return { ok: false, error: '任务名称不能为空' }
    if (!goal) return { ok: false, error: '任务目标不能为空' }
    const owner = getAgent(input.ownerAgentId)
    if (!owner) return { ok: false, error: '负责人身份不存在' }
    const participantIds = uniqueStrings([
      owner.id,
      ...(input.participantAgentIds ?? []),
      ...(input.subtasks ?? []).map((subtask) => subtask.assigneeAgentId),
      ...(createdBy !== 'user' ? [createdBy] : [])
    ], 100)
    for (const id of participantIds) {
      if (!getAgent(id)) return { ok: false, error: `参与者身份不存在：${id}` }
    }
    if ((input.subtasks ?? []).length > 200) return { ok: false, error: '子任务数量超过上限（200）' }
    const preparedChecks = prepareChecks(input.checks)
    if (input.checks && preparedChecks.length !== input.checks.length) {
      return { ok: false, error: '存在无效的验收检查类型' }
    }
    const checkError = checkValidationError(preparedChecks)
    if (checkError) return { ok: false, error: checkError }

    const now = Date.now()
    const subtasks: MissionSubtask[] = []
    const keyToId = new Map<string, string>()
    for (const raw of input.subtasks ?? []) {
      const sub = raw as MissionSubtaskInput
      const subTitle = textOf(sub.title, 300).trim()
      if (!subTitle) return { ok: false, error: '子任务名称不能为空' }
      const assignee = getAgent(sub.assigneeAgentId)
      if (!assignee) return { ok: false, error: `子任务「${subTitle}」的负责人不存在` }
      if (sub.key?.trim()) {
        const key = sub.key.trim().slice(0, 80)
        if (keyToId.has(key)) return { ok: false, error: `子任务 key 重复：${key}` }
        keyToId.set(key, '')
      }
    }
    for (const raw of input.subtasks ?? []) {
      const sub = raw as MissionSubtaskInput
      const id = newMissionSubtaskId()
      if (sub.key?.trim()) keyToId.set(sub.key.trim().slice(0, 80), id)
      subtasks.push({
        id,
        title: textOf(sub.title, 300).trim(),
        instructions: textOf(sub.instructions, 12000).trim() || textOf(sub.title, 300).trim(),
        assigneeAgentId: sub.assigneeAgentId,
        dependencyIds: [],
        status: 'pending',
        attempts: 0,
        attempt: 0,
        ...(typeof sub.maxAttempts === 'number' && Number.isFinite(sub.maxAttempts)
          ? { maxAttempts: clampNumber(sub.maxAttempts, 1, 1, 20) }
          : {}),
        artifactIds: [],
        createdAt: now,
        updatedAt: now
      })
    }
    for (let index = 0; index < (input.subtasks ?? []).length; index += 1) {
      const sub = input.subtasks![index]!
      const target = subtasks[index]
      if (!target) continue
      const deps: string[] = []
      for (const key of sub.dependsOn ?? []) {
        const id = keyToId.get(String(key).trim())
        if (!id) return { ok: false, error: `子任务「${sub.title}」依赖了不存在的 key：${key}` }
        if (!deps.includes(id)) deps.push(id)
      }
      for (const id of sub.dependencyIds ?? []) {
        if (subtasks.some((item) => item.id === id) && !deps.includes(id)) deps.push(id)
      }
      target.dependencyIds = deps.filter((id) => id !== target.id)
    }
    if (hasDependencyCycle(subtasks)) return { ok: false, error: '子任务依赖存在循环' }
    const start = input.startImmediately === true
    const mission: Mission = {
      id: newMissionId(),
      title,
      goal,
      ownerAgentId: owner.id,
      participantAgentIds: participantIds,
      createdBy,
      originDesktopKey: input.originDesktopKey || originDesktopKey || 'system',
      status: start ? 'running' : 'pending',
      subtasks,
      acceptanceCriteria: normalizeCriteria(input.acceptanceCriteria),
      checks: preparedChecks,
      autoFinalize: input.autoFinalize !== false,
      requireUserApproval: input.requireUserApproval === true,
      budget: mergeBudget(defaultMissionBudget(), input.budget),
      usage: emptyMissionUsage(),
      pausedAccumMs: 0,
      revisionCount: 0,
      rootSubtaskCreated: subtasks.length > 0,
      artifacts: [],
      notes: [],
      events: [],
      lateCompletions: [],
      createdAt: now,
      updatedAt: now,
      ...(start ? { startedAt: now } : {})
    }
    appendMissionEvent(
      mission,
      'created',
      `协作任务「${title}」已创建` + (subtasks.length ? `，包含 ${subtasks.length} 个子任务` : ''),
      createdBy
    )
    if (start) {
      appendMissionEvent(mission, 'started', '任务已开始执行', createdBy)
    }
    insertMission(mission)
    this.emitChanged(mission.id)
    if (start) {
      this.armTimer(mission)
      this.requestSchedule(mission.id)
    }
    return { ok: true, mission: this.view(mission) }
  }

  updateMission(missionId: string, input: MissionUpdateInput): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '已结束的协作任务不能再修改' }
    if (
      (mission.status === 'verifying' || mission.status === 'awaiting_approval') &&
      (input.acceptanceCriteria !== undefined ||
        input.checks !== undefined ||
        input.requireUserApproval !== undefined ||
        input.goal !== undefined ||
        input.ownerAgentId !== undefined ||
        input.participantAgentIds !== undefined ||
        input.autoFinalize !== undefined)
    ) {
      return { ok: false, error: '验收已开始，不能再修改目标、团队或验收条件；请先暂停 / 退回修改' }
    }
    const structuralAllowed =
      mission.status === 'pending' || mission.status === 'paused' || mission.status === 'needs_user'
    if (!structuralAllowed) {
      if (
        input.goal !== undefined ||
        input.ownerAgentId !== undefined ||
        input.participantAgentIds !== undefined ||
        input.autoFinalize !== undefined
      ) {
        return { ok: false, error: '任务执行中只能修改标题、验收条件、确认要求和预算' }
      }
    }
    if (input.ownerAgentId !== undefined && input.ownerAgentId !== mission.ownerAgentId) {
      if (!structuralAllowed || mission.finalizerSubtaskId) {
        return { ok: false, error: '已经开始验收，不能再更换负责人' }
      }
      if (!getAgent(input.ownerAgentId)) return { ok: false, error: '负责人身份不存在' }
    }
    if (input.autoFinalize !== undefined && input.autoFinalize !== mission.autoFinalize) {
      if (!structuralAllowed || mission.finalizerSubtaskId) {
        return { ok: false, error: '任务已进入执行 / 验收阶段，不能切换汇总方式' }
      }
    }
    if (input.title !== undefined && !input.title.trim()) return { ok: false, error: '任务名称不能为空' }
    if (input.goal !== undefined && !input.goal.trim()) return { ok: false, error: '任务目标不能为空' }
    const preparedChecks = input.checks !== undefined ? prepareChecks(input.checks) : undefined
    if (input.checks !== undefined) {
      if (preparedChecks && preparedChecks.length !== input.checks.length) {
        return { ok: false, error: '存在无效的验收检查类型' }
      }
      const err = checkValidationError(preparedChecks ?? [])
      if (err) return { ok: false, error: err }
    }
    if (input.participantAgentIds) {
      for (const id of input.participantAgentIds) {
        if (!getAgent(id)) return { ok: false, error: `参与者身份不存在：${id}` }
      }
    }
    let changedBudget = false
    const updated = updateMissionRecord(missionId, (m) => {
      if (input.title !== undefined) m.title = input.title.trim().slice(0, 300)
      if (input.goal !== undefined) m.goal = input.goal.trim().slice(0, 12000)
      if (input.ownerAgentId !== undefined) m.ownerAgentId = input.ownerAgentId
      if (input.participantAgentIds !== undefined) {
        const next = uniqueStrings(
          [m.ownerAgentId, ...input.participantAgentIds, ...m.subtasks.map((s) => s.assigneeAgentId)],
          100
        )
        m.participantAgentIds = next
      }
      if (!m.participantAgentIds.includes(m.ownerAgentId)) m.participantAgentIds.unshift(m.ownerAgentId)
      if (input.acceptanceCriteria !== undefined) {
        m.acceptanceCriteria = normalizeCriteria(input.acceptanceCriteria)
      }
      if (input.checks !== undefined) {
        m.checks = preparedChecks ?? []
        m.checkResults = undefined
      }
      if (input.acceptanceCriteria !== undefined) m.checkResults = undefined
      if (input.autoFinalize !== undefined) m.autoFinalize = input.autoFinalize
      if (input.requireUserApproval !== undefined) m.requireUserApproval = input.requireUserApproval
      if (input.budget !== undefined) {
        const next = mergeBudget(m.budget, input.budget)
        changedBudget = JSON.stringify(next) !== JSON.stringify(m.budget)
        m.budget = next
      }
      appendMissionEvent(
        m,
        changedBudget ? 'budget_updated' : 'updated',
        changedBudget ? '协作任务预算已更新' : '协作任务设置已更新'
      )
    })
    if (!updated) return { ok: false, error: '保存协作任务失败' }
    this.emitChanged(missionId)
    if (updated.status === 'running' || updated.status === 'verifying') this.armTimer(updated)
    return { ok: true, mission: this.view(updated) }
  }

  addSubtask(missionId: string, input: MissionSubtaskInput, actor?: string): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    if (mission.finalizerSubtaskId) return { ok: false, error: '任务已进入验收阶段，不能再追加子任务' }
    if (mission.subtasks.length >= 200) return { ok: false, error: '子任务数量已达上限（200）' }
    if (actor && actor !== 'user' && !mission.participantAgentIds.includes(actor)) {
      return { ok: false, error: '只有任务参与者可以追加子任务' }
    }
    const title = textOf(input.title, 300).trim()
    if (!title) return { ok: false, error: '子任务名称不能为空' }
    const assignee = getAgent(input.assigneeAgentId)
    if (!assignee) return { ok: false, error: '子任务负责人不存在' }
    const dependencyIds = uniqueStrings(input.dependencyIds, 100)
    if (dependencyIds.some((id) => !mission.subtasks.some((s) => s.id === id))) {
      return { ok: false, error: '依赖的子任务不存在' }
    }
    const id = newMissionSubtaskId()
    const now = Date.now()
    const next: MissionSubtask = {
      id,
      title,
      instructions: textOf(input.instructions, 12000).trim() || title,
      assigneeAgentId: assignee.id,
      dependencyIds,
      status: 'pending',
      attempts: 0,
      attempt: 0,
      ...(typeof input.maxAttempts === 'number' && Number.isFinite(input.maxAttempts)
        ? { maxAttempts: clampNumber(input.maxAttempts, 1, 1, 20) }
        : {}),
      artifactIds: [],
      createdAt: now,
      updatedAt: now
    }
    mission.subtasks.push(next)
    if (hasDependencyCycle(mission.subtasks)) return { ok: false, error: '子任务依赖存在循环' }
    const updated = updateMissionRecord(missionId, (m) => {
      m.subtasks.push(next)
      m.rootSubtaskCreated = true
      if (!m.participantAgentIds.includes(assignee.id)) m.participantAgentIds.push(assignee.id)
      appendMissionEvent(m, 'updated', `追加子任务「${title}」，负责人：${assignee.name}`, actor, id)
    })
    if (!updated) return { ok: false, error: '保存子任务失败' }
    this.emitChanged(missionId)
    if (updated.status === 'running' || updated.status === 'verifying') this.requestSchedule(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  updateSubtask(
    missionId: string,
    subtaskId: string,
    input: MissionSubtaskUpdateInput,
    actor?: string
  ): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    if (actor && actor !== 'user' && actor !== mission.ownerAgentId) {
      return { ok: false, error: '只有任务负责人可以修改子任务' }
    }
    const subtask = mission.subtasks.find((s) => s.id === subtaskId)
    if (!subtask) return { ok: false, error: '子任务不存在' }
    if (subtask.role) return { ok: false, error: '统筹与汇总子任务由宿主自动维护' }
    if (subtask.status !== 'pending') return { ok: false, error: '只能修改尚未开始执行的子任务' }
    if (input.assigneeAgentId !== undefined && !getAgent(input.assigneeAgentId)) {
      return { ok: false, error: '子任务负责人不存在' }
    }
    if (input.dependencyIds) {
      const deps = uniqueStrings(input.dependencyIds, 100)
      if (deps.includes(subtaskId) || deps.some((id) => !mission.subtasks.some((s) => s.id === id))) {
        return { ok: false, error: '依赖无效' }
      }
    }
    const preview = {
      ...mission,
      subtasks: mission.subtasks.map((item) =>
        item.id === subtaskId
          ? {
              ...item,
              dependencyIds:
                input.dependencyIds !== undefined
                  ? uniqueStrings(input.dependencyIds, 100).filter((id) => id !== subtaskId)
                  : item.dependencyIds
            }
          : item
      )
    }
    if (hasDependencyCycle(preview.subtasks)) return { ok: false, error: '子任务依赖存在循环' }
    const updated = updateMissionRecord(missionId, (m) => {
      const target = m.subtasks.find((s) => s.id === subtaskId)
      if (!target) return
      if (input.title !== undefined) {
        const title = input.title.trim()
        if (title) target.title = title.slice(0, 300)
      }
      if (input.instructions !== undefined) target.instructions = input.instructions.trim().slice(0, 12000)
      if (input.assigneeAgentId !== undefined) {
        target.assigneeAgentId = input.assigneeAgentId
        if (!m.participantAgentIds.includes(input.assigneeAgentId)) {
          m.participantAgentIds.push(input.assigneeAgentId)
        }
      }
      if (input.dependencyIds !== undefined) {
        target.dependencyIds = uniqueStrings(input.dependencyIds, 100).filter((id) => id !== target.id)
      }
      if (input.maxAttempts !== undefined) {
        target.maxAttempts = clampNumber(input.maxAttempts, 1, 1, 20)
      }
      target.updatedAt = Date.now()
      appendMissionEvent(m, 'updated', `子任务「${target.title}」已修改`, actor, subtaskId)
    })
    if (!updated) return { ok: false, error: '保存子任务失败' }
    this.emitChanged(missionId)
    if (updated.status === 'running' || updated.status === 'verifying') this.requestSchedule(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  removeSubtask(missionId: string, subtaskId: string, actor?: string): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    if (mission.finalizerSubtaskId) return { ok: false, error: '任务已进入验收阶段' }
    if (actor && actor !== 'user' && actor !== mission.ownerAgentId) {
      return { ok: false, error: '只有任务负责人可以删除子任务' }
    }
    const subtask = mission.subtasks.find((s) => s.id === subtaskId)
    if (!subtask) return { ok: false, error: '子任务不存在' }
    if (subtask.role) return { ok: false, error: '统筹与汇总子任务由宿主自动维护' }
    if (subtask.status !== 'pending') return { ok: false, error: '只能删除尚未开始执行的子任务' }
    if (mission.subtasks.some((s) => s.dependencyIds.includes(subtaskId))) {
      return { ok: false, error: '还有子任务依赖它，不能删除' }
    }
    const updated = updateMissionRecord(missionId, (m) => {
      m.subtasks = m.subtasks.filter((s) => s.id !== subtaskId)
      appendMissionEvent(m, 'updated', `删除子任务「${subtask.title}」`, actor, subtaskId)
    })
    if (!updated) return { ok: false, error: '删除子任务失败' }
    this.emitChanged(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  /* ------------------------------ 生命周期动作 ------------------------------ */

  startMission(missionId: string): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (mission.status !== 'pending') return { ok: false, error: '只有待启动的任务可以启动' }
    const updated = updateMissionRecord(missionId, (m) => {
      m.status = 'running'
      m.startedAt = Date.now()
      m.finishedAt = undefined
      m.needsUserReason = undefined
      appendMissionEvent(m, 'started', '任务已开始执行')
    })
    if (!updated) return { ok: false, error: '启动任务失败' }
    this.emitChanged(missionId)
    this.armTimer(updated)
    this.requestSchedule(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  async pauseMission(missionId: string): Promise<MissionActionResult> {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (!['pending', 'running', 'verifying'].includes(mission.status)) {
      return { ok: false, error: '当前状态不能暂停' }
    }
    const taskIds = this.collectActiveTaskIds(mission)
    this.suppressTasks(taskIds, 'pause')
    const updated = updateMissionRecord(missionId, (m) => {
      m.status = 'paused'
      m.pausedAt = Date.now()
      for (const subtask of m.subtasks) {
        if (subtask.status === 'running') {
          subtask.status = 'pending'
          subtask.taskId = undefined
          subtask.feedback = '任务已暂停，继续后会重新执行这个子任务'
          subtask.updatedAt = Date.now()
        }
      }
      appendMissionEvent(m, 'paused', '任务已暂停，新的子任务不会继续派发')
    })
    this.clearTimer(missionId)
    this.emitChanged(missionId)
    await this.stopTaskIds(taskIds)
    return { ok: true, mission: updated ? this.view(updated) : undefined }
  }

  resumeMission(missionId: string): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (mission.status !== 'paused' && mission.status !== 'needs_user') {
      return { ok: false, error: '只有已暂停或需要处理的任务可以继续' }
    }
    const updated = updateMissionRecord(missionId, (m) => {
      const now = Date.now()
      if (m.pausedAt) {
        m.pausedAccumMs += Math.max(0, now - m.pausedAt)
      }
      m.pausedAt = undefined
      m.startedAt = m.startedAt ?? now
      m.needsUserReason = undefined
      m.status = this.resumeStatus(m)
      appendMissionEvent(m, 'resumed', '任务继续执行')
    })
    if (!updated) return { ok: false, error: '继续任务失败' }
    this.emitChanged(missionId)
    this.armTimer(updated)
    this.requestSchedule(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  async stopMission(missionId: string, reason = '用户停止了任务'): Promise<MissionActionResult> {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '任务已经结束' }
    const taskIds = this.collectActiveTaskIds(mission)
    this.suppressTasks(taskIds, 'stop')
    const updated = updateMissionRecord(missionId, (m) => {
      if (m.pausedAt) {
        m.pausedAccumMs += Math.max(0, Date.now() - m.pausedAt)
      }
      m.status = 'stopped'
      m.stopReason = reason
      m.finishedAt = Date.now()
      m.pausedAt = undefined
      for (const subtask of m.subtasks) {
        if (subtask.status === 'pending' || subtask.status === 'running') {
          subtask.status = 'stopped'
          subtask.taskId = undefined
          subtask.updatedAt = Date.now()
        }
      }
      appendMissionEvent(m, 'stopped', reason)
    })
    this.clearTimer(missionId)
    this.emitChanged(missionId)
    await this.stopTaskIds(taskIds)
    return { ok: true, mission: updated ? this.view(updated) : undefined }
  }

  async retryMission(missionId: string, input: MissionRetryInput = {}): Promise<MissionActionResult> {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (mission.status !== 'failed' && mission.status !== 'needs_user') {
      return { ok: false, error: '只有失败或需要处理的任务可以重试' }
    }
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 4000) : ''
    const requested = input.subtaskIds?.length ? new Set(input.subtaskIds) : null
    if (requested) {
      for (const id of requested) {
        if (!mission.subtasks.some((s) => s.id === id)) {
          return { ok: false, error: `子任务不存在：${id}` }
        }
      }
    }
    const hasFailedChecks = Boolean(mission.checkResults?.some((result) => !result.ok))
    const ordinary = mission.subtasks.filter((s) => s.role !== 'finalizer')
    const allOrdinaryDone = ordinary.length > 0 && ordinary.every((s) => s.status === 'done')
    const now = Date.now()
    let resetSomething = false
    const taskIds: string[] = []
    const updated = updateMissionRecord(missionId, (m) => {
      const resetSubtask = (subtask: MissionSubtask): void => {
        if (subtask.taskId) taskIds.push(subtask.taskId)
        subtask.status = 'pending'
        subtask.attempts = 0
        subtask.attempt = 0
        subtask.taskId = undefined
        subtask.error = undefined
        subtask.finishedAt = undefined
        subtask.feedback = note || '用户要求重试'
        subtask.updatedAt = now
        resetSomething = true
      }
      for (const subtask of m.subtasks) {
        if (subtask.status !== 'failed') continue
        if (requested && !requested.has(subtask.id)) continue
        resetSubtask(subtask)
      }
      if (!resetSomething && hasFailedChecks && allOrdinaryDone) {
        const finalizer = m.subtasks.find((s) => s.role === 'finalizer')
        if (finalizer) {
          if (finalizer.taskId) taskIds.push(finalizer.taskId)
          finalizer.status = 'pending'
          finalizer.attempts = 0
          finalizer.attempt = 0
          finalizer.taskId = undefined
          finalizer.finishedAt = undefined
          finalizer.error = undefined
          finalizer.feedback = note || '验收未通过，请根据失败项修订并重新汇总'
          finalizer.updatedAt = now
          resetSomething = true
        } else {
          const id = newMissionSubtaskId()
          m.subtasks.push({
            id,
            title: '按验收结果修订',
            instructions:
              '上一次验收未通过。请根据失败项和用户说明修正交付物，并重新给出结论。' +
              (note ? `\n用户说明：${note}` : '') +
              ((m.checkResults ?? [])
                .filter((r) => !r.ok)
                .map((r) => `\n- ${r.type}: ${r.detail}`)
                .join('') || ''),
            assigneeAgentId: m.ownerAgentId,
            dependencyIds: [],
            status: 'pending',
            attempts: 0,
            attempt: 0,
            artifactIds: [],
            createdAt: now,
            updatedAt: now
          })
          resetSomething = true
        }
      }
      m.failureReason = undefined
      m.needsUserReason = undefined
      m.finishedAt = undefined
      m.finalReport = undefined
      m.finalReportPath = undefined
      if (m.pausedAt) {
        m.pausedAccumMs += Math.max(0, now - m.pausedAt)
        m.pausedAt = undefined
      }
      m.status = 'running'
      if (!resetSomething) {
        // 预算 / 智能体不可用等可修复条件：清掉阻塞原因后重新调度。
      }
      appendMissionEvent(m, 'resumed', note ? `重试任务：${note}` : '重试任务')
    })
    if (!updated) return { ok: false, error: '重试任务失败' }
    this.suppressTasks(taskIds, 'needs_user')
    this.emitChanged(missionId)
    await this.stopTaskIds(taskIds)
    this.armTimer(updated)
    this.requestSchedule(missionId)
    return { ok: true, mission: this.get(missionId) ?? undefined }
  }

  approveMission(missionId: string, actor = 'user'): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (mission.status !== 'awaiting_approval') return { ok: false, error: '任务当前不需要确认' }
    const updated = updateMissionRecord(missionId, (m) => {
      if (m.pausedAt) {
        m.pausedAccumMs += Math.max(0, Date.now() - m.pausedAt)
        m.pausedAt = undefined
      }
      m.approvedAt = Date.now()
      m.approvedBy = actor
      m.status = 'completed'
      m.finishedAt = Date.now()
      appendMissionEvent(m, 'approved', '用户确认验收通过', actor)
      appendMissionEvent(m, 'completed', '协作任务已完成')
    })
    if (!updated) return { ok: false, error: '确认失败' }
    this.clearTimer(missionId)
    this.emitChanged(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  requestRevision(missionId: string, note: string): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (mission.status !== 'awaiting_approval') return { ok: false, error: '任务当前不需要确认' }
    const cleanNote = note.trim().slice(0, 4000) || '用户要求继续修订'
    const now = Date.now()
    const revisionId = newMissionSubtaskId()
    const updated = updateMissionRecord(missionId, (m) => {
      if (m.pausedAt) {
        m.pausedAccumMs += Math.max(0, now - m.pausedAt)
        m.pausedAt = undefined
      }
      m.revisionCount += 1
      m.subtasks.push({
        id: revisionId,
        title: `按用户意见修订（第 ${m.revisionCount} 次）`,
        instructions: `用户没有通过当前验收结果，要求修订：\n${cleanNote}`,
        assigneeAgentId: m.ownerAgentId,
        dependencyIds: [],
        status: 'pending',
        attempts: 0,
        attempt: 0,
        artifactIds: [],
        createdAt: now,
        updatedAt: now
      })
      const finalizer = m.subtasks.find((s) => s.role === 'finalizer')
      if (finalizer) {
        finalizer.status = 'pending'
        finalizer.attempts = 0
        finalizer.attempt = 0
        finalizer.taskId = undefined
        finalizer.finishedAt = undefined
        finalizer.error = undefined
        finalizer.feedback = `用户退回修改：${cleanNote}`
        finalizer.dependencyIds = m.subtasks
          .filter((s) => s.role !== 'finalizer')
          .map((s) => s.id)
        finalizer.updatedAt = now
      }
      m.approvedAt = undefined
      m.approvedBy = undefined
      m.finishedAt = undefined
      m.status = 'running'
      appendMissionEvent(m, 'revision_requested', `用户退回修改：${cleanNote}`)
    })
    if (!updated) return { ok: false, error: '退回修改失败' }
    this.emitChanged(missionId)
    this.requestSchedule(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  /* ------------------------------ 运行时联动 ------------------------------ */

  private handleRuntimeTaskDone(taskId: string, event: Record<string, unknown>): void {
    const suppressed = this.suppressedTaskIds.get(taskId)
    if (suppressed) {
      this.suppressedTaskIds.delete(taskId)
      return
    }
    const found = this.findSubtaskByTaskId(taskId)
    if (!found) {
      const binding = this.taskBindings.get(taskId)
      if (binding) {
        const mission = getMission(binding.missionId)
        if (mission) {
          const subtask = mission.subtasks.find((s) => s.id === binding.subtaskId)
          if (isMissionTerminal(mission.status) || !subtask || subtask.taskId !== taskId) {
            this.recordLateCompletion(mission.id, taskId, event, binding.subtaskId)
          }
        }
      }
      return
    }
    const { mission, subtask } = found
    if (isMissionTerminal(mission.status)) {
      this.recordLateCompletion(mission.id, taskId, event, subtask.id)
      return
    }
    if (subtask.taskId !== taskId || subtask.status !== 'running') {
      this.recordLateCompletion(mission.id, taskId, event, subtask.id)
      return
    }
    const status = typeof event['status'] === 'string' ? event['status'] : 'failed'
    const summary = textOf(event['summary'], 12000)
    const error = textOf(event['error'], 4000)
    const usage = event['usage'] as Record<string, unknown> | undefined
    const eventArtifacts = Array.isArray(event['artifacts'])
      ? event['artifacts'].filter((x): x is string => typeof x === 'string').slice(0, 200)
      : []
    const verification = event['verification'] as MissionSubtask['verification'] | undefined
    const now = Date.now()
    let shouldSchedule = false
    const updated = updateMissionRecord(mission.id, (m) => {
      const target = m.subtasks.find((s) => s.id === subtask.id)
      if (!target) return
      m.usage.agentRuns = Math.max(m.usage.agentRuns, 0)
      if (usage) {
        m.usage.rounds += parseNumber(usage['rounds'])
        m.usage.toolCalls += parseNumber(usage['toolCalls'])
        m.usage.promptTokens += parseNumber(usage['promptTokens'])
        m.usage.completionTokens += parseNumber(usage['completionTokens'])
        m.usage.costUsd += parseNumber(usage['costUsd'])
      }
      if (eventArtifacts.length) target.taskArtifacts = eventArtifacts
      if (verification) target.verification = verification
      target.updatedAt = now
      target.taskId = undefined
      if (status === 'done') {
        target.status = 'done'
        target.summary = summary
        target.error = undefined
        target.finishedAt = now
        appendMissionEvent(
          m,
          'subtask_done',
          `子任务「${target.title}」完成${summary ? `：${summary.slice(0, 600)}` : ''}`,
          target.assigneeAgentId,
          target.id
        )
      } else if (status === 'stopped') {
        target.status = 'pending'
        target.finishedAt = undefined
        target.feedback = '执行被外部停止，等待你确认后继续'
        m.status = 'needs_user'
        m.needsUserReason = `子任务「${target.title}」被外部停止，请检查后继续或停止整个任务`
        appendMissionEvent(
          m,
          'needs_user',
          `子任务「${target.title}」被外部停止，任务等待你处理`,
          target.assigneeAgentId,
          target.id
        )
      } else {
        const maxAttempts = target.maxAttempts ?? m.budget.maxAttemptsPerSubtask
        target.attempts += 1
        target.error = error || summary || '子任务失败'
        if (target.attempts >= maxAttempts) {
          target.status = 'failed'
          target.finishedAt = now
          appendMissionEvent(
            m,
            'subtask_failed',
            `子任务「${target.title}」失败（已尝试 ${target.attempts} 次）：${target.error}`,
            target.assigneeAgentId,
            target.id
          )
        } else {
          target.status = 'pending'
          target.finishedAt = undefined
          target.feedback = `上一次尝试失败：${target.error}`
          appendMissionEvent(
            m,
            'subtask_retry_scheduled',
            `子任务「${target.title}」失败，将重试（第 ${target.attempts + 1} 次尝试）：${target.error.slice(0, 400)}`,
            target.assigneeAgentId,
            target.id
          )
        }
      }
      m.usage.doneSubtasks = m.subtasks.filter((s) => s.status === 'done').length
      m.usage.failedSubtasks = m.subtasks.filter((s) => s.status === 'failed').length
      shouldSchedule = m.status === 'running' || m.status === 'verifying'
    })
    if (!updated) return
    this.emitChanged(mission.id)
    if (shouldSchedule) this.requestSchedule(mission.id)
  }

  private recordLateCompletion(
    missionId: string,
    taskId: string,
    event: Record<string, unknown>,
    subtaskId?: string
  ): void {
    const updated = updateMissionRecord(missionId, (m) => {
      m.lateCompletions.push({
        ts: Date.now(),
        taskId,
        status: textOf(event['status'], 40) || 'unknown',
        ...(subtaskId ? { subtaskId } : {}),
        ...(textOf(event['summary'], 2000) ? { summary: textOf(event['summary'], 2000) } : {})
      })
      if (m.lateCompletions.length > 50) {
        m.lateCompletions.splice(0, m.lateCompletions.length - 50)
      }
      appendMissionEvent(
        m,
        'late_completion',
        '任务关闭后收到迟到的子任务结果，已记录但不会重新打开任务。',
        subtaskId
      )
    })
    if (updated) this.emitChanged(missionId)
  }

  private findSubtaskByTaskId(taskId: string): FoundSubtask | null {
    for (const mission of listMissions()) {
      for (const subtask of mission.subtasks) {
        if (subtask.taskId === taskId) return { mission, subtask }
      }
    }
    return null
  }

  /* ------------------------------ 调度器 ------------------------------ */

  private requestSchedule(missionId: string): void {
    this.pendingSchedules.add(missionId)
    if (this.scheduling) return
    this.scheduling = true
    queueMicrotask(() => {
      void this.drainSchedules()
    })
  }

  private async drainSchedules(): Promise<void> {
    try {
      while (this.pendingSchedules.size) {
        const ids = [...this.pendingSchedules]
        this.pendingSchedules.clear()
        for (const id of ids) {
          try {
            await this.runMissionSchedule(id)
          } catch (err) {
            this.markNeedsUser(id, `调度失败：${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
    } finally {
      if (this.pendingSchedules.size) {
        queueMicrotask(() => {
          void this.drainSchedules()
        })
      } else {
        this.scheduling = false
        const waiters = this.scheduleWaiters.splice(0)
        for (const waiter of waiters) waiter()
      }
    }
  }

  /** 测试与关闭流程可用于等待所有已排队的调度完成。 */
  flush(): Promise<void> {
    if (!this.scheduling && !this.pendingSchedules.size) return Promise.resolve()
    return new Promise((resolve) => this.scheduleWaiters.push(resolve))
  }

  private async runMissionSchedule(missionId: string): Promise<void> {
    const runtime = this.runtime
    if (!runtime) return
    let mission = getMission(missionId)
    if (!mission) return
    if (mission.status !== 'running' && mission.status !== 'verifying') return
    this.armTimer(mission)
    this.ensureRootSubtask(missionId)
    mission = getMission(missionId)
    if (!mission || (mission.status !== 'running' && mission.status !== 'verifying')) return

    // 一个身份同一时间只派发一个协作子任务，其余留在队列里等待。
    while (mission.subtasks.filter((s) => s.status === 'running').length < mission.budget.maxParallel) {
      const next = this.nextReadyOrdinary(mission)
      if (!next) break
      const dispatched = await this.dispatchSubtask(missionId, next.id)
      if (!dispatched) return
      mission = getMission(missionId)
      if (!mission || (mission.status !== 'running' && mission.status !== 'verifying')) return
    }

    mission = getMission(missionId)
    if (!mission || (mission.status !== 'running' && mission.status !== 'verifying')) return
    const ordinary = mission.subtasks.filter((s) => s.role !== 'finalizer')
    const ordinaryRunning = ordinary.some((s) => s.status === 'running')
    const ordinaryPending = ordinary.some((s) => s.status === 'pending')
    const failedOrdinary = ordinary.filter((s) => s.status === 'failed')
    if (failedOrdinary.length && !ordinaryRunning) {
      this.failMission(
        missionId,
        `子任务失败：${failedOrdinary.map((s) => `「${s.title}」${s.error ?? ''}`).join('；')}`
      )
      return
    }
    if (ordinaryRunning) return
    if (ordinaryPending) {
      if (failedOrdinary.length) {
        this.failMission(missionId, `子任务失败，后续子任务无法继续：${failedOrdinary[0]?.title ?? ''}`)
      } else if (!this.nextReadyOrdinary(mission)) {
        this.markNeedsUser(missionId, '存在无法继续推进的子任务，请检查依赖关系后继续')
      }
      return
    }
    if (!ordinary.every((s) => s.status === 'done')) return

    if (mission.autoFinalize) {
      let finalizer = mission.subtasks.find((s) => s.role === 'finalizer')
      if (!mission.finalizerSubtaskId || !finalizer) {
        this.createFinalizer(missionId)
        return
      }
      if (mission.status !== 'verifying') {
        const switched = updateMissionRecord(missionId, (m) => {
          m.status = 'verifying'
          m.lastSchedulerNote = '全部执行子任务已完成，进入汇总与验收'
        })
        if (!switched) return
        mission = switched
        this.emitChanged(missionId)
      }
      finalizer = mission.subtasks.find((s) => s.role === 'finalizer')
      if (!finalizer) return
      if (finalizer.status === 'pending') {
        if (mission.subtasks.filter((s) => s.status === 'running').length >= mission.budget.maxParallel) {
          return
        }
        await this.dispatchSubtask(missionId, finalizer.id)
        return
      }
      if (finalizer.status === 'running') return
      if (finalizer.status === 'failed') {
        this.failMission(missionId, `验收汇总失败：${finalizer.error ?? '汇总子任务失败'}`)
        return
      }
      if (finalizer.status === 'done') {
        this.finishAcceptance(missionId)
      }
      return
    }
    this.finishAcceptance(missionId)
  }

  private ensureRootSubtask(missionId: string): void {
    const mission = getMission(missionId)
    if (!mission || mission.rootSubtaskCreated || mission.subtasks.length) return
    updateMissionRecord(missionId, (m) => {
      if (m.rootSubtaskCreated || m.subtasks.length) return
      const now = Date.now()
      m.subtasks.push({
        id: newMissionSubtaskId(),
        title: '统筹与执行',
        instructions:
          '你是这项任务的负责人。评估目标后决定：直接完成，或用 mission_add_subtask 按需召集其他智能体并分配子任务。' +
          '记录并完成你本轮直接负责的工作后调用 finish；宿主会推进已委派的工作，全部结束后再启动你做最终汇总与验收。',
        assigneeAgentId: m.ownerAgentId,
        dependencyIds: [],
        role: 'orchestrator',
        status: 'pending',
        attempts: 0,
        attempt: 0,
        artifactIds: [],
        createdAt: now,
        updatedAt: now
      })
      m.rootSubtaskCreated = true
      appendMissionEvent(m, 'updated', '没有显式子任务，已创建负责人统筹子任务：由负责人自行拆解、组队与分派')
    })
    this.emitChanged(missionId)
  }

  private nextReadyOrdinary(mission: Mission): MissionSubtask | null {
    const activeAgents = new Set(
      mission.subtasks.filter((s) => s.status === 'running').map((s) => s.assigneeAgentId)
    )
    const done = new Set(mission.subtasks.filter((s) => s.status === 'done').map((s) => s.id))
    return (
      mission.subtasks
        .filter(
          (s) =>
            s.role !== 'finalizer' &&
            s.status === 'pending' &&
            !activeAgents.has(s.assigneeAgentId) &&
            s.dependencyIds.every((id) => done.has(id))
        )
        .sort((a, b) => a.createdAt - b.createdAt)[0] ?? null
    )
  }

  private budgetBlockReason(mission: Mission): string | null {
    const now = Date.now()
    if (mission.budget.deadlineAt !== undefined && now >= mission.budget.deadlineAt) {
      return '已经超过任务截止时间'
    }
    if (mission.budget.maxWallMs > 0) {
      const elapsed = now - (mission.startedAt ?? now) - mission.pausedAccumMs
      if (elapsed >= mission.budget.maxWallMs) return '已经达到任务最长执行时间'
    }
    if (mission.budget.maxAgentRuns > 0 && mission.usage.agentRuns >= mission.budget.maxAgentRuns) {
      return `已经达到最多派发次数（${mission.budget.maxAgentRuns}）`
    }
    if (mission.budget.maxCostUsd > 0 && mission.usage.costUsd >= mission.budget.maxCostUsd) {
      return `已经达到任务预算上限（$${mission.budget.maxCostUsd}）`
    }
    return null
  }

  private async dispatchSubtask(missionId: string, subtaskId: string): Promise<boolean> {
    const runtime = this.runtime
    if (!runtime) {
      this.markNeedsUser(missionId, '没有可用的任务调度运行时')
      return false
    }
    const before = getMission(missionId)
    if (!before) return false
    const target = before.subtasks.find((s) => s.id === subtaskId)
    if (!target || target.status !== 'pending') return false
    if (!getAgent(target.assigneeAgentId)) {
      this.markNeedsUser(missionId, `子任务「${target.title}」的负责人身份不存在`)
      return false
    }
    const maxAttempts = target.maxAttempts ?? before.budget.maxAttemptsPerSubtask
    if (target.attempts >= maxAttempts) {
      updateMissionRecord(missionId, (m) => {
        const subtask = m.subtasks.find((s) => s.id === subtaskId)
        if (subtask) {
          subtask.status = 'failed'
          subtask.error = subtask.error ?? '已达到最大尝试次数'
          subtask.updatedAt = Date.now()
          appendMissionEvent(m, 'subtask_failed', `子任务「${subtask.title}」已达到最大尝试次数`, subtask.assigneeAgentId, subtask.id)
        }
      })
      this.emitChanged(missionId)
      this.requestSchedule(missionId)
      return false
    }
    const block = this.budgetBlockReason(before)
    if (block) {
      this.markNeedsUser(missionId, block)
      return false
    }
    const attemptNo = target.attempts + 1
    const started = updateMissionRecord(missionId, (m) => {
      const subtask = m.subtasks.find((s) => s.id === subtaskId)
      if (!subtask) return
      subtask.status = 'running'
      subtask.attempt = attemptNo
      subtask.taskId = undefined
      subtask.startedAt = Date.now()
      subtask.finishedAt = undefined
      subtask.error = undefined
      subtask.summary = undefined
      subtask.taskArtifacts = undefined
      subtask.updatedAt = Date.now()
      m.usage.agentRuns += 1
      appendMissionEvent(
        m,
        'subtask_dispatched',
        `派发子任务「${subtask.title}」给 ${getAgent(subtask.assigneeAgentId)?.name ?? subtask.assigneeAgentId}（第 ${attemptNo} 次尝试）`,
        'system',
        subtask.id
      )
    })
    if (!started) return false
    const subtask = started.subtasks.find((s) => s.id === subtaskId)
    if (!subtask) return false
    const goal = this.buildTaskPrompt(started, subtask)
    let recordedTaskId = ''
    const opts: AgentStartOptions = {
      source: 'mission',
      agentId: subtask.assigneeAgentId,
      originDesktopKey: 'system',
      taskLabel: `协作任务「${started.title}」/ ${subtask.title}`,
      noMemory: true,
      observe: false,
      silentDone: true
    }
    try {
      const result = await runtime.startTask(goal, opts, undefined, (taskId) => {
        recordedTaskId = taskId
        this.taskBindings.set(taskId, { missionId, subtaskId })
        if (this.taskBindings.size > 1000) {
          const oldest = this.taskBindings.keys().next().value
          if (oldest) this.taskBindings.delete(oldest)
        }
        updateMissionRecord(missionId, (m) => {
          const current = m.subtasks.find((s) => s.id === subtaskId)
          if (!current || current.status !== 'running' || current.attempt !== attemptNo) return
          current.taskId = taskId
          current.updatedAt = Date.now()
        })
        this.emitChanged(missionId)
      })
      if (result.error || !result.taskId) {
        this.markDispatchFailed(missionId, subtaskId, result.error ?? '任务没有启动')
        return false
      }
      if (!recordedTaskId) {
        this.taskBindings.set(result.taskId, { missionId, subtaskId })
        updateMissionRecord(missionId, (m) => {
          const current = m.subtasks.find((s) => s.id === subtaskId)
          if (!current || current.status !== 'running' || current.attempt !== attemptNo) return
          current.taskId = result.taskId
          current.updatedAt = Date.now()
        })
        this.emitChanged(missionId)
      }
      this.armTimer(started)
      return true
    } catch (err) {
      this.markDispatchFailed(
        missionId,
        subtaskId,
        err instanceof Error ? err.message : String(err)
      )
      return false
    }
  }

  private markDispatchFailed(missionId: string, subtaskId: string, error: string): void {
    const updated = updateMissionRecord(missionId, (m) => {
      const subtask = m.subtasks.find((s) => s.id === subtaskId)
      if (subtask && subtask.status === 'running') {
        subtask.status = 'pending'
        subtask.taskId = undefined
        subtask.attempt = Math.max(0, subtask.attempt - 1)
        subtask.feedback = `子任务未能启动：${error}`
        subtask.updatedAt = Date.now()
        m.usage.agentRuns = Math.max(0, m.usage.agentRuns - 1)
        m.status = 'needs_user'
        m.needsUserReason = `子任务「${subtask.title}」无法启动：${error}`
        m.pausedAt = Date.now()
        appendMissionEvent(m, 'needs_user', m.needsUserReason, 'system', subtask.id)
      }
    })
    if (updated) {
      this.clearTimer(missionId)
      this.emitChanged(missionId)
    }
  }

  private createFinalizer(missionId: string): void {
    const updated = updateMissionRecord(missionId, (m) => {
      if (m.finalizerSubtaskId) return
      const ordinary = m.subtasks.filter((s) => s.role !== 'finalizer')
      const now = Date.now()
      const id = newMissionSubtaskId()
      m.subtasks.push({
        id,
        title: '汇总与验收',
        instructions:
          '检查全部子任务结果与共享产物，逐条核对任务目标和验收条件，给出清晰、可追溯的最终结论。' +
          '没有完成或没有证据支持的内容必须明确指出，不能假装通过。',
        assigneeAgentId: m.ownerAgentId,
        dependencyIds: ordinary.map((s) => s.id),
        role: 'finalizer',
        status: 'pending',
        attempts: 0,
        attempt: 0,
        artifactIds: [],
        createdAt: now,
        updatedAt: now
      })
      m.finalizerSubtaskId = id
      m.status = 'verifying'
      appendMissionEvent(m, 'finalizing', '全部执行子任务已完成，已进入汇总与验收', 'system', id)
    })
    if (updated) {
      this.emitChanged(missionId)
      this.requestSchedule(missionId)
    }
  }

  private finishAcceptance(missionId: string): void {
    const mission = getMission(missionId)
    if (!mission) return
    if (!['running', 'verifying'].includes(mission.status)) return
    // 先把不带检查结果的草稿报告写入共享目录，这样验收项可以检查 final-report.md 本身；
    // 机器检查完成后再把真实结果写回同一份报告。
    try {
      writeMissionReportFile(
        missionId,
        this.buildFinalReport({ ...mission, checkResults: mission.checkResults ?? [] })
      )
    } catch {
      /* 报告文件写入失败不阻断验收；最终内容仍保存在 mission.finalReport */
    }
    const results = evaluateMissionChecks(mission)
    const passed = results.every((r) => r.ok)
    const report = this.buildFinalReport({ ...mission, checkResults: results })
    try {
      const written = writeMissionReportFile(missionId, report)
      if (written.relativePath) {
        // 报告文件写入失败不阻断验收结果记录；报告内容仍在 mission.finalReport 中。
      }
    } catch {
      /* 磁盘写报告失败时仍保存文本报告 */
    }
    const updated = updateMissionRecord(missionId, (m) => {
      m.checkResults = results
      m.finalReport = report
      m.finalReportPath = 'final-report.md'
      m.lastSchedulerNote = passed ? '全部验收检查通过' : '验收检查未通过'
      appendMissionEvent(
        m,
        passed ? 'checks_passed' : 'checks_failed',
        passed
          ? `验收检查通过（${results.length} 项）`
          : `验收检查未通过：${results.filter((r) => !r.ok).map((r) => r.detail).join('；').slice(0, 800)}`
      )
    })
    if (!updated) return
    this.emitChanged(missionId)
    if (passed) {
      if (updated.requireUserApproval) {
        this.clearTimer(missionId)
        const awaiting = updateMissionRecord(missionId, (m) => {
          m.status = 'awaiting_approval'
          m.pausedAt = Date.now()
          appendMissionEvent(m, 'awaiting_approval', '自动验收已通过，等待用户确认最终结果')
        })
        if (awaiting) this.emitChanged(missionId)
        return
      }
      this.clearTimer(missionId)
      const completed = updateMissionRecord(missionId, (m) => {
        m.status = 'completed'
        m.finishedAt = Date.now()
        m.approvedAt = Date.now()
        m.approvedBy = 'system'
        appendMissionEvent(m, 'completed', '全部子任务与验收检查通过，协作任务完成')
      })
      if (completed) this.emitChanged(missionId)
      return
    }
    const finalizer = mission.subtasks.find((s) => s.role === 'finalizer')
    const maxAttempts = finalizer?.maxAttempts ?? mission.budget.maxAttemptsPerSubtask
    if (finalizer && mission.autoFinalize && finalizer.status === 'done') {
      const attempts = finalizer.attempts + 1
      if (attempts < maxAttempts) {
        const retry = updateMissionRecord(missionId, (m) => {
          const f = m.subtasks.find((s) => s.id === finalizer.id)
          if (!f) return
          f.status = 'pending'
          f.attempts = attempts
          f.taskId = undefined
          f.finishedAt = undefined
          f.feedback = `验收检查未通过，请修正后重新汇总：${results
            .filter((r) => !r.ok)
            .map((r) => r.detail)
            .join('；')
            .slice(0, 1500)}`
          f.updatedAt = Date.now()
          m.status = 'verifying'
          m.failureReason = undefined
          appendMissionEvent(
            m,
            'subtask_retry_scheduled',
            '验收失败，将重新进行汇总与验收',
            'system',
            f.id
          )
        })
        if (retry) {
          this.emitChanged(missionId)
          this.requestSchedule(missionId)
          return
        }
      }
    }
    this.failMission(
      missionId,
      `验收检查未通过：${results.filter((r) => !r.ok).map((r) => r.detail).join('；').slice(0, 1200)}`
    )
  }

  private markNeedsUser(missionId: string, reason: string): void {
    const mission = getMission(missionId)
    if (!mission || isMissionTerminal(mission.status)) return
    if (mission.status === 'paused' || mission.status === 'awaiting_approval') return
    const taskIds = this.collectActiveTaskIds(mission)
    this.suppressTasks(taskIds, 'needs_user')
    this.clearTimer(missionId)
    updateMissionRecord(missionId, (m) => {
      if (isMissionTerminal(m.status)) return
      m.status = 'needs_user'
      m.needsUserReason = reason
      m.pausedAt = Date.now()
      for (const subtask of m.subtasks) {
        if (subtask.status === 'running') {
          subtask.status = 'pending'
          subtask.taskId = undefined
          subtask.feedback = reason
          subtask.updatedAt = Date.now()
        }
      }
      appendMissionEvent(m, 'needs_user', reason)
    })
    this.emitChanged(missionId)
    void this.stopTaskIds(taskIds)
  }

  private failMission(missionId: string, reason: string): void {
    const mission = getMission(missionId)
    if (!mission || isMissionTerminal(mission.status)) return
    const taskIds = this.collectActiveTaskIds(mission)
    this.suppressTasks(taskIds, 'fail')
    this.clearTimer(missionId)
    updateMissionRecord(missionId, (m) => {
      if (isMissionTerminal(m.status)) return
      m.status = 'failed'
      m.failureReason = reason.slice(0, 2000)
      m.finishedAt = Date.now()
      for (const subtask of m.subtasks) {
        if (subtask.status === 'running') {
          subtask.status = 'pending'
          subtask.taskId = undefined
          subtask.feedback = reason
          subtask.updatedAt = Date.now()
        }
      }
      appendMissionEvent(m, 'failed', reason)
    })
    this.emitChanged(missionId)
    void this.stopTaskIds(taskIds)
  }

  /* ------------------------------ 任务输入 / 输出工具支持 ------------------------------ */

  addNote(
    missionId: string,
    input: { from: string; text: string; subtaskId?: string }
  ): MissionActionResult {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    const text = input.text.trim()
    if (!text) return { ok: false, error: '备注不能为空' }
    if (
      input.from !== 'system' &&
      input.from !== 'user' &&
      !mission.participantAgentIds.includes(input.from)
    ) {
      return { ok: false, error: '只有任务参与者可以写协作备注' }
    }
    const updated = updateMissionRecord(missionId, (m) => {
      const note = appendMissionNote(m, {
        from: input.from,
        text,
        ...(input.subtaskId ? { subtaskId: input.subtaskId } : {})
      })
      appendMissionEvent(m, 'note', `协作备注：${text.slice(0, 400)}`, input.from, input.subtaskId)
      void note
    })
    if (!updated) return { ok: false, error: '写入备注失败' }
    this.emitChanged(missionId)
    return { ok: true, mission: this.view(updated) }
  }

  publishAgentArtifact(input: {
    missionId: string
    publisher: string
    subtaskId?: string
    workspaceRoot: string
    allowOutsideWorkspace?: boolean
    sourcePath: string
    name?: string
    note?: string
  }): { ok: boolean; artifact?: MissionArtifact; error?: string } {
    const mission = getMission(input.missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    if (!mission.participantAgentIds.includes(input.publisher)) {
      return { ok: false, error: '只有任务参与者可以发布共享产物' }
    }
    if (input.subtaskId) {
      const subtask = mission.subtasks.find((s) => s.id === input.subtaskId)
      if (!subtask || subtask.assigneeAgentId !== input.publisher) {
        return { ok: false, error: '只能从自己负责的子任务发布共享产物' }
      }
    }
    try {
      const root = fs.realpathSync(path.resolve(input.workspaceRoot))
      const requested = path.isAbsolute(input.sourcePath)
        ? path.resolve(input.sourcePath)
        : path.resolve(root, input.sourcePath)
      const realSource = fs.realpathSync(requested)
      if (!input.allowOutsideWorkspace) resolveInsideRoot(root, path.relative(root, realSource))
      const result = publishArtifact({
        missionId: input.missionId,
        sourcePath: realSource,
        name: input.name,
        note: input.note,
        publisher: input.publisher,
        subtaskId: input.subtaskId
      })
      if (!result.ok) return result
      updateMissionRecord(input.missionId, (m) => {
        appendMissionEvent(
          m,
          'artifact_published',
          `${getAgent(input.publisher)?.name ?? input.publisher} 发布了共享产物「${result.artifact?.name}」v${result.artifact?.version}`,
          input.publisher,
          input.subtaskId
        )
      })
      this.emitChanged(input.missionId)
      return result
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  publishUserArtifact(
    missionId: string,
    sourcePath: string,
    note?: string
  ): { ok: boolean; artifact?: MissionArtifact; error?: string } {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (isMissionTerminal(mission.status)) return { ok: false, error: '协作任务已结束' }
    const result = publishArtifact({
      missionId,
      sourcePath,
      note,
      publisher: 'user'
    })
    if (!result.ok) return result
    updateMissionRecord(missionId, (m) => {
      appendMissionEvent(
        m,
        'artifact_attached',
        `用户添加了共享文件「${result.artifact?.name}」v${result.artifact?.version}`,
        'user'
      )
    })
    this.emitChanged(missionId)
    return result
  }

  readArtifactForAgent(
    missionId: string,
    agentId: string,
    input: { artifactId?: string; name?: string; version?: number }
  ): ReturnType<typeof readArtifact> {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (!mission.participantAgentIds.includes(agentId)) {
      return { ok: false, error: '只有任务参与者可以读取共享产物' }
    }
    return readArtifact(missionId, input)
  }

  importArtifactForAgent(input: {
    missionId: string
    agentId: string
    artifactId?: string
    name?: string
    version?: number
    workspaceRoot: string
    destination?: string
    overwrite?: boolean
  }): ReturnType<typeof importArtifact> {
    const mission = getMission(input.missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (!mission.participantAgentIds.includes(input.agentId)) {
      return { ok: false, error: '只有任务参与者可以导入共享产物' }
    }
    return importArtifact({
      missionId: input.missionId,
      artifactId: input.artifactId,
      name: input.name,
      version: input.version,
      workspaceRoot: input.workspaceRoot,
      destination: input.destination,
      overwrite: input.overwrite
    })
  }

  async failSubtaskByTask(taskId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
    const found = this.findSubtaskByTaskId(taskId)
    if (!found) return { ok: false, error: '这个任务不属于任何进行中的协作子任务' }
    const { mission, subtask } = found
    if (isMissionTerminal(mission.status) || subtask.status !== 'running') {
      return { ok: false, error: '协作子任务不在执行中' }
    }
    this.suppressTasks([taskId], 'fail_subtask')
    const now = Date.now()
    updateMissionRecord(mission.id, (m) => {
      const target = m.subtasks.find((s) => s.id === subtask.id)
      if (!target) return
      const maxAttempts = target.maxAttempts ?? m.budget.maxAttemptsPerSubtask
      target.attempts += 1
      target.status = target.attempts >= maxAttempts ? 'failed' : 'pending'
      target.taskId = undefined
      target.error = reason.slice(0, 4000)
      target.feedback = `子任务主动报告失败：${reason.slice(0, 2000)}`
      target.finishedAt = now
      target.updatedAt = now
      appendMissionEvent(
        m,
        'subtask_failed',
        `子任务「${target.title}」主动报告失败：${reason.slice(0, 1000)}`,
        target.assigneeAgentId,
        target.id
      )
      m.usage.failedSubtasks = m.subtasks.filter((s) => s.status === 'failed').length
    })
    this.emitChanged(mission.id)
    await this.stopTaskIds([taskId])
    this.requestSchedule(mission.id)
    return { ok: true }
  }

  /* ------------------------------ 内部工具 ------------------------------ */

  private buildTaskPrompt(mission: Mission, subtask: MissionSubtask): string {
    const lines: string[] = []
    lines.push('# 协作任务子任务')
    lines.push(`- 任务：「${mission.title}」`)
    lines.push(`- 总目标：${mission.goal}`)
    lines.push(`- 你的子任务：「${subtask.title}」`)
    if (subtask.feedback) lines.push(`- 上一次反馈（必须处理）：${subtask.feedback}`)
    lines.push('')
    lines.push('## 你的职责')
    lines.push(subtask.instructions || subtask.title)
    if (subtask.role === 'finalizer') {
      lines.push('')
      lines.push('## 汇总与验收要求')
      lines.push('- 这是最后的汇总与验收子任务，不要重复无关的外部操作。')
      lines.push('- 逐条对照下面的任务目标与验收条件，核对证据、共享文件和共享产物。')
      lines.push('- 结论必须区分“已证明通过 / 未通过 / 证据不足”，不能把未验证的内容写成通过。')
      lines.push('- 如果有验收条件未满足，请调用 mission_fail_subtask 说明缺项，而不是假装完成。')
      lines.push('- 你的 finish 摘要会成为最终报告的主体，宿主会把它保存到任务共享目录的 final-report.md。')
    }
    if (subtask.role === 'orchestrator') {
      lines.push('')
      lines.push('## 负责人自主统筹')
      lines.push('- 用户或创建者只把目标交给你一个人。不要等用户替你选人、拆子任务或分配工作。')
      lines.push('- 先判断怎么做：简单任务直接自己完成；需要其他专长、并行推进或独立复核时，由你决定召集谁、怎么分工、依赖如何安排。')
      lines.push('- 需要别人参与时，用 mission_add_subtask 给每个协作者创建自包含的子任务（写清交付物、验收要求和依赖），然后把任务列入你的统筹结果。不要用对等聊天代替任务交接。')
      const teammates = listAgents().filter((agent) => agent.id !== mission.ownerAgentId)
      lines.push('- 可召集的智能体：')
      if (teammates.length) {
        for (const teammate of teammates.slice(0, 40)) {
          const description = teammate.description.trim().replace(/\s+/g, ' ').slice(0, 140)
          lines.push(`  - ${teammate.name}（id: ${teammate.id}）${description ? `：${description}` : ''}`)
        }
      } else {
        lines.push('  - 当前没有其他智能体身份，你可以自己完成全部工作。')
      }
      lines.push('- 需要子智能体做独立研究时也可以用 spawn_subagent；但如果要由宿主跨轮追踪、汇总和验收，应把工作登记为协作子任务。')
      lines.push('- 你本人该做的工作也要实际做完。已委派的工作登记完毕后即可 finish，汇总本轮直接完成与已委派的内容；不要停下来等待协作者。宿主会按依赖派发，全部子任务结束后会再次启动你，对全部结果做最终汇总和验收。')
      lines.push('- 只有当交付物和证据都真正满足目标时，才能在最终验收中给出通过结论；未完成项必须明确指出。')
    }
    lines.push('')
    lines.push('## 验收条件')
    const criteria = mission.acceptanceCriteria
    if (criteria.length) {
      for (const [index, item] of criteria.entries()) lines.push(`${index + 1}. ${item}`)
    } else {
      lines.push('（没有额外的文本验收条件；仍需满足任务目标。）')
    }
    if (mission.checks.length) {
      lines.push('')
      lines.push('宿主会执行以下机器验收检查：')
      for (const check of mission.checks) {
        lines.push(
          `- ${check.type}${check.path ? ` path=${check.path}` : ''}${
            check.artifactName ? ` artifact=${check.artifactName}` : ''
          }${check.text !== undefined ? ` text=${JSON.stringify(check.text)}` : ''}`
        )
      }
    }
    const relevant = mission.subtasks.filter(
      (s) => s.id !== subtask.id && s.status === 'done'
    )
    if (relevant.length) {
      lines.push('')
      lines.push('## 已完成子任务的结果（只作参考）')
      let budget = 9000
      for (const item of relevant.slice(-16)) {
        const summary = (item.summary ?? '').slice(0, 1500)
        if (!summary) continue
        const line = `### ${item.title}（${getAgent(item.assigneeAgentId)?.name ?? item.assigneeAgentId}）\n${summary}`
        if (line.length > budget) break
        lines.push(line)
        budget -= line.length
      }
    }
    const latest = new Map<string, MissionArtifact>()
    for (const artifact of mission.artifacts) {
      const current = latest.get(artifact.name)
      if (!current || artifact.version > current.version) latest.set(artifact.name, artifact)
    }
    const artifacts = [...latest.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 30)
    if (artifacts.length) {
      lines.push('')
      lines.push('## 当前共享产物')
      for (const artifact of artifacts) {
        lines.push(
          `- ${artifact.name} v${artifact.version}（${artifact.bytes} 字节，id ${artifact.id}，发布者 ${
            getAgent(artifact.publisher)?.name ?? artifact.publisher
          }）${artifact.note ? `：${artifact.note}` : ''}`
        )
      }
    }
    if (mission.notes.length) {
      lines.push('')
      lines.push('## 最近协作备注')
      for (const note of mission.notes.slice(-12)) {
        lines.push(
          `- ${getAgent(note.from)?.name ?? (note.from === 'user' ? '用户' : note.from)}：${note.text.slice(0, 1000)}`
        )
      }
    }
    lines.push('')
    lines.push('## 协作与文件规则')
    lines.push(`- 你在任务「${mission.title}」中的子任务 id 是 ${subtask.id}。`)
    lines.push('- 继续拆分子任务：mission_add_subtask；写协作备注：mission_note；读取任务：mission_get / mission_list。')
    lines.push('- 每个智能体有自己的私有工作区。共享文件只能通过 mission_publish_artifact 发布；读取共享产物用 mission_read_artifact / mission_list_artifacts；放进自己的私有工作区用 mission_import_artifact。不要假设别人能直接读取你的私有路径。')
    lines.push('- 不要修改其他智能体的私有工作区，也不要伪造其他智能体的结论。')
    lines.push('- 完成时调用 finish，把关键结论、证据和未解决项写进 summary。如果确定无法完成，调用 mission_fail_subtask 说明原因，不要假装成功。')
    lines.push('- 任务面板和调度由宿主负责；不要调用 peer 消息工具来替代任务交接，也不要在 finish 之后再自行重复派发。')
    return lines.join('\n')
  }

  private buildFinalReport(mission: Mission): string {
    const finalizer = mission.subtasks.find((s) => s.role === 'finalizer')
    const ordinary = mission.subtasks.filter((s) => s.role !== 'finalizer')
    const lines: string[] = []
    lines.push(`# ${mission.title}`)
    lines.push('')
    lines.push('## 任务目标')
    lines.push(mission.goal)
    lines.push('')
    lines.push('## 最终结论')
    if (finalizer?.status === 'done' && finalizer.summary) {
      lines.push(finalizer.summary)
    } else {
      lines.push('（没有单独的汇总子任务，以下为各子任务结论汇总。）')
      for (const subtask of ordinary) {
        lines.push(`### ${subtask.title}`)
        lines.push(subtask.summary ?? subtask.error ?? '（无结论）')
        lines.push('')
      }
    }
    lines.push('')
    lines.push('## 子任务')
    for (const subtask of mission.subtasks) {
      const status =
        subtask.status === 'done'
          ? '完成'
          : subtask.status === 'failed'
            ? '失败'
            : subtask.status === 'running'
              ? '执行中'
              : subtask.status === 'stopped'
                ? '已停止'
                : '待执行'
      lines.push(
        `- ${subtask.title} · ${getAgent(subtask.assigneeAgentId)?.name ?? subtask.assigneeAgentId} · ${status}（尝试 ${subtask.attempt} 次）`
      )
    }
    if (mission.acceptanceCriteria.length) {
      lines.push('')
      lines.push('## 验收条件')
      for (const criterion of mission.acceptanceCriteria) lines.push(`- ${criterion}`)
    }
    if (mission.checkResults?.length) {
      lines.push('')
      lines.push('## 机器验收结果')
      for (const result of mission.checkResults) {
        lines.push(`- ${result.ok ? '通过' : '未通过'} · ${result.type} · ${result.detail}`)
      }
    }
    const latest = new Map<string, MissionArtifact>()
    for (const artifact of mission.artifacts) {
      const current = latest.get(artifact.name)
      if (!current || artifact.version > current.version) latest.set(artifact.name, artifact)
    }
    if (latest.size) {
      lines.push('')
      lines.push('## 共享产物')
      for (const artifact of [...latest.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        lines.push(
          `- ${artifact.name} v${artifact.version} · ${artifact.relativePath} · ${artifact.bytes} 字节 · sha256 ${artifact.sha256.slice(0, 16)}…`
        )
      }
    }
    lines.push('')
    lines.push(`生成时间：${new Date().toISOString()}`)
    return lines.join('\n')
  }

  private resumeStatus(mission: Mission): Mission['status'] {
    const ordinaryIncomplete = mission.subtasks.some(
      (s) => s.role !== 'finalizer' && s.status !== 'done'
    )
    if (ordinaryIncomplete) return 'running'
    if (mission.autoFinalize && mission.finalizerSubtaskId) return 'verifying'
    return 'running'
  }

  private collectActiveTaskIds(mission: Mission): string[] {
    return mission.subtasks
      .filter((s) => s.status === 'running' && s.taskId)
      .map((s) => s.taskId as string)
  }

  private suppressTasks(taskIds: readonly string[], kind: StopKind): void {
    for (const taskId of taskIds) this.suppressedTaskIds.set(taskId, kind)
  }

  private async stopTaskIds(taskIds: readonly string[]): Promise<void> {
    const runtime = this.runtime
    if (!runtime) {
      for (const taskId of taskIds) this.suppressedTaskIds.delete(taskId)
      return
    }
    for (const taskId of taskIds) {
      try {
        if (runtime.stopTaskTree) await runtime.stopTaskTree(taskId)
        else await runtime.stopTask(taskId)
      } catch {
        /* 任务可能已经自行结束 */
      } finally {
        this.suppressedTaskIds.delete(taskId)
      }
    }
  }

  private armTimer(mission: Mission): void {
    this.clearTimer(mission.id)
    if (mission.status !== 'running' && mission.status !== 'verifying') return
    const now = Date.now()
    let next = Number.POSITIVE_INFINITY
    if (mission.budget.deadlineAt !== undefined) next = Math.min(next, mission.budget.deadlineAt)
    if (mission.budget.maxWallMs > 0 && mission.startedAt !== undefined) {
      const elapsed = now - mission.startedAt - mission.pausedAccumMs
      const remaining = mission.budget.maxWallMs - elapsed
      next = Math.min(next, now + Math.max(0, remaining))
    }
    if (!Number.isFinite(next)) return
    const delay = Math.min(2_147_483_647, Math.max(0, next - now))
    const timer = setTimeout(() => {
      this.timers.delete(mission.id)
      this.onBudgetTimer(mission.id)
    }, delay)
    timer.unref?.()
    this.timers.set(mission.id, timer)
  }

  private clearTimer(missionId: string): void {
    const timer = this.timers.get(missionId)
    if (timer) clearTimeout(timer)
    this.timers.delete(missionId)
  }

  private onBudgetTimer(missionId: string): void {
    const mission = getMission(missionId)
    if (!mission) return
    if (mission.status !== 'running' && mission.status !== 'verifying') return
    const reason = this.budgetBlockReason(mission)
    if (reason) {
      this.markNeedsUser(missionId, reason)
      return
    }
    this.armTimer(mission)
  }

  private emitChanged(missionId: string): void {
    const event: MissionManagerEvent = { type: 'mission:changed', missionId }
    try {
      this.emitEvent({ type: 'mission:changed', missionId: event.missionId })
    } catch {
      /* 窗口未就绪 */
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        /* 单个订阅者失败不影响调度 */
      }
    }
  }
}

export const missionManager = new MissionManager()
