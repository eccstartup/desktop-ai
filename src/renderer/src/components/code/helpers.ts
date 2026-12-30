import type {
  CodeFileStatus,
  CodeGitView,
  CodeReadinessState,
  CodeRunView,
  CodeStateView
} from '../../../../shared/code'

/** 读取状态 badge 的中文标签。 */
export const READINESS_LABEL: Record<CodeReadinessState, string> = {
  preparing: '准备中',
  ready: '就绪',
  blocked: '被阻塞',
  degraded: '降级'
}

export function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err)
  } catch {
    return '未知错误'
  }
}

export function basename(path: string): string {
  if (!path) return ''
  const clean = path.replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) || clean : clean
}

/** 把任意路径按 POSIX 规则归一化：折叠 . / .. / 重复斜杠，返回绝对路径。 */
export function normalizePath(input: string): string {
  const out: string[] = []
  for (const part of input.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      out.pop()
      continue
    }
    out.push(part)
  }
  return '/' + out.join('/')
}

export function isWithinRoot(root: string, path: string): boolean {
  const normRoot = normalizePath(root)
  const normPath = normalizePath(path)
  if (normRoot === '/') return true
  return normPath === normRoot || normPath.startsWith(normRoot + '/')
}

/**
 * 用户终端里的 cd：只支持项目内路径（相对当前 cwd 或绝对路径）。
 * 返回给输入框/记录用的绝对 cwd，不访问磁盘。
 */
export function resolveCwd(
  root: string,
  cwd: string,
  target: string
): { ok: true; cwd: string } | { ok: false; error: string } {
  const trimmed = target.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (!trimmed) return { ok: true, cwd: normalizePath(root) }
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    return { ok: false, error: '终端不支持 ~，请使用项目内相对路径或绝对路径。' }
  }
  const next = trimmed.startsWith('/')
    ? normalizePath(trimmed)
    : normalizePath(`${normalizePath(cwd)}/${trimmed}`)
  if (!isWithinRoot(root, next)) {
    return { ok: false, error: '只能在项目目录内切换目录。' }
  }
  return { ok: true, cwd: next }
}

export function relativeToRoot(root: string, cwd: string): string {
  if (!root) return cwd
  const normRoot = normalizePath(root)
  const normCwd = normalizePath(cwd)
  if (normCwd === normRoot) return '.'
  if (isWithinRoot(normRoot, normCwd)) return normCwd.slice(normRoot.length + 1) || '.'
  return cwd
}

/* ------------------------------ 文件状态标记 ------------------------------ */

export function statusLetter(status?: CodeFileStatus): string {
  switch (status) {
    case 'added':
      return 'A'
    case 'modified':
      return 'M'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'untracked':
      return 'U'
    case 'conflict':
      return '!'
    case 'copied':
      return 'C'
    default:
      return ''
  }
}

export function statusLabel(status?: CodeFileStatus): string {
  switch (status) {
    case 'added':
      return '新增'
    case 'modified':
      return '修改'
    case 'deleted':
      return '删除'
    case 'renamed':
      return '重命名'
    case 'untracked':
      return '未跟踪'
    case 'conflict':
      return '冲突'
    case 'copied':
      return '复制'
    default:
      return ''
  }
}

export function fileStatusInGit(git: CodeGitView | undefined, path: string): CodeFileStatus | undefined {
  const status = git?.status
  if (!status) return undefined
  for (const group of [status.conflicted, status.staged, status.unstaged, status.untracked]) {
    const hit = group.find((change) => change.path === path)
    if (hit) return hit.status
  }
  return undefined
}

export function fileStatusInState(state: CodeStateView | null | undefined, path: string): CodeFileStatus | undefined {
  const entry = state?.tree?.entries.find((item) => item.kind === 'file' && item.path === path)
  if (entry?.status) return entry.status
  return fileStatusInGit(state?.git, path)
}

/* ------------------------------ 运行记录 ------------------------------ */

export function upsertRun(runs: CodeRunView[], run: CodeRunView): CodeRunView[] {
  const idx = runs.findIndex((item) => item.id === run.id)
  if (idx >= 0) {
    const next = runs.slice()
    next[idx] = run
    return next
  }
  return [...runs, run]
}

export function runCommandLine(run: CodeRunView): string {
  return [run.command, ...(run.args ?? [])].filter(Boolean).join(' ')
}

export function runDuration(run: CodeRunView): number {
  return run.running ? Math.max(0, Date.now() - run.startedAt) : run.durationMs
}

export function runExitLabel(run: CodeRunView): string {
  if (run.blocked) return '已拒绝'
  if (run.running) return '运行中'
  if (run.cancelled) return '已取消'
  if (run.timedOut) return '超时'
  if (run.exitCode === 0) return '退出码 0'
  if (run.exitCode === null || run.exitCode === undefined) return run.error ? '启动失败' : '已结束'
  return `退出码 ${run.exitCode}`
}

/** agent:done 的 status 是否表示任务已经结束。 */
const TERMINAL_TASK_STATUSES = new Set(['done', 'completed', 'success', 'failed', 'error', 'stopped', 'cancelled', 'canceled', 'idle'])
export function isTerminalTaskStatus(status: string | undefined): boolean {
  return TERMINAL_TASK_STATUSES.has((status ?? '').toLowerCase())
}

/* ------------------------------ 时间格式 ------------------------------ */

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.floor(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`
}

export function formatClock(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/* ------------------------------ unified diff 解析 ------------------------------ */

export type DiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta'

export interface DiffLine {
  kind: DiffLineKind
  /** 去掉行首 +/-/空格 后的内容（hunk/meta 行保留整行） */
  text: string
  oldLine?: number
  newLine?: number
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * 把 `git diff` 的 unified diff 文本拆成可直接逐行渲染的行。
 * 纯函数，不依赖 DOM；`git diff --no-color` 之外的 meta 行也会保留。
 */
export function parseUnifiedDiff(text: string): DiffLine[] {
  if (!text) return []
  const raw = text.replace(/\r\n/g, '\n').split('\n')
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop()

  const out: DiffLine[] = []
  let inHunk = false
  let oldNo = 0
  let newNo = 0

  for (const line of raw) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      inHunk = false
      out.push({ kind: 'meta', text: line })
      continue
    }

    if (line.startsWith('@@')) {
      const match = HUNK_RE.exec(line)
      if (match) {
        oldNo = Number(match[1])
        newNo = Number(match[2])
        inHunk = true
        out.push({ kind: 'hunk', text: line })
        continue
      }
    }

    if (!inHunk) {
      // 文件头（index/---/+++/new file mode/rename from...）以及二进制提示
      out.push({ kind: 'meta', text: line })
      continue
    }

    if (line.startsWith('\\')) {
      out.push({ kind: 'meta', text: line })
    } else if (line.startsWith('+')) {
      out.push({ kind: 'add', text: line.slice(1), newLine: newNo++ })
    } else if (line.startsWith('-')) {
      out.push({ kind: 'del', text: line.slice(1), oldLine: oldNo++ })
    } else if (line.startsWith(' ')) {
      out.push({ kind: 'context', text: line.slice(1), oldLine: oldNo++, newLine: newNo++ })
    } else if (line === '') {
      // 有些 diff 生成器会省略空上下文行的行首空格
      out.push({ kind: 'context', text: '', oldLine: oldNo++, newLine: newNo++ })
    } else {
      // hunk 里的杂项（例如 `Binary files ... differ`）
      out.push({ kind: 'meta', text: line })
    }
  }

  return out
}

/** diff 是否有实际增删行（仅文件头不算）。 */
export function diffHasChanges(lines: DiffLine[]): boolean {
  return lines.some((line) => line.kind === 'add' || line.kind === 'del')
}
