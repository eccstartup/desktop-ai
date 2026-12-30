export interface UpdateAsset {
  name: string
  size: number
  url: string
  digest?: string
}

export interface UpdateCheckResult {
  ok: boolean
  currentVersion: string
  latestVersion?: string
  hasUpdate?: boolean
  releaseUrl?: string
  notes?: string
  publishedAt?: string
  asset?: UpdateAsset
  error?: string
}

export interface UpdateDownloadResult {
  ok: boolean
  path?: string
  name?: string
  size?: number
  version?: string
  error?: string
}

export interface UpdateProgressEvent {
  phase: 'download' | 'verify' | 'done' | 'error'
  name?: string
  received?: number
  total?: number
  percent?: number
  error?: string
}

/** 外部版本监督者的状态视图（界面只读展示，不拥有激活 / 回滚决定）。 */
export interface SupervisorSlotStatus {
  id: string
  version: string
  path: string
}

export interface SupervisorStatusView {
  root: string
  installed: boolean
  current?: SupervisorSlotStatus
  stable?: SupervisorSlotStatus
  candidate?: SupervisorSlotStatus & { status?: string }
  quarantined: Array<{ id: string; version: string; reason?: string }>
  lastRollbackReason?: string
  running?: {
    slotId: string
    version?: string
    path?: string
    pid?: number
    role?: string
    startedAt?: number
    kernelCurrent?: string
    kernelStable?: string
    candidate?: string
    retryAt?: number
    awaitingUpdate?: boolean
  }
  observationWindowMs?: number
  updatedAt?: number
}
