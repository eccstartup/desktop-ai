/**
 * 已安装能力包里的 Skill 视图。
 *
 * 安装记录里的 Skill 目录按 Agent Skills 规范校验，但最后仍翻译成知了内部
 * 的 Skill 对象给 SkillManager 用；知了私有字段只从宿主扩展区读取。
 */

import fs from 'node:fs'
import path from 'node:path'
import type { Skill } from '../../shared/agent'
import type {
  CapabilityInstallHealth,
  CapabilityInstallKind,
  CapabilityInstallRecord
} from '../../shared/capability'
import {
  validateAgentSkillDirectory,
  type AgentSkillDocument
} from '../../../vendor/zhiliao-core/src/capability/agent-skills'
import { readZhiliaoField } from '../../../vendor/zhiliao-core/src/capability/namespace'
import { listResources, listScripts } from '../skills/fs-scan'
import { readInstallRecords } from './records'

const VALID_RISKS = new Set(['safe', 'ui', 'write', 'exec', 'network'])

function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean)
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  }
  return []
}

function toSkill(dir: string, document: AgentSkillDocument): Skill {
  const ext = document.extensions
  const readField = (field: string): unknown =>
    readZhiliaoField(document.metadata, ext, field)
  const riskRaw = readField('risk')
  const risk = typeof riskRaw === 'string' && VALID_RISKS.has(riskRaw)
    ? (riskRaw as Skill['risk'])
    : 'ui'
  const versionRaw = readField('version')
  const versionNumber = Number(versionRaw)
  let updatedAt = Date.now()
  try {
    updatedAt = fs.statSync(path.join(dir, 'SKILL.md')).mtimeMs
  } catch {
    /* ignore */
  }
  return {
    name: document.name,
    description: document.description.slice(0, 200),
    version: Number.isFinite(versionNumber) && versionNumber > 0 ? versionNumber : 1,
    triggers: asList(readField('triggers')),
    tools: asList(readField('tools')),
    risk,
    builtin: false,
    updatedAt,
    dir,
    body: document.body,
    scripts: listScripts(dir),
    resources: listResources(dir)
  }
}

export interface InstalledSkillEntry {
  installationId: string
  installationName: string
  installationKind: CapabilityInstallKind
  installationVersion?: string
  enabled: boolean
  health: CapabilityInstallHealth
  origin: 'agent-plugin' | 'agent-skill'
  source: string
  skill: Skill
}

function sourceLabel(record: CapabilityInstallRecord): string {
  return record.kind === 'agent-plugin' ? `Agent Plugin · ${record.name}` : `Agent Skill · ${record.name}`
}

function skillFromRecord(record: CapabilityInstallRecord, dir: string): Skill | null {
  const validation = validateAgentSkillDirectory(dir)
  if (!validation.ok || !validation.skill) return null
  return toSkill(dir, validation.skill)
}

/** 所有已安装能力包里的 Skill（包含所属安装已停用的，用于目录解释）。 */
export function listInstalledSkills(): InstalledSkillEntry[] {
  const out: InstalledSkillEntry[] = []
  for (const record of readInstallRecords()) {
    for (const declared of record.skills) {
      const skill = skillFromRecord(record, declared.dir)
      if (!skill) continue
      out.push({
        installationId: record.id,
        installationName: record.name,
        installationKind: record.kind,
        ...(record.version ? { installationVersion: record.version } : {}),
        enabled: record.enabled,
        health: record.health,
        origin: record.kind,
        source: sourceLabel(record),
        skill
      })
    }
  }
  return out
}

/** 找出包含某个 Skill 名的安装记录（不解析正文，查询开销很小）。 */
export function findInstalledSkillRecord(name: string): CapabilityInstallRecord | undefined {
  return readInstallRecords().find((record) => record.skills.some((s) => s.name === name))
}

export function installedSkillIndex(): Map<string, InstalledSkillEntry> {
  const map = new Map<string, InstalledSkillEntry>()
  for (const entry of listInstalledSkills()) {
    if (!map.has(entry.skill.name)) map.set(entry.skill.name, entry)
  }
  return map
}
