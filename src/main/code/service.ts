/**
 * 桌面代码工作区服务。
 *
 * 它是内核代码能力包的桌面宿主实现：界面、终端和知了模型读取同一份真实
 * 磁盘 / Git 状态，共用同一套前像校验与补丁语义（vendor/zhiliao-core/src/code）。
 * 就绪检查（assessCodeReadiness）决定是否允许开工；窗口不是权限，仓库登记
 * 也不是沙箱——写入仍受权限档案、确认策略和硬安全规则约束。
 */

import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getSettings, readDataJson, writeDataJson } from '../store'
import { getAgentOrMain, resolveAgentEnvironment } from '../agents/identity-registry'
import {
  assessCodeReadiness,
  createNodeCodeWorkspaceHost,
  type CodeWorkspaceHost,
  type CodeReadinessOptions
} from '../../../vendor/zhiliao-core/src/code/index'
import type {
  CodeAskInput,
  CodeDiffInput,
  CodeDiffView,
  CodeEvent,
  CodeFileView,
  CodeGitActionInput,
  CodeGitActionResult,
  CodeGitView,
  CodeIntentMode,
  CodeOpenInput,
  CodePrepareInput,
  CodeProjectInfo,
  CodeReadinessView,
  CodeRunInput,
  CodeRunView,
  CodeSaveResult,
  CodeSessionView,
  CodeStateView,
  CodeTreeEntry,
  CodeTreeView
} from '../../shared/code'
import { isRepoOrWorktreeTrusted, listTrustedRepos, trustedRecord, trustedRootFor } from './trust'
import { performGitAction, readGitDiff, readGitStatus, readGitView } from './git'
import { kernelSourceDir } from '../kernel/loader'
import { currentCodeProject } from './projects'

const MAX_TREE_FILES = 4000
const MAX_RUNS = 80
const SESSION_FILE = 'code-sessions.json'
/** 没有 Git 时文件树的默认忽略目录；Git 仓库改用 Git 自己的忽略规则。 */
const TREE_IGNORE_DIRS = [
  '.git',
  'node_modules',
  '.cache',
  'out',
  'dist',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  'coverage'
]

interface Authorization {
  mode: CodeIntentMode
  at: number
}

interface CodeSessionRecord extends CodeSessionView {
  updatedAt: number
}

interface RunHandle {
  controller: AbortController
  view: CodeRunView
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function shellSplit(input: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const ch of input.trim()) {
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        out.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current) out.push(current)
  return out
}

export interface AssessOptions {
  mode?: CodeIntentMode
  goal?: string
  authorized?: boolean
  agentId?: string
}

export class DesktopCodeWorkspaceService {
  private authorizations = new Map<string, Authorization>()
  private readiness = new Map<string, CodeReadinessView>()
  private runs = new Map<string, CodeRunView[]>()
  private runHandles = new Map<string, RunHandle>()
  private listeners = new Set<(event: CodeEvent) => void>()
  private sessions = new Map<string, CodeSessionRecord>()
  private sessionsLoaded = false

  onEvent(cb: (event: CodeEvent) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emit(event: CodeEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        /* 单个订阅者失败不影响其它订阅者 */
      }
    }
  }

  /** 解析项目根目录：显式参数 → 代码工作台当前项目 → 设置里的项目根 → 主身份工作区。 */
  resolveRoot(root?: string): string {
    const explicit = typeof root === 'string' && root.trim() ? root.trim() : ''
    const fromProjects = explicit ? undefined : currentCodeProject()
    const fromSettings = getSettings().project.root
    const candidate =
      explicit ||
      fromProjects ||
      fromSettings ||
      resolveAgentEnvironment(getAgentOrMain(undefined).id).workspaceRoot
    if (!candidate) throw new Error('还没有指定项目目录')
    const resolved = path.resolve(candidate)
    let real: string
    try {
      real = fs.realpathSync(resolved)
    } catch {
      throw new Error(`项目目录不存在：${resolved}`)
    }
    if (!fs.statSync(real).isDirectory()) throw new Error(`不是目录：${real}`)
    return real
  }

  private profileAllowsWrite(agentId?: string): boolean {
    try {
      const profile = resolveAgentEnvironment(agentId || getAgentOrMain(undefined).id).permissionProfile
      const risks = profile.allowRisks
      if (!Array.isArray(risks)) return true
      return risks.includes('write') && risks.includes('exec')
    } catch {
      return false
    }
  }

  authorize(root: string, mode: CodeIntentMode = 'user'): void {
    const key = this.resolveRoot(root)
    this.authorizations.set(key, { mode, at: Date.now() })
  }

  authorization(root: string): Authorization | undefined {
    try {
      return this.authorizations.get(this.resolveRoot(root))
    } catch {
      return undefined
    }
  }

  revokeAuthorization(root: string): void {
    try {
      this.authorizations.delete(this.resolveRoot(root))
    } catch {
      /* ignore */
    }
  }

  isAuthorized(root: string): boolean {
    return Boolean(this.authorization(root))
  }

  private hostFor(
    root: string,
    options: {
      authorized?: boolean
      mode?: CodeIntentMode
      agentId?: string
      ignoreDirs?: string[]
    } = {}
  ): CodeWorkspaceHost {
    // 应用自带的受管内核源码副本属于宿主自己管理的代码单元，不需要也不应该登记为用户仓库；
    // 它仍然只能通过内核工具 / 代码能力包的范围读写，不变成任意路径授权。
    let managedKernelSource = false
    try {
      const kernelRoot = path.resolve(kernelSourceDir())
      const resolvedRoot = path.resolve(root)
      managedKernelSource = resolvedRoot === kernelRoot || resolvedRoot.startsWith(kernelRoot + path.sep)
    } catch {
      managedKernelSource = false
    }
    const trusted = isRepoOrWorktreeTrusted(root) || managedKernelSource
    const permitted =
      options.authorized === true && this.profileAllowsWrite(options.agentId)
        ? 'granted'
        : 'unknown'
    const base = createNodeCodeWorkspaceHost({
      root,
      trusted,
      permission: permitted,
      networkAllowed: getSettings().web.enabled,
      ...(options.ignoreDirs ? { ignoreDirs: options.ignoreDirs } : {})
    })
    return this.observeHost(base, root)
  }

  /** 包装内核 Node 宿主：记录模型执行过的命令与文件改动，供界面共享。 */
  private observeHost(base: CodeWorkspaceHost, root: string): CodeWorkspaceHost {
    return {
      describe: (options) => base.describe(options),
      readFile: (filePath, options) => base.readFile(filePath, options),
      listFiles: (options) => base.listFiles(options),
      search: (query, options) => base.search(query, options),
      diff: (options) => base.diff(options),
      applyPatch: async (request) => {
        const result = await base.applyPatch(request)
        if (result.ok && !request.dryRun) {
          this.emit({ type: 'code:state-changed', root, detail: '文件已修改' })
        }
        return result
      },
      run: async (request) => {
        const run = this.startRun(root, {
          command: request.command,
          args: request.args ?? [],
          cwd: request.cwd ? path.join(root, request.cwd) : root,
          source: 'agent'
        })
        const handle = this.runHandles.get(run.id)
        const signal = request.signal
        const onAbort = (): void => handle?.controller.abort()
        signal?.addEventListener('abort', onAbort, { once: true })
        try {
          const result = await base.run({ ...request, signal: handle?.controller.signal ?? request.signal })
          this.finishRun(run.id, {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            durationMs: result.durationMs,
            timedOut: result.timedOut,
            cancelled: result.cancelled,
            ok: result.ok,
            ...(result.error ? { error: result.error } : {})
          })
          return result
        } catch (err) {
          this.finishRun(run.id, {
            exitCode: null,
            stdout: '',
            stderr: '',
            durationMs: Date.now() - run.startedAt,
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
          throw err
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      }
    }
  }

  /** 供内核代码能力包使用的宿主（按任务就绪与信任状态构造）。 */
  codeHostForTask(
    root: string,
    options: { authorized: boolean; mode?: CodeIntentMode; agentId?: string }
  ): CodeWorkspaceHost {
    const resolved = this.resolveRoot(root)
    return this.hostFor(resolved, options)
  }

  async assess(rootInput: string, options: AssessOptions = {}): Promise<CodeReadinessView> {
    const root = this.resolveRoot(rootInput)
    const mode = options.mode ?? 'user'
    const auth = this.authorization(root)
    // 用户明确开工（点击“写代码”/在代码窗口提出目标）或调用方显式授权，才视为权限确认。
    const requested =
      options.authorized === true ||
      (auth !== undefined && (mode === 'user' ? true : auth.mode === 'evolution'))
    // 权限档案仍然是执法者：只读档案下，即使调用方要求开通代码写入也不放行。
    const profileAllows = this.profileAllowsWrite(options.agentId)
    const authorized = requested && profileAllows
    const permissionDenied = requested && !profileAllows
    const host = this.hostFor(root, {
      authorized,
      mode,
      ...(options.agentId ? { agentId: options.agentId } : {})
    })
    const requirements: CodeReadinessOptions['requirements'] = [
      {
        id: 'validation-available',
        description: '有可用的测试 / 构建验证方式',
        required: false,
        check: (info) => ({
          ok: info.validationAvailable === true,
          reason: info.validationAvailable === true ? undefined : '还没有确认可用的测试 / 构建 / 类型检查命令'
        })
      }
    ]
    const readinessOptions: CodeReadinessOptions = {
      ...(options.goal ? { goal: options.goal } : {}),
      mode,
      ...(authorized ? { authorized: true } : permissionDenied ? { authorized: false } : {}),
      // 桌面端对用户发起的代码工作也要求仓库已明确登记为受信任。
      requireTrustedRepository: true,
      ...(mode === 'user' ? { requireVcs: false } : {}),
      requirements
    }
    const raw = await assessCodeReadiness(host, readinessOptions)
    const trustedInfo = trustedRecord(trustedRootFor(root) ?? root)
    const gitStatus = raw.workspace.vcs === 'git' ? await readGitStatus(root) : undefined
    const info: CodeProjectInfo = {
      root,
      name: path.basename(root),
      vcs: raw.workspace.vcs ?? 'none',
      dirty: raw.workspace.dirty === true,
      changedFiles: raw.workspace.changedFiles ?? [],
      trusted: isRepoOrWorktreeTrusted(root),
      readable: raw.workspace.readable,
      writable: raw.workspace.writable,
      permission: raw.workspace.permission ?? 'unknown',
      toolchains: raw.workspace.toolchains ?? {},
      validationAvailable: raw.workspace.validationAvailable === true,
      ...(raw.workspace.branch ? { branch: raw.workspace.branch } : {}),
      ...(gitStatus?.upstream ? { upstream: gitStatus.upstream } : {}),
      ...(raw.workspace.worktree ? { worktree: raw.workspace.worktree } : {}),
      ...(raw.workspace.mainWorkspace ? { mainWorkspace: raw.workspace.mainWorkspace } : {}),
      ...(raw.workspace.isolatedWorktree !== undefined
        ? { isolatedWorktree: raw.workspace.isolatedWorktree }
        : {}),
      ...(trustedInfo ? { trustedAt: trustedInfo.trustedAt } : {}),
      ...(raw.workspace.allowedCommands ? { allowedCommands: raw.workspace.allowedCommands } : {}),
      ...(raw.workspace.networkAllowed !== undefined ? { networkAllowed: raw.workspace.networkAllowed } : {}),
      ...(raw.workspace.note ? { note: raw.workspace.note } : {})
    }
    const view: CodeReadinessView = {
      state: raw.state,
      checkedAt: raw.checkedAt,
      mode,
      allowsEditing: raw.allowsEditing,
      checks: raw.checks,
      blockers: raw.blockers,
      degradations: raw.degradations,
      environmentReady: raw.environmentReady,
      permission: raw.permission,
      workspace: info,
      basis: raw.basis,
      ...(raw.reason ? { reason: raw.reason } : {})
    }
    const previous = this.readiness.get(root)
    this.readiness.set(root, view)
    if (
      !previous ||
      previous.state !== view.state ||
      previous.allowsEditing !== view.allowsEditing ||
      previous.workspace.branch !== view.workspace.branch ||
      previous.workspace.trusted !== view.workspace.trusted
    ) {
      this.emit({
        type: 'code:readiness-changed',
        root,
        detail:
          previous && previous.state !== view.state
            ? `就绪状态：${previous.state} → ${view.state}`
            : view.reason ?? undefined
      })
    }
    return view
  }

  readinessFor(root: string): CodeReadinessView | undefined {
    try {
      return this.readiness.get(this.resolveRoot(root))
    } catch {
      return undefined
    }
  }

  async prepare(input: CodePrepareInput): Promise<{ readiness: CodeReadinessView }> {
    const root = this.resolveRoot(input.root)
    const mode = input.mode ?? 'user'
    if (input.authorized === true) {
      if (mode === 'evolution') {
        // 自主演化即使由调度器提出，也要遵守当前权限档案；不能借准备动作获得权限。
        if (!this.profileAllowsWrite(input.agentId)) {
          return { readiness: await this.assess(root, { ...input, authorized: false }) }
        }
      }
      this.authorize(root, mode)
    }
    return { readiness: await this.assess(root, input) }
  }

  async projectInfo(rootInput: string): Promise<CodeProjectInfo> {
    const readiness = await this.assess(rootInput)
    return readiness.workspace
  }

  async git(rootInput: string): Promise<CodeGitView> {
    const root = this.resolveRoot(rootInput)
    return readGitView(root)
  }

  async tree(rootInput: string): Promise<CodeTreeView> {
    const root = this.resolveRoot(rootInput)
    let files: string[]
    if (fs.existsSync(path.join(root, '.git'))) {
      try {
        files = this.gitVisibleFiles(root)
      } catch {
        const host = this.hostFor(root, { ignoreDirs: TREE_IGNORE_DIRS })
        files = await host.listFiles({ maxFiles: MAX_TREE_FILES + 1 })
      }
    } else {
      const host = this.hostFor(root, { ignoreDirs: TREE_IGNORE_DIRS })
      files = await host.listFiles({ maxFiles: MAX_TREE_FILES + 1 })
    }
    files = [...new Set(files.filter((file) => file && !file.endsWith('/.DS_Store')))]
    const truncated = files.length > MAX_TREE_FILES
    if (truncated) files = files.slice(0, MAX_TREE_FILES)
    const status = await readGitStatus(root)
    const fileStatus = new Map<string, CodeTreeEntry['status']>()
    for (const item of [...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted]) {
      fileStatus.set(item.path, item.status)
    }
    interface Node {
      name: string
      path: string
      dir: boolean
      status?: CodeTreeEntry['status']
      changedCount?: number
      children: Map<string, Node>
    }
    const rootNode: Node = { name: '', path: '', dir: true, children: new Map() }
    for (const file of files) {
      const parts = file.split('/')
      let current = rootNode
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        const isFile = i === parts.length - 1
        const key = part
        let next = current.children.get(key)
        if (!next) {
          next = {
            name: part,
            path: parts.slice(0, i + 1).join('/'),
            dir: !isFile,
            children: new Map()
          }
          current.children.set(key, next)
        }
        current = next
      }
      const final = current
      final.status = fileStatus.get(file)
    }
    // 目录聚合子孙状态：折叠的目录也能提示“里面还有改动”。
    const precedence: Array<NonNullable<CodeTreeEntry['status']>> = [
      'conflict',
      'deleted',
      'modified',
      'renamed',
      'added',
      'untracked',
      'copied'
    ]
    const aggregate = (node: Node): { count: number; status?: CodeTreeEntry['status'] } => {
      if (!node.dir) return { count: node.status ? 1 : 0, ...(node.status ? { status: node.status } : {}) }
      let count = 0
      const seen = new Set<NonNullable<CodeTreeEntry['status']>>()
      for (const child of node.children.values()) {
        const result = aggregate(child)
        count += result.count
        if (result.status) seen.add(result.status)
      }
      const status = precedence.find((item) => seen.has(item))
      node.changedCount = count
      node.status = status
      return { count, ...(status ? { status } : {}) }
    }
    aggregate(rootNode)
    const entries: CodeTreeEntry[] = []
    const walk = (node: Node, depth: number): void => {
      const sorted = [...node.children.values()].sort((a, b) => {
        if (a.dir !== b.dir) return a.dir ? -1 : 1
        return a.name.localeCompare(b.name)
      })
      for (const item of sorted) {
        entries.push({
          path: item.path,
          name: item.name,
          kind: item.dir ? 'directory' : 'file',
          depth,
          ...(item.status ? { status: item.status } : {}),
          ...(item.dir && (item.changedCount ?? 0) > 0 ? { changedCount: item.changedCount } : {})
        })
        if (item.dir) walk(item, depth + 1)
      }
    }
    walk(rootNode, 0)
    return { root, entries, truncated }
  }

  /**
   * Git 仓库的文件树按 Git 的可见文件集生成（已跟踪 + 未忽略的新文件），
   * 避免 `.cache`、构建产物等被忽略目录挤占 MAX_TREE_FILES 名额。
   */
  private gitVisibleFiles(root: string): string[] {
    const out = execFileSync(
      'git',
      ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        encoding: 'utf8',
        timeout: 8000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    return out
      .split('\0')
      .map((file) => file.trim())
      .filter((file) => file && file !== '.DS_Store' && !file.endsWith('/.DS_Store'))
  }

  async read(rootInput: string, filePath: string): Promise<CodeFileView> {
    const root = this.resolveRoot(rootInput)
    const host = this.hostFor(root)
    const content = await host.readFile(filePath, { maxBytes: 2 * 1024 * 1024 })
    const gitStatus = await readGitStatus(root)
    const modified =
      gitStatus.staged.some((c) => c.path === filePath) ||
      gitStatus.unstaged.some((c) => c.path === filePath)
    return {
      root,
      path: content.path,
      content: content.content,
      sha256: content.sha256,
      bytes: content.bytes,
      truncated: content.truncated,
      modified
    }
  }

  async save(input: {
    root: string
    path: string
    content: string
    expectedSha256?: string
    mode?: CodeIntentMode
    agentId?: string
  }): Promise<CodeSaveResult> {
    const root = this.resolveRoot(input.root)
    const readiness = await this.assess(root, {
      mode: input.mode ?? 'user',
      ...(input.agentId ? { agentId: input.agentId } : {})
    })
    if (!readiness.allowsEditing) {
      return { ok: false, error: readiness.reason ?? '当前还不能编辑这个工作区', readiness }
    }
    const host = this.hostFor(root, { authorized: true, ...(input.agentId ? { agentId: input.agentId } : {}) })
    const expected = input.expectedSha256
    const result = await host.applyPatch({
      changes: [
        {
          path: input.path,
          kind: 'update',
          content: input.content,
          ...(expected ? { expectedSha256: expected } : {})
        }
      ]
    })
    if (!result.ok) {
      const message = result.error?.message ?? '保存失败'
      const conflict = /前像哈希不一致|文件可能已被修改|preimage/i.test(message)
      const next = await this.assess(root, { mode: input.mode ?? 'user' })
      return { ok: false, conflict, error: message, readiness: next }
    }
    const file = await this.read(root, input.path)
    const after = await this.assess(root, { mode: input.mode ?? 'user' })
    this.emit({ type: 'code:state-changed', root, detail: `已保存 ${file.path}` })
    return { ok: true, file: { ...file, saved: true }, readiness: after }
  }

  async diff(input: CodeDiffInput): Promise<CodeDiffView> {
    const root = this.resolveRoot(input.root)
    if (input.scope === 'staged' || input.scope === 'working' || input.scope === 'all') {
      return readGitDiff(root, input)
    }
    // 不传范围时使用内核 Node 宿主的同一套 diff 语义。
    const host = this.hostFor(root)
    const result = await host.diff({
      ...(input.path ? { path: input.path } : {})
    })
    return {
      ok: result.ok,
      root,
      ...(input.path ? { path: input.path } : {}),
      text: result.text,
      ...(result.truncated ? { truncated: true } : {}),
      ...(result.error ? { error: result.error } : {})
    }
  }

  async gitAction(input: CodeGitActionInput): Promise<CodeGitActionResult> {
    const root = this.resolveRoot(input.root)
    const result = await performGitAction({ ...input, root })
    if (result.ok) {
      this.emit({ type: 'code:state-changed', root, detail: `Git：${input.action}` })
      await this.assess(root)
    }
    return result
  }

  listRuns(rootInput: string): CodeRunView[] {
    let root: string
    try {
      root = this.resolveRoot(rootInput)
    } catch {
      return []
    }
    return (this.runs.get(root) ?? []).map((run) => ({ ...run }))
  }

  private pushRun(root: string, run: CodeRunView): void {
    const list = this.runs.get(root) ?? []
    list.unshift(run)
    if (list.length > MAX_RUNS) list.length = MAX_RUNS
    this.runs.set(root, list)
    this.emit({ type: 'code:runs-changed', root, run: { ...run } })
  }

  private startRun(
    root: string,
    input: { command: string; args: string[]; cwd: string; source: CodeRunView['source'] }
  ): CodeRunView {
    const run: CodeRunView = {
      id: `run_${crypto.randomBytes(4).toString('hex')}`,
      root,
      command: input.command,
      args: input.args,
      cwd: isInside(root, input.cwd) ? input.cwd : root,
      source: input.source,
      startedAt: Date.now(),
      durationMs: 0,
      stdout: '',
      stderr: '',
      running: true
    }
    this.runHandles.set(run.id, { controller: new AbortController(), view: run })
    this.pushRun(root, run)
    return run
  }

  private finishRun(runId: string, patch: Partial<CodeRunView>): void {
    const handle = this.runHandles.get(runId)
    if (!handle) return
    Object.assign(handle.view, patch, {
      running: false,
      finishedAt: Date.now(),
      durationMs: patch.durationMs ?? Date.now() - handle.view.startedAt
    })
    this.runHandles.delete(runId)
    this.pushRun(handle.view.root, { ...handle.view })
  }

  async run(input: CodeRunInput): Promise<{ ok: boolean; run?: CodeRunView; error?: string }> {
    const root = this.resolveRoot(input.root)
    const source = input.source ?? 'user'
    const readiness = await this.assess(root, { mode: 'user' })
    if (!this.profileAllowsWrite()) {
      return {
        ok: false,
        error: '当前权限档案不允许写入 / 执行命令，命令没有运行'
      }
    }
    if (!readiness.workspace.readable) {
      return { ok: false, error: '工作区不可读，命令没有运行' }
    }
    if (source === 'agent' && !readiness.allowsEditing) {
      return { ok: false, error: readiness.reason ?? '代码环境还没有确认，不能运行命令' }
    }
    const command = input.command.trim()
    if (!command) return { ok: false, error: '命令不能为空' }
    let cwd = root
    if (input.cwd) {
      const candidate = path.resolve(root, input.cwd)
      if (!isInside(root, candidate) || !fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
        return { ok: false, error: '工作目录必须位于项目内且存在' }
      }
      cwd = candidate
    }
    if (source === 'user') {
      // 用户终端：用户自己的 shell 命令，保留常用操作符（管道 / 重定向），不写入知了工作区以外。
      const run = this.startRun(root, { command, args: [], cwd, source })
      const handle = this.runHandles.get(run.id)
      if (!handle) return { ok: false, error: '无法创建运行记录' }
      const { spawn } = await import('node:child_process')
      const child = spawn(command, {
        cwd,
        shell: true,
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: process.env['HOME'] ?? '',
          USER: process.env['USER'] ?? '',
          LANG: process.env['LANG'] ?? 'zh_CN.UTF-8',
          TERM: 'xterm-256color',
          TMPDIR: process.env['TMPDIR'] ?? '',
          SHELL: process.env['SHELL'] ?? '/bin/zsh'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      const timeoutMs = input.timeoutMs ?? 10 * 60_000
      const timer = setTimeout(() => handle.controller.abort(), timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
        if (stdout.length > 400_000) stdout = stdout.slice(-400_000)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 400_000) stderr = stderr.slice(-400_000)
      })
      const abort = (): void => {
        try {
          child.kill('SIGTERM')
        } catch {
          /* ignore */
        }
      }
      handle.controller.signal.addEventListener('abort', abort, { once: true })
      const finished = await new Promise<{ exitCode: number | null; error?: string }>((resolve) => {
        child.on('error', (err) => resolve({ exitCode: null, error: err.message }))
        child.on('close', (code) => resolve({ exitCode: code }))
      })
      clearTimeout(timer)
      handle.controller.signal.removeEventListener('abort', abort)
      const cancelled = handle.controller.signal.aborted
      this.finishRun(run.id, {
        exitCode: finished.exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - run.startedAt,
        cancelled,
        ok: !cancelled && finished.exitCode === 0 && !finished.error,
        ...(finished.error ? { error: finished.error } : {})
      })
      const view = this.runs.get(root)?.find((item) => item.id === run.id)
      return { ok: true, ...(view ? { run: { ...view } } : {}) }
    }
    const parts = shellSplit(command)
    const argv0 = parts.shift()
    if (!argv0) return { ok: false, error: '命令不能为空' }
    const args = [...parts, ...(input.args ?? [])]
    const run = this.startRun(root, { command: argv0, args, cwd, source })
    const handle = this.runHandles.get(run.id)
    if (!handle) return { ok: false, error: '无法创建运行记录' }
    const host = this.hostFor(root, { authorized: true })
    try {
      const result = await host.run({
        command: argv0,
        args,
        cwd: path.relative(root, cwd) || '.',
        timeoutMs: input.timeoutMs ?? 120_000,
        signal: handle.controller.signal
      })
      this.finishRun(run.id, {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        durationMs: result.durationMs,
        timedOut: result.timedOut,
        cancelled: result.cancelled,
        ok: result.ok,
        ...(result.error ? { error: result.error } : {})
      })
    } catch (err) {
      this.finishRun(run.id, {
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: Date.now() - run.startedAt,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
    const view = this.runs.get(root)?.find((item) => item.id === run.id)
    return { ok: view?.ok === true, ...(view ? { run: { ...view } } : {}) }
  }

  cancelRun(runId: string): boolean {
    const handle = this.runHandles.get(runId)
    if (!handle) return false
    handle.controller.abort()
    return true
  }

  // ---------------- code sessions（代码窗口右侧聊天） ----------------

  private loadSessions(): void {
    if (this.sessionsLoaded) return
    this.sessionsLoaded = true
    const raw = readDataJson<Record<string, CodeSessionRecord>>(SESSION_FILE, {})
    if (raw && typeof raw === 'object') {
      for (const [id, record] of Object.entries(raw)) {
        if (!record || typeof record !== 'object' || !Array.isArray(record.messages)) continue
        this.sessions.set(id, record)
      }
    }
  }

  private saveSessions(): void {
    const entries = [...this.sessions.entries()]
      .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
      .slice(0, 20)
    writeDataJson(SESSION_FILE, Object.fromEntries(entries))
  }

  session(sessionId: string): CodeSessionView | undefined {
    this.loadSessions()
    const record = this.sessions.get(sessionId)
    if (!record) return undefined
    return {
      sessionId: record.sessionId,
      root: record.root,
      mode: record.mode,
      ...(record.goal ? { goal: record.goal } : {}),
      ...(record.taskId ? { taskId: record.taskId } : {}),
      ...(record.taskStatus ? { taskStatus: record.taskStatus } : {}),
      messages: record.messages.map((m) => ({ ...m }))
    }
  }

  ensureSession(rootInput: string, sessionId: string, mode: CodeIntentMode = 'user'): CodeSessionView {
    const root = this.resolveRoot(rootInput)
    this.loadSessions()
    let record = this.sessions.get(sessionId)
    if (!record) {
      record = { sessionId, root, mode, messages: [], updatedAt: Date.now() }
      this.sessions.set(sessionId, record)
    } else if (record.root !== root) {
      record.root = root
    }
    record.updatedAt = Date.now()
    return this.session(sessionId)!
  }

  appendSessionMessage(
    sessionId: string,
    message: { role: 'user' | 'assistant' | 'system'; text: string; error?: string }
  ): CodeSessionView | undefined {
    this.loadSessions()
    const record = this.sessions.get(sessionId)
    if (!record) return undefined
    record.messages.push({
      id: `msg_${crypto.randomBytes(4).toString('hex')}`,
      role: message.role,
      text: message.text,
      at: Date.now(),
      ...(message.error ? { error: message.error } : {})
    })
    if (record.messages.length > 200) record.messages.splice(0, record.messages.length - 200)
    record.updatedAt = Date.now()
    this.saveSessions()
    return this.session(sessionId)
  }

  setSessionTask(sessionId: string, taskId: string | undefined, status?: string): void {
    this.loadSessions()
    const record = this.sessions.get(sessionId)
    if (!record) return
    if (taskId) record.taskId = taskId
    else delete record.taskId
    if (status) record.taskStatus = status
    else delete record.taskStatus
    record.updatedAt = Date.now()
    this.saveSessions()
  }

  sessionForTask(taskId: string): CodeSessionView | undefined {
    this.loadSessions()
    for (const record of this.sessions.values()) {
      if (record.taskId === taskId) {
        return this.session(record.sessionId)
      }
    }
    return undefined
  }

  setSessionGoal(sessionId: string, goal: string): void {
    this.loadSessions()
    const record = this.sessions.get(sessionId)
    if (!record) return
    record.goal = goal
    record.updatedAt = Date.now()
    this.saveSessions()
  }

  newSessionId(): string {
    return `code_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
  }

  async state(rootInput?: string, sessionId?: string): Promise<CodeStateView> {
    let root: string | undefined
    let error: string | undefined
    try {
      root = this.resolveRoot(rootInput)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    const base: CodeStateView = {
      ...(root ? { root } : {}),
      runs: root ? this.listRuns(root) : [],
      trustedRepos: listTrustedRepos(),
      ...(error ? { error } : {})
    }
    if (!root) return base
    try {
      const readiness = await this.assess(root)
      const [tree, git] = await Promise.all([this.tree(root), this.git(root)])
      const session = sessionId ? this.session(sessionId) : undefined
      return {
        ...base,
        project: readiness.workspace,
        readiness,
        tree,
        git,
        ...(session ? { session } : {})
      }
    } catch (err) {
      return { ...base, error: err instanceof Error ? err.message : String(err) }
    }
  }

  openInput(sessionId?: string): CodeOpenInput | undefined {
    if (!sessionId) return undefined
    const session = this.session(sessionId)
    if (!session) return undefined
    return { root: session.root, sessionId, ...(session.goal ? { goal: session.goal } : {}), mode: session.mode }
  }

  askSessionInput(input: CodeAskInput): { root: string; sessionId: string } {
    const root = this.resolveRoot(input.root)
    return { root, sessionId: input.sessionId || this.newSessionId() }
  }
}

export const codeWorkspace = new DesktopCodeWorkspaceService()
