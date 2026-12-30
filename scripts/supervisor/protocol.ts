/**
 * 外部进程监督者与桌面应用之间的共享协议。
 *
 * 这个文件必须保持“纯协议”：不依赖 Electron、不依赖 Node 内置模块，
 * 既会被监督者打包，也会被应用主进程打包。
 */

export const SUPERVISOR_PROTOCOL_VERSION = 1

export type SupervisorHandshakePhase = 'starting' | 'healthy' | 'degraded' | 'stopping'
export type SupervisorHandshakeVerdict = 'healthy' | 'degraded' | 'failed' | 'pending'
export type SupervisorStopReason = 'user' | 'update' | 'shutdown' | 'restart'

/**
 * 应用启动握手。应用写入 `<supervisorRoot>/handshake/<slotId>.json`：
 * - phase 'starting' 表示进程已启动、尚未完成启动自检；
 * - phase 'healthy' / 'degraded' 携带内核 runStartupSelfCheck 的结论；
 * - phase 'stopping' 在 before-quit 时写入，带停止原因。
 * 监督者只信任 `rollbackRecommended` / `versionFailures` 作为版本故障，
 * 外部服务故障表现为 `degraded` 且 `rollbackRecommended=false`。
 */
export interface SupervisorHandshake {
  formatVersion: number
  slot: string
  pid: number
  version: string
  phase: SupervisorHandshakePhase
  verdict: SupervisorHandshakeVerdict
  detail: string
  rollbackRecommended: boolean
  versionFailures: string[]
  externalFailures: string[]
  degradedReasons: string[]
  /** 状态发生变化时更新。 */
  updatedAt: number
  /** 心跳时间；观察期由监督者检查它是否足够新鲜。 */
  heartbeat: number
  stopReason?: SupervisorStopReason
}

export type SupervisorRequestAction = 'activate-candidate' | 'start'

/**
 * 独立更新器安装完候选版本后写入 `<supervisorRoot>/requests/<id>.json`。
 * 监督者轮询队列，处理后把结果写到 `requests/done/<id>.json`。
 */
export interface SupervisorRequest {
  formatVersion: number
  id: string
  action: SupervisorRequestAction
  slotId?: string
  version?: string
  path?: string
  requestedAt: number
  pid?: number
}

export interface SupervisorRequestResult {
  formatVersion: number
  id: string
  action: SupervisorRequestAction
  outcome: 'accepted' | 'rejected'
  reason?: string
  slotId?: string
  processedAt: number
}

export interface SupervisorRequestDone {
  request: SupervisorRequest
  result: SupervisorRequestResult
}

export const HANDSHAKE_PHASES: readonly SupervisorHandshakePhase[] = ['starting', 'healthy', 'degraded', 'stopping']
export const HANDSHAKE_VERDICTS: readonly SupervisorHandshakeVerdict[] = ['healthy', 'degraded', 'failed', 'pending']
export const STOP_REASONS: readonly SupervisorStopReason[] = ['user', 'update', 'shutdown', 'restart']

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/**
 * 基础结构校验。槽位、pid 与版本的匹配由监督者结合自己的运行时另行判断。
 * 无法解析的手握手文件按“缺失”处理，而不是猜测其中的状态。
 */
export function parseSupervisorHandshake(value: unknown): SupervisorHandshake | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (raw.formatVersion !== SUPERVISOR_PROTOCOL_VERSION) return undefined
  if (typeof raw.slot !== 'string' || !raw.slot) return undefined
  if (!Number.isInteger(raw.pid) || (raw.pid as number) <= 0) return undefined
  if (typeof raw.version !== 'string') return undefined
  if (!HANDSHAKE_PHASES.includes(raw.phase as SupervisorHandshakePhase)) return undefined
  if (!HANDSHAKE_VERDICTS.includes(raw.verdict as SupervisorHandshakeVerdict)) return undefined
  if (typeof raw.detail !== 'string') return undefined
  if (typeof raw.rollbackRecommended !== 'boolean') return undefined
  if (!stringArray(raw.versionFailures)) return undefined
  if (!stringArray(raw.externalFailures)) return undefined
  if (!stringArray(raw.degradedReasons)) return undefined
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return undefined
  if (typeof raw.heartbeat !== 'number' || !Number.isFinite(raw.heartbeat)) return undefined
  if (raw.stopReason !== undefined && !STOP_REASONS.includes(raw.stopReason as SupervisorStopReason)) {
    return undefined
  }
  return raw as unknown as SupervisorHandshake
}

export function parseSupervisorRequest(value: unknown): SupervisorRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (raw.formatVersion !== SUPERVISOR_PROTOCOL_VERSION) return undefined
  if (typeof raw.id !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(raw.id)) return undefined
  if (raw.action !== 'activate-candidate' && raw.action !== 'start') return undefined
  if (typeof raw.requestedAt !== 'number' || !Number.isFinite(raw.requestedAt)) return undefined
  if (raw.action === 'activate-candidate') {
    if (typeof raw.slotId !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(raw.slotId)) return undefined
    if (typeof raw.version !== 'string' || !raw.version) return undefined
    if (typeof raw.path !== 'string' || !raw.path) return undefined
  }
  return raw as unknown as SupervisorRequest
}

export function isSupervisorStopReason(value: unknown): value is SupervisorStopReason {
  return STOP_REASONS.includes(value as SupervisorStopReason)
}
