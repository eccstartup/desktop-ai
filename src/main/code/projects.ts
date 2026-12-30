/**
 * 桌面代码工作台的项目登记。
 *
 * 界面里的“最近项目 / 当前项目 / 固定项目”属于桌面宿主的项目管理，
 * 与内核的代码能力包无关；它只记录用户选过的真实目录、最近打开时间
 * 和固定状态，不改文件、不代表信任或编辑权限。信任仍由 code-trust.json
 * 单独决定，删除项目只清理列表。
 */

import fs from 'node:fs'
import path from 'node:path'
import { readDataJson, writeDataJson } from '../store'
import type { CodeProjectRegistryView, CodeProjectSummary } from '../../shared/code'
import { isRepoOrWorktreeTrusted, listTrustedRepos } from './trust'

interface ProjectRecord {
  root: string
  name: string
  lastOpenedAt: number
  pinned?: boolean
}

interface ProjectsFile {
  formatVersion: 1
  currentRoot?: string
  projects: ProjectRecord[]
}

const FILE = 'code-projects.json'
const MAX_PROJECTS = 30

function canonical(root: string): string {
  const resolved = path.resolve(root)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function isDirectory(root: string): boolean {
  try {
    return fs.statSync(root).isDirectory()
  } catch {
    return false
  }
}

function displayName(root: string): string {
  return path.basename(root) || root
}

function read(): ProjectsFile {
  const raw = readDataJson<Partial<ProjectsFile>>(FILE, {})
  if (!raw || raw.formatVersion !== 1 || !Array.isArray(raw.projects)) {
    return { formatVersion: 1, projects: [] }
  }
  const projects = raw.projects
    .filter(
      (item): item is ProjectRecord =>
        Boolean(item) &&
        typeof item.root === 'string' &&
        item.root.trim().length > 0 &&
        typeof item.lastOpenedAt === 'number'
    )
    .map((item) => ({
      root: item.root,
      name: typeof item.name === 'string' && item.name ? item.name : displayName(item.root),
      lastOpenedAt: item.lastOpenedAt,
      ...(item.pinned === true ? { pinned: true } : {})
    }))
  return {
    formatVersion: 1,
    ...(typeof raw.currentRoot === 'string' && raw.currentRoot ? { currentRoot: raw.currentRoot } : {}),
    projects
  }
}

function write(file: ProjectsFile): void {
  writeDataJson(FILE, {
    ...file,
    projects: file.projects.slice(0, MAX_PROJECTS)
  })
}

/** 当前项目根；只返回仍然存在的目录，避免记录失效后把窗口卡在旧路径。 */
export function currentCodeProject(): string | undefined {
  const file = read()
  if (file.currentRoot && isDirectory(file.currentRoot)) return file.currentRoot
  return undefined
}

/** 把项目写入最近列表（去重、更新名称和时间），但不改变当前项目。 */
export function rememberCodeProject(rootInput: string, at = Date.now()): ProjectRecord | undefined {
  if (!rootInput || !isDirectory(rootInput)) return undefined
  const root = canonical(rootInput)
  const file = read()
  const existing = file.projects.find((item) => item.root === root)
  if (existing) {
    existing.name = displayName(root)
    existing.lastOpenedAt = at
  } else {
    file.projects.push({ root, name: displayName(root), lastOpenedAt: at })
  }
  write(file)
  return file.projects.find((item) => item.root === root)
}

/** 用户打开 / 切换项目时更新“当前项目”和最近列表。 */
export function setCurrentCodeProject(rootInput: string, at = Date.now()): string {
  if (!rootInput || !isDirectory(rootInput)) throw new Error(`项目目录不存在：${rootInput}`)
  const root = canonical(rootInput)
  rememberCodeProject(root, at)
  const file = read()
  file.currentRoot = root
  write(file)
  return root
}

/** 从最近列表移除；若移除的是当前项目，当前项目让给最近打开的下一个项目。 */
export function forgetCodeProject(rootInput: string): boolean {
  const root = canonical(rootInput)
  const file = read()
  const exists = file.projects.some((item) => item.root === root)
  if (!exists) return false
  file.projects = file.projects.filter((item) => item.root !== root)
  if (file.currentRoot === root) {
    const next = [...file.projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]
    if (next) file.currentRoot = next.root
    else delete file.currentRoot
  }
  write(file)
  return true
}

export function setCodeProjectPinned(rootInput: string, pinned: boolean): boolean {
  const root = canonical(rootInput)
  const file = read()
  const record = file.projects.find((item) => item.root === root)
  if (!record) return false
  if (pinned) record.pinned = true
  else delete record.pinned
  write(file)
  return true
}

/** 项目列表视图：排序固定优先、最近打开在前；信任状态来自真实登记。 */
export function listCodeProjectsView(): CodeProjectRegistryView {
  const file = read()
  const currentRoot = file.currentRoot && isDirectory(file.currentRoot) ? file.currentRoot : undefined
  const projects: CodeProjectSummary[] = [...file.projects]
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
      return b.lastOpenedAt - a.lastOpenedAt
    })
    .map((item) => ({
      root: item.root,
      name: item.name,
      lastOpenedAt: item.lastOpenedAt,
      pinned: item.pinned === true,
      exists: isDirectory(item.root),
      trusted: isRepoOrWorktreeTrusted(item.root),
      isCurrent: item.root === currentRoot
    }))
  return {
    ...(currentRoot ? { currentRoot } : {}),
    projects,
    trustedRepos: listTrustedRepos()
  }
}

