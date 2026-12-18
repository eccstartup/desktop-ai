import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Skill, SkillMeta } from '../../shared/agent'
import { dataDir, readDataJson, writeDataJson } from '../store'
import { BUILTIN_SKILLS } from './builtin'
import { IS_WINDOWS } from '../platform'

const execFileAsync = promisify(execFile)
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_SKILL_BYTES = 64 * 1024

export function parseFrontmatter(raw: string): { meta: Record<string, unknown>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) return { meta: {}, body: raw }
  const meta: Record<string, unknown> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let value: unknown = line.slice(idx + 1).trim()
    if (typeof value === 'string') {
      if (value.startsWith('[') && value.endsWith(']')) {
        value = value
          .slice(1, -1)
          .split(',')
          .map((x) => x.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean)
      } else if (/^\d+$/.test(value)) value = Number(value)
      else value = value.replace(/^['"]|['"]$/g, '')
    }
    meta[key] = value
  }
  return { meta, body: m[2] }
}

export function validateSkillName(name: string): boolean {
  return NAME_RE.test(name)
}

export function stringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean)
  if (typeof v === 'string' && v) return v.split(',').map((x) => x.trim()).filter(Boolean)
  return []
}

export function parseSkill(raw: string, builtin: boolean, dir?: string): Skill | null {
  if (raw.length > MAX_SKILL_BYTES) return null
  const { meta, body } = parseFrontmatter(raw)
  const name = String(meta['name'] ?? '')
  if (!validateSkillName(name)) return null
  const description = String(meta['description'] ?? '').slice(0, 200)
  if (!description) return null
  const updatedAt = dir
    ? (() => {
        try {
          return fs.statSync(path.join(dir, 'SKILL.md')).mtimeMs
        } catch {
          return Date.now()
        }
      })()
    : 0
  return {
    name,
    description,
    version: Number(meta['version'] ?? 1) || 1,
    triggers: stringList(meta['triggers']),
    tools: stringList(meta['tools']),
    risk: (meta['risk'] as Skill['risk']) ?? 'ui',
    builtin,
    updatedAt,
    dir,
    body: body.trim(),
    scripts: []
  }
}

function listScripts(dir: string): string[] {
  const out: string[] = []
  const root = path.join(dir, 'scripts')
  try {
    const walk = (d: string, prefix: string): void => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(path.join(d, entry.name), rel)
        else if (entry.isFile()) out.push(rel)
      }
    }
    if (fs.existsSync(root)) walk(root, '')
  } catch {
    /* ignore */
  }
  return out
}

function listResources(dir: string): string[] {
  const out: string[] = []
  for (const folder of ['references', 'assets']) {
    const root = path.join(dir, folder)
    try {
      const walk = (d: string, prefix: string): void => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name
          if (entry.isDirectory()) walk(path.join(d, entry.name), rel)
          else if (entry.isFile()) out.push(`${folder}/${rel}`)
        }
      }
      if (fs.existsSync(root)) walk(root, '')
    } catch {
      /* ignore */
    }
  }
  return out
}

function hasSymlink(dir: string): boolean {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) return true
      if (entry.isDirectory() && hasSymlink(path.join(dir, entry.name))) return true
    }
  } catch {
    /* 读取失败的目录在导入时会自然失败 */
  }
  return false
}

export class SkillManager {
  private disabledFile = 'skills-disabled.json'
  private disabled(): string[] {
    return readDataJson<string[]>(this.disabledFile, [])
  }
  private setDisabled(list: string[]): void {
    writeDataJson(this.disabledFile, [...new Set(list)])
  }
  isEnabled(name: string): boolean {
    return !this.disabled().includes(name)
  }
  toggle(name: string, enabled: boolean): void {
    const cur = this.disabled().filter((n) => n !== name)
    if (!enabled) cur.push(name)
    this.setDisabled(cur)
  }

  private userDir(): string {
    return path.join(dataDir(), 'skills')
  }

  list(): Skill[] {
    const out = new Map<string, Skill>()
    for (const b of BUILTIN_SKILLS) {
      const s = parseSkill(
        `---\nname: ${b.name}\ndescription: ${b.description}\nversion: ${b.version}\ntriggers: [${b.triggers.join(', ')}]\ntools: [${b.tools.join(', ')}]\nrisk: ${b.risk}\n---\n${b.body}`,
        true
      )
      if (s) out.set(s.name, s)
    }
    const root = this.userDir()
    try {
      fs.mkdirSync(root, { recursive: true })
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        if (!validateSkillName(entry.name)) continue
        const dir = path.join(root, entry.name)
        const md = path.join(dir, 'SKILL.md')
        try {
          const raw = fs.readFileSync(md, 'utf8')
          const s = parseSkill(raw, false, dir)
          if (!s) continue
          if (s.name !== entry.name) continue
          s.scripts = listScripts(dir)
          s.resources = listResources(dir)
          out.set(s.name, s)
        } catch {
          /* skip invalid */
        }
      }
    } catch {
      /* ignore */
    }
    return [...out.values()].filter((s) => this.isEnabled(s.name))
  }

  metas(): SkillMeta[] {
    return this.list().map((s) => ({
      name: s.name,
      description: s.description,
      version: s.version,
      triggers: s.triggers,
      tools: s.tools,
      risk: s.risk,
      builtin: s.builtin,
      updatedAt: s.updatedAt,
      dir: s.dir
    }))
  }

  get(name: string): Skill | null {
    if (!validateSkillName(name)) return null
    return this.list().find((s) => s.name === name) ?? null
  }

  /** 读取 SKILL.md 原文（含 frontmatter），用于设置页编辑 */
  readRaw(name: string): { name: string; content: string; builtin: boolean; dir?: string } | null {
    if (!validateSkillName(name)) return null
    const dir = path.join(this.userDir(), name)
    try {
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
        return {
          name,
          content: fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'),
          builtin: false,
          dir
        }
      }
    } catch {
      /* ignore */
    }
    const b = BUILTIN_SKILLS.find((x) => x.name === name)
    if (!b) return null
    return {
      name: b.name,
      content: `---\nname: ${b.name}\ndescription: ${b.description}\nversion: ${b.version}\ntriggers: [${b.triggers.join(', ')}]\ntools: [${b.tools.join(', ')}]\nrisk: ${b.risk}\n---\n${b.body}`,
      builtin: true
    }
  }

  /** 生成系统提示里的索引（只含 name + 短描述） */
  index(max = 30, goal = ''): string {
    const all = this.list()
    const goalLower = goal.toLowerCase()
    const score = (s: Skill): number => {
      let n = 0
      if (s.triggers.some((t) => goalLower.includes(t.toLowerCase()))) n += 2
      if (goalLower.includes(s.name)) n += 2
      return n
    }
    return all
      .slice()
      .sort((a, b) => score(b) - score(a))
      .slice(0, max)
      .map((s) => `- ${s.name}：${s.description.slice(0, 80)}`)
      .join('\n')
  }

  save(name: string, content: string): { ok: boolean; error?: string } {
    if (!validateSkillName(name)) return { ok: false, error: 'Skill 名只能用小写字母、数字和连字符' }
    if (content.length > MAX_SKILL_BYTES) return { ok: false, error: 'SKILL.md 超过 64KB' }
    const parsed = parseSkill(content, false)
    if (!parsed || parsed.name !== name) return { ok: false, error: 'frontmatter 的 name 必须与目录名一致，且需要 description' }
    const dir = path.join(this.userDir(), name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), content, { encoding: 'utf8', mode: 0o600 })
    return { ok: true }
  }

  importFolder(srcDir: string): { ok: boolean; name?: string; error?: string } {
    try {
      const md = path.join(srcDir, 'SKILL.md')
      const mdStat = fs.lstatSync(md)
      if (mdStat.isSymbolicLink()) return { ok: false, error: 'SKILL.md 不能是符号链接' }
      if (mdStat.size > MAX_SKILL_BYTES) return { ok: false, error: 'SKILL.md 超过 64KB' }
      if (hasSymlink(srcDir)) return { ok: false, error: 'Skill 目录里不能包含符号链接' }
      const raw = fs.readFileSync(md, 'utf8')
      const parsed = parseSkill(raw, false)
      if (!parsed) return { ok: false, error: 'SKILL.md 无效（名称、描述或大小不符合要求）' }
      const name = path.basename(srcDir)
      if (!validateSkillName(name) || parsed.name !== name) {
        return { ok: false, error: '目录名需与 frontmatter 的 name 一致，且只含小写字母/数字/连字符' }
      }
      const dest = path.join(this.userDir(), name)
      if (path.resolve(dest).startsWith(path.resolve(this.userDir()))) {
        fs.rmSync(dest, { recursive: true, force: true })
        fs.cpSync(srcDir, dest, { recursive: true })
        return { ok: true, name }
      }
      return { ok: false, error: '路径不合法' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  delete(name: string): { ok: boolean; error?: string } {
    if (!validateSkillName(name)) return { ok: false, error: '名称不合法' }
    const dir = path.join(this.userDir(), name)
    if (!fs.existsSync(dir)) {
      // 内置 Skill：仅禁用
      if (BUILTIN_SKILLS.some((b) => b.name === name)) {
        this.toggle(name, false)
        return { ok: true }
      }
      return { ok: false, error: 'Skill 不存在' }
    }
    fs.rmSync(dir, { recursive: true, force: true })
    return { ok: true }
  }

  /** 读取 Skill 内的参考文档（限制在 references/ 内） */
  readReference(name: string, ref: string): { ok: boolean; content?: string; error?: string } {
    const skill = this.get(name)
    if (!skill?.dir) return { ok: false, error: '没有这个用户 Skill 或没有目录' }
    return this.readResource(name, `references/${ref}`)
  }

  /** 读取 Skill 目录内的 references/ 或 assets/ 只读附件 */
  readResource(name: string, rel: string): { ok: boolean; content?: string; error?: string } {
    const skill = this.get(name)
    if (!skill?.dir) return { ok: false, error: '没有这个用户 Skill 或没有目录' }
    const clean = (rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (!clean.startsWith('references/') && !clean.startsWith('assets/')) {
      return { ok: false, error: '只允许读取 references/ 或 assets/ 下的附件' }
    }
    const skillRoot = path.resolve(skill.dir)
    const bucket = clean.split('/')[0]
    const bucketRoot = path.resolve(skillRoot, bucket)
    const target = path.resolve(skillRoot, clean)
    if (!target.startsWith(bucketRoot + path.sep)) return { ok: false, error: '路径越界' }
    try {
      const realSkill = fs.realpathSync(skillRoot)
      const realBucket = fs.realpathSync(bucketRoot)
      if (!realBucket.startsWith(realSkill + path.sep)) return { ok: false, error: '路径越界' }
      const realTarget = fs.realpathSync(target)
      if (!realTarget.startsWith(realBucket + path.sep)) return { ok: false, error: '路径越界' }
      const stat = fs.statSync(realTarget)
      if (!stat.isFile()) return { ok: false, error: '附件不是文件' }
      if (stat.size > 1024 * 1024) return { ok: false, error: '附件超过 1MB，请直接用文件工具读取' }
      const content = fs.readFileSync(realTarget, 'utf8')
      return { ok: true, content: content.slice(0, 16_000) }
    } catch {
      return { ok: false, error: '读取失败（文件不存在、不是文本或路径越界）' }
    }
  }

  async runScript(
    skillName: string,
    script: string,
    args: string[],
    timeoutMs = 60_000
  ): Promise<{ ok: boolean; output: string; error?: string }> {
    const skill = this.get(skillName)
    if (!skill?.dir) return { ok: false, output: '', error: '只有带目录的用户 Skill 才能运行脚本' }
    const scriptRoot = path.resolve(skill.dir, 'scripts')
    const resolved = path.resolve(scriptRoot, script)
    if (!resolved.startsWith(scriptRoot + path.sep)) {
      return { ok: false, output: '', error: '脚本路径越界（只允许 scripts/ 下的文件）' }
    }
    let realScript: string
    try {
      const realSkill = fs.realpathSync(skill.dir)
      const realRoot = fs.realpathSync(scriptRoot)
      if (realRoot !== path.join(realSkill, 'scripts')) {
        return { ok: false, output: '', error: '脚本路径越界（只允许 scripts/ 下的文件）' }
      }
      realScript = fs.realpathSync(resolved)
      if (!realScript.startsWith(realRoot + path.sep)) {
        return { ok: false, output: '', error: '脚本路径越界（只允许 scripts/ 下的文件）' }
      }
    } catch {
      return { ok: false, output: '', error: '脚本不存在' }
    }
    if (!fs.statSync(realScript).isFile()) {
      return { ok: false, output: '', error: '脚本不存在' }
    }
    // 环境变量白名单：不传 API Key 等凭据
    const env: NodeJS.ProcessEnv = IS_WINDOWS
      ? {
          PATH: process.env['PATH'],
          PATHEXT: process.env['PATHEXT'],
          SystemRoot: process.env['SystemRoot'],
          SystemDrive: process.env['SystemDrive'],
          ComSpec: process.env['ComSpec'],
          TEMP: process.env['TEMP'],
          TMP: process.env['TMP'],
          USERPROFILE: process.env['USERPROFILE'],
          HOMEDRIVE: process.env['HOMEDRIVE'],
          HOMEPATH: process.env['HOMEPATH'],
          APPDATA: process.env['APPDATA'],
          LOCALAPPDATA: process.env['LOCALAPPDATA'],
          LANG: process.env['LANG']
        }
      : {
          PATH: process.env['PATH'],
          HOME: process.env['HOME'],
          LANG: process.env['LANG'],
          TMPDIR: process.env['TMPDIR']
        }
    try {
      const stat = fs.statSync(realScript)
      let res: { stdout?: string; stderr?: string }
      if (IS_WINDOWS) {
        const ext = path.extname(realScript).toLowerCase()
        if (ext === '.ps1') {
          res = await execFileAsync(
            'powershell.exe',
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', realScript, ...args],
            { cwd: skill.dir, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env, windowsHide: true }
          )
        } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
          res = await execFileAsync(process.execPath, [realScript, ...args], {
            cwd: skill.dir,
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024,
            env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
            windowsHide: true
          })
        } else if (ext === '.exe') {
          res = await execFileAsync(realScript, args, {
            cwd: skill.dir,
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024,
            env,
            windowsHide: true
          })
        } else {
          return {
            ok: false,
            output: '',
            error: `Windows 技能脚本目前支持 .ps1 / .js / .exe；${ext || '无扩展名'} 脚本请改写后再用`
          }
        }
      } else {
        const executable = Boolean(stat.mode & 0o111)
        res = executable
          ? await execFileAsync(realScript, args, { cwd: skill.dir, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env })
          : await execFileAsync('/bin/zsh', [realScript, ...args], { cwd: skill.dir, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env })
      }
      return { ok: true, output: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().slice(0, 8000) }
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean }
      return {
        ok: false,
        output: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().slice(0, 4000),
        error: e.killed ? '脚本超时' : (e.message ?? '脚本执行失败').slice(0, 300)
      }
    }
  }
}

export const skillManager = new SkillManager()
