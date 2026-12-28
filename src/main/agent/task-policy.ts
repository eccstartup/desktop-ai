import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TaskEffectBinding, TaskGrant } from '../../shared/agent'
import { dataDir } from '../store'

const WRITE_TOOLS = new Set(['fs_write', 'fs_append', 'fs_move', 'document_edit', 'document_create'])
const READ_TOOLS = new Set([
  'fs_read',
  'fs_list',
  'fs_search',
  'document_read',
  'document_view_pages',
  'read_artifact',
  'recall_observation'
])

const SYSTEM_ROOTS = [
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/private/etc',
  '/etc',
  '/Library/System',
  '/dev',
  '/proc'
]

export function expandPath(value: string, workspaceRoot?: string): string {
  const raw = (value ?? '').trim()
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  if (path.isAbsolute(raw)) return path.resolve(raw)
  return path.resolve(workspaceRoot || process.cwd(), raw)
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 解析真实落点：存在的目标跟随符号链接；不存在的目标解析最近存在的父目录，
 * 再把剩余路径拼回去。这样 `..`、同前缀兄弟目录、父目录符号链接都不会绕过边界。
 */
export function physicalPath(value: string, workspaceRoot?: string): string {
  const absolute = expandPath(value, workspaceRoot)
  let current = absolute
  const tail: string[] = []
  while (true) {
    try {
      const real = fs.realpathSync(current)
      return tail.length ? path.join(real, ...tail.reverse()) : real
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return absolute
      const parent = path.dirname(current)
      if (parent === current) return absolute
      tail.push(path.basename(current))
      current = parent
    }
  }
}

export function protectedPathReason(target: string): string | null {
  const real = physicalPath(target)
  const home = physicalPath(os.homedir())
  if (real === path.parse(real).root) return '不能把文件系统根目录作为任务范围'
  if (real === home) return '不能把整个用户主目录作为自动写入范围'
  for (const prefix of SYSTEM_ROOTS) {
    if (inside(physicalPath(prefix), real)) return `受系统保护的路径不允许写入：${real}`
  }
  try {
    const data = physicalPath(dataDir())
    if (inside(data, real)) return `知了自己的配置/状态目录不能成为自动写入范围：${real}`
  } catch {
    /* 没有 Electron 环境的纯测试里忽略 */
  }
  return null
}

export function isInsidePhysicalRoot(target: string, root: string): boolean {
  return inside(physicalPath(root), physicalPath(target))
}

export function validateTaskGrant(
  input: { writeRoots?: unknown; allowExec?: unknown; allowedCommands?: unknown; reason?: unknown },
  options: { workspaceRoot?: string; allowOutsideWorkspace?: boolean; now?: number }
): { ok: true; grant: TaskGrant } | { ok: false; error: string } {
  const rootsRaw = Array.isArray(input.writeRoots) ? input.writeRoots : []
  if (!rootsRaw.length) return { ok: false, error: '任务范围至少要包含一个允许写入的目录' }
  if (rootsRaw.length > 10) return { ok: false, error: '一个任务授权最多包含 10 个目录' }
  const roots: string[] = []
  const workspace = options.workspaceRoot ? physicalPath(options.workspaceRoot) : undefined
  for (const raw of rootsRaw) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const root = physicalPath(raw, options.workspaceRoot)
    const bad = protectedPathReason(root)
    if (bad) return { ok: false, error: bad }
    let stat: fs.Stats
    try {
      stat = fs.statSync(root)
    } catch {
      return { ok: false, error: `授权范围不存在：${root}` }
    }
    if (!stat.isDirectory()) return { ok: false, error: `授权范围必须是目录：${root}` }
    if (workspace && !options.allowOutsideWorkspace && !inside(workspace, root)) {
      return { ok: false, error: `授权范围超出当前身份工作区：${root}` }
    }
    if (!roots.includes(root)) roots.push(root)
  }
  if (!roots.length) return { ok: false, error: '没有有效的授权目录' }
  const commands = Array.isArray(input.allowedCommands)
    ? [...new Set(input.allowedCommands.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim().slice(0, 1000)))].slice(0, 30)
    : []
  return {
    ok: true,
    grant: {
      id: `grant_${crypto.randomBytes(5).toString('hex')}`,
      grantedAt: options.now ?? Date.now(),
      writeRoots: roots,
      allowExec: input.allowExec === true,
      allowedCommands: commands,
      ...(typeof input.reason === 'string' && input.reason.trim() ? { reason: input.reason.trim().slice(0, 500) } : {})
    }
  }
}

export function grantActive(grant: TaskGrant | undefined, now = Date.now()): grant is TaskGrant {
  return Boolean(grant && !grant.revokedAt && (!grant.expiresAt || grant.expiresAt > now))
}

export function toolWriteTargets(
  tool: string,
  args: Record<string, unknown>,
  workspaceRoot?: string
): string[] {
  const one = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value : undefined
  if (tool === 'fs_write' || tool === 'fs_append' || tool === 'fs_delete') {
    const p = one(args['path'])
    return p ? [physicalPath(p, workspaceRoot)] : []
  }
  if (tool === 'fs_move') {
    return [one(args['from']), one(args['to'])]
      .filter((x): x is string => Boolean(x))
      .map((p) => physicalPath(p, workspaceRoot))
  }
  if (tool === 'document_edit') {
    const target = one(args['output']) ?? one(args['path'])
    return target ? [physicalPath(target, workspaceRoot)] : []
  }
  if (tool === 'document_create') {
    const p = one(args['path'])
    return p ? [physicalPath(p, workspaceRoot)] : []
  }
  return []
}

export function toolReadTargets(
  tool: string,
  args: Record<string, unknown>,
  workspaceRoot?: string
): string[] {
  let raw: string | undefined
  if (tool === 'fs_read' || tool === 'document_read') raw = typeof args['path'] === 'string' ? args['path'] : undefined
  else if (tool === 'fs_list') raw = typeof args['path'] === 'string' ? args['path'] : undefined
  else if (tool === 'fs_search' && typeof args['root'] === 'string') raw = args['root']
  if (!raw?.trim()) return []
  return [physicalPath(raw, workspaceRoot)]
}

export function isReadOnlyTool(tool: string): boolean {
  return READ_TOOLS.has(tool)
}

/**
 * 任务范围授权只自动放行“范围内、可备份撤销”的文件修改。
 * 删除、外部副作用、网络、GUI 和未列明的命令仍走原有审批。
 */
export function grantAllowsTool(
  grant: TaskGrant | undefined,
  tool: string,
  args: Record<string, unknown>,
  workspaceRoot?: string,
  now = Date.now()
): boolean {
  if (!grantActive(grant, now)) return false
  if (WRITE_TOOLS.has(tool)) {
    if (tool === 'fs_delete') return false
    const targets = toolWriteTargets(tool, args, workspaceRoot)
    if (!targets.length) return false
    return targets.every(
      (target) =>
        !protectedPathReason(target) &&
        grant.writeRoots.some((root) => inside(physicalPath(root), target))
    )
  }
  if (tool === 'shell' && grant.allowExec) {
    const command = typeof args['command'] === 'string' ? args['command'].trim() : ''
    return Boolean(command) && grant.allowedCommands.includes(command)
  }
  return false
}

export function hashFile(file: string): string | null | undefined {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return undefined
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return undefined
  }
}

function lineDiff(before: string, after: string, maxChars = 12_000): string {
  if (before === after) return '（内容没有变化）'
  const a = before.split('\n')
  const b = after.split('\n')
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }
  const removed = a.slice(prefix, a.length - suffix)
  const added = b.slice(prefix, b.length - suffix)
  const lines = [
    `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`)
  ]
  return lines.join('\n').slice(0, maxChars)
}

/**
 * 审批绑定具体效果。文件写入同时保存前像和后像哈希；批准后文件被换掉，
 * 旧同意就失效。命令绑定确切命令行；外部发送只能绑定参数摘要，恢复后另行核对。
 */
export function makeEffectBinding(input: {
  taskId: string
  tool: string
  args: Record<string, unknown>
  workspaceRoot?: string
  now?: number
  expiresAt?: number
}): TaskEffectBinding {
  const argsDigest = crypto
    .createHash('sha256')
    .update(JSON.stringify(input.args ?? {}))
    .digest('hex')
  const base = {
    id: `eff_${crypto.randomBytes(5).toString('hex')}`,
    taskId: input.taskId,
    tool: input.tool,
    oneTime: true as const,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {})
  }
  const targets = toolWriteTargets(input.tool, input.args, input.workspaceRoot)
  if (
    input.tool === 'fs_write' ||
    input.tool === 'fs_append' ||
    input.tool === 'fs_delete' ||
    input.tool === 'fs_move' ||
    input.tool === 'document_edit' ||
    input.tool === 'document_create'
  ) {
    const target = targets[targets.length - 1] ?? ''
    const beforeHash = target ? hashFile(target) : null
    let preview = `目标：${target || '（未知）'}`
    let afterHash: string | undefined
    if (input.tool === 'fs_write' && target) {
      const before =
        typeof beforeHash === 'string'
          ? fs.readFileSync(target, 'utf8')
          : ''
      const after = String(input.args['content'] ?? '')
      preview = `目标：${target}\n${lineDiff(before, after)}`
      afterHash = crypto.createHash('sha256').update(after).digest('hex')
    } else if (input.tool === 'fs_append' && target) {
      const before = typeof beforeHash === 'string' ? fs.readFileSync(target, 'utf8') : ''
      const after = before + String(input.args['content'] ?? '')
      preview = `目标：${target}\n${lineDiff(before, after)}`
      afterHash = crypto.createHash('sha256').update(after).digest('hex')
    } else if (input.tool === 'fs_delete' && target) {
      preview = `删除：${target}（会先备份；可从任务卡回滚）`
    } else if (input.tool === 'fs_move') {
      preview = `移动：${targets[0] ?? '?'} → ${targets[1] ?? '?'}`
    } else {
      preview = `${input.tool}：${target || '（未知目标）'}\n参数：${JSON.stringify(input.args).slice(0, 3000)}`
    }
    return {
      ...base,
      kind: input.tool === 'fs_delete' ? 'delete' : input.tool === 'fs_move' ? 'move' : 'write',
      ...(target ? { target } : {}),
      ...(targets.length > 1 ? { targets } : {}),
      beforeHash,
      ...(input.tool === 'fs_move' && targets[0]
        ? { sourceHash: hashFile(targets[0]) }
        : {}),
      ...(afterHash ? { afterHash } : {}),
      preview: preview.slice(0, 12_000)
    }
  }
  if (input.tool === 'shell' || input.tool === 'run_skill_script') {
    const command = String(input.args['command'] ?? input.args['script'] ?? '')
    return {
      ...base,
      kind: 'exec',
      target: command.slice(0, 1000),
      beforeHash: null,
      afterHash: argsDigest,
      preview: `命令：${command.slice(0, 4000)}`
    }
  }
  return {
    ...base,
    kind: 'external',
    ...(typeof input.args['path'] === 'string'
      ? { target: physicalPath(input.args['path'], input.workspaceRoot) }
      : {}),
    beforeHash: null,
    afterHash: argsDigest,
    preview: `${input.tool}：${JSON.stringify(input.args).slice(0, 3000)}`
  }
}

/** 执行前复查：目标、前像、有效期都未变，且是一次性同一条绑定。 */
export function verifyEffectBinding(
  binding: TaskEffectBinding,
  current: { taskId: string; tool: string; args: Record<string, unknown>; workspaceRoot?: string; now?: number }
): { ok: true } | { ok: false; error: string } {
  const now = current.now ?? Date.now()
  if (binding.taskId !== current.taskId) return { ok: false, error: '审批不属于当前任务' }
  if (binding.tool !== current.tool) return { ok: false, error: '审批的工具与当前调用不一致' }
  if (binding.expiresAt && binding.expiresAt <= now) return { ok: false, error: '这次批准已经过期，请重新确认' }
  const argsDigest = crypto
    .createHash('sha256')
    .update(JSON.stringify(current.args ?? {}))
    .digest('hex')
  const currentEffect = makeEffectBinding({
    taskId: current.taskId,
    tool: current.tool,
    args: current.args,
    workspaceRoot: current.workspaceRoot,
    now
  })
  if (binding.kind === 'exec') {
    if (binding.afterHash !== argsDigest) return { ok: false, error: '命令参数已变化，旧批准不能复用' }
    return { ok: true }
  }
  if (binding.target !== currentEffect.target) {
    return { ok: false, error: '目标已变化，旧批准不能用于另一个对象' }
  }
  if (
    (binding.targets?.length || currentEffect.targets?.length) &&
    JSON.stringify(binding.targets ?? []) !== JSON.stringify(currentEffect.targets ?? [])
  ) {
    return { ok: false, error: '源/目标路径已变化，旧批准不能复用' }
  }
  if (binding.kind === 'write') {
    if (binding.beforeHash !== currentEffect.beforeHash) {
      return { ok: false, error: '文件在批准后发生了变化，旧批准已失效，需要重新确认' }
    }
    if (binding.afterHash && currentEffect.afterHash && binding.afterHash !== currentEffect.afterHash) {
      return { ok: false, error: '待写入内容变化，旧批准不能复用' }
    }
  }
  if (binding.kind === 'delete' || binding.kind === 'move') {
    if (binding.beforeHash !== currentEffect.beforeHash) {
      return { ok: false, error: '目标在批准后发生了变化，旧批准已失效，需要重新确认' }
    }
    if (binding.kind === 'move' && binding.sourceHash !== currentEffect.sourceHash) {
      return { ok: false, error: '源文件在批准后发生了变化，旧批准已失效，需要重新确认' }
    }
  }
  return { ok: true }
}
