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
