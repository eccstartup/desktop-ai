/**
 * 桌面宿主对内核自更新机制的接线。
 *
 * 版本槽、清单校验、本地签名、观察期与回滚的规则全部来自 zhiliao-core 的
 * self/kernel-update；这里只提供桌面环境里的真实路径、离线编译工具链、
 * 重启 Electron / 通知外部监督者，以及扩展兼容性停用。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { app } from 'electron'
import {
  activateKernelSlot,
  ensureKernelSigningKey,
  ensureKernelState,
  promoteKernelCandidate,
  readKernelState,
  registerKernelSlot,
  rollbackKernelCandidate,
  setKernelObservation,
  signKernelManifest,
  verifyKernelSlot,
  writeKernelState,
  type KernelCompatibility,
  type KernelManifest,
  type KernelSelection,
  type KernelState
} from '../../../vendor/zhiliao-core/src/self/kernel-update'
import type {
  KernelActionView,
  KernelBuildView,
  KernelStatusView
} from '../../shared/kernel'
import {
  currentKernelSelection,
  defaultKernelDir,
  kernelBuilderPath,
  kernelResourcesDir,
  kernelRootDir,
  kernelSourceDir,
  kernelToolchainDir
} from './loader'
import { dataPath } from '../store'
import { app as electronApp } from 'electron'
import { setPendingSupervisorStopReason } from '../self/supervisor-bridge'

const SOURCE_FILE_LIMIT = 2 * 1024 * 1024
const DEFAULT_BUILD_TIMEOUT_MS = 5 * 60_000
const DEFAULT_OBSERVATION_MS = 60_000

export interface KernelBuilderRunResult {
  ok: boolean
  stage: string
  kernelVersion?: string
  manifest?: KernelManifest
  tests?: { ran: boolean; total: number; passed: number; failed: number }
  errors?: string[]
  log?: string
  durationMs?: number
}

export interface KernelManagerOptions {
  root?: string
  resourcesRoot?: string
  defaultDir?: string
  sourceDir?: string
  extensionsRoot?: string
  selection?: () => KernelSelection
  now?: () => number
  logger?: (message: string) => void
  restart?: () => void
  restartDelayMs?: number
  observationWindowMs?: number
  buildTimeoutMs?: number
  /** 测试注入：替代真实子进程编译 / 测试。 */
  runBuilder?: (input: {
    sourceDir: string
    outDir: string
    builder: string
    node: string
    typescript: string
    typeRoots: string
    tests: string
    resultFile: string
  }) => Promise<KernelBuilderRunResult>
  /** 测试注入：替代写更新交接。 */
  prepareHandoff?: (input: { version: string; reason: string; expectedChange: string; stableVersion?: string }) => void
}

interface Toolchain {
  node: string
  typescript: string
  typeRoots: string
  builder: string
  tests: string
}

interface CompatDisableEntry {
  agentId: string
  extensionId: string
  version?: string
  reason: string
  previous: {
    enabled?: boolean
    status?: string
    health?: string
    healthReason?: string
    failureReason?: string
  }
}

interface CompatDisableFile {
  formatVersion: 1
  slots: Record<string, CompatDisableEntry[]>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function walkFiles(root: string, prefix = ''): string[] {
  const files: string[] = []
  if (!fs.existsSync(root)) return files
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const absolute = path.join(root, entry.name)
    if (entry.isDirectory()) files.push(...walkFiles(absolute, relative))
    else if (entry.isFile()) files.push(relative)
  }
  return files.sort()
}

function digestSource(root: string): string {
  const hash = crypto.createHash('sha256')
  for (const relative of walkFiles(root)) {
    hash.update(relative)
    hash.update('\0')
    hash.update(fs.readFileSync(path.join(root, relative)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function kernelSourcePackageVersion(root: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>
    return typeof raw['version'] === 'string' ? raw['version'] : undefined
  } catch {
    return undefined
  }
}

function parseVersion(value: string): number[] {
  const out: number[] = []
  for (const part of value.replace(/^v/, '').split(/[.-]/)) {
    if (!/^\d+$/.test(part)) continue
    out.push(Number(part))
  }
  return out
}

function compareVersion(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

function satisfiesClause(version: number[], clause: string): boolean {
  const trimmed = clause.trim()
  if (!trimmed || trimmed === '*' || trimmed === 'x') return true
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed)
  if (!match) return false
  const operator = match[1] ?? '='
  const target = parseVersion(match[2] ?? '')
  if (!target.length) return false
  const cmp = compareVersion(version, target)
  if (operator === '>=') return cmp >= 0
  if (operator === '<=') return cmp <= 0
  if (operator === '>') return cmp > 0
  if (operator === '<') return cmp < 0
  if (operator === '^') {
    if (cmp < 0) return false
    const upper = target[0] === 0 ? [0, (target[1] ?? 0) + 1, 0] : [target[0] + 1, 0, 0]
    return compareVersion(version, upper) < 0
  }
  if (operator === '~') {
    if (cmp < 0) return false
    const upper = [target[0], (target[1] ?? 0) + 1, 0]
    return compareVersion(version, upper) < 0
  }
  return cmp === 0
}

export function satisfiesNodeRange(version: string, range: string): boolean {
  const parsed = parseVersion(version)
  if (!parsed.length) return false
  return range.split('||').some((alternative) =>
    alternative
      .trim()
      .split(/\s+/)
      .every((clause) => satisfiesClause(parsed, clause))
  )
}

function safeSourcePath(sourceRoot: string, relative: string): string | undefined {
  if (!relative || relative.includes('\0') || path.isAbsolute(relative)) return undefined
  const normalized = path.posix.normalize(relative.replace(/\\/g, '/'))
  if (normalized === '..' || normalized.startsWith('../')) return undefined
  const absolute = path.resolve(sourceRoot, normalized)
  const base = path.resolve(sourceRoot)
  if (absolute !== base && !absolute.startsWith(base + path.sep)) return undefined
  return absolute
}

/** 内核扩展沙箱只放行真实路径；macOS 的 /var 符号链接会让 Node 解析入口时被拒。 */
function canonicalTempEnv(): Record<string, string> {
  let tmp = os.tmpdir()
  try {
    tmp = fs.realpathSync(tmp)
  } catch {
    /* 保持 os.tmpdir() */
  }
  return { TMPDIR: tmp, TMP: tmp, TEMP: tmp }
}

export class KernelManager {
  private readonly root: string
  private readonly resourcesRoot: string
  private readonly defaultDir: string
  private readonly sourceRoot: string
  private readonly extensionsRoot: string
  private readonly now: () => number
  private readonly log: (message: string) => void
  private readonly selection: () => KernelSelection
  private observationTimer: NodeJS.Timeout | undefined
  private buildInProgress = false
  private nodeVersionCache: string | undefined

  constructor(private readonly options: KernelManagerOptions = {}) {
    this.root = options.root ? path.resolve(options.root) : kernelRootDir()
    this.resourcesRoot = options.resourcesRoot ? path.resolve(options.resourcesRoot) : kernelResourcesDir()
    this.defaultDir = options.defaultDir ? path.resolve(options.defaultDir) : defaultKernelDir()
    this.sourceRoot = options.sourceDir ? path.resolve(options.sourceDir) : kernelSourceDir()
    this.extensionsRoot = options.extensionsRoot ? path.resolve(options.extensionsRoot) : dataPath('extensions')
    this.now = options.now ?? (() => Date.now())
    this.log = options.logger ?? ((message) => console.warn('[知了] 内核更新：', message))
    this.selection = options.selection ?? currentKernelSelection
  }

  private ensureSetup(): void {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    ensureKernelState(this.root, this.defaultDir, this.now())
    ensureKernelSigningKey(this.root)
    if (!fs.existsSync(this.sourceRoot)) {
      const seed = path.join(this.resourcesRoot, 'source')
      if (!fs.existsSync(seed)) {
        throw new Error(`应用没有携带内核源码副本（期望 ${seed}）`)
      }
      fs.mkdirSync(path.dirname(this.sourceRoot), { recursive: true, mode: 0o700 })
      fs.cpSync(seed, this.sourceRoot, { recursive: true })
    }
  }

  /** 状态读取失败时返回错误，不覆盖损坏文件。 */
  private readStateSafe(): { ok: true; state: KernelState } | { ok: false; reason: string } {
    try {
      this.ensureSetup()
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
    const raw = readKernelState(this.root)
    if (!raw) return { ok: false, reason: '内核版本状态损坏或格式未知，保留原文件不覆盖' }
    return { ok: true, state: raw }
  }

  private resolveToolchain(): { ok: true; toolchain: Toolchain } | { ok: false; reason: string } {
    const res = this.resourcesRoot
    let node = path.join(res, 'toolchain', 'node', 'node')
    let typescript = path.join(res, 'toolchain', 'typescript', 'lib', 'typescript.js')
    let typeRoots = path.join(res, 'toolchain', '@types')
    if (!fs.existsSync(typescript) || !fs.existsSync(node)) {
      const appRoot = (() => {
        try {
          return app.getAppPath()
        } catch {
          return process.cwd()
        }
      })()
      const devTypeScript = path.join(appRoot, 'node_modules', 'typescript', 'lib', 'typescript.js')
      const devTypes = path.join(appRoot, 'node_modules', '@types')
      if (fs.existsSync(devTypeScript) && fs.existsSync(devTypes)) {
        typescript = devTypeScript
        typeRoots = devTypes
        node = process.execPath
      }
    }
    const builder = (() => {
      const packaged = path.join(res, 'builder.mjs')
      if (fs.existsSync(packaged)) return packaged
      const dev = path.join(app.getAppPath(), 'vendor', 'zhiliao-core', 'tools', 'kernel-builder.mjs')
      if (fs.existsSync(dev)) return dev
      return kernelBuilderPath()
    })()
    const tests = fs.existsSync(path.join(res, 'tests'))
      ? path.join(res, 'tests')
      : path.join(app.getAppPath(), 'vendor', 'zhiliao-core', 'test')
    if (!fs.existsSync(typescript)) return { ok: false, reason: '应用缺少 TypeScript 工具链' }
    if (!fs.existsSync(node)) return { ok: false, reason: '应用缺少 Node 26 工具链' }
    if (!fs.existsSync(builder)) return { ok: false, reason: '应用缺少内核构建器' }
    if (!fs.existsSync(tests)) return { ok: false, reason: '应用缺少内核测试用例' }
    return { ok: true, toolchain: { node, typescript, typeRoots, builder, tests } }
  }

  private extensionNodeVersion(toolchain?: Toolchain): string {
    if (this.nodeVersionCache) return this.nodeVersionCache
    let node = toolchain?.node
    if (!node) {
      try {
        const resolved = this.resolveToolchain()
        node = resolved.ok ? resolved.toolchain.node : process.execPath
      } catch {
        node = process.execPath
      }
    }
    try {
      const result = spawnSync(node, ['-p', 'process.version'], {
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      })
      const version = String(result.stdout ?? '').trim()
      if (/^v?\d+\.\d+\.\d+/.test(version)) {
        this.nodeVersionCache = version.replace(/^v/, '')
        return this.nodeVersionCache
      }
    } catch {
      /* 回退当前进程 */
    }
    this.nodeVersionCache = process.versions.node
    return this.nodeVersionCache
  }

  status(): KernelStatusView {
    let setupError: string | undefined
    try {
      this.ensureSetup()
    } catch (err) {
      setupError = err instanceof Error ? err.message : String(err)
    }
    const state = readKernelState(this.root) ?? ensureKernelState(this.root, this.defaultDir, this.now())
    let loaded: KernelSelection
    try {
      loaded = this.selection()
    } catch {
      loaded = { id: 'bundled', dir: this.defaultDir, bundled: true, trial: false }
    }
    const resolved = this.resolveToolchain()
    const slots = Object.values(state.slots)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((slot) => ({
        id: slot.id,
        kernelVersion: slot.kernelVersion,
        status: slot.status,
        path: slot.path,
        attempts: slot.attempts,
        createdAt: slot.createdAt,
        updatedAt: slot.updatedAt,
        current: state.current === slot.id,
        stable: state.stable === slot.id,
        candidate: state.candidate === slot.id,
        ...(typeof slot.apiVersion === 'number' ? { apiVersion: slot.apiVersion } : {}),
        ...(slot.sourceDigest ? { sourceDigest: slot.sourceDigest } : {}),
        ...(slot.failureReason ? { failureReason: slot.failureReason } : {}),
        ...(typeof slot.promotedAt === 'number' ? { promotedAt: slot.promotedAt } : {}),
        ...(typeof slot.activatedAt === 'number' ? { activatedAt: slot.activatedAt } : {})
      }))
    const toolchain = resolved.ok
      ? {
          node: this.extensionNodeVersion(resolved.toolchain),
          typescript: true,
          builder: true,
          tests: true
        }
      : {
          ...(resolved.reason ? { node: undefined } : {}),
          typescript: false,
          builder: false,
          tests: false
        }
    if (!resolved.ok && setupError) {
      // 让界面能看到初始化问题，而不是显示一个空状态。
      console.warn('[知了] 内核状态初始化提示：', setupError)
    }
    return {
      root: this.root,
      sourcePath: this.sourceRoot,
      sourceExists: fs.existsSync(this.sourceRoot),
      loaded: {
        id: loaded.id,
        ...(loaded.manifest?.kernelVersion ? { kernelVersion: loaded.manifest.kernelVersion } : {}),
        bundled: loaded.bundled,
        trial: loaded.trial,
        ...(loaded.rolledBackFrom ? { rolledBackFrom: loaded.rolledBackFrom } : {}),
        ...(loaded.rollbackReason ? { rollbackReason: loaded.rollbackReason } : {})
      },
      ...(state.current ? { current: state.current } : {}),
      ...(state.stable ? { stable: state.stable } : {}),
      ...(state.candidate ? { candidate: state.candidate } : {}),
      ...(state.lastRollbackReason ? { lastRollbackReason: state.lastRollbackReason } : {}),
      ...(state.observation ? { observation: { ...state.observation } } : {}),
      ...(state.lastBuild ? { lastBuild: { ...state.lastBuild } } : {}),
      slots,
      toolchain,
      incompatibleExtensions: this.readCompatDisables()
        .filter((entry) => entry.disabled)
        .map(({ agentId, extensionId, reason }) => ({ agentId, extensionId, reason }))
    }
  }

  listSourceFiles(): string[] {
    return walkFiles(this.sourceRoot).filter((file) => /\.(ts|tsx|json|md)$/.test(file))
  }

  readSourceFile(relative: string): { ok: boolean; content?: string; error?: string } {
    const absolute = safeSourcePath(this.sourceRoot, relative)
    if (!absolute) return { ok: false, error: '路径必须在受管内核源码目录内' }
    try {
      const stat = fs.lstatSync(absolute)
      if (!stat.isFile()) return { ok: false, error: '只能读取普通文件' }
      if (stat.size > SOURCE_FILE_LIMIT) return { ok: false, error: '内核源文件超过 2MB 限制' }
      return { ok: true, content: fs.readFileSync(absolute, 'utf8') }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  writeSourceFile(relative: string, content: string): { ok: boolean; path?: string; error?: string } {
    const absolute = safeSourcePath(this.sourceRoot, relative)
    if (!absolute) return { ok: false, error: '路径必须在受管内核源码目录内' }
    if (!/\.(ts|tsx|json|md)$/.test(relative)) {
      return { ok: false, error: '只允许修改内核的 .ts / .tsx / .json / .md 文件' }
    }
    if (Buffer.byteLength(content, 'utf8') > SOURCE_FILE_LIMIT) {
      return { ok: false, error: '内核源文件超过 2MB 限制' }
    }
    try {
      if (fs.existsSync(absolute)) {
        const stat = fs.lstatSync(absolute)
        if (stat.isSymbolicLink() || !stat.isFile()) {
          return { ok: false, error: '拒绝覆盖符号链接或非普通文件' }
        }
      }
      fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 })
      const tmp = `${absolute}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
      const fd = fs.openSync(tmp, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, content, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, absolute)
      return { ok: true, path: absolute }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async build(): Promise<KernelBuildView> {
    if (this.buildInProgress) {
      return { ok: false, stage: 'validate', reason: '另一个内核构建正在进行' }
    }
    this.buildInProgress = true
    const startedAt = this.now()
    try {
      try {
        this.ensureSetup()
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return this.recordBuildFailure({ stage: 'source', reason }, startedAt)
      }
      const resolved = this.resolveToolchain()
      if (!resolved.ok) return this.recordBuildFailure({ stage: 'toolchain', reason: resolved.reason }, startedAt)
      const toolchain = resolved.toolchain
      const state = readKernelState(this.root) ?? ensureKernelState(this.root, this.defaultDir, this.now())
      if (state.candidate) {
        return {
          ok: false,
          stage: 'validate',
          reason: `候选内核 ${state.candidate} 正在观察期；先完成观察或回滚，再构建新的版本`
        }
      }
      const tmpRoot = path.join(this.root, 'tmp')
      fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 })
      const stamp = `${this.now()}-${crypto.randomBytes(3).toString('hex')}`
      const outDir = path.join(tmpRoot, `build-${stamp}`)
      const resultFile = path.join(tmpRoot, `result-${stamp}.json`)
      let builderResult: KernelBuilderRunResult
      if (this.options.runBuilder) {
        builderResult = await this.options.runBuilder({
          sourceDir: this.sourceRoot,
          outDir,
          builder: toolchain.builder,
          node: toolchain.node,
          typescript: toolchain.typescript,
          typeRoots: toolchain.typeRoots,
          tests: toolchain.tests,
          resultFile
        })
      } else {
        builderResult = await this.runBuilderProcess({
          sourceDir: this.sourceRoot,
          outDir,
          builder: toolchain.builder,
          node: toolchain.node,
          typescript: toolchain.typescript,
          typeRoots: toolchain.typeRoots,
          tests: toolchain.tests,
          resultFile
        })
      }
      if (!builderResult.ok || !builderResult.manifest) {
        const reason = builderResult.errors?.join('；') || builderResult.stage || '内核构建失败'
        return this.recordBuildFailure(
          {
            stage: builderResult.stage || 'build',
            reason,
            tests: builderResult.tests,
            logTail: builderResult.log?.slice(-4000),
            durationMs: this.now() - startedAt
          },
          startedAt
        )
      }
      const manifest = builderResult.manifest
      const digest = manifest.sourceDigest
      let id = `k-${digest.slice(0, 12)}`
      const versionsDir = path.join(this.root, 'versions')
      fs.mkdirSync(versionsDir, { recursive: true, mode: 0o700 })
      let slotDir = path.join(versionsDir, id)
      const existing = readKernelState(this.root)?.slots[id]
      if (fs.existsSync(slotDir)) {
        const verified = verifyKernelSlot(this.root, id, slotDir)
        if (verified.ok && existing && existing.status !== 'failed' && existing.status !== 'quarantined') {
          // 同一份源码重复构建：复用已验证的版本槽，不覆盖已有目录。
          fs.rmSync(outDir, { recursive: true, force: true })
          fs.rmSync(resultFile, { force: true })
          const view: KernelBuildView = {
            ok: true,
            stage: 'done',
            slotId: id,
            kernelVersion: verified.manifest?.kernelVersion ?? manifest.kernelVersion,
            sourceDigest: digest,
            durationMs: this.now() - startedAt,
            ...(builderResult.tests ? { tests: builderResult.tests } : {}),
            reason: '源码与已有已验证版本槽相同，复用该版本槽'
          }
          return view
        }
        id = `${id}-${this.now().toString(36)}`
        slotDir = path.join(versionsDir, id)
      }
      fs.renameSync(outDir, slotDir)
      const signed = signKernelManifest(this.root, manifest)
      fs.writeFileSync(path.join(slotDir, 'manifest.json'), `${JSON.stringify(signed, null, 2)}\n`, { mode: 0o600 })
      const verified = verifyKernelSlot(this.root, id, slotDir)
      if (!verified.ok) {
        fs.rmSync(slotDir, { recursive: true, force: true })
        return this.recordBuildFailure(
          { stage: 'verify', reason: `新内核签名 / 清单校验失败：${verified.errors.join('；')}` },
          startedAt
        )
      }
      const buildRecord = {
        at: this.now(),
        ok: true,
        stage: 'done',
        version: manifest.kernelVersion,
        slotId: id,
        durationMs: this.now() - startedAt,
        ...(builderResult.tests ? { tests: builderResult.tests } : {})
      }
      registerKernelSlot(
        this.root,
        {
          id,
          kernelVersion: manifest.kernelVersion,
          coreVersion: manifest.coreVersion,
          path: slotDir,
          sourceDigest: manifest.sourceDigest,
          manifestDigest: verified.manifestDigest,
          apiVersion: manifest.apiVersion,
          compatibility: manifest.compatibility,
          builtBy: 'self',
          verifiedAt: this.now(),
          status: 'built'
        },
        buildRecord,
        this.now()
      )
      fs.rmSync(resultFile, { force: true })
      this.log(`已构建并签名内核版本槽 ${id}（${manifest.kernelVersion}）`)
      return {
        ok: true,
        stage: 'done',
        slotId: id,
        kernelVersion: manifest.kernelVersion,
        sourceDigest: digest,
        durationMs: this.now() - startedAt,
        ...(builderResult.tests ? { tests: builderResult.tests } : {})
      }
    } finally {
      this.buildInProgress = false
    }
  }

  private recordBuildFailure(
    input: {
      stage: string
      reason: string
      tests?: KernelBuilderRunResult['tests']
      logTail?: string
      durationMs?: number
    },
    startedAt: number
  ): KernelBuildView {
    const state = readKernelState(this.root) ?? ensureKernelState(this.root, this.defaultDir, this.now())
    const record = {
      at: this.now(),
      ok: false,
      stage: input.stage,
      reason: input.reason.slice(0, 2000),
      durationMs: input.durationMs ?? this.now() - startedAt,
      ...(input.tests ? { tests: input.tests } : {})
    }
    state.lastBuild = record
    try {
      writeKernelState(this.root, state, this.now())
    } catch {
      /* 记录失败不应掩盖构建错误 */
    }
    this.log(`内核构建失败（${input.stage}）：${input.reason.slice(0, 500)}`)
    return {
      ok: false,
      stage: input.stage,
      reason: input.reason.slice(0, 4000),
      ...(input.tests ? { tests: input.tests } : {}),
      ...(input.logTail ? { logTail: input.logTail } : {}),
      durationMs: record.durationMs
    }
  }

  private runBuilderProcess(input: {
    sourceDir: string
    outDir: string
    builder: string
    node: string
    typescript: string
    typeRoots: string
    tests: string
    resultFile: string
  }): Promise<KernelBuilderRunResult> {
    return new Promise((resolve) => {
      const startedAt = this.now()
      const args = [
        input.builder,
        '--source', input.sourceDir,
        '--out', input.outDir,
        '--typescript', input.typescript,
        '--type-roots', input.typeRoots,
        '--tests', input.tests,
        '--result', input.resultFile
      ]
      const child = spawn(input.node, args, {
        cwd: this.root,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          ...canonicalTempEnv()
        },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let output = ''
      const append = (chunk: Buffer): void => {
        output += chunk.toString('utf8')
        if (output.length > 200_000) output = output.slice(-120_000)
      }
      child.stdout.on('data', append)
      child.stderr.on('data', append)
      let settled = false
      const timeoutMs = this.options.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        resolve({
          ok: false,
          stage: 'build',
          errors: [`内核构建超时（${timeoutMs}ms）`],
          log: output,
          durationMs: this.now() - startedAt
        })
      }, timeoutMs)
      timer.unref?.()
      const finish = (result: KernelBuilderRunResult): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      child.on('error', (err) => {
        finish({ ok: false, stage: 'spawn', errors: [err.message], log: output, durationMs: this.now() - startedAt })
      })
      child.on('close', (code) => {
        let parsed: KernelBuilderRunResult | undefined
        try {
          parsed = JSON.parse(fs.readFileSync(input.resultFile, 'utf8')) as KernelBuilderRunResult
        } catch {
          parsed = undefined
        }
        if (parsed) {
          finish({
            ...parsed,
            log: parsed.log || output,
            durationMs: this.now() - startedAt
          })
          return
        }
        finish({
          ok: false,
          stage: 'build',
          errors: [`内核构建器异常退出（退出码 ${String(code)}）`],
          log: output,
          durationMs: this.now() - startedAt
        })
      })
    })
  }

  async activate(slotIdInput?: string): Promise<KernelActionView> {
    let state: KernelState
    try {
      const read = this.readStateSafe()
      if (!read.ok) return { ok: false, reason: read.reason }
      state = read.state
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
    const slotId = slotIdInput ?? state.lastBuild?.slotId
    if (!slotId) return { ok: false, reason: '还没有已构建的内核版本槽' }
    const result = activateKernelSlot(this.root, slotId, this.now())
    if (!result.ok) return { ok: false, reason: result.reason ?? '激活内核失败' }
    const record = readKernelState(this.root)?.slots[slotId]
    const manifest = readSlotManifest(path.join(this.root, 'versions', slotId))
    if (manifest) {
      try {
        this.applyExtensionCompatibility(slotId, manifest.compatibility)
      } catch (err) {
        this.log(`内核扩展兼容性检查失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    try {
      if (this.options.prepareHandoff) {
        this.options.prepareHandoff({
          version: record?.kernelVersion ?? slotId,
          reason: '内核版本槽切换',
          expectedChange: `加载内核版本 ${record?.kernelVersion ?? slotId}`,
          ...(result.previousStable ? { stableVersion: result.previousStable } : {})
        })
      } else {
        const module = await import('../self/update-handoff')
        module.prepareDesktopUpdateHandoff({
          version: record?.kernelVersion ?? slotId,
          reason: '内核版本槽切换',
          expectedChange: `加载内核版本 ${record?.kernelVersion ?? slotId}`,
          ...(result.previousStable ? { stableVersion: result.previousStable } : {})
        })
      }
    } catch (err) {
      this.log(`写内核切换交接失败：${err instanceof Error ? err.message : String(err)}`)
    }
    this.scheduleRestart()
    return {
      ok: true,
      slotId,
      message: `已登记内核候选 ${slotId}，重启后进入观察期${result.previousStable ? `；上一稳定版本 ${result.previousStable}` : ''}`,
      restarting: true,
      ...(result.previousStable ? { rolledBackFrom: result.previousStable } : {})
    }
  }

  rollback(reason = '用户 / 模型请求回滚内核版本'): KernelActionView {
    const result = rollbackKernelCandidate(this.root, reason, this.now())
    if (!result.ok) return { ok: false, reason: result.reason }
    if (result.rolledBackFrom) this.restoreCompatibilityForSlot(result.rolledBackFrom)
    this.scheduleRestart()
    return {
      ok: true,
      rolledBackFrom: result.rolledBackFrom,
      message: `已回滚候选 ${result.rolledBackFrom ?? ''}，重启后加载上一稳定内核`,
      restarting: true
    }
  }

  restart(): KernelActionView {
    this.scheduleRestart()
    return { ok: true, message: '正在重启应用', restarting: true }
  }

  /**
   * 启动时由宿主调用：候选版本通过自检后开始观察期，失败则立刻回滚并重启。
   * 如果加载器在预检阶段已回退，这里恢复被候选停用的扩展。
   */
  onStartup(input: { healthy: boolean; detail?: string }): KernelActionView {
    try {
      this.ensureSetup()
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
    const selection = this.selection()
    if (selection.rolledBackFrom) {
      this.restoreCompatibilityForSlot(selection.rolledBackFrom)
    }
    const state = readKernelState(this.root)
    if (!state?.candidate) return { ok: true }
    if (!selection.trial || selection.id !== state.candidate) return { ok: true }
    const slotId = state.candidate
    if (!input.healthy) {
      const reason = `候选内核 ${slotId} 启动自检失败：${input.detail ?? '未知原因'}`
      const rolled = rollbackKernelCandidate(this.root, reason, this.now())
      if (rolled.ok) this.restoreCompatibilityForSlot(slotId)
      this.scheduleRestart()
      return { ok: rolled.ok, rolledBackFrom: slotId, reason, restarting: rolled.ok }
    }
    const windowMs =
      this.options.observationWindowMs ??
      (Number(process.env['ZHILIAO_KERNEL_OBSERVATION_MS']) > 0
        ? Number(process.env['ZHILIAO_KERNEL_OBSERVATION_MS'])
        : DEFAULT_OBSERVATION_MS)
    setKernelObservation(
      this.root,
      { slotId, startedAt: this.now(), windowMs, pid: process.pid },
      this.now()
    )
    if (this.observationTimer) clearTimeout(this.observationTimer)
    this.observationTimer = setTimeout(() => {
      this.observationTimer = undefined
      const current = readKernelState(this.root)
      if (!current || current.candidate !== slotId) return
      const promoted = promoteKernelCandidate(this.root, slotId, this.now())
      if (promoted.ok) {
        this.log(`内核候选 ${slotId} 通过 ${windowMs}ms 观察期，已提升为当前稳定版本`)
      } else {
        this.log(`内核候选 ${slotId} 提升失败：${promoted.reason ?? '未知原因'}`)
      }
    }, Math.max(0, windowMs))
    this.observationTimer.unref?.()
    return { ok: true, message: `候选内核 ${slotId} 自检通过，进入 ${windowMs}ms 观察期` }
  }

  stop(): void {
    if (this.observationTimer) {
      clearTimeout(this.observationTimer)
      this.observationTimer = undefined
    }
  }

  private scheduleRestart(): void {
    if (this.options.restart) {
      const delay = this.options.restartDelayMs ?? 0
      if (delay <= 0) this.options.restart()
      else setTimeout(() => this.options.restart?.(), delay).unref?.()
      return
    }
    const delay = this.options.restartDelayMs ?? 1500
    setTimeout(() => {
      try {
        if (process.env['ZHILIAO_VERSION_SLOT']) {
          // 由外部监督者管理：用 restart 原因退出，监督者在同一应用版本槽上重新拉起，
          // 新进程的稳定引导会读取刚写入的内核版本槽。
          setPendingSupervisorStopReason('restart')
          electronApp.quit()
        } else {
          electronApp.relaunch()
          electronApp.quit()
        }
      } catch (err) {
        this.log(`请求重启失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }, delay).unref?.()
  }

  // ------------------------------------------------------------ 扩展兼容性

  private compatFile(): string {
    return path.join(this.root, 'compat-disables.json')
  }

  private readCompatFile(): CompatDisableFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.compatFile(), 'utf8')) as Partial<CompatDisableFile>
      if (raw.formatVersion === 1 && isObject(raw.slots)) {
        return { formatVersion: 1, slots: raw.slots as CompatDisableFile['slots'] }
      }
    } catch {
      /* 没有或损坏时不使用 */
    }
    return { formatVersion: 1, slots: {} }
  }

  private writeCompatFile(file: CompatDisableFile): void {
    fs.mkdirSync(path.dirname(this.compatFile()), { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.compatFile(), `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
  }

  private readCompatDisables(): Array<CompatDisableEntry & { disabled: boolean }> {
    const file = this.readCompatFile()
    const entries: Array<CompatDisableEntry & { disabled: boolean }> = []
    for (const list of Object.values(file.slots)) {
      for (const entry of Array.isArray(list) ? list : []) {
        const stateFile = path.join(this.extensionsRoot, entry.agentId, 'state.json')
        try {
          const doc = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, unknown>
          const records = isObject(doc['records'])
            ? (doc['records'] as Record<string, unknown>)
            : {}
          const record = isObject(records[entry.extensionId])
            ? (records[entry.extensionId] as Record<string, unknown>)
            : undefined
          entries.push({
            ...entry,
            disabled: record?.['enabled'] === false && record?.['disabledByKernelSlot'] !== undefined
          })
        } catch {
          entries.push({ ...entry, disabled: false })
        }
      }
    }
    return entries
  }

  private applyExtensionCompatibility(slotId: string, compatibility: KernelCompatibility): void {
    const nodeVersion = this.extensionNodeVersion()
    const file = this.readCompatFile()
    const entries: CompatDisableEntry[] = []
    let agents: string[] = []
    try {
      agents = fs
        .readdirSync(this.extensionsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {
      agents = []
    }
    for (const agentId of agents) {
      const stateFile = path.join(this.extensionsRoot, agentId, 'state.json')
      if (!fs.existsSync(stateFile)) continue
      let doc: Record<string, unknown>
      try {
        doc = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, unknown>
      } catch {
        continue
      }
      const records = isObject(doc['records']) ? doc['records'] : undefined
      if (!records) continue
      let changed = false
      for (const [extensionId, rawRecord] of Object.entries(records)) {
        if (!isObject(rawRecord)) continue
        if (rawRecord['enabled'] === false) continue
        const activeVersion =
          typeof rawRecord['activeVersion'] === 'string'
            ? rawRecord['activeVersion']
            : Array.isArray(rawRecord['installedVersions'])
              ? String(rawRecord['installedVersions'].at(-1) ?? '')
              : ''
        if (!activeVersion) continue
        const manifestFile = path.join(
          this.extensionsRoot,
          agentId,
          'installed',
          extensionId.replace(/:/g, '__'),
          activeVersion,
          'manifest.json'
        )
        let manifest: Record<string, unknown>
        try {
          manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>
        } catch {
          continue
        }
        const reasons: string[] = []
        const manifestVersion = manifest['formatVersion']
        if (
          typeof manifestVersion === 'number' &&
          !compatibility.extensionManifestVersions.includes(manifestVersion)
        ) {
          reasons.push(
            `扩展清单格式 ${manifestVersion} 不在新内核支持的版本 ${compatibility.extensionManifestVersions.join('/')} 内`
          )
        }
        const runtime = isObject(manifest['runtime']) ? manifest['runtime'] : undefined
        const engines = runtime && isObject(runtime['engines']) ? runtime['engines'] : undefined
        const nodeRange = engines && typeof engines['node'] === 'string' ? engines['node'] : undefined
        if (nodeRange && !satisfiesNodeRange(nodeVersion, nodeRange)) {
          reasons.push(`扩展需要 Node ${nodeRange}，当前扩展运行时为 Node ${nodeVersion}`)
        }
        if (!reasons.length) continue
        const reason = `与新内核（${slotId}）不兼容：${reasons.join('；')}`
        const now = this.now()
        entries.push({
          agentId,
          extensionId,
          version: activeVersion,
          reason,
          previous: {
            enabled: rawRecord['enabled'] === true,
            status: typeof rawRecord['status'] === 'string' ? rawRecord['status'] : undefined,
            health: typeof rawRecord['health'] === 'string' ? rawRecord['health'] : undefined,
            healthReason:
              typeof rawRecord['healthReason'] === 'string' ? rawRecord['healthReason'] : undefined,
            failureReason:
              typeof rawRecord['failureReason'] === 'string' ? rawRecord['failureReason'] : undefined
          }
        })
        rawRecord['enabled'] = false
        rawRecord['status'] = 'disabled'
        rawRecord['health'] = 'disabled'
        rawRecord['healthReason'] = reason
        rawRecord['failureReason'] = reason
        rawRecord['disabledByKernelSlot'] = slotId
        rawRecord['updatedAt'] = now
        const history = Array.isArray(rawRecord['history']) ? rawRecord['history'] : []
        history.push({
          version: activeVersion,
          at: now,
          action: 'deactivate',
          note: `新内核 ${slotId} 兼容性检查：${reason}`
        })
        rawRecord['history'] = history.slice(-50)
        changed = true
      }
      if (changed) {
        fs.writeFileSync(stateFile, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
      }
    }
    if (entries.length) {
      file.slots[slotId] = entries
      this.writeCompatFile(file)
      this.log(`已停用 ${entries.length} 个与新内核不兼容的扩展`)
    }
  }

  private restoreCompatibilityForSlot(slotId: string): void {
    const file = this.readCompatFile()
    const entries = file.slots[slotId]
    if (!entries?.length) return
    for (const entry of entries) {
      const stateFile = path.join(this.extensionsRoot, entry.agentId, 'state.json')
      let doc: Record<string, unknown>
      try {
        doc = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, unknown>
      } catch {
        continue
      }
      const records = isObject(doc['records'])
        ? (doc['records'] as Record<string, unknown>)
        : undefined
      const record =
        records && isObject(records[entry.extensionId])
          ? (records[entry.extensionId] as Record<string, unknown>)
          : undefined
      if (!record || record['disabledByKernelSlot'] !== slotId) continue
      record['enabled'] = entry.previous.enabled ?? true
      if (entry.previous.status !== undefined) record['status'] = entry.previous.status
      if (entry.previous.health !== undefined) record['health'] = entry.previous.health
      if (entry.previous.healthReason !== undefined) record['healthReason'] = entry.previous.healthReason
      else delete record['healthReason']
      if (entry.previous.failureReason !== undefined) record['failureReason'] = entry.previous.failureReason
      else delete record['failureReason']
      delete record['disabledByKernelSlot']
      record['updatedAt'] = this.now()
      const history = Array.isArray(record['history']) ? record['history'] : []
      history.push({
        version: entry.version ?? '',
        at: this.now(),
        action: 'activate',
        note: `内核 ${slotId} 回滚，恢复扩展启用状态`
      })
      record['history'] = history.slice(-50)
      try {
        fs.writeFileSync(stateFile, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
      } catch {
        /* ignore */
      }
    }
    delete file.slots[slotId]
    this.writeCompatFile(file)
  }
}

function readSlotManifest(slotDir: string): KernelManifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(slotDir, 'manifest.json'), 'utf8')) as KernelManifest
  } catch {
    return undefined
  }
}

let sharedManager: KernelManager | undefined

/** 进程内共享的管理器；应用重启后重新创建。 */
export function kernelManager(): KernelManager {
  if (!sharedManager) sharedManager = new KernelManager()
  return sharedManager
}

export function resetKernelManagerForTests(): void {
  sharedManager?.stop()
  sharedManager = undefined
}

/** 扩展运行时优先使用随应用携带的 Node 26；没有时回退当前 Electron Node。 */
export function kernelExtensionNodePath(): string | undefined {
  const node = path.join(kernelToolchainDir(), 'node', 'node')
  return fs.existsSync(node) ? node : undefined
}

export { digestSource as kernelSourceDigest }
