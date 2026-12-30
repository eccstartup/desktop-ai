/**
 * 桌面 Git 服务。
 *
 * 文件界面、Git 页与内核代码能力包共用同一份真实仓库状态与 diff 语义：
 * 只以磁盘和 Git 为事实来源，调用参数数组、不经 shell；手动推送复用系统
 * 已有的 Git 凭据，不在知了中保存个人令牌。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type {
  CodeDiffInput,
  CodeDiffView,
  CodeGitActionInput,
  CodeGitActionResult,
  CodeGitChange,
  CodeGitCommit,
  CodeGitStatus,
  CodeGitView,
  CodeFileStatus
} from '../../shared/code'

interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
}

const GIT_TIMEOUT_MS = 20_000

function runGit(root: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', root, ...args],
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode: 0 })
          return
        }
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code
        resolve({
          ok: false,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? error.message ?? ''),
          exitCode: typeof code === 'number' ? code : null
        })
      }
    )
  })
}

function isGitRepo(root: string): boolean {
  return fs.existsSync(path.join(root, '.git'))
}

function cleanPath(raw: string): string {
  const text = raw.trim()
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text) as string
    } catch {
      return text.slice(1, -1)
    }
  }
  return text
}

function statusFromCode(code: string | undefined): CodeFileStatus | undefined {
  const c = (code ?? '').toUpperCase()
  if (c.includes('U')) return 'conflict'
  if (c === 'A') return 'added'
  if (c === 'D') return 'deleted'
  if (c === 'R') return 'renamed'
  if (c === 'C') return 'copied'
  if (c === 'M' || c === 'T') return 'modified'
  if (c === '?') return 'untracked'
  return undefined
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

function parsePorcelain(text: string): CodeGitStatus {
  const status: CodeGitStatus = {
    ok: true,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: []
  }
  for (const rawLine of text.split('\n')) {
    if (!rawLine) continue
    if (rawLine.startsWith('## ')) {
      const head = rawLine.slice(3).trim()
      if (head.startsWith('No commits yet on ')) {
        status.branch = head.slice('No commits yet on '.length).trim()
        continue
      }
      const initial = head.startsWith('Initial commit on ')
      const body = initial ? head.slice('Initial commit on '.length).trim() : head
      const match = body.match(/^(\S+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/)
      if (match) {
        status.branch = initial ? match[1] : match[1]
        if (match[2]) status.upstream = match[2]
        if (match[3]) {
          const ahead = match[3].match(/ahead (\d+)/)
          const behind = match[3].match(/behind (\d+)/)
          if (ahead) status.ahead = Number(ahead[1])
          if (behind) status.behind = Number(behind[1])
        }
      } else {
        status.branch = body
      }
      continue
    }
    const code = rawLine.slice(0, 2)
    let rel = cleanPath(rawLine.slice(3))
    if (rel.includes(' -> ')) {
      const parts = rel.split(' -> ')
      rel = cleanPath(parts[parts.length - 1] ?? rel)
    }
    const change = (statusCode: string | undefined, fallback: CodeFileStatus): CodeGitChange => ({
      path: rel,
      status: statusFromCode(statusCode) ?? fallback,
      code
    })
    if (code === '??') {
      status.untracked.push({ path: rel, status: 'untracked', code })
      continue
    }
    if (CONFLICT_CODES.has(code)) {
      status.conflicted.push({ path: rel, status: 'conflict', code })
      continue
    }
    if (code[0] !== ' ' && code[0] !== '?') status.staged.push(change(code[0], 'modified'))
    if (code[1] !== ' ' && code[1] !== '?') status.unstaged.push(change(code[1], 'modified'))
  }
  return status
}

export async function readGitStatus(root: string): Promise<CodeGitStatus> {
  if (!isGitRepo(root)) {
    const top = await runGit(root, ['rev-parse', '--show-toplevel'])
    if (!top.ok) {
      return {
        ok: false,
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        error: '这个工作区没有 Git 版本控制接口'
      }
    }
  }
  const result = await runGit(root, ['status', '--porcelain=v1', '--branch'])
  if (!result.ok) {
    return {
      ok: false,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
      error: result.stderr.trim() || 'git status 失败'
    }
  }
  return parsePorcelain(result.stdout)
}

const LOG_FIELD = '\x00'

export async function readGitCommits(root: string, limit = 30): Promise<CodeGitCommit[]> {
  const result = await runGit(root, [
    'log',
    `-n`,
    String(Math.max(1, Math.min(200, limit))),
    `--pretty=format:%H%x00%h%x00%s%x00%an%x00%aI`,
    '--no-color'
  ])
  if (!result.ok || !result.stdout.trim()) return []
  return result.stdout
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const [hash = '', shortHash = '', subject = '', author = '', date = ''] = line.split(LOG_FIELD)
      return { hash, shortHash, subject, author, date }
    })
}

export async function readGitRemotes(root: string): Promise<Array<{ name: string; url: string }>> {
  const result = await runGit(root, ['remote', '-v'])
  if (!result.ok) return []
  const seen = new Map<string, string>()
  for (const line of result.stdout.split('\n')) {
    const match = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/)
    if (!match) continue
    if (match[3] === 'fetch' || !seen.has(match[1])) seen.set(match[1], match[2])
  }
  return [...seen.entries()].map(([name, url]) => ({ name, url }))
}

export async function readGitView(root: string): Promise<CodeGitView> {
  const status = await readGitStatus(root)
  const [commits, remotes] = await Promise.all([
    status.ok ? readGitCommits(root, 30) : Promise.resolve([]),
    status.ok ? readGitRemotes(root) : Promise.resolve([])
  ])
  let pushable = false
  let pushReason: string | undefined
  if (!status.ok) {
    pushReason = status.error
  } else if (!remotes.length) {
    pushReason = '没有配置远端；请先在仓库里添加 remote'
  } else if (!status.branch || status.branch.startsWith('(')) {
    pushReason = '当前是游离 HEAD，需要先切到一个分支'
  } else if (status.ahead + status.staged.length === 0 && status.behind === 0) {
    // 仍然允许推送：可能只是与上游一致，交给 git 判断是否需要推送。
    pushable = true
  } else {
    pushable = true
  }
  return {
    status,
    commits,
    remotes,
    pushable,
    ...(pushReason ? { pushReason } : {})
  }
}

export async function readGitDiff(root: string, input: CodeDiffInput): Promise<CodeDiffView> {
  const scope = input.scope ?? 'all'
  const pathArgs = input.path ? ['--', input.path] : []
  if (input.path) {
    // 未跟踪文件在 git diff 里不显示，单独生成新增 diff。
    const status = await readGitStatus(root)
    const untracked = status.untracked.some((item) => item.path === input.path)
    if (untracked && scope !== 'staged') {
      const abs = path.resolve(root, input.path)
      const result = await runGit(root, ['diff', '--no-index', '--no-color', '--', '/dev/null', abs])
      // --no-index 有差异时退出码为 1，这是正常结果。
      if (result.stdout.trim()) {
        return { ok: true, root, path: input.path, text: result.stdout }
      }
    }
  }
  let args: string[]
  if (scope === 'staged') {
    args = ['diff', '--cached', '--no-color', ...pathArgs]
  } else if (scope === 'working') {
    args = ['diff', '--no-color', ...pathArgs]
  } else {
    // 全部未提交：优先相对 HEAD；没有提交时退回工作区 diff。
    const head = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    args = head.ok ? ['diff', 'HEAD', '--no-color', ...pathArgs] : ['diff', '--no-color', ...pathArgs]
  }
  const result = await runGit(root, args)
  if (!result.ok && !result.stdout) {
    return { ok: false, root, text: '', ...(input.path ? { path: input.path } : {}), error: result.stderr.trim() || 'git diff 失败' }
  }
  const text = result.stdout
  const limit = 400_000
  return {
    ok: true,
    root,
    ...(input.path ? { path: input.path } : {}),
    text: text.length > limit ? `${text.slice(0, limit)}\n…（差异过长，已截断）` : text,
    ...(text.length > limit ? { truncated: true } : {})
  }
}

export async function performGitAction(input: CodeGitActionInput): Promise<CodeGitActionResult> {
  const root = input.root
  if (!isGitRepo(root)) {
    const top = await runGit(root, ['rev-parse', '--show-toplevel'])
    if (!top.ok) return { ok: false, error: '这个工作区没有 Git 版本控制接口' }
  }
  const paths = (input.paths ?? []).filter((p): p is string => typeof p === 'string' && p.length > 0)
  let args: string[]
  switch (input.action) {
    case 'stage':
      args = paths.length ? ['add', '--', ...paths] : ['add', '-A']
      break
    case 'unstage': {
      if (paths.length) {
        const hasHead = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
        args = hasHead.ok ? ['reset', '-q', 'HEAD', '--', ...paths] : ['rm', '--cached', '-r', '-q', '--', ...paths]
      } else {
        const hasHead = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
        args = hasHead.ok ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-r', '-q', '.']
      }
      break
    }
    case 'commit': {
      const message = (input.message ?? '').trim()
      if (!message) return { ok: false, error: '提交信息不能为空' }
      args = ['commit', '-m', message]
      break
    }
    case 'pull':
      args = ['pull', '--ff-only']
      break
    case 'push': {
      if (!input.remote || !input.branch) {
        return { ok: false, error: '推送前需要确认远端与目标分支' }
      }
      args = ['push', input.remote, input.branch]
      break
    }
    case 'discard': {
      if (!paths.length) return { ok: false, error: '需要指定要丢弃改动的文件' }
      const status = await readGitStatus(root)
      const untracked = new Set(status.untracked.map((item) => item.path))
      if (paths.some((p) => untracked.has(p))) {
        return { ok: false, error: '未跟踪文件不能通过 Git 丢弃，请手动删除' }
      }
      args = ['checkout', '--', ...paths]
      break
    }
    default:
      return { ok: false, error: '不支持的 Git 操作' }
  }
  const result = await runGit(root, args)
  return {
    ok: result.ok,
    output: result.stdout.trim() || result.stderr.trim(),
    ...(result.ok ? {} : { error: result.stderr.trim() || `git ${input.action} 失败` }),
    git: await readGitView(root)
  }
}
