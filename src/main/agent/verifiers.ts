import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  TaskVerification,
  VerificationCheckInput,
  VerificationCheckResult
} from '../../shared/agent'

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
