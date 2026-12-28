import { clipboard } from 'electron'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ToolRegistry } from './registry'
import {
  dataDir,
  readDataJson,
  writeDataJsonDurable,
  writeFileAtomicDurable
} from '../../store'
import { IS_WINDOWS } from '../../platform'
import { runShellCommand } from '../../platform/shell'
import { foregroundInfo } from '../../platform/win/apps'
import { physicalPath, protectedPathReason } from '../task-policy'

const execFileAsync = promisify(execFile)

async function searchWindowsUserDirs(
  query: string,
  wantContent: boolean,
  limit: number
): Promise<string[]> {
  const needle = query.replace(/'/g, "''")
  const match = wantContent
    ? '$files | Where-Object { $_.Length -lt 524288 -and (Select-String -LiteralPath $_.FullName -SimpleMatch -Pattern $needle -Quiet -ErrorAction SilentlyContinue) }'
    : '$files | Where-Object { $_.Name.ToLowerInvariant().Contains($needle) }'
  const script = `
$needle = '${needle}'.ToLowerInvariant()
$roots = @(
  (Join-Path $env:USERPROFILE 'Desktop'),
  (Join-Path $env:USERPROFILE 'Documents'),
  (Join-Path $env:USERPROFILE 'Downloads')
)
if ($env:OneDrive) { $roots += $env:OneDrive }
$files = Get-ChildItem -Path $roots -Recurse -File -Depth 4 -ErrorAction SilentlyContinue
${match} | Select-Object -First ${limit} -ExpandProperty FullName
`
  const { stdout } = await runShellCommand(script, { timeoutMs: 15_000, maxBuffer: 4 * 1024 * 1024 })
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, limit)
}

interface BackupEntry {
  path: string
  backup?: string
  existed: boolean
  ts: number
  op: string
}

interface Manifest {
  entries: BackupEntry[]
}

function loadManifest(taskId: string): Manifest {
  return readDataJson<Manifest>(path.join('backups', taskId, 'manifest.json'), { entries: [] })
}

function saveManifest(taskId: string, m: Manifest): void {
  writeDataJsonDurable(path.join('backups', taskId, 'manifest.json'), m)
}

const pathLocks = new Map<string, Promise<void>>()

/** 同一真实路径的读改写串行化（包括备份、写入和清单落盘）。 */
async function withPathLock<T>(target: string, fn: () => Promise<T> | T): Promise<T> {
  const key = physicalPath(target)
  const previous = pathLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  pathLocks.set(key, tail)
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (pathLocks.get(key) === tail) pathLocks.delete(key)
  }
}

const PROTECTED = ['/System', '/usr', '/bin', '/sbin', '/private/etc', '/Library/System', '/dev', '/proc']

function samePathPrefix(abs: string, prefix: string): boolean {
  const a = IS_WINDOWS ? abs.toLowerCase() : abs
  const p = IS_WINDOWS ? path.resolve(prefix).toLowerCase() : path.resolve(prefix)
  return a === p || a.startsWith(p + path.sep)
}

export function assertWritablePath(p: string): string | null {
  const abs = physicalPath(p)
  const home = physicalPath(os.homedir())
  if (abs === '/' || abs === home) {
    return '不能直接修改根目录或 home 目录'
  }
  const protectedReason = protectedPathReason(abs)
  if (protectedReason) return protectedReason
  if (IS_WINDOWS) {
    if (abs.toLowerCase() === path.parse(abs).root.toLowerCase()) {
      return '不能直接修改磁盘根目录'
    }
    const protectedWin = [
      process.env['SystemRoot'],
      process.env['ProgramFiles'],
      process.env['ProgramFiles(x86)'],
      process.env['ProgramData']
    ].filter((v): v is string => Boolean(v))
    for (const prefix of protectedWin) {
      if (samePathPrefix(abs, prefix)) return `受系统保护的路径不允许写入：${abs}`
    }
  }
  for (const prefix of PROTECTED) {
    if (abs === prefix || abs.startsWith(prefix + '/')) return `受系统保护的路径不允许写入：${abs}`
  }
  return null
}

export function backupPath(taskId: string, original: string, op: string): void {
  const abs = path.resolve(original)
  const m = loadManifest(taskId)
  // 同一路径在任务里被多次修改时，只保留第一次动手前的备份，
  // 这样整条任务回滚才能回到最初状态。
  const prior = m.entries.find((e) => e.path === abs)
  if (prior) {
    m.entries.push({
      path: abs,
      backup: prior.backup,
      existed: prior.existed,
      ts: Date.now(),
      op
    })
    saveManifest(taskId, m)
    return
  }

  let stat: fs.Stats | null = null
  let backup: string | undefined
  try {
    stat = fs.statSync(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (stat) {
    const hash = crypto.createHash('sha1').update(abs).digest('hex').slice(0, 12)
    const dir = path.join(dataDir(), 'backups', taskId, 'files')
    fs.mkdirSync(dir, { recursive: true })
    backup = path.join(dir, `${hash}_${path.basename(abs)}`)
    if (stat.isDirectory()) {
      fs.rmSync(backup, { recursive: true, force: true })
      fs.cpSync(abs, backup, { recursive: true })
    } else {
      fs.copyFileSync(abs, backup)
    }
  }
  m.entries.push({ path: abs, backup, existed: Boolean(stat), ts: Date.now(), op })
  saveManifest(taskId, m)
}

export function rollbackTask(taskId: string): { ok: boolean; restored: number; error?: string } {
  const m = loadManifest(taskId)
  let restored = 0
  try {
    for (const e of m.entries.slice().reverse()) {
      if (e.existed && e.backup) {
        const stat = fs.statSync(e.backup)
        fs.mkdirSync(path.dirname(e.path), { recursive: true })
        if (stat.isDirectory()) {
          fs.rmSync(e.path, { recursive: true, force: true })
          fs.cpSync(e.backup, e.path, { recursive: true })
        } else {
          fs.copyFileSync(e.backup, e.path)
        }
        restored++
      } else if (!e.existed) {
        fs.rmSync(e.path, { recursive: true, force: true })
        restored++
      }
    }
    return { ok: true, restored }
  } catch (err) {
    return { ok: false, restored, error: err instanceof Error ? err.message : String(err) }
  }
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  return `${(n / 1024 / 1024).toFixed(1)}MB`
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4096)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

interface FsToolOptions {
  workspaceRoot?: string
  allowOutsideWorkspace?: boolean
}

export function resolveDir(p: string, root?: string): string {
  const raw = p?.trim()
  const home = os.homedir() || dataDir()
  const base = root?.trim() ? root : home
  if (!raw) return base
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(home, raw.slice(2))
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw)
}

function insideRoot(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function outsideWorkspace(
  root: string | undefined,
  allowOutside: boolean,
  target: string
): string | null {
  if (!root || allowOutside) return null
  const realRoot = physicalPath(root)
  const realTarget = physicalPath(target)
  if (insideRoot(realRoot, realTarget)) return null
  return `路径在工作区外，当前身份权限不允许访问：${realTarget}（工作区：${realRoot}）`
}

function walk(dir: string, maxDepth: number, onEntry: (full: string, stat: fs.Stats) => boolean | void): void {
  let visited = 0
  const MAX_ENTRIES = 50_000
  const stack: Array<{ d: string; depth: number }> = [{ d: dir, depth: 0 }]
  while (stack.length) {
    const cur = stack.pop()!
    if (cur.depth > maxDepth) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur.d, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (++visited > MAX_ENTRIES) return
      const full = path.join(cur.d, e.name)
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(full)
      } catch {
        continue
      }
      if (onEntry(full, stat) === false) return
      if (e.isDirectory() && !e.name.startsWith('.') && cur.depth < maxDepth) {
        stack.push({ d: full, depth: cur.depth + 1 })
      }
    }
  }
}

function spotlightEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function registerFsTools(registry: ToolRegistry, options: FsToolOptions = {}): void {
  const workspaceRoot = options.workspaceRoot
  const allowOutside = options.allowOutsideWorkspace === true
  registry.register(
    {
      name: 'fs_list',
      title: '列出目录',
      description: '列出目录内容（名称/类型/大小/修改时间）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: []
      },
      source: 'builtin',
      risk: 'safe'
    },
    async (args) => {
      const dir = resolveDir(String(args['path'] ?? ''), workspaceRoot)
      const outside = outsideWorkspace(workspaceRoot, allowOutside, dir)
      if (outside) return { ok: false, content: '', error: outside }
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
        const lines = entries.slice(0, 200).map((e) => {
          let stat: fs.Stats | null = null
          try {
            stat = fs.lstatSync(path.join(dir, e.name))
          } catch {
            /* ignore */
          }
          const type = e.isDirectory() ? 'dir' : 'file'
          const size = stat ? fmtSize(stat.size) : ''
          const time = stat ? new Date(stat.mtimeMs).toISOString().slice(0, 16).replace('T', ' ') : ''
          return `${type}\t${size}\t${time}\t${e.name}`
        })
        return { ok: true, content: `${dir}\n${lines.join('\n')}` }
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_read',
      title: '读取文件',
      description: '读取文本文件（最大 200KB，二进制会提示）。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number' },
          limit: { type: 'number' }
        },
        required: ['path']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 12_000
    },
    async (args) => {
      const file = resolveDir(String(args['path'] ?? ''), workspaceRoot)
      const outside = outsideWorkspace(workspaceRoot, allowOutside, file)
      if (outside) return { ok: false, content: '', error: outside }
      try {
        const stat = fs.statSync(file)
        if (stat.isDirectory()) return { ok: false, content: '', error: '这是一个目录，请用 fs_list' }
        const maxBytes = 200 * 1024
        if (stat.size > maxBytes) return { ok: false, content: '', error: `文件太大（${fmtSize(stat.size)}），最多读取 200KB` }
        const buf = fs.readFileSync(file)
        if (isBinary(buf)) return { ok: false, content: '', error: '这是二进制文件，不能按文本读取' }
        const text = buf.toString('utf8')
        const offset = Math.max(0, Number(args['offset'] ?? 0) || 0)
        const limit = Math.max(1, Math.min(2000, Number(args['limit'] ?? 400) || 400))
        const lines = text.split('\n')
        const slice = lines.slice(offset, offset + limit)
        const truncated = offset + limit < lines.length
        return {
          ok: true,
          content: `${file}（${lines.length} 行${truncated ? `，显示 ${offset + 1}-${offset + slice.length}` : ''}）\n${slice.join('\n')}`,
          meta: { lines: lines.length, truncated }
        }
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_search',
      title: '搜索文件',
      description: IS_WINDOWS
        ? '按文件名/内容搜索文件（未指定目录时搜索桌面/文档/下载/OneDrive，必要时目录遍历）。只在用户请求时按需调用，不做后台监控。'
        : '按文件名/内容搜索文件（使用 Spotlight，必要时目录遍历）。只在用户请求时按需调用，不做后台监控。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          root: { type: 'string' },
          content: { type: 'boolean' },
          modifiedAfter: { type: 'string' },
          limit: { type: 'number' }
        },
        required: ['query']
      },
      source: 'builtin',
      risk: 'safe',
      timeoutMs: 30_000,
      maxOutputChars: 6000
    },
    async (args) => {
      const query = String(args['query'] ?? '').trim()
      if (!query) return { ok: false, content: '', error: 'query 不能为空' }
      const limit = Math.max(1, Math.min(50, Number(args['limit'] ?? 20) || 20))
      const root = workspaceRoot
        ? resolveDir(String(args['root'] ?? '.') || '.', workspaceRoot)
        : args['root']
          ? resolveDir(String(args['root']))
          : ''
      const outside = root ? outsideWorkspace(workspaceRoot, allowOutside, root) : null
      if (outside) return { ok: false, content: '', error: outside }
      const results: string[] = []
      try {
        const wantContent = args['content'] === true || args['content'] === 'true'
        if (!root && IS_WINDOWS) {
          for (const hit of await searchWindowsUserDirs(query, wantContent, limit)) results.push(hit)
        } else if (!root) {
          const expr = wantContent
            ? `kMDItemTextContent == "*${spotlightEscape(query)}*"cd`
            : `kMDItemFSName == "*${spotlightEscape(query)}*"cd`
          const { stdout } = await execFileAsync('/usr/bin/mdfind', [expr], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
          for (const line of stdout.split('\n').filter(Boolean).slice(0, limit)) results.push(line)
        } else {
          const needle = query.toLowerCase()
          walk(root, 4, (full, stat) => {
            if (results.length >= limit) return false
            if (!stat.isFile()) return
            const nameHit = full.toLowerCase().includes(needle)
            let hit = nameHit
            if (!hit && wantContent && stat.size < 512 * 1024) {
              try {
                if (!isBinary(fs.readFileSync(full).subarray(0, 4096))) {
                  hit = fs.readFileSync(full, 'utf8').toLowerCase().includes(needle)
                }
              } catch {
                /* ignore */
              }
            }
            if (hit) results.push(full)
          })
        }
        return { ok: true, content: results.length ? results.join('\n') : '没有找到匹配的文件' }
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_write',
      title: '写入文件',
      description: '写入文本文件（原子写 + 写前备份，可撤销）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content']
      },
      source: 'builtin',
      risk: 'write'
    },
    async (args, ctx) => {
      const file = physicalPath(resolveDir(String(args['path'] ?? ''), workspaceRoot))
      const outside = outsideWorkspace(workspaceRoot, allowOutside, file)
      if (outside) return { ok: false, content: '', error: outside }
      const bad = assertWritablePath(file)
      if (bad) return { ok: false, content: '', error: bad }
      try {
        return await withPathLock(file, () => {
          backupPath(ctx.taskId, file, 'write')
          fs.mkdirSync(path.dirname(file), { recursive: true })
          writeFileAtomicDurable(file, String(args['content'] ?? ''), { mode: 0o600 })
          return { ok: true, content: `已写入 ${file}（写前已备份，可在任务卡撤销）`, meta: { path: file } }
        })
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_append',
      title: '追加文件',
      description: '向文本文件追加内容（写前备份）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content']
      },
      source: 'builtin',
      risk: 'write'
    },
    async (args, ctx) => {
      const file = physicalPath(resolveDir(String(args['path'] ?? ''), workspaceRoot))
      const outside = outsideWorkspace(workspaceRoot, allowOutside, file)
      if (outside) return { ok: false, content: '', error: outside }
      const bad = assertWritablePath(file)
      if (bad) return { ok: false, content: '', error: bad }
      try {
        return await withPathLock(file, () => {
          backupPath(ctx.taskId, file, 'append')
          fs.mkdirSync(path.dirname(file), { recursive: true })
          const fd = fs.openSync(file, 'a')
          try {
            fs.writeFileSync(fd, String(args['content'] ?? ''), 'utf8')
            fs.fsyncSync(fd)
          } finally {
            fs.closeSync(fd)
          }
          return { ok: true, content: `已追加到 ${file}` }
        })
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_move',
      title: '移动/重命名',
      description: '移动或重命名文件/目录（写前备份）。',
      inputSchema: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' } },
        required: ['from', 'to']
      },
      source: 'builtin',
      risk: 'write'
    },
    async (args, ctx) => {
      const from = physicalPath(resolveDir(String(args['from'] ?? ''), workspaceRoot))
      const to = physicalPath(resolveDir(String(args['to'] ?? ''), workspaceRoot))
      const outside =
        outsideWorkspace(workspaceRoot, allowOutside, from) ??
        outsideWorkspace(workspaceRoot, allowOutside, to)
      if (outside) return { ok: false, content: '', error: outside }
      const bad = assertWritablePath(from) ?? assertWritablePath(to)
      if (bad) return { ok: false, content: '', error: bad }
      if (!fs.existsSync(from)) return { ok: false, content: '', error: `源路径不存在：${from}` }
      try {
        return await withPathLock(to, async () => {
          backupPath(ctx.taskId, from, 'move-from')
          backupPath(ctx.taskId, to, 'move-to')
          fs.mkdirSync(path.dirname(to), { recursive: true })
          fs.renameSync(from, to)
          return { ok: true, content: `已移动 ${from} → ${to}` }
        })
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'fs_delete',
      title: '删除文件',
      description: '删除文件/目录（先备份到应用备份目录，可撤销）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path']
      },
      source: 'builtin',
      risk: 'write'
    },
    async (args, ctx) => {
      const target = physicalPath(resolveDir(String(args['path'] ?? ''), workspaceRoot))
      const outside = outsideWorkspace(workspaceRoot, allowOutside, target)
      if (outside) return { ok: false, content: '', error: outside }
      const bad = assertWritablePath(target)
      if (bad) return { ok: false, content: '', error: bad }
      if (!fs.existsSync(target)) return { ok: false, content: '', error: `路径不存在：${target}` }
      try {
        return await withPathLock(target, () => {
          backupPath(ctx.taskId, target, 'delete')
          fs.rmSync(target, { recursive: true, force: true })
          return { ok: true, content: `已删除 ${target}（已备份，可在任务卡撤销）` }
        })
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  registry.register(
    {
      name: 'clipboard_read',
      title: '读取剪贴板',
      description: '读取当前剪贴板文本。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'safe'
    },
    async () => {
      const text = await clipboard.readText()
      return { ok: true, content: text ? text.slice(0, 8000) : '(剪贴板为空)' }
    }
  )

  registry.register(
    {
      name: 'clipboard_write',
      title: '写入剪贴板',
      description: '把文本写入剪贴板。',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      source: 'builtin',
      risk: 'write'
    },
    async (args) => {
      await clipboard.writeText(String(args['text'] ?? ''))
      return { ok: true, content: '已写入剪贴板' }
    }
  )

  registry.register(
    {
      name: 'get_context',
      title: '获取当前上下文',
      description: '当前前台应用、窗口标题、屏幕信息。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'safe'
    },
    async () => {
      if (IS_WINDOWS) {
        try {
          const fg = await foregroundInfo()
          return {
            ok: true,
            content: `前台应用：${fg.app || '未知'}${fg.title ? ` · 窗口：${fg.title}` : ''}`
          }
        } catch {
          return { ok: true, content: '前台应用：未知' }
        }
      }
      try {
        const script = `ObjC.import('Cocoa')
const front = $.NSWorkspace.sharedWorkspace.frontmostApplication
if (!front) { JSON.stringify({}) }
else { JSON.stringify({ app: ObjC.unwrap(front.localizedName) || '' }) }`
        const { stdout } = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 3000 })
        const info = JSON.parse(stdout.trim() || '{}') as { app?: string }
        return { ok: true, content: `前台应用：${info.app || '未知'}` }
      } catch {
        return { ok: true, content: '前台应用：未知' }
      }
    }
  )
}
