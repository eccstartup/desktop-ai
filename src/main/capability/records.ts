/**
 * 能力包安装记录的持久化（纯存储，不执行任何能力）。
 *
 * SkillManager 会读这里的记录找出已安装的 Skill 目录；安装 / 启停 / 升级
 * 等操作在 installations.ts。拆开是为了避免 SkillManager ↔ installations 的循环依赖。
 */

import fs from 'node:fs'
import path from 'node:path'
import { dataPath } from '../store'
import type { CapabilityInstallKind, CapabilityInstallRecord } from '../../shared/capability'

const RECORDS_REL = path.join('capability', 'installations.json')

export function installId(kind: CapabilityInstallKind, name: string): string {
  return `${kind}:${name}`
}

export function installRootFor(kind: CapabilityInstallKind, name: string): string {
  return dataPath('capability', 'installed', kind, name)
}

export function installDataDirFor(kind: CapabilityInstallKind, name: string): string {
  return dataPath('capability', 'data', kind, name)
}

export function installStagingRoot(): string {
  return dataPath('capability', '.staging')
}

function recordsPath(): string {
  return dataPath(RECORDS_REL)
}

function isInstallKind(value: unknown): value is CapabilityInstallKind {
  return value === 'agent-plugin' || value === 'agent-skill'
}

function looksLikeRecord(value: unknown): value is CapabilityInstallRecord {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<CapabilityInstallRecord>
  if (typeof r.id !== 'string' || !isInstallKind(r.kind) || typeof r.name !== 'string') return false
  if (typeof r.root !== 'string' || typeof r.dataDir !== 'string') return false
  if (!Array.isArray(r.skills) || !Array.isArray(r.mcpServers)) return false
  return true
}

/** 读取全部安装记录；损坏的条目跳过，不让整个列表失败。 */
export function readInstallRecords(): CapabilityInstallRecord[] {
  try {
    const raw = JSON.parse(fs.readFileSync(recordsPath(), 'utf8')) as unknown
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { installations?: unknown }).installations)
        ? (raw as { installations: unknown[] }).installations
        : []
    return list.filter(looksLikeRecord)
  } catch {
    return []
  }
}

const BACKUP_KEEP = 10

/** 安装记录的自动滚动备份目录；每次写入前保留上一版，最多保留最近 10 份。 */
export function installRecordBackupDir(): string {
  return dataPath('capability', 'backups')
}

/** 把当前安装记录复制一份备份，返回备份路径；没有旧记录时不备份。 */
export function backupInstallRecords(): string | null {
  const source = recordsPath()
  if (!fs.existsSync(source)) return null
  try {
    const dir = installRecordBackupDir()
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(dir, `installations-${stamp}-${process.pid}.json`)
    fs.copyFileSync(source, backup)
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith('installations-') && name.endsWith('.json'))
      .sort()
    for (const name of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
      try {
        fs.rmSync(path.join(dir, name), { force: true })
      } catch {
        /* ignore */
      }
    }
    return backup
  } catch {
    // 备份失败不阻断安装记录的写入（备份是额外保护，不是主路径）。
    return null
  }
}

export function writeInstallRecords(records: CapabilityInstallRecord[]): void {
  const target = recordsPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  backupInstallRecords()
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, installations: records }, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    })
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

export function getInstallRecord(id: string): CapabilityInstallRecord | undefined {
  return readInstallRecords().find((record) => record.id === id)
}

/** 目标路径是否位于给定根目录内（用于删除前校验，避免异常记录指向外部路径）。 */
export function isInside(parent: string, target: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(target))
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}
