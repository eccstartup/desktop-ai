import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dataPath } from '../store'
import { skillManager } from '../skills/manager'
import { mcpManager } from '../mcp/manager'
import type { McpServerConfig } from '../mcp/client'

export interface CapabilityPackSkill {
  name: string
  files: Array<{ path: string; data: string }>
}

export interface CapabilityPack {
  format: 'zhiliao-capability-pack'
  version: 1
  exportedAt: number
  skills: CapabilityPackSkill[]
  mcpServers: Record<string, McpServerConfig>
}

const MAX_PACK_BYTES = 20 * 1024 * 1024
const MAX_PACK_FILES = 500
const SKILL_DIR = 'skills'
const SENSITIVE_KEY = /(authorization|token|secret|password|passwd|api[_-]?key|cookie|credential)/i
const SECRET_VALUE = /\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/i
const REFERENCE = /\$\{(?:secret|env):[^}]+\}/

function sanitizedMcpConfig(cfg: McpServerConfig): McpServerConfig {
  const out = JSON.parse(JSON.stringify(cfg)) as McpServerConfig
  const cleanMap = (map?: Record<string, string>): Record<string, string> | undefined => {
    if (!map) return map
    const cleaned: Record<string, string> = {}
    for (const [key, value] of Object.entries(map)) {
      const referenced = REFERENCE.test(value)
      if ((SENSITIVE_KEY.test(key) || SECRET_VALUE.test(value)) && !referenced) continue
      if (SENSITIVE_KEY.test(key) && !referenced) continue
      cleaned[key] = value
    }
    return Object.keys(cleaned).length ? cleaned : undefined
  }
  out.env = cleanMap(out.env)
  out.headers = cleanMap(out.headers)
  if (out.oauth?.clientSecret && !REFERENCE.test(out.oauth.clientSecret)) {
    out.oauth = { ...out.oauth, clientSecret: undefined }
  }
  if (!out.env) delete out.env
  if (!out.headers) delete out.headers
  return out
}

function walkFiles(root: string, dir = '', out: string[] = []): string[] {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) throw new Error('技能目录不能包含符号链接')
    if (entry.isDirectory()) walkFiles(root, rel, out)
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

function safeRel(rel: string): string | null {
  if (!rel || rel.includes('\0')) return null
  const normalized = rel.replace(/\\/g, '/')
  if (normalized.startsWith('/') || normalized.split('/').some((part) => part === '..' || part === '')) {
    return null
  }
  return normalized
}

export function exportCapabilityPack(name?: string): { ok: boolean; pack?: CapabilityPack; error?: string } {
  try {
    const root = dataPath(SKILL_DIR)
    const skills: CapabilityPackSkill[] = []
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(root, entry.name)
        const skill = skillManager.get(entry.name)
        if (!skill || skill.builtin) continue
        const files: Array<{ path: string; data: string }> = []
        for (const rel of walkFiles(dir)) {
          const content = fs.readFileSync(path.join(dir, rel))
          files.push({ path: rel, data: content.toString('base64') })
        }
        skills.push({ name: entry.name, files })
      }
    }
    const pack: CapabilityPack = {
      format: 'zhiliao-capability-pack',
      version: 1,
      exportedAt: Date.now(),
      skills,
      mcpServers: Object.fromEntries(
        Object.entries(mcpManager.rawServers()).map(([name, cfg]) => [
          name,
          sanitizedMcpConfig(cfg)
        ])
      )
    }
    return { ok: true, pack }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function importCapabilityPack(input: unknown): {
  ok: boolean
  importedSkills: string[]
  skippedSkills: string[]
  importedServers: string[]
  skippedServers: string[]
  error?: string
} {
  const empty = { ok: false, importedSkills: [], skippedSkills: [], importedServers: [], skippedServers: [] }
  try {
    if (!input || typeof input !== 'object') return { ...empty, error: '能力包不是对象' }
    const pack = input as Partial<CapabilityPack>
    if (pack.format !== 'zhiliao-capability-pack' || pack.version !== 1) {
      return { ...empty, error: '能力包格式或版本不支持' }
    }
    const rawSkills = Array.isArray(pack.skills) ? pack.skills : []
    const rawServers =
      pack.mcpServers && typeof pack.mcpServers === 'object' ? pack.mcpServers : {}
    if (rawSkills.length > 200) return { ...empty, error: '能力包里的 Skill 过多' }
    let totalFiles = 0
    let totalBytes = 0
    for (const skill of rawSkills) {
      if (!skill || typeof skill.name !== 'string' || !Array.isArray(skill.files)) {
        return { ...empty, error: '能力包里的 Skill 结构不对' }
      }
      totalFiles += skill.files.length
      for (const file of skill.files) {
        if (!file || typeof file.path !== 'string' || typeof file.data !== 'string') {
          return { ...empty, error: '能力包里的 Skill 文件结构不对' }
        }
        totalBytes += file.data.length
      }
    }
    if (totalFiles > MAX_PACK_FILES || totalBytes > MAX_PACK_BYTES) {
      return { ...empty, error: '能力包超过大小或文件数上限' }
    }

    const importedSkills: string[] = []
    const skippedSkills: string[] = []
    for (const skill of rawSkills) {
      const name = skill.name
      if (!name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
        skippedSkills.push(name || '(invalid)')
        continue
      }
      const existing = skillManager.get(name)
      if (existing?.dir) {
        skippedSkills.push(name)
        continue
      }
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-pack-'))
      try {
        const target = path.join(tmp, name)
        for (const file of skill.files) {
          const rel = safeRel(file.path)
          if (!rel) throw new Error('Skill 文件路径不合法')
          const dest = path.join(target, rel)
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          fs.writeFileSync(dest, Buffer.from(file.data, 'base64'), { mode: 0o600 })
        }
        const r = skillManager.importFolder(target)
        if (r.ok) importedSkills.push(name)
        else skippedSkills.push(name)
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    }

    const existingServers = mcpManager.rawServers()
    const importedServers: string[] = []
    const skippedServers: string[] = []
    for (const [name, cfg] of Object.entries(rawServers)) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || !cfg || typeof cfg !== 'object') {
        skippedServers.push(name)
        continue
      }
      if (existingServers[name]) {
        skippedServers.push(name)
        continue
      }
      if (!cfg.command && !cfg.url) {
        skippedServers.push(name)
        continue
      }
      existingServers[name] = { ...cfg, enabled: false }
      importedServers.push(name)
    }
    if (importedServers.length) {
      mcpManager.saveServers(existingServers)
      mcpManager.reload()
    }
    return {
      ok: true,
      importedSkills,
      skippedSkills,
      importedServers,
      skippedServers
    }
  } catch (err) {
    return { ...empty, error: err instanceof Error ? err.message : String(err) }
  }
}

export function parseCapabilityPackFile(filePath: string): { ok: boolean; pack?: unknown; error?: string } {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return { ok: false, error: '不是文件' }
    if (stat.size > MAX_PACK_BYTES) return { ok: false, error: '能力包文件过大' }
    return { ok: true, pack: JSON.parse(fs.readFileSync(filePath, 'utf8')) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
