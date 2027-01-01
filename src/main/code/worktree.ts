/**
 * 自主演化的独立工作树。
 *
 * 自动演化不能直接改用户当前工作区：宿主在用户明确登记的受信任仓库上
 * 创建 linked worktree 与独立分支，演化任务只在这个工作树里改动和验证。
 * 工作树只隔离文件，不是安全沙箱；权限、预算与确认规则仍然有效。
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dataPath } from '../store'
import { trustedRootFor } from './trust'

export interface EvolutionWorktree {
  /** 独立工作树路径（演化任务绑定的 root）。 */
  root: string
  /** 对应的受信任仓库主工作区。 */
  repoRoot: string
  branch: string
}

export type EvolutionWorktreeResult =
  | { ok: true; worktree: EvolutionWorktree }
  | { ok: false; error: string }

function git(cwd: string, args: string[], timeoutMs = 15_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
        else resolve({ ok: false, stdout: String(stdout ?? ''), stderr: String(stderr ?? error.message ?? '') })
      }
    )
  })
}

function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40) || 'agent'
}

/**
 * 在受信任仓库上建立一个全新的独立工作树（新分支，基于当前 HEAD）。
 * 调用它的代码任务已经在工作区 lane 里串行；这里只负责创建并返回路径。
 */
export async function createEvolutionWorktree(
  repoInput: string,
  agentId: string
): Promise<EvolutionWorktreeResult> {
  const trustedRoot = trustedRootFor(repoInput)
  if (!trustedRoot) {
    return { ok: false, error: '仓库未被登记为受信任仓库，不能创建自主演化工作树' }
  }
  const top = await git(trustedRoot, ['rev-parse', '--show-toplevel'])
  if (!top.ok || !top.stdout.trim()) {
    return { ok: false, error: '这个目录不是可用的 Git 仓库' }
  }
  const mainRoot = fs.realpathSync(top.stdout.trim())
  const head = await git(mainRoot, ['rev-parse', '--verify', 'HEAD'])
  if (!head.ok) {
    return { ok: false, error: '仓库还没有可用的提交，无法创建工作树' }
  }
  const stamp = Date.now().toString(36)
  const random = crypto.randomBytes(3).toString('hex')
  const branch = `zhiliao/evolution-${stamp}-${random}`
  const dirName = `zhiliao-evolution-${safeName(agentId)}-${stamp}-${random}`
  const baseDir = dataPath('evolution-worktrees')
  try {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  } catch (err) {
    return { ok: false, error: `无法创建演化工作树目录：${err instanceof Error ? err.message : String(err)}` }
  }
  const worktreePath = path.join(baseDir, dirName)
  const added = await git(mainRoot, ['worktree', 'add', '-b', branch, '--', worktreePath, 'HEAD'])
  if (!added.ok) {
    return { ok: false, error: `创建独立工作树失败：${added.stderr.trim() || 'git worktree add 失败'}` }
  }
  let real: string
  try {
    real = fs.realpathSync(worktreePath)
  } catch {
    return { ok: false, error: '工作树创建后无法读取' }
  }
  return { ok: true, worktree: { root: real, repoRoot: mainRoot, branch } }
}

/** 清理一个由自动演化创建的独立工作树（失败时保留现场，不强行删除改动）。 */
export async function removeEvolutionWorktree(worktreeRoot: string): Promise<{ ok: boolean; error?: string }> {
  const baseDir = dataPath('evolution-worktrees')
  let real: string
  try {
    real = fs.realpathSync(worktreeRoot)
  } catch {
    return { ok: false, error: '工作树不存在' }
  }
  let baseReal: string
  try {
    baseReal = fs.realpathSync(baseDir)
  } catch {
    return { ok: false, error: '工作树目录不存在' }
  }
  const rel = path.relative(baseReal, real)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '只允许清理宿主创建的演化工作树' }
  }
  const common = await git(real, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common.ok) return { ok: false, error: '无法解析工作树所属仓库' }
  const mainRoot = path.dirname(common.stdout.trim())
  const removed = await git(mainRoot, ['worktree', 'remove', '--force', '--', real])
  return removed.ok
    ? { ok: true }
    : { ok: false, error: removed.stderr.trim() || 'git worktree remove 失败' }
}
