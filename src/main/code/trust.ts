/**
 * 桌面仓库信任登记。
 *
 * 仓库的 hooks、构建和测试都会执行代码；自动演化只对用户明确登记的受信任
 * 仓库开放，桌面代码工作台在开工前也要求仓库已登记。这里只保存用户的明确
 * 决定，不当成沙箱：登记后仍受权限档案、确认策略与硬安全规则约束。
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { TrustedRepoRecord } from '../../shared/code'
import { readDataJson, writeDataJson } from '../store'

interface TrustFile {
  formatVersion: 1
  repos: TrustedRepoRecord[]
}

const FILE = 'code-trust.json'

function canonical(root: string): string {
  const resolved = path.resolve(root)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function read(): TrustFile {
  const raw = readDataJson<Partial<TrustFile>>(FILE, {})
  if (raw && raw.formatVersion === 1 && Array.isArray(raw.repos)) {
    return {
      formatVersion: 1,
      repos: raw.repos.filter(
        (item): item is TrustedRepoRecord =>
          Boolean(item) && typeof item.path === 'string' && typeof item.trustedAt === 'number'
      )
    }
  }
  return { formatVersion: 1, repos: [] }
}

export function listTrustedRepos(): TrustedRepoRecord[] {
  return read().repos.map((item) => ({ ...item }))
}

export function isRepoTrusted(root: string): boolean {
  if (!root) return false
  const target = canonical(root)
  return read().repos.some((item) => item.path === target)
}

/**
 * 受信任的仓库主工作区：直接登记路径命中，或这个目录是它的 linked worktree
 * （独立工作树只隔离文件，不改变仓库是否被用户信任）。
 */
export function trustedRootFor(root: string): string | null {
  if (!root) return null
  const target = canonical(root)
  const file = read()
  if (file.repos.some((item) => item.path === target)) return target
  try {
    const out = execFileSync('git', ['-C', target, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (out) {
      const main = canonical(path.dirname(out))
      if (file.repos.some((item) => item.path === main)) return main
    }
  } catch {
    /* 不是 Git 仓库或 git 不可用：按未登记处理 */
  }
  return null
}

export function isRepoOrWorktreeTrusted(root: string): boolean {
  return trustedRootFor(root) !== null
}

export function trustedRecord(root: string): TrustedRepoRecord | undefined {
  const target = canonical(root)
  const record = read().repos.find((item) => item.path === target)
  return record ? { ...record } : undefined
}

/** 登记 / 取消登记一个仓库；返回是否发生了改变。 */
export function setRepoTrusted(root: string, trusted: boolean, by?: string): { changed: boolean; record?: TrustedRepoRecord } {
  const target = canonical(root)
  const file = read()
  const existing = file.repos.find((item) => item.path === target)
  if (trusted) {
    if (existing) return { changed: false, record: { ...existing } }
    const record: TrustedRepoRecord = {
      path: target,
      trustedAt: Date.now(),
      ...(by ? { trustedBy: by } : {})
    }
    file.repos.push(record)
    writeDataJson(FILE, file)
    return { changed: true, record }
  }
  if (!existing) return { changed: false }
  file.repos = file.repos.filter((item) => item.path !== target)
  writeDataJson(FILE, file)
  return { changed: true, record: { ...existing } }
}

/** 去掉已经不存在的目录记录，返回清理数量（只清理，不新登记）。 */
export function pruneTrustedRepos(): number {
  const file = read()
  const next = file.repos.filter((item) => fs.existsSync(item.path))
  if (next.length === file.repos.length) return 0
  writeDataJson(FILE, { ...file, repos: next })
  return file.repos.length - next.length
}

export function canonicalRepoRoot(root: string): string {
  return canonical(root)
}
