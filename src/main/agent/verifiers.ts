import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  TaskDeliverable,
  TaskDeliverableReport,
  TaskVerification,
  VerificationCheckInput,
  VerificationCheckResult
} from '../../shared/agent'
import { documentService } from '../documents'

export interface VerificationScreen {
  app?: string
  title?: string
  treeText?: string
  nodes?: Array<{ title?: string; value?: string; role?: string }>
}

export interface VerificationContext {
  screen?: VerificationScreen | null
  observationText?: string
  observedAt?: number
  workspaceRoot?: string
  artifact?: (artifactId: string) => string | null
}

export interface AsyncVerificationContext extends VerificationContext {
  /** 通过任务同一套权限 / 超时 / 进程管理执行命令验收；未提供时命令项不得通过 */
  runCommand?: (
    check: VerificationCheckInput
  ) => Promise<VerificationCheckResult & { evidenceId?: string }>
}

function expandHome(value: string): string {
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value
}

function resolveFile(value: string, workspaceRoot?: string): string {
  const expanded = expandHome(value)
  return workspaceRoot && !path.isAbsolute(expanded)
    ? path.resolve(workspaceRoot, expanded)
    : path.resolve(expanded)
}

function screenText(ctx: VerificationContext): string | null {
  const screen = ctx.screen
  const parts: string[] = []
  if (screen?.treeText) parts.push(screen.treeText)
  for (const node of screen?.nodes ?? []) {
    if (node.title) parts.push(node.title)
    if (node.value) parts.push(node.value)
    if (node.role) parts.push(node.role)
  }
  if (ctx.observationText) parts.push(ctx.observationText)
  return parts.length ? parts.join('\n') : null
}

function verifyOne(check: VerificationCheckInput, ctx: VerificationContext): VerificationCheckResult {
  const type = check.type
  try {
    if (type === 'file_exists') {
      if (!check.path) return { type, ok: false, detail: '缺少 path' }
      const file = resolveFile(check.path, ctx.workspaceRoot)
      return {
        type,
        ok: fs.existsSync(file),
        detail: fs.existsSync(file) ? `存在：${file}` : `不存在：${file}`
      }
    }
    if (type === 'file_not_exists') {
      if (!check.path) return { type, ok: false, detail: '缺少 path' }
      const file = resolveFile(check.path, ctx.workspaceRoot)
      const exists = fs.existsSync(file)
      return {
        type,
        ok: !exists,
        detail: exists ? `仍存在：${file}` : `不存在：${file}`
      }
    }
    if (type === 'file_contains') {
      if (!check.path || !check.text) return { type, ok: false, detail: '需要 path 和 text' }
      const file = resolveFile(check.path, ctx.workspaceRoot)
      if (!fs.existsSync(file)) return { type, ok: false, detail: `文件不存在：${file}` }
      const stat = fs.statSync(file)
      if (!stat.isFile()) return { type, ok: false, detail: '不是文件' }
      if (stat.size > 4 * 1024 * 1024) {
        return { type, ok: false, detail: '文件超过 4MB，请用更小的文本或文件系统工具核对' }
      }
      const text = fs.readFileSync(file, 'utf8')
      return {
        type,
        ok: text.includes(check.text),
        detail: text.includes(check.text) ? '包含目标文本' : '未找到目标文本'
      }
    }
    if (type === 'file_not_contains') {
      if (!check.path || !check.text) return { type, ok: false, detail: '需要 path 和 text' }
      const file = resolveFile(check.path, ctx.workspaceRoot)
      if (!fs.existsSync(file)) return { type, ok: true, detail: `文件不存在：${file}` }
      const stat = fs.statSync(file)
      if (!stat.isFile()) return { type, ok: false, detail: '不是文件' }
      if (stat.size > 4 * 1024 * 1024) {
        return { type, ok: false, detail: '文件超过 4MB，请用更小的文本或文件系统工具核对' }
      }
      const text = fs.readFileSync(file, 'utf8')
      return {
        type,
        ok: !text.includes(check.text),
        detail: text.includes(check.text) ? '仍包含目标文本' : '未包含目标文本'
      }
    }
    if (type === 'screen_text' || type === 'screen_not_text') {
      if (!check.text) return { type, ok: false, detail: '缺少 text' }
      const text = screenText(ctx)
      if (text === null) return { type, ok: false, detail: '没有可用的屏幕观察' }
      const found = text.includes(check.text)
      return {
        type,
        ok: type === 'screen_text' ? found : !found,
        detail: found ? '界面上出现目标文字' : '界面上未出现目标文字'
      }
    }
    if (type === 'screen_regex') {
      if (!check.text) return { type, ok: false, detail: '缺少 text（正则）' }
      const text = screenText(ctx)
      if (text === null) return { type, ok: false, detail: '没有可用的屏幕观察' }
      let re: RegExp
      try {
        re = new RegExp(check.text)
      } catch {
        return { type, ok: false, detail: '正则表达式无效' }
      }
      return {
        type,
        ok: re.test(text),
        detail: re.test(text) ? '界面文字匹配正则' : '界面文字不匹配正则'
      }
    }
    if (type === 'app') {
      if (!check.text) return { type, ok: false, detail: '缺少 text（应用名）' }
      const app = ctx.screen?.app
      if (!app) return { type, ok: false, detail: '不知道当前前台应用' }
      const ok = app.toLowerCase().includes(check.text.toLowerCase())
      return { type, ok, detail: `当前前台应用：${app}` }
    }
    if (type === 'window_title') {
      if (!check.text) return { type, ok: false, detail: '缺少 text（窗口标题）' }
      const title = ctx.screen?.title
      if (!title) return { type, ok: false, detail: '当前没有窗口标题' }
      const ok = title.toLowerCase().includes(check.text.toLowerCase())
      return { type, ok, detail: `当前窗口：${title}` }
    }
    return { type, ok: false, detail: '不支持的验证类型' }
  } catch (err) {
    return {
      type,
      ok: false,
      detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)
    }
  }
}

export function verifyChecks(
  checks: VerificationCheckInput[] | undefined,
  ctx: VerificationContext
): TaskVerification {
  const checkedAt = Date.now()
  if (!checks?.length) {
    return {
      status: 'unverified',
      checkedAt,
      checks: [],
      summary: '任务没有提供可验证的完成条件'
    }
  }
  const results = checks.map((check) => verifyOne(check, ctx))
  const failed = results.some((r) => !r.ok)
  const passed = results.every((r) => r.ok)
  return {
    status: passed ? 'verified' : failed ? 'failed' : 'unknown',
    checkedAt,
    checks: results,
    summary: passed
      ? `已通过 ${results.length} 项验证`
      : `有 ${results.filter((r) => !r.ok).length} 项未通过`
  }
}

function pathAt(root: unknown, rawPath: string): { found: boolean; value?: unknown } {
  let cur: unknown = root
  const parts = rawPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean)
  for (const part of parts) {
    if (cur === null || cur === undefined) return { found: false }
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(part)) return { found: false }
      cur = cur[Number(part)]
    } else if (typeof cur === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return { found: false }
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return { found: false }
    }
  }
  return { found: true, value: cur }
}

async function verifyExtended(
  check: VerificationCheckInput,
  ctx: AsyncVerificationContext
): Promise<VerificationCheckResult | null> {
  const type = check.type
  if (
    ![
      'file_nonempty',
      'file_size',
      'file_sha256',
      'file_regex',
      'json_valid',
      'json_path',
      'json_equals',
      'document_shape',
      'document_contains',
      'xlsx_table',
      'command'
    ].includes(type)
  ) {
    return null
  }
  if (type === 'command') {
    if (!check.text) return { type, ok: false, detail: '缺少 command 文本' }
    if (!ctx.runCommand) return { type, ok: false, detail: '当前任务没有可用的命令验收执行器' }
    return ctx.runCommand(check)
  }
  if (!check.path) return { type, ok: false, detail: '缺少 path' }
  const file = resolveFile(check.path, ctx.workspaceRoot)
  try {
    if (!fs.existsSync(file)) return { type, ok: false, detail: `文件不存在：${file}` }
    const stat = fs.statSync(file)
    if (!stat.isFile()) return { type, ok: false, detail: '不是普通文件' }
    if (type === 'file_nonempty') {
      return { type, ok: stat.size > 0, detail: stat.size > 0 ? `文件非空（${stat.size} 字节）` : '文件为空' }
    }
    if (type === 'file_size') {
      const ok = (check.min === undefined || stat.size >= check.min) && (check.max === undefined || stat.size <= check.max)
      return { type, ok, detail: `大小 ${stat.size} 字节（范围 ${check.min ?? '不限'}–${check.max ?? '不限'}）` }
    }
    if (type === 'file_sha256') {
      if (!check.text) return { type, ok: false, detail: '缺少期望的 sha256' }
      const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      return {
        type,
        ok: hash.toLowerCase() === check.text.trim().toLowerCase(),
        detail: hash
      }
    }
    if (type === 'file_regex') {
      if (!check.text) return { type, ok: false, detail: '缺少正则' }
      if (stat.size > 8 * 1024 * 1024) return { type, ok: false, detail: '文件太大，请用更小的文本/命令检查' }
      let re: RegExp
      try {
        re = new RegExp(check.text, 'm')
      } catch {
        return { type, ok: false, detail: '正则表达式无效' }
      }
      const text = fs.readFileSync(file, 'utf8')
      return { type, ok: re.test(text), detail: re.test(text) ? '文件匹配正则' : '文件不匹配正则' }
    }
    if (type === 'json_valid' || type === 'json_path' || type === 'json_equals') {
      if (stat.size > 8 * 1024 * 1024) return { type, ok: false, detail: 'JSON 文件超过 8MB' }
      let parsed: unknown
      try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch (err) {
        return { type, ok: false, detail: `JSON 不合法：${err instanceof Error ? err.message : String(err)}` }
      }
      if (type === 'json_valid') return { type, ok: true, detail: 'JSON 结构合法' }
      if (!check.text) return { type, ok: false, detail: '缺少 JSON 路径' }
      const got = pathAt(parsed, check.text)
      if (!got.found) return { type, ok: false, detail: `JSON 路径不存在：${check.text}` }
      if (type === 'json_path') return { type, ok: true, detail: `JSON 路径存在：${check.text}` }
      let expected: unknown = check.expected
      if (expected === undefined) {
        try {
          expected = JSON.parse(check.text.split('=').slice(1).join('='))
        } catch {
          expected = check.text
        }
      }
      const ok = JSON.stringify(got.value) === JSON.stringify(expected)
      return {
        type,
        ok,
        detail: `实际 ${JSON.stringify(got.value)?.slice(0, 300)}；期望 ${JSON.stringify(expected)?.slice(0, 300)}`
      }
    }
    const read = await documentService.read(file, {
      includeImages: false,
      ...(check.sheet ? { sheet: check.sheet } : {}),
      maxBlocks: 2000,
      maxChars: 2000
    })
    if (!read.ok) return { type, ok: false, detail: read.error ?? '文稿读取失败' }
    if (type === 'document_shape') {
      const count = read.document?.count
      if (typeof count !== 'number') return { type, ok: false, detail: '没有读到页数/幻灯片数/工作表数' }
      const ok = (check.min === undefined || count >= check.min) && (check.max === undefined || count <= check.max)
      return {
        type,
        ok,
        detail: `${read.document?.unit ?? 'unit'} 数 ${count}（范围 ${check.min ?? '不限'}–${check.max ?? '不限'}）`
      }
    }
    if (type === 'document_contains') {
      if (!check.text) return { type, ok: false, detail: '缺少要查找的文稿文本' }
      const text = read.text ?? read.markdown ?? ''
      return {
        type,
        ok: text.includes(check.text),
        detail: text.includes(check.text) ? '文稿读到目标文本' : '文稿未读到目标文本（结构回读）'
      }
    }
    const tables = (read.pages ?? []).flatMap((page) =>
      page.blocks.filter((block): block is Extract<typeof block, { type: 'table' }> => block.type === 'table')
    )
    if (!tables.length) return { type, ok: false, detail: '没有读到表格结构' }
    let bestRows = 0
    let bestCols = 0
    for (const table of tables) {
      const rows = table.rows.length - (table.header ? 1 : 0)
      const cols = Math.max(0, ...table.rows.map((row) => row.length))
      if (rows > bestRows) bestRows = rows
      if (cols > bestCols) bestCols = cols
    }
    const ok =
      (check.minRows === undefined || bestRows >= check.minRows) &&
      (check.maxRows === undefined || bestRows <= check.maxRows) &&
      (check.minColumns === undefined || bestCols >= check.minColumns) &&
      (check.maxColumns === undefined || bestCols <= check.maxColumns)
    return { type, ok, detail: `表格 ${bestRows} 行 × ${bestCols} 列` }
  } catch (err) {
    return { type, ok: false, detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300) }
  }
}

/** 文件 / JSON / 表格结构 / 命令退出码等异步验收；旧检查继续走同步 verifier。 */
export async function verifyChecksAsync(
  checks: VerificationCheckInput[] | undefined,
  ctx: AsyncVerificationContext
): Promise<TaskVerification> {
  const checkedAt = Date.now()
  if (!checks?.length) {
    return {
      status: 'unverified',
      checkedAt,
      checks: [],
      summary: '任务没有提供可验证的完成条件'
    }
  }
  const results: VerificationCheckResult[] = []
  for (const check of checks) {
    const extended = await verifyExtended(check, ctx)
    results.push(extended ?? verifyChecks([check], ctx).checks[0]!)
  }
  return {
    status: results.every((r) => r.ok) ? 'verified' : 'failed',
    checkedAt,
    checks: results,
    summary: results.every((r) => r.ok)
      ? `已通过 ${results.length} 项验证`
      : `有 ${results.filter((r) => !r.ok).length} 项未通过`
  }
}

/** 宿主核对交付物落点：存在、非空、文件哈希和大小（目录只记录存在）。 */
export function inspectDeliverables(
  deliverables: TaskDeliverable[],
  workspaceRoot?: string
): TaskDeliverableReport[] {
  return deliverables.map((d) => {
    if (!d.path) {
      return {
        id: d.id,
        name: d.name,
        format: d.format,
        required: d.required,
        exists: false,
        detail: '没有可检查的落点路径'
      }
    }
    const file = resolveFile(d.path, workspaceRoot)
    try {
      const stat = fs.statSync(file)
      const hash =
        stat.isFile() && stat.size <= 32 * 1024 * 1024
          ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
          : undefined
      return {
        id: d.id,
        name: d.name,
        path: file,
        format: d.format,
        required: d.required,
        exists: true,
        size: stat.size,
        ...(hash ? { sha256: hash } : {}),
        detail: stat.isFile()
          ? stat.size > 0
            ? `文件存在（${stat.size} 字节）`
            : '文件为空'
          : '目录存在'
      }
    } catch {
      return {
        id: d.id,
        name: d.name,
        path: file,
        format: d.format,
        required: d.required,
        exists: false,
        detail: `不存在：${file}`
      }
    }
  })
}
