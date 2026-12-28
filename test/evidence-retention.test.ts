import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dataPath } from '../src/main/store'
import { evidenceStore } from '../src/main/agent/evidence'
import {
  DEFAULT_EVIDENCE_RETENTION_DAYS,
  MAX_EVIDENCE_RETENTION_DAYS,
  normalizeEvidenceRetentionDays,
  parseEvidenceRetentionDays,
  PERMANENT_EVIDENCE_RETENTION_DAYS
} from '../src/shared/evidence'

describe('evidence retention setting', () => {
  it('parses typed day counts and rejects blank or out-of-range input', () => {
    expect(parseEvidenceRetentionDays('1')).toBe(1)
    expect(parseEvidenceRetentionDays(' 30 ')).toBe(30)
    expect(parseEvidenceRetentionDays('365')).toBe(MAX_EVIDENCE_RETENTION_DAYS)
    expect(parseEvidenceRetentionDays('')).toBeNull()
    expect(parseEvidenceRetentionDays('0')).toBeNull()
    expect(parseEvidenceRetentionDays('366')).toBeNull()
    expect(parseEvidenceRetentionDays('3.5')).toBeNull()
    expect(parseEvidenceRetentionDays('-7')).toBeNull()
    expect(parseEvidenceRetentionDays('7天')).toBeNull()
  })

  it('normalizes existing settings while preserving permanent retention', () => {
    expect(normalizeEvidenceRetentionDays(PERMANENT_EVIDENCE_RETENTION_DAYS)).toBe(0)
    expect(normalizeEvidenceRetentionDays(30)).toBe(30)
    expect(normalizeEvidenceRetentionDays(1.9)).toBe(1)
    expect(normalizeEvidenceRetentionDays(1000)).toBe(MAX_EVIDENCE_RETENTION_DAYS)
    expect(normalizeEvidenceRetentionDays(-1)).toBe(DEFAULT_EVIDENCE_RETENTION_DAYS)
    expect(normalizeEvidenceRetentionDays(Number.NaN)).toBe(DEFAULT_EVIDENCE_RETENTION_DAYS)
    expect(normalizeEvidenceRetentionDays(undefined)).toBe(DEFAULT_EVIDENCE_RETENTION_DAYS)
  })

  it('does not prune old evidence when permanent retention is selected', () => {
    const taskId = `task_retention_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const evidenceDir = path.join(dataPath('evidence'), taskId)
    const artifactDir = path.join(dataPath('artifacts'), taskId)
    try {
      const record = evidenceStore.recordObservation({
        taskId,
        treeText: 'AXWindow "旧证据"'
      })
      evidenceStore.spillOutput(taskId, 'call_old', 'read_file', 'old output', 400)
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      for (const dir of [evidenceDir, artifactDir]) {
        for (const file of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, file), old, old)
      }

      evidenceStore.prune(0)
      expect(evidenceStore.readObservation(taskId, record.id).ok).toBe(true)
      expect(fs.existsSync(evidenceDir)).toBe(true)
      expect(fs.existsSync(artifactDir)).toBe(true)

      evidenceStore.prune(24 * 60 * 60 * 1000)
      expect(evidenceStore.readObservation(taskId, record.id).ok).toBe(false)
      expect(fs.existsSync(artifactDir)).toBe(false)
    } finally {
      fs.rmSync(evidenceDir, { recursive: true, force: true })
      fs.rmSync(artifactDir, { recursive: true, force: true })
    }
  })
})
