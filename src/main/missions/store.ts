import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  Mission,
  MissionArtifact,
  MissionBudget,
  MissionCheck,
  MissionCheckResult,
  MissionEvent,
  MissionEventType,
  MissionLateCompletion,
  MissionNote,
  MissionSubtask,
  MissionSubtaskStatus,
  MissionUsage
} from '../../shared/mission'
import { isMissionTerminal, MISSION_STATUS_LABELS, isMissionActive } from '../../shared/mission'
import { dataDir, readDataJson, writeDataJson } from '../store'

const FILE = 'missions.json'
const VERSION = 1
const MAX_MISSIONS = 200
const MAX_SUBTASKS = 200
const MAX_EVENTS = 1500
const MAX_NOTES = 400
const MAX_ARTIFACTS = 500
const MAX_LATE_COMPLETIONS = 50

interface MissionsFile {
  version: number
  missions: Mission[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function str(value: unknown, fallback = '', max = 4096): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback
}

function optStr(value: unknown, max = 4096): string | undefined {
  return typeof value === 'string' && value.trim() ? value.slice(0, max) : undefined
}

function num(value: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function uniqueStrings(value: unknown, limit = 200): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const next = item.trim()
    if (!next || out.includes(next)) continue
    out.push(next.slice(0, 256))
    if (out.length >= limit) break
  }
  return out
}

function validId(value: unknown, prefix?: string): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{1,80}$/.test(value) &&
    (!prefix || value.startsWith(prefix))
  )
}

export function newMissionId(): string {
  return `ms_${crypto.randomBytes(6).toString('hex')}`
}

export function newMissionSubtaskId(): string {
  return `mt_${crypto.randomBytes(5).toString('hex')}`
}

export function newMissionEventId(): string {
  return `me_${crypto.randomBytes(4).toString('hex')}`
}

export function newMissionNoteId(): string {
  return `mn_${crypto.randomBytes(4).toString('hex')}`
}

export function newMissionArtifactId(): string {
  return `ma_${crypto.randomBytes(5).toString('hex')}`
}

export function newMissionCheckId(): string {
  return `mc_${crypto.randomBytes(4).toString('hex')}`
}

export function defaultMissionBudget(): MissionBudget {
  return {
    maxParallel: 2,
    maxAgentRuns: 0,
    maxAttemptsPerSubtask: 2,
    maxWallMs: 0,
    maxCostUsd: 0
  }
}

export function emptyMissionUsage(): MissionUsage {
  return {
    agentRuns: 0,
    doneSubtasks: 0,
    failedSubtasks: 0,
    rounds: 0,
    toolCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0
  }
}

function normalizeBudget(raw: unknown): MissionBudget {
  const base = defaultMissionBudget()
  if (!isPlainObject(raw)) return base
  return {
    maxParallel: num(raw['maxParallel'], base.maxParallel, 1, 32),
    maxAgentRuns: num(raw['maxAgentRuns'], base.maxAgentRuns, 0, 100000),
    maxAttemptsPerSubtask: num(raw['maxAttemptsPerSubtask'], base.maxAttemptsPerSubtask, 1, 20),
    maxWallMs: num(raw['maxWallMs'], base.maxWallMs, 0, 366 * 24 * 60 * 60 * 1000),
    maxCostUsd: num(raw['maxCostUsd'], base.maxCostUsd, 0, 1_000_000),
    ...(typeof raw['deadlineAt'] === 'number' && Number.isFinite(raw['deadlineAt']) && raw['deadlineAt'] > 0
      ? { deadlineAt: raw['deadlineAt'] }
      : {})
  }
}

function normalizeUsage(raw: unknown): MissionUsage {
  const base = emptyMissionUsage()
  if (!isPlainObject(raw)) return base
  return {
    agentRuns: num(raw['agentRuns'], 0),
    doneSubtasks: num(raw['doneSubtasks'], 0),
    failedSubtasks: num(raw['failedSubtasks'], 0),
    rounds: num(raw['rounds'], 0),
    toolCalls: num(raw['toolCalls'], 0),
    promptTokens: num(raw['promptTokens'], 0),
    completionTokens: num(raw['completionTokens'], 0),
    costUsd: num(raw['costUsd'], 0)
  }
}

function normalizeCheck(raw: unknown): MissionCheck | null {
  if (!isPlainObject(raw)) return null
  const type = raw['type']
  const allowed: MissionCheck['type'][] = [
    'file_exists',
    'file_not_exists',
    'file_contains',
    'file_not_contains',
    'artifact_exists',
    'artifact_contains'
  ]
  if (!allowed.includes(type as MissionCheck['type'])) return null
  const check: MissionCheck = {
    id: validId(raw['id'], 'mc_') ? raw['id'] : newMissionCheckId(),
    type: type as MissionCheck['type']
  }
  const p = optStr(raw['path'], 600)
  if (p) check.path = p
  const artifactName = optStr(raw['artifactName'], 300)
  if (artifactName) check.artifactName = artifactName
  const text = typeof raw['text'] === 'string' ? raw['text'].slice(0, 2000) : undefined
  if (text !== undefined) check.text = text
  if (raw['ignoreCase'] === true) check.ignoreCase = true
  return check
}

function normalizeCheckResult(raw: unknown): MissionCheckResult | null {
  if (!isPlainObject(raw)) return null
  const type = raw['type']
  if (typeof type !== 'string') return null
  return {
    checkId: str(raw['checkId'], '', 80),
    type: type as MissionCheck['type'],
    ok: raw['ok'] === true,
    detail: str(raw['detail'], '', 2000),
    checkedAt: num(raw['checkedAt'], Date.now())
  }
}

function normalizeEvent(raw: unknown): MissionEvent | null {
  if (!isPlainObject(raw)) return null
  const type = raw['type']
  if (typeof type !== 'string') return null
  return {
    id: validId(raw['id'], 'me_') ? raw['id'] : newMissionEventId(),
    ts: num(raw['ts'], Date.now()),
    type: type as MissionEventType,
    message: str(raw['message'], '', 4000),
    ...(optStr(raw['actor'], 200) ? { actor: optStr(raw['actor'], 200) } : {}),
    ...(optStr(raw['subtaskId'], 80) ? { subtaskId: optStr(raw['subtaskId'], 80) } : {})
  }
}

function normalizeNote(raw: unknown): MissionNote | null {
  if (!isPlainObject(raw)) return null
  return {
    id: validId(raw['id'], 'mn_') ? raw['id'] : newMissionNoteId(),
    from: str(raw['from'], 'system', 200),
    text: str(raw['text'], '', 8000),
    ts: num(raw['ts'], Date.now()),
    ...(optStr(raw['subtaskId'], 80) ? { subtaskId: optStr(raw['subtaskId'], 80) } : {})
  }
}

function normalizeArtifact(raw: unknown): MissionArtifact | null {
  if (!isPlainObject(raw)) return null
  const name = optStr(raw['name'], 300)
  const relativePath = optStr(raw['relativePath'], 1000)
  if (!name || !relativePath) return null
  return {
    id: validId(raw['id'], 'ma_') ? raw['id'] : newMissionArtifactId(),
    name,
    version: num(raw['version'], 1, 1, 100000),
    kind: raw['kind'] === 'report' ? 'report' : 'file',
    relativePath,
    publisher: str(raw['publisher'], 'system', 200),
    ...(optStr(raw['subtaskId'], 80) ? { subtaskId: optStr(raw['subtaskId'], 80) } : {}),
    bytes: num(raw['bytes'], 0),
    sha256: str(raw['sha256'], '', 128),
    ...(optStr(raw['note'], 2000) ? { note: optStr(raw['note'], 2000) } : {}),
    createdAt: num(raw['createdAt'], Date.now())
  }
}

function normalizeSubtask(raw: unknown, existingIds: Set<string>): MissionSubtask | null {
  if (!isPlainObject(raw)) return null
  const id = validId(raw['id'], 'mt_') ? raw['id'] : newMissionSubtaskId()
  const title = optStr(raw['title'], 300)
  if (!title) return null
  existingIds.add(id)
  const statusRaw = raw['status']
  const status: MissionSubtaskStatus = [
    'pending',
    'running',
    'done',
    'failed',
    'stopped'
  ].includes(statusRaw as MissionSubtaskStatus)
    ? (statusRaw as MissionSubtaskStatus)
    : 'pending'
  const subtask: MissionSubtask = {
    id,
    title,
    instructions: str(raw['instructions'], '', 12000),
    assigneeAgentId: str(raw['assigneeAgentId'], '', 80),
    dependencyIds: uniqueStrings(raw['dependencyIds'], 100),
    status,
    attempts: num(raw['attempts'], 0, 0, 1000),
    attempt: num(raw['attempt'], 0, 0, 1000),
    ...(raw['role'] === 'finalizer' || raw['role'] === 'orchestrator'
      ? { role: raw['role'] as 'finalizer' | 'orchestrator' }
      : {}),
    artifactIds: uniqueStrings(raw['artifactIds'], 200),
    ...(typeof raw['maxAttempts'] === 'number' && Number.isFinite(raw['maxAttempts'])
      ? { maxAttempts: num(raw['maxAttempts'], 1, 1, 20) }
      : {}),
    ...(optStr(raw['taskId'], 120) ? { taskId: optStr(raw['taskId'], 120) } : {}),
    ...(typeof raw['startedAt'] === 'number' ? { startedAt: num(raw['startedAt'], 0) } : {}),
    ...(typeof raw['finishedAt'] === 'number' ? { finishedAt: num(raw['finishedAt'], 0) } : {}),
    ...(optStr(raw['summary'], 12000) ? { summary: optStr(raw['summary'], 12000) } : {}),
    ...(optStr(raw['error'], 4000) ? { error: optStr(raw['error'], 4000) } : {}),
    ...(optStr(raw['feedback'], 4000) ? { feedback: optStr(raw['feedback'], 4000) } : {}),
    ...(Array.isArray(raw['taskArtifacts'])
      ? { taskArtifacts: uniqueStrings(raw['taskArtifacts'], 200) }
      : {}),
    ...(isPlainObject(raw['verification'])
      ? { verification: raw['verification'] as unknown as MissionSubtask['verification'] }
      : {}),
    createdAt: num(raw['createdAt'], Date.now()),
    updatedAt: num(raw['updatedAt'], Date.now())
  }
  return subtask
}

function normalizeLateCompletion(raw: unknown): MissionLateCompletion | null {
  if (!isPlainObject(raw) || typeof raw['taskId'] !== 'string') return null
  return {
    ts: num(raw['ts'], Date.now()),
    taskId: raw['taskId'],
    status: str(raw['status'], 'unknown', 40),
    ...(optStr(raw['subtaskId'], 80) ? { subtaskId: optStr(raw['subtaskId'], 80) } : {}),
    ...(optStr(raw['summary'], 2000) ? { summary: optStr(raw['summary'], 2000) } : {})
  }
}

function normalizeMission(raw: unknown): Mission | null {
  if (!isPlainObject(raw) || !validId(raw['id'], 'ms_')) return null
  const title = optStr(raw['title'], 300)
  const goal = optStr(raw['goal'], 12000)
  const ownerAgentId = optStr(raw['ownerAgentId'], 80)
  if (!title || !goal || !ownerAgentId) return null
  const statusRaw = raw['status']
  const status = (Object.keys(MISSION_STATUS_LABELS) as Mission['status'][]).includes(
    statusRaw as Mission['status']
  )
    ? (statusRaw as Mission['status'])
    : 'pending'
  const subtaskIds = new Set<string>()
  const subtasks: MissionSubtask[] = []
  if (Array.isArray(raw['subtasks'])) {
    for (const item of raw['subtasks'].slice(0, MAX_SUBTASKS)) {
      const subtask = normalizeSubtask(item, subtaskIds)
      if (subtask) subtasks.push(subtask)
    }
  }
  for (const subtask of subtasks) {
    subtask.dependencyIds = subtask.dependencyIds.filter(
      (id) => id !== subtask.id && subtaskIds.has(id)
    )
  }
  const participantAgentIds = uniqueStrings(raw['participantAgentIds'], 100)
  if (!participantAgentIds.includes(ownerAgentId)) participantAgentIds.unshift(ownerAgentId)
  const finishedAt = typeof raw['finishedAt'] === 'number' ? raw['finishedAt'] : undefined
  const mission: Mission = {
    id: raw['id'],
    title,
    goal,
    ownerAgentId,
    participantAgentIds,
    createdBy: str(raw['createdBy'], 'user', 80),
    originDesktopKey: str(raw['originDesktopKey'], 'system', 120),
    status,
    subtasks,
    acceptanceCriteria: uniqueStrings(raw['acceptanceCriteria'], 60).map((x) => x.slice(0, 2000)),
    checks: Array.isArray(raw['checks'])
      ? raw['checks']
          .slice(0, 80)
          .map(normalizeCheck)
          .filter((x): x is MissionCheck => Boolean(x))
      : [],
    autoFinalize: bool(raw['autoFinalize'], true),
    requireUserApproval: bool(raw['requireUserApproval'], false),
    budget: normalizeBudget(raw['budget']),
    usage: normalizeUsage(raw['usage']),
    pausedAccumMs: num(raw['pausedAccumMs'], 0),
    revisionCount: num(raw['revisionCount'], 0),
    rootSubtaskCreated: bool(raw['rootSubtaskCreated'], false),
    artifacts: Array.isArray(raw['artifacts'])
      ? raw['artifacts']
          .slice(0, MAX_ARTIFACTS)
          .map(normalizeArtifact)
          .filter((x): x is MissionArtifact => Boolean(x))
      : [],
    notes: Array.isArray(raw['notes'])
      ? raw['notes']
          .slice(-MAX_NOTES)
          .map(normalizeNote)
          .filter((x): x is MissionNote => Boolean(x))
      : [],
    events: Array.isArray(raw['events'])
      ? raw['events']
          .slice(-MAX_EVENTS)
          .map(normalizeEvent)
          .filter((x): x is MissionEvent => Boolean(x))
      : [],
    lateCompletions: Array.isArray(raw['lateCompletions'])
      ? raw['lateCompletions']
          .slice(-MAX_LATE_COMPLETIONS)
          .map(normalizeLateCompletion)
          .filter((x): x is MissionLateCompletion => Boolean(x))
      : [],
    createdAt: num(raw['createdAt'], Date.now()),
    updatedAt: num(raw['updatedAt'], Date.now())
  }
  if (Array.isArray(raw['checkResults'])) {
    mission.checkResults = raw['checkResults']
      .slice(0, 80)
      .map(normalizeCheckResult)
      .filter((x): x is MissionCheckResult => Boolean(x))
  }
  if (optStr(raw['finalizerSubtaskId'], 80)) mission.finalizerSubtaskId = optStr(raw['finalizerSubtaskId'], 80)
  if (typeof raw['startedAt'] === 'number') mission.startedAt = num(raw['startedAt'], 0)
  if (typeof raw['pausedAt'] === 'number') mission.pausedAt = num(raw['pausedAt'], 0)
  if (finishedAt !== undefined) mission.finishedAt = finishedAt
  if (typeof raw['approvedAt'] === 'number') mission.approvedAt = num(raw['approvedAt'], 0)
  if (optStr(raw['approvedBy'], 200)) mission.approvedBy = optStr(raw['approvedBy'], 200)
  if (optStr(raw['finalReport'], 60000)) mission.finalReport = optStr(raw['finalReport'], 60000)
  if (optStr(raw['finalReportPath'], 500)) mission.finalReportPath = optStr(raw['finalReportPath'], 500)
  if (optStr(raw['needsUserReason'], 1000)) mission.needsUserReason = optStr(raw['needsUserReason'], 1000)
  if (optStr(raw['failureReason'], 2000)) mission.failureReason = optStr(raw['failureReason'], 2000)
  if (optStr(raw['stopReason'], 1000)) mission.stopReason = optStr(raw['stopReason'], 1000)
  if (optStr(raw['lastSchedulerNote'], 1000)) mission.lastSchedulerNote = optStr(raw['lastSchedulerNote'], 1000)
  if (isMissionTerminal(mission.status) && !mission.finishedAt) mission.finishedAt = mission.updatedAt
  if (mission.status === 'completed' && mission.usage.doneSubtasks === 0) {
    mission.usage.doneSubtasks = mission.subtasks.filter((s) => s.status === 'done').length
  }
  return mission
}

function loadFile(): MissionsFile {
  const raw = readDataJson<MissionsFile | Mission[] | null>(FILE, null)
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw['missions'])
      ? raw['missions']
      : []
  const missions: Mission[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const mission = normalizeMission(item)
    if (!mission || seen.has(mission.id)) continue
    seen.add(mission.id)
    missions.push(mission)
  }
  return { version: VERSION, missions }
}

function saveFile(missions: Mission[]): void {
  // 活动任务永不因总数限制被淘汰；超过上限时只淘汰最久以前结束的记录。
  const active = missions.filter((mission) => isMissionActive(mission.status))
  const finished = missions
    .filter((mission) => !isMissionActive(mission.status))
    .sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt))
  const kept = [...active, ...finished.slice(0, Math.max(0, MAX_MISSIONS - active.length))]
  writeDataJson(FILE, { version: VERSION, missions: kept } satisfies MissionsFile)
}

export function listMissions(): Mission[] {
  return loadFile().missions.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getMission(id: string): Mission | null {
  return loadFile().missions.find((mission) => mission.id === id) ?? null
}

export function insertMission(mission: Mission): void {
  const missions = loadFile().missions
  const index = missions.findIndex((item) => item.id === mission.id)
  if (index >= 0) missions[index] = mission
  else missions.push(mission)
  saveFile(missions)
}

/** 同步读改写；updater 内可直接修改 mission。找不到或 updater 抛错时返回 null。 */
export function updateMissionRecord(
  id: string,
  updater: (mission: Mission) => void | boolean
): Mission | null {
  const file = loadFile()
  const mission = file.missions.find((item) => item.id === id)
  if (!mission) return null
  const result = updater(mission)
  if (result === false) return null
  mission.updatedAt = Date.now()
  saveFile(file.missions)
  return mission
}

export function deleteMissionRecord(id: string): boolean {
  const file = loadFile()
  const next = file.missions.filter((mission) => mission.id !== id)
  if (next.length === file.missions.length) return false
  saveFile(next)
  return true
}

export function appendMissionEvent(
  mission: Mission,
  type: MissionEventType,
  message: string,
  actor?: string,
  subtaskId?: string
): MissionEvent {
  const event: MissionEvent = {
    id: newMissionEventId(),
    ts: Date.now(),
    type,
    message: message.slice(0, 4000),
    ...(actor ? { actor: actor.slice(0, 200) } : {}),
    ...(subtaskId ? { subtaskId } : {})
  }
  mission.events.push(event)
  if (mission.events.length > MAX_EVENTS) mission.events.splice(0, mission.events.length - MAX_EVENTS)
  return event
}

export function appendMissionNote(
  mission: Mission,
  input: { from: string; text: string; subtaskId?: string }
): MissionNote {
  const note: MissionNote = {
    id: newMissionNoteId(),
    from: input.from.slice(0, 200),
    text: input.text.slice(0, 8000),
    ts: Date.now(),
    ...(input.subtaskId ? { subtaskId: input.subtaskId } : {})
  }
  mission.notes.push(note)
  if (mission.notes.length > MAX_NOTES) mission.notes.splice(0, mission.notes.length - MAX_NOTES)
  return note
}

export function missionRootDir(id: string): string {
  if (!validId(id, 'ms_')) throw new Error('协作任务 id 无效')
  return path.join(dataDir(), 'missions', id)
}

export function missionSharedDir(id: string): string {
  return path.join(missionRootDir(id), 'shared')
}

export function ensureMissionSharedDir(id: string): string {
  const dir = missionSharedDir(id)
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true })
  return dir
}

/** 仅测试 / 显式管理使用。 */
export function clearAllMissions(): void {
  writeDataJson(FILE, { version: VERSION, missions: [] } satisfies MissionsFile)
}

export function missionTotals(missions: readonly Mission[]): {
  total: number
  active: number
  pending: number
  running: number
  waitingUser: number
} {
  return {
    total: missions.length,
    active: missions.filter((m) => isMissionActive(m.status)).length,
    pending: missions.filter((m) => m.status === 'pending').length,
    running: missions.filter(
      (m) => m.status === 'running' || m.status === 'verifying' || m.status === 'awaiting_approval'
    ).length,
    waitingUser: missions.filter((m) => m.status === 'needs_user').length
  }
}
