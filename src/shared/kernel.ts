/**
 * 内核版本槽的界面 / 工具视图类型。
 *
 * 机制与状态机在 zhiliao-core（src/self/kernel-update.ts）；这里只是给桌面
 * 设置页、IPC 和模型工具传输的只读投影，不参与版本决策。
 */

export interface KernelSlotView {
  id: string
  kernelVersion: string
  status: string
  path: string
  attempts: number
  createdAt: number
  updatedAt: number
  current: boolean
  stable: boolean
  candidate: boolean
  apiVersion?: number
  sourceDigest?: string
  failureReason?: string
  promotedAt?: number
  activatedAt?: number
}

export interface KernelObservationView {
  slotId: string
  startedAt: number
  windowMs: number
  pid: number
}

export interface KernelStatusView {
  root: string
  sourcePath: string
  sourceExists: boolean
  /** 当前进程实际加载的版本槽（可能是 bundled）。 */
  loaded: {
    id: string
    kernelVersion?: string
    bundled: boolean
    trial: boolean
    rolledBackFrom?: string
    rollbackReason?: string
  }
  current?: string
  stable?: string
  candidate?: string
  lastRollbackReason?: string
  observation?: KernelObservationView
  lastBuild?: {
    at: number
    ok: boolean
    stage?: string
    version?: string
    slotId?: string
    reason?: string
    durationMs?: number
    tests?: { ran: boolean; total: number; passed: number; failed: number }
  }
  slots: KernelSlotView[]
  toolchain: {
    node?: string
    typescript?: boolean
    builder?: boolean
    tests?: boolean
  }
  /** 最近一次内核兼容性检查发现的不兼容扩展（如引擎版本不符）。 */
  incompatibleExtensions: Array<{ agentId: string; extensionId: string; reason: string }>
}

export interface KernelBuildView {
  ok: boolean
  stage: string
  slotId?: string
  kernelVersion?: string
  sourceDigest?: string
  durationMs?: number
  tests?: { ran: boolean; total: number; passed: number; failed: number }
  errors?: string[]
  logTail?: string
  reason?: string
}

export interface KernelActionView {
  ok: boolean
  message?: string
  slotId?: string
  restarting?: boolean
  rolledBackFrom?: string
  reason?: string
  errors?: string[]
}
