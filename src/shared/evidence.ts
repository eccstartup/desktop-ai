export const DEFAULT_EVIDENCE_RETENTION_DAYS = 7
export const MAX_EVIDENCE_RETENTION_DAYS = 365
export const PERMANENT_EVIDENCE_RETENTION_DAYS = 0

/** 归一化设置中的保留天数；0 表示永久保存，其它非法值回退到默认 7 天。 */
export function normalizeEvidenceRetentionDays(value: unknown): number {
  const days =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(days) || days < 0) return DEFAULT_EVIDENCE_RETENTION_DAYS
  if (days === PERMANENT_EVIDENCE_RETENTION_DAYS) return PERMANENT_EVIDENCE_RETENTION_DAYS
  return Math.max(1, Math.min(MAX_EVIDENCE_RETENTION_DAYS, Math.floor(days)))
}

/** 解析输入框里的天数；仅接受 1–365 的整数，0 留给「永久保存」开关。 */
export function parseEvidenceRetentionDays(draft: string): number | null {
  const text = draft.trim()
  if (!/^\d+$/.test(text)) return null
  const days = Number(text)
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_EVIDENCE_RETENTION_DAYS) return null
  return days
}
