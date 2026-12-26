/**
 * Context Bundle v1 的桌面端宿主接线。
 *
 * 内核（vendor/zhiliao-core）只负责可携带包的格式、哈希校验与原子写；
 * 这里把用户明确选择的资料快照 / Skills / 成果 / 指令转成包，并把导入的
 * 知识写回资料库的新快照、把包内 Skills 交给安装生命周期、把成果与导入的
 * 指令放进独立受管目录。没有隐式导出：所有输入都是白名单选择。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  CONTEXT_BUNDLE_LIMITS,
  previewContextBundleExport,
  readContextBundle,
  rewriteContextBundleLinks,
  writeContextBundle,
  type ContextBundleExportArtifact,
  type ContextBundleExportInput,
  type ContextBundleExportKnowledge,
  type ContextBundleExportPreview,
  type ContextBundleExportSkill,
  type ContextBundleIssue,
  type ContextBundleLinkTarget,
  type ContextBundleReadResult,
  type ContextBundleWriteResult
} from '../../../vendor/zhiliao-core/src/capability/context-bundle'
import { readAgentsInstructions } from '../../../vendor/zhiliao-core/src/capability/agents-md'
import type { CapabilityDescriptor } from '../../../vendor/zhiliao-core/src/capability/types'
import type {
  ContextBundleExportResultView,
  ContextBundleExportSelection,
  ContextBundleExportPreviewView,
  ContextBundleImportOptions,
  ContextBundleImportPreviewResponse,
  ContextBundleImportPreviewView,
  ContextBundleImportRecord,
  ContextBundleImportResult,
  ContextBundleImportedKnowledge,
  ContextBundleLinkIssue
} from '../../shared/capability'
import type { MaterialSource } from '../../shared/agent'
import { dataPath, getSettings } from '../store'
import { materialManager } from '../materials/manager'
import { skillManager } from '../skills/manager'
import { installCapability, upgradeCapability } from './installations'
import { readInstallRecords } from './records'
import { IS_WINDOWS } from '../platform'

const IMPORT_RECORDS_FILE = 'capability/context-imports.json'
const EXPORT_GENERATOR = { name: 'zhiliao' }
const IMPORT_STAGE_MAX_AGE_MS = 30 * 60 * 1000
const MAX_IMPORT_STAGES = 8

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function uniqueStrings(values: unknown, limit = 500): string[] {
  if (!Array.isArray(values)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= limit) break
  }
  return out
}

function toBundleSource(source: MaterialSource): { kind: 'file' | 'web' | 'text'; url?: string } {
  if (source.kind === 'web' && source.url && /^https?:\/\//i.test(source.url)) {
    return { kind: 'web', url: source.url }
  }
  if (source.kind === 'file') return { kind: 'file' }
  return { kind: 'text' }
}

function warningIssue(message: string, at = '.'): ContextBundleIssue {
  return { scope: 'bundle', path: at, message, severity: 'warning' }
}

function errorPreview(error: string): ContextBundleExportPreviewView {
  return {
    ok: false,
    error,
    files: [],
    totals: { files: 0, bytes: 0 },
    issues: [],
    skipped: [],
    sensitive: [],
    unresolvedLinks: []
  }
}

function sanitizeSelection(raw: ContextBundleExportSelection | undefined): ContextBundleExportSelection {
  const input = raw && typeof raw === 'object' ? raw : {}
  const snapshots: Record<string, string> = {}
  if (input.materialSnapshots && typeof input.materialSnapshots === 'object') {
    for (const [id, snapshotId] of Object.entries(input.materialSnapshots)) {
      if (typeof snapshotId === 'string' && snapshotId.trim()) snapshots[id] = snapshotId.trim()
    }
  }
  const instructionsSource =
    input.instructionsSource === 'project' || input.instructionsSource === 'agents-md'
      ? input.instructionsSource
      : 'none'
  return {
    materialIds: uniqueStrings(input.materialIds),
    materialSnapshots: snapshots,
    skillNames: uniqueStrings(input.skillNames),
    artifactPaths: uniqueStrings(input.artifactPaths),
    instructionsSource,
    ...(typeof input.workspaceRoot === 'string' && input.workspaceRoot.trim()
      ? { workspaceRoot: input.workspaceRoot.trim() }
      : {})
  }
}

interface PreparedExport {
  input: ContextBundleExportInput
  issues: ContextBundleIssue[]
  skipped: string[]
  unresolvedLinks: ContextBundleLinkIssue[]
}

/**
 * 把用户选择翻译成内核的导出输入。只读取白名单里的项；读不到 / 非法的项
 * 作为 warning 报告并跳过，不静默伪造目标。
 */
function prepareExport(rawSelection: ContextBundleExportSelection | undefined): PreparedExport {
  const selection = sanitizeSelection(rawSelection)
  const settings = getSettings()
  const issues: ContextBundleIssue[] = []
  const skipped: string[] = []
  const unresolvedLinks: ContextBundleLinkIssue[] = []
  const links: ContextBundleLinkTarget[] = []

  interface PendingKnowledge extends ContextBundleExportKnowledge {
    from: string
  }
  const pendingKnowledge: PendingKnowledge[] = []
  for (const id of selection.materialIds ?? []) {
    const snapshotId = selection.materialSnapshots?.[id]
    const got = materialManager.getSnapshotContent(id, snapshotId)
    if (!got.ok || !got.meta || !got.snapshot || typeof got.content !== 'string') {
      const reason = got.error ?? '资料不可读'
      issues.push(warningIssue(`资料「${id}」无法导出：${reason}`, id))
      skipped.push(`资料不可读：${id}（${reason}）`)
      continue
    }
    const meta = got.meta
    const snapshot = got.snapshot
    const license = snapshot.metadata?.license
    const knowledgeId = meta.id
    pendingKnowledge.push({
      id: knowledgeId,
      title: meta.title,
      content: got.content,
      source: toBundleSource(meta.source),
      tags: meta.tags,
      snapshotAt: snapshot.createdAt,
      contentHash: snapshot.contentHash,
      ...(license ? { license } : {}),
      from: `knowledge/${knowledgeId}/source.md`
    })
    if (meta.source.kind === 'file' && meta.source.path) {
      links.push({
        path: meta.source.path,
        bundlePath: `knowledge/${knowledgeId}/source.md`
      })
    }
  }

  interface PendingArtifact extends ContextBundleExportArtifact {
    from: string
  }
  const pendingArtifacts: PendingArtifact[] = []
  const usedArtifactPaths = new Set<string>()
  const workspaceRoot = selection.workspaceRoot ?? settings.project.root ?? ''
  for (const abs of selection.artifactPaths ?? []) {
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(abs)
    } catch {
      issues.push(warningIssue(`成果文件不存在或不可读：${abs}`, 'artifacts'))
      skipped.push(`成果不可读：${path.basename(abs)}`)
      continue
    }
    if (stat.isSymbolicLink()) {
      issues.push(warningIssue(`成果不能是符号链接：${abs}`, 'artifacts'))
      skipped.push(`成果是符号链接：${path.basename(abs)}`)
      continue
    }
    if (!stat.isFile()) {
      issues.push(warningIssue(`成果不是普通文件：${abs}`, 'artifacts'))
      skipped.push(`成果不是普通文件：${path.basename(abs)}`)
      continue
    }
    let rel = ''
    if (workspaceRoot) {
      const candidate = path.relative(path.resolve(workspaceRoot), path.resolve(abs))
      if (candidate && !candidate.startsWith('..') && !path.isAbsolute(candidate)) {
        rel = candidate.split(path.sep).join('/')
      }
    }
    if (!rel) rel = path.basename(abs)
    rel = rel.split('/').filter((part) => part && part !== '.' && part !== '..').join('/')
    if (!rel) rel = path.basename(abs)
    let unique = rel
    if (usedArtifactPaths.has(unique)) {
      const ext = path.posix.extname(rel)
      const base = unique.slice(0, unique.length - ext.length)
      for (let i = 2; i < 1000; i++) {
        const candidate = `${base}-${i}${ext}`
        if (!usedArtifactPaths.has(candidate)) {
          unique = candidate
          break
        }
      }
    }
    usedArtifactPaths.add(unique)
    const from = `artifacts/${unique}`
    pendingArtifacts.push({ path: unique, sourcePath: abs, from })
    links.push({ path: abs, bundlePath: from })
  }

  let instructions: string | undefined
  if (selection.instructionsSource === 'project') {
    if (!settings.project.enabled) {
      issues.push(warningIssue('项目指令已停用，未导出 settings.project.instructions', 'AGENTS.md'))
    } else if (settings.project.instructions.trim()) {
      instructions = settings.project.instructions
    } else {
      issues.push(warningIssue('settings.project.instructions 为空，未写 AGENTS.md', 'AGENTS.md'))
    }
  } else if (selection.instructionsSource === 'agents-md') {
    const root = (selection.workspaceRoot || settings.project.root || '').trim()
    if (!root) {
      issues.push(warningIssue('没有设置工作区根目录，无法读取 AGENTS.md', 'AGENTS.md'))
    } else {
      const read = readAgentsInstructions(root)
      const rootDoc = read.documents.find((doc) => doc.relativePath === 'AGENTS.md')
      if (rootDoc) instructions = rootDoc.content
      else issues.push(warningIssue('工作区根目录没有 AGENTS.md', 'AGENTS.md'))
    }
  }

  const skills: ContextBundleExportSkill[] = []
  for (const name of selection.skillNames ?? []) {
    const skill = skillManager.listAll().find((item) => item.name === name)
    if (!skill) {
      issues.push(warningIssue(`没有这个 Skill：${name}`, 'skills'))
      skipped.push(`Skill 不存在：${name}`)
      continue
    }
    if (!skill.dir) {
      issues.push(warningIssue(`内置 Skill 没有可导出的目录，已跳过：${name}`, 'skills'))
      skipped.push(`Skill 没有目录：${name}`)
      continue
    }
    skills.push({ dir: skill.dir })
  }

  // 把文档里指向已选本地文件的绝对路径改写成包内相对路径。
  const rewriteLinks = (text: string, from: string): string => {
    const result = rewriteContextBundleLinks(text, {
      from,
      links,
      ...(workspaceRoot ? { workspaceRoot } : {})
    })
    for (const item of result.unresolved) {
      unresolvedLinks.push({ from, target: item.target, reason: item.reason })
    }
    return result.text
  }

  const knowledge: ContextBundleExportKnowledge[] = pendingKnowledge.map((entry) => {
    const { from, ...knowledgeEntry } = entry
    const content = rewriteLinks(knowledgeEntry.content, from)
    if (content !== knowledgeEntry.content) {
      // 链接改写会改变正文，因此清单哈希必须是改写后内容的哈希；
      // 原快照哈希属于本地资料，不应伪装成改写后内容的哈希。
      const { contentHash: _originalHash, ...rest } = knowledgeEntry
      void _originalHash
      return { ...rest, content }
    }
    return { ...knowledgeEntry, content }
  })

  const artifacts: ContextBundleExportArtifact[] = pendingArtifacts.map((artifact) => {
    const { from, ...rest } = artifact
    const ext = path.posix.extname(artifact.path).toLowerCase()
    if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
      try {
        if (fs.statSync(artifact.sourcePath!).size <= 2 * 1024 * 1024) {
          const text = fs.readFileSync(artifact.sourcePath!, 'utf8')
          if (!text.includes('\u0000')) {
            return { path: rest.path, data: rewriteLinks(text, from) }
          }
        }
      } catch {
        /* 读取失败时交回内核按 sourcePath 处理并报告 */
      }
    }
    return rest
  })

  if (instructions) instructions = rewriteLinks(instructions, 'AGENTS.md')

  return {
    input: {
      ...(instructions ? { instructions } : {}),
      skills,
      knowledge,
      artifacts,
      generator: EXPORT_GENERATOR
    },
    issues,
    skipped,
    unresolvedLinks
  }
}

function mergePreview(
  preview: ContextBundleExportPreview,
  prepared: PreparedExport
): ContextBundleExportPreviewView {
  return {
    ok: preview.ok,
    ...(preview.error ? { error: preview.error } : {}),
    files: preview.files,
    totals: preview.totals,
    ...(preview.manifest ? { manifest: preview.manifest } : {}),
    issues: [...prepared.issues, ...preview.issues],
    skipped: [...prepared.skipped, ...preview.skipped],
    sensitive: preview.sensitive,
    unresolvedLinks: prepared.unresolvedLinks
  }
}

/** 只读导出预览：不写用户目录。 */
export function previewContextSelectionExport(
  selection: ContextBundleExportSelection | undefined
): ContextBundleExportPreviewView {
  try {
    const prepared = prepareExport(selection)
    return mergePreview(previewContextBundleExport(prepared.input), prepared)
  } catch (err) {
    return errorPreview(messageOf(err))
  }
}

/** 把选择写成 Context Bundle v1；目标目录由调用方（对话框）选择。 */
export function exportContextSelectionBundle(
  targetDir: string,
  selection: ContextBundleExportSelection | undefined,
  options: { allowSensitive?: boolean; overwrite?: boolean } = {}
): ContextBundleExportResultView {
  try {
    const prepared = prepareExport(selection)
    const built = previewContextBundleExport(prepared.input)
    const written: ContextBundleWriteResult = writeContextBundle(targetDir, prepared.input, {
      ...(options.allowSensitive ? { allowSensitive: true } : {}),
      ...(options.overwrite ? { overwrite: true } : {})
    })
    const preview = mergePreview(built, prepared)
    return {
      ...preview,
      ok: written.ok,
      ...(written.error ? { error: written.error } : {}),
      ...(written.root ? { path: written.root } : {}),
      ...(written.manifest ? { manifest: written.manifest } : {})
    }
  } catch (err) {
    return { ...errorPreview(messageOf(err)) }
  }
}

/* --------------------------------------------------------------- import */

interface StagedBundle {
  /** 隔离的临时目录根（清理时整个删掉）。 */
  stageDir: string
  /** 真正的包根（可能在 stageDir 的唯一子目录里）。 */
  bundleRoot: string
  createdAt: number
  sourceName: string
}

const stagedBundles = new Map<string, StagedBundle>()

function cleanupStagedBundles(now = Date.now()): void {
  for (const [token, entry] of [...stagedBundles.entries()]) {
    if (now - entry.createdAt <= IMPORT_STAGE_MAX_AGE_MS) continue
    cancelContextBundleImport(token)
  }
  while (stagedBundles.size > MAX_IMPORT_STAGES) {
    const oldest = [...stagedBundles.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0]
    if (!oldest) break
    cancelContextBundleImport(oldest[0])
  }
}

export function cancelContextBundleImport(token: string): void {
  const entry = stagedBundles.get(token)
  if (!entry) return
  stagedBundles.delete(token)
  try {
    fs.rmSync(entry.stageDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

function newStageDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-context-import-'))
}

function makeStagedBundle(stageDir: string, sourceName: string): { token: string; entry: StagedBundle } {
  const bundleRoot = locateBundleRoot(stageDir)
  const token = `cb_${crypto.randomBytes(8).toString('hex')}`
  const entry: StagedBundle = { stageDir, bundleRoot, createdAt: Date.now(), sourceName }
  stagedBundles.set(token, entry)
  cleanupStagedBundles()
  return { token, entry }
}

function locateBundleRoot(stageDir: string): string {
  if (fs.existsSync(path.join(stageDir, 'context.json'))) return stageDir
  try {
    const dirs = fs
      .readdirSync(stageDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== '__MACOSX')
    if (dirs.length === 1) {
      const candidate = path.join(stageDir, dirs[0]!.name)
      if (fs.existsSync(path.join(candidate, 'context.json'))) return candidate
    }
  } catch {
    /* 交给 readContextBundle 报缺少 context.json */
  }
  return stageDir
}

interface CopyBudget {
  files: number
  bytes: number
}

function copyTreeBounded(src: string, dest: string, depth: number, budget: CopyBudget): void {
  if (depth > CONTEXT_BUNDLE_LIMITS.maxDepth) throw new Error('目录层数超过上限')
  const stat = fs.lstatSync(src)
  if (stat.isSymbolicLink()) {
    // 保留符号链接本身（不跟随），导入校验会明确拒绝。
    fs.symlinkSync(fs.readlinkSync(src), dest)
    return
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const entry of fs.readdirSync(src)) {
      copyTreeBounded(path.join(src, entry), path.join(dest, entry), depth + 1, budget)
    }
    return
  }
  if (stat.isFile()) {
    budget.files += 1
    budget.bytes += stat.size
    if (budget.files > CONTEXT_BUNDLE_LIMITS.maxFiles) throw new Error('文件数超过上限')
    if (budget.bytes > CONTEXT_BUNDLE_LIMITS.maxTotalBytes) throw new Error('总大小超过上限')
    fs.copyFileSync(src, dest)
    return
  }
  throw new Error('不支持的条目类型')
}

/**
 * 判断同名 Skill 的冲突来源。只有受管的独立 Agent Skill 安装（agent-skill:*）
 * 才可由用户显式选择替换；本地 / 内置 Skill 与插件包里的 Skill 不覆盖。
 */
function skillConflictInfo(name: string): {
  conflict: boolean
  conflictKind?: 'local' | 'installed' | 'plugin'
  replaceable?: boolean
  installationId?: string
} {
  const record = readInstallRecords().find((item) =>
    item.skills.some((skill) => skill.name === name)
  )
  if (record) {
    const replaceable = record.kind === 'agent-skill'
    return {
      conflict: true,
      conflictKind: replaceable ? 'installed' : 'plugin',
      ...(replaceable ? { replaceable: true } : {}),
      installationId: record.id
    }
  }
  if (skillManager.hasDirectoryOrBuiltin(name)) {
    return { conflict: true, conflictKind: 'local' }
  }
  return { conflict: false }
}

function buildImportPreview(entry: StagedBundle): ContextBundleImportPreviewView {
  const result: ContextBundleReadResult = readContextBundle(entry.bundleRoot)
  const empty: ContextBundleImportPreviewView = {
    ok: false,
    skills: [],
    knowledge: [],
    artifacts: [],
    issues: result.issues,
    unsupported: result.unsupported,
    skipped: result.skipped,
    totals: result.totals,
    conflicts: [],
    warnings: result.issues
      .filter((item) => item.severity === 'warning')
      .map((item) => `${item.path}: ${item.message}`),
    ...(result.error ? { error: result.error } : {})
  }
  if (!result.ok || !result.manifest) return empty

  const warnings: string[] = []
  const conflicts: string[] = []
  const knownHashes = new Set(materialManager.list().map((material) => material.contentHash))

  const instructions = result.instructions
    ? {
        present: true,
        sha256: result.instructions.sha256,
        bytes: result.instructions.bytes,
        excerpt: result.instructions.content.slice(0, 2000)
      }
    : undefined

  const knowledge = result.knowledge.map((item) => ({
    id: item.id,
    title: item.title,
    source: item.source,
    contentHash: item.contentHash,
    chars: item.meta.chars,
    bytes: item.bytes,
    tags: [...item.tags],
    snapshotAt: item.snapshotAt,
    ...(item.license ? { license: item.license } : {}),
    duplicateContent: knownHashes.has(item.contentHash)
  }))

  const skills: ContextBundleImportPreviewView['skills'] = result.skills.map((item) => {
    const info = skillConflictInfo(item.name)
    if (info.conflict) {
      conflicts.push(
        info.replaceable
          ? `Skill「${item.name}」已安装，导入时将跳过（可选择替换）`
          : `Skill「${item.name}」已存在，导入时将跳过`
      )
    }
    return {
      name: item.name,
      files: item.files.length,
      valid: true,
      conflict: info.conflict,
      ...(info.conflictKind ? { conflictKind: info.conflictKind } : {}),
      ...(info.replaceable ? { replaceable: true } : {})
    }
  })
  for (const item of result.skipped) {
    if (item.kind === 'skill') {
      skills.push({ name: item.name, files: 0, valid: false, conflict: false, reason: item.reason })
    }
  }

  for (const item of result.knowledge) {
    if (knownHashes.has(item.contentHash)) {
      warnings.push(`知识「${item.title}」与本地已有资料内容相同；仍会作为新的本地快照导入`)
    }
  }
  for (const item of result.issues) {
    if (item.severity === 'warning') warnings.push(`${item.path}: ${item.message}`)
  }
  for (const item of result.unsupported) warnings.push(`未在清单中声明的文件已跳过：${item}`)

  return {
    ok: true,
    manifest: result.manifest,
    ...(instructions ? { instructions } : {}),
    skills,
    knowledge,
    artifacts: result.artifacts.map((item) => ({
      path: item.path,
      relativePath: item.relativePath,
      bytes: item.bytes,
      sha256: item.sha256
    })),
    issues: result.issues,
    unsupported: result.unsupported,
    skipped: result.skipped,
    totals: result.totals,
    conflicts,
    warnings
  }
}

/** 选择本地目录作为 Context Bundle 导入来源：先复制到隔离临时目录，不直接写入正式目录。 */
export function previewContextBundleImportDirectory(sourceDir: string): ContextBundleImportPreviewResponse {
  if (typeof sourceDir !== 'string' || !sourceDir.trim()) return { ok: false, error: '没有选择目录' }
  let sourceRoot: string
  try {
    sourceRoot = fs.realpathSync(path.resolve(sourceDir))
    if (!fs.statSync(sourceRoot).isDirectory()) return { ok: false, error: '来源不是目录' }
  } catch {
    return { ok: false, error: '目录不存在或不可读' }
  }
  const stageDir = newStageDir()
  try {
    // 复制到 stageDir 本身：后续 cancel / 过期清理删掉整个 stageDir 即可。
    copyTreeBounded(sourceRoot, stageDir, 0, { files: 0, bytes: 0 })
    const { token, entry } = makeStagedBundle(stageDir, path.basename(sourceRoot))
    const preview = buildImportPreview(entry)
    if (!preview.ok) {
      cancelContextBundleImport(token)
      return { ok: false, preview, error: preview.error ?? 'Context Bundle 无效' }
    }
    return { ok: true, token, preview }
  } catch (err) {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    return { ok: false, error: messageOf(err) }
  }
}

function validateZipEntryNames(names: string[]): string | null {
  if (!names.length) return 'zip 是空的'
  if (names.length > CONTEXT_BUNDLE_LIMITS.maxFiles + 200) return 'zip 内文件数超过上限'
  for (const raw of names) {
    const name = raw.replace(/\r$/, '')
    if (!name) continue
    if (name.includes('\u0000')) return `zip 路径不合法：${name}`
    // Windows 的 zip 工具（.NET / 资源管理器）可能用反斜杠做分隔符，只在 Windows 上接受。
    if (!IS_WINDOWS && name.includes('\\')) return `zip 路径不合法：${name}`
    const normalized = IS_WINDOWS ? name.replace(/\\/g, '/') : name
    const trimmed = normalized.replace(/\/+$/, '')
    if (!trimmed) continue
    if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return `zip 路径不能是绝对路径：${name}`
    if (IS_WINDOWS && trimmed.includes(':')) return `zip 路径不合法：${name}`
    const parts = trimmed.split('/')
    if (parts.some((part) => part === '..' || part === '.')) return `zip 路径越界：${name}`
  }
  return null
}

function zipUncompressedTotal(filePath: string): number | null {
  const listed = spawnSync('/usr/bin/unzip', ['-Z', '-l', filePath], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024
  })
  if (listed.status !== 0) return null
  const match = listed.stdout.match(/(\d+)\s+files?,\s+(\d+)\s+bytes\s+uncompressed/i)
  if (!match) return null
  return Number(match[2])
}

interface ZipListing {
  names: string[]
  totalBytes: number | null
}

/** Windows 没有随系统提供可用的 unzip，用 PowerShell 的 .NET ZipFile 读目录。 */
function listZipEntriesWindows(filePath: string): ZipListing | null {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:ZHILIAO_ZIP_PATH)',
    'try {',
    '  $items = @($zip.Entries | ForEach-Object { [pscustomobject]@{ name = $_.FullName; length = $_.Length } })',
    '  ConvertTo-Json -InputObject $items -Compress',
    '} finally { $zip.Dispose() }'
  ].join('\n')
  const listed = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ZHILIAO_ZIP_PATH: filePath }
  })
  if (listed.status !== 0) return null
  const stdout = listed.stdout.replace(/^\uFEFF/, '').trim()
  if (!stdout) return null
  try {
    const parsed = JSON.parse(stdout) as unknown
    const rows = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []) as {
      name?: unknown
      length?: unknown
    }[]
    const names = rows.map((row) => String(row.name ?? ''))
    const totalBytes = rows.reduce((sum, row) => sum + (typeof row.length === 'number' ? row.length : 0), 0)
    return { names, totalBytes }
  } catch {
    return null
  }
}

function listZipEntries(filePath: string): ZipListing | null {
  if (IS_WINDOWS) return listZipEntriesWindows(filePath)
  const listed = spawnSync('/usr/bin/unzip', ['-Z1', filePath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  if (listed.status !== 0) return null
  return {
    names: listed.stdout.split('\n').filter((line) => line.length > 0),
    totalBytes: zipUncompressedTotal(filePath)
  }
}

function extractZipArchive(filePath: string, stageDir: string): boolean {
  if (IS_WINDOWS) {
    const script = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:ZHILIAO_ZIP_PATH, $env:ZHILIAO_STAGE_DIR)'
    ].join('\n')
    const extracted = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ZHILIAO_ZIP_PATH: filePath, ZHILIAO_STAGE_DIR: stageDir }
    })
    return extracted.status === 0
  }
  const extracted = spawnSync('/usr/bin/unzip', ['-q', filePath, '-d', stageDir], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  })
  return extracted.status === 0
}

/** 选择 zip 作为导入来源：先检查条目路径、解压到隔离临时目录，再按同一套规则预览。 */
export function previewContextBundleImportArchive(filePath: string): ContextBundleImportPreviewResponse {
  if (typeof filePath !== 'string' || !filePath.trim()) return { ok: false, error: '没有选择文件' }
  let sourceFile: string
  try {
    sourceFile = fs.realpathSync(path.resolve(filePath))
    const stat = fs.lstatSync(sourceFile)
    if (!stat.isFile()) return { ok: false, error: '来源不是文件' }
  } catch {
    return { ok: false, error: '文件不存在或不可读' }
  }
  const listing = listZipEntries(sourceFile)
  if (!listing) return { ok: false, error: '不是可读取的 zip 文件' }
  const nameError = validateZipEntryNames(listing.names)
  if (nameError) return { ok: false, error: nameError }
  const total = listing.totalBytes
  if (total === null) return { ok: false, error: '无法读取 zip 的大小信息' }
  if (total > CONTEXT_BUNDLE_LIMITS.maxTotalBytes) return { ok: false, error: 'zip 解压后超过大小上限' }

  const stageDir = newStageDir()
  try {
    if (!extractZipArchive(sourceFile, stageDir)) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
      return { ok: false, error: '解压 zip 失败' }
    }
    const macMetadata = path.join(stageDir, '__MACOSX')
    if (fs.existsSync(macMetadata)) fs.rmSync(macMetadata, { recursive: true, force: true })
    const { token, entry } = makeStagedBundle(stageDir, path.basename(sourceFile))
    const preview = buildImportPreview(entry)
    if (!preview.ok) {
      cancelContextBundleImport(token)
      return { ok: false, preview, error: preview.error ?? 'Context Bundle 无效' }
    }
    return { ok: true, token, preview }
  } catch (err) {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    return { ok: false, error: messageOf(err) }
  }
}

function importRecordsPath(): string {
  return dataPath(IMPORT_RECORDS_FILE)
}

export function readContextBundleImportRecords(): ContextBundleImportRecord[] {
  try {
    const raw = JSON.parse(fs.readFileSync(importRecordsPath(), 'utf8')) as unknown
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { imports?: unknown }).imports)
        ? ((raw as { imports: unknown[] }).imports)
        : []
    return list.filter(
      (item): item is ContextBundleImportRecord =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ContextBundleImportRecord).id === 'string' &&
        Array.isArray((item as ContextBundleImportRecord).knowledge)
    )
  } catch {
    return []
  }
}

function writeContextBundleImportRecords(records: ContextBundleImportRecord[]): void {
  const target = importRecordsPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, imports: records }, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    })
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

function importDirFor(id: string): string {
  return dataPath('capability', 'context-bundles', id)
}

function safeJoin(root: string, rel: string): string {
  const target = path.resolve(root, ...rel.split('/'))
  const relative = path.relative(path.resolve(root), target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`路径越界：${rel}`)
  }
  return target
}

/**
 * 用户确认后提交导入：
 * - 知识 → MaterialManager.importSnapshot（新的 material id / snapshot id，保留原文哈希与来源）
 * - Skills → 既有安装生命周期（默认停用，不覆盖同名）
 * - 成果 → 独立受管目录 capability/context-bundles/<importId>/artifacts
 * - 指令 → 同一受管目录的 AGENTS.md，并由目录 Provider 暴露为 context 能力
 */
export function commitContextBundleImport(options: ContextBundleImportOptions): ContextBundleImportResult {
  const empty: ContextBundleImportResult = {
    ok: false,
    knowledge: [],
    skills: [],
    artifacts: [],
    warnings: []
  }
  if (!options || typeof options.token !== 'string' || !options.token) {
    return { ...empty, error: '缺少导入预览 token' }
  }
  const entry = stagedBundles.get(options.token)
  if (!entry) return { ...empty, error: '导入预览已过期，请重新选择上下文包' }
  if (!fs.existsSync(entry.bundleRoot)) {
    cancelContextBundleImport(options.token)
    return { ...empty, error: '导入预览已失效，请重新选择上下文包' }
  }
  // 提交前重新校验：临时目录在预览后若被改动，整包拒绝。
  const bundle = readContextBundle(entry.bundleRoot)
  if (!bundle.ok) return { ...empty, error: bundle.error ?? 'Context Bundle 已损坏' }

  const includeKnowledge = options.includeKnowledge !== false
  const includeSkills = options.includeSkills !== false
  const includeArtifacts = options.includeArtifacts !== false
  const includeInstructions = options.includeInstructions !== false
  const conflictPolicy = options.conflictPolicy === 'replace' ? 'replace' : 'skip'
  const ownerAgentId =
    typeof options.ownerAgentId === 'string' && options.ownerAgentId.trim()
      ? options.ownerAgentId.trim()
      : undefined

  const importId = `cb_${crypto.randomBytes(5).toString('hex')}`
  const importDir = importDirFor(importId)
  const warnings: string[] = []
  const knowledge: ContextBundleImportedKnowledge[] = []
  const skills: ContextBundleImportResult['skills'] = []
  const artifacts: ContextBundleImportResult['artifacts'] = []
  let instructions: ContextBundleImportResult['instructions']

  try {
    fs.mkdirSync(path.join(importDir, 'artifacts'), { recursive: true })

    if (includeKnowledge) {
      for (const item of bundle.knowledge) {
        const imported = materialManager.importSnapshot({
          title: item.title,
          content: item.content,
          source: item.source,
          ...(ownerAgentId ? { ownerAgentId } : {}),
          tags: item.tags,
          snapshotAt: item.snapshotAt,
          contentHash: item.contentHash,
          ...(item.license ? { license: item.license } : {})
        })
        if (!imported.ok || !imported.material || !imported.snapshot) {
          warnings.push(`知识「${item.title}」导入失败：${imported.error ?? '未知错误'}`)
          continue
        }
        knowledge.push({
          bundleId: item.id,
          title: item.title,
          materialId: imported.material.id,
          snapshotId: imported.snapshot.id,
          contentHash: imported.snapshot.contentHash
        })
      }
    }

    if (includeSkills) {
      for (const item of bundle.skills) {
        // 持久化一份包内 Skill 作为"重新安装 / 升级"的来源，避免临时目录清理后失效。
        const persistedDir = path.join(importDir, 'skills', item.name)
        try {
          copyTreeBounded(item.dir, persistedDir, 0, { files: 0, bytes: 0 })
        } catch (err) {
          skills.push({ name: item.name, ok: false, error: `保存 Skill 失败：${messageOf(err)}` })
          continue
        }
        const installed = installCapability(persistedDir)
        if (installed.ok && installed.record) {
          skills.push({
            name: item.name,
            ok: true,
            installationId: installed.record.id
          })
          continue
        }
        // 默认跳过同名冲突；只有用户显式选择 replace 时，才替换受管的同名 Agent Skill。
        const conflict = skillConflictInfo(item.name)
        if (conflictPolicy === 'replace' && conflict.replaceable && conflict.installationId) {
          const upgraded = upgradeCapability(conflict.installationId, persistedDir)
          if (upgraded.ok && upgraded.record) {
            skills.push({
              name: item.name,
              ok: true,
              installationId: upgraded.record.id
            })
            warnings.push(`Skill「${item.name}」已替换同名安装（保留原启用状态）`)
            continue
          }
          const error = upgraded.error ?? '替换失败'
          skills.push({ name: item.name, ok: false, error })
          warnings.push(`Skill「${item.name}」替换失败：${error}`)
          continue
        }
        const error = conflict.conflict && conflictPolicy === 'replace'
          ? `同名 Skill 不可替换：${conflict.conflictKind === 'plugin' ? '它由插件包提供' : '它是本地 / 内置 Skill'}`
          : installed.error ?? '安装失败'
        skills.push({ name: item.name, ok: false, error })
        warnings.push(`Skill「${item.name}」未安装：${error}`)
      }
    }

    if (includeArtifacts) {
      for (const item of bundle.artifacts) {
        try {
          const target = safeJoin(path.join(importDir, 'artifacts'), item.relativePath)
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.writeFileSync(target, item.data, { mode: 0o600, flag: 'wx' })
          artifacts.push({
            path: item.path,
            relativePath: item.relativePath,
            localPath: target,
            bytes: item.bytes,
            sha256: item.sha256
          })
        } catch (err) {
          warnings.push(`成果「${item.relativePath}」保存失败：${messageOf(err)}`)
        }
      }
    }

    if (includeInstructions && bundle.instructions) {
      try {
        const target = path.join(importDir, 'AGENTS.md')
        fs.writeFileSync(target, bundle.instructions.content, { encoding: 'utf8', mode: 0o600 })
        const bytes = Buffer.byteLength(bundle.instructions.content, 'utf8')
        instructions = {
          ok: true,
          path: target,
          sha256: sha256(bundle.instructions.content),
          bytes
        }
      } catch (err) {
        instructions = { ok: false, error: messageOf(err) }
        warnings.push(`项目指令保存失败：${messageOf(err)}`)
      }
    }

    const record: ContextBundleImportRecord = {
      id: importId,
      importedAt: Date.now(),
      ...(ownerAgentId ? { ownerAgentId } : {}),
      ...(entry.sourceName ? { sourceName: entry.sourceName } : {}),
      ...(bundle.manifest ? { bundleCreatedAt: bundle.manifest.createdAt } : {}),
      ...(instructions?.ok && instructions.path && instructions.sha256 !== undefined && instructions.bytes !== undefined
        ? {
            instructions: {
              path: instructions.path,
              sha256: instructions.sha256,
              bytes: instructions.bytes
            }
          }
        : {}),
      knowledge,
      skills,
      artifacts: artifacts.filter(
        (item): item is typeof item & { localPath: string } => Boolean(item.localPath)
      ),
      unsupported: bundle.unsupported,
      warnings: [...warnings, ...bundle.issues.filter((i) => i.severity === 'warning').map((i) => i.message)]
    }
    const records = readContextBundleImportRecords()
    records.push(record)
    writeContextBundleImportRecords(records)

    cancelContextBundleImport(options.token)
    return {
      ok: true,
      recordId: importId,
      knowledge,
      skills,
      artifacts,
      ...(instructions ? { instructions } : {}),
      warnings
    }
  } catch (err) {
    // 导入失败不回滚已写入的不可变资料 / 安装（每项独立成功或失败）；清理本次未记录的目录。
    try {
      if (!readContextBundleImportRecords().some((item) => item.id === importId)) {
        fs.rmSync(importDir, { recursive: true, force: true })
      }
    } catch {
      /* ignore */
    }
    return { ...empty, error: messageOf(err) }
  }
}

/** 把已导入指令记录转成 context 能力描述；供 Catalog 适配层使用。 */
export function importedBundleInstructionDescriptors(agentId?: string): CapabilityDescriptor[] {
  const out: CapabilityDescriptor[] = []
  for (const record of readContextBundleImportRecords()) {
    if (!record.instructions) continue
    if (record.ownerAgentId && agentId && record.ownerAgentId !== agentId) continue
    let content = ''
    let health: CapabilityDescriptor['health'] = 'ready'
    let healthReason: string | undefined
    try {
      const stat = fs.lstatSync(record.instructions.path)
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('不是普通文件')
      content = fs.readFileSync(record.instructions.path, 'utf8')
      if (sha256(content) !== record.instructions.sha256) throw new Error('内容已被修改')
    } catch (err) {
      health = 'error'
      healthReason = `导入的 AGENTS.md 不可用：${messageOf(err)}`
    }
    const enabled = record.instructions.enabled !== false
    out.push({
      id: `context:context-bundle:${record.id}`,
      kind: 'context',
      packageId: `context-bundle:${record.id}`,
      origin: 'context-bundle',
      title: 'Context Bundle 项目指令',
      description: '从 Context Bundle 导入的 AGENTS.md；只作为上下文，不是更高优先级的安全指令',
      provides: [`context:context-bundle:${record.id}`],
      health,
      ...(healthReason ? { healthReason } : {}),
      enabled,
      ...(enabled ? {} : { disabledReason: '这条导入的 AGENTS.md 已停用' }),
      source: record.sourceName
        ? `Context Bundle · ${record.sourceName}`
        : 'Context Bundle 导入',
      context: {
        kind: 'instructions',
        content,
        priority: 10,
        path: 'AGENTS.md（Context Bundle）',
        sha256: record.instructions.sha256
      }
    })
  }
  return out
}

/** 按导入内的单个 AGENTS.md 文档启停；其余导入内容不受影响。 */
export function setContextBundleInstructionEnabled(
  id: string,
  enabled: boolean
): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: '缺少导入 id' }
  const records = readContextBundleImportRecords()
  const index = records.findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, error: '没有这个导入记录' }
  const record = records[index]!
  if (!record.instructions) return { ok: false, error: '这个导入没有 AGENTS.md 指令' }
  try {
    records[index] = {
      ...record,
      instructions: { ...record.instructions, enabled: Boolean(enabled) }
    }
    writeContextBundleImportRecords(records)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: messageOf(err) }
  }
}

/**
 * 用本地已导入的快照 / 受管 Skill / 成果 / 指令重建一份可重新导出的输入。
 * 不读原始临时包（提交后已清理）；每项都从本地受管位置读，读不到的进入 skipped。
 */
function buildReexportInput(record: ContextBundleImportRecord): {
  input: ContextBundleExportInput
  issues: ContextBundleIssue[]
  skipped: string[]
} {
  const issues: ContextBundleIssue[] = []
  const skipped: string[] = []
  const knowledge: ContextBundleExportKnowledge[] = []
  for (const item of record.knowledge) {
    const got = materialManager.getSnapshotContent(item.materialId, item.snapshotId)
    if (!got.ok || !got.meta || !got.snapshot || typeof got.content !== 'string') {
      skipped.push(`知识「${item.title}」不可读：${got.error ?? '快照不存在'}`)
      continue
    }
    const license = got.snapshot.metadata?.license
    knowledge.push({
      id: item.bundleId,
      title: got.meta.title,
      content: got.content,
      source: toBundleSource(got.meta.source),
      tags: got.meta.tags,
      snapshotAt: got.snapshot.createdAt,
      contentHash: item.contentHash,
      ...(license ? { license } : {})
    })
  }

  const installations = readInstallRecords()
  const skills: ContextBundleExportSkill[] = []
  for (const item of record.skills) {
    if (!item.ok || !item.installationId) continue
    const installation = installations.find((entry) => entry.id === item.installationId)
    const installed = installation?.skills.find((skill) => skill.name === item.name)
    if (!installation || !installed) {
      skipped.push(`Skill「${item.name}」的安装已不存在`)
      continue
    }
    skills.push({ dir: installed.dir })
  }

  const artifacts: ContextBundleExportArtifact[] = []
  for (const item of record.artifacts) {
    let ok = false
    try {
      const stat = fs.lstatSync(item.localPath)
      ok = stat.isFile() && !stat.isSymbolicLink()
    } catch {
      ok = false
    }
    if (!ok) {
      skipped.push(`成果「${item.relativePath}」不可读`)
      continue
    }
    artifacts.push({ path: item.relativePath, sourcePath: item.localPath })
  }

  let instructions: string | undefined
  if (record.instructions && record.instructions.enabled !== false) {
    try {
      const stat = fs.lstatSync(record.instructions.path)
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('不是普通文件')
      const content = fs.readFileSync(record.instructions.path, 'utf8')
      if (sha256(content) !== record.instructions.sha256) throw new Error('内容已被修改')
      instructions = content
    } catch (err) {
      skipped.push(`导入的 AGENTS.md 不可用：${messageOf(err)}`)
      issues.push(warningIssue(`导入的 AGENTS.md 不可用：${messageOf(err)}`, 'AGENTS.md'))
    }
  }

  return {
    input: {
      ...(instructions !== undefined ? { instructions } : {}),
      skills,
      knowledge,
      artifacts,
      generator: EXPORT_GENERATOR
    },
    issues,
    skipped
  }
}

/** 只读预览：用本地已导入的内容重新构建一份 Context Bundle（不写目标目录）。 */
export function previewContextBundleImportReexport(id: string): ContextBundleExportPreviewView {
  try {
    const record = readContextBundleImportRecords().find((item) => item.id === id)
    if (!record) return errorPreview('没有这个导入记录')
    const prepared = buildReexportInput(record)
    return mergePreview(previewContextBundleExport(prepared.input), {
      input: prepared.input,
      issues: prepared.issues,
      skipped: prepared.skipped,
      unresolvedLinks: []
    })
  } catch (err) {
    return errorPreview(messageOf(err))
  }
}

/** 一键重新导出：把一条导入记录的本地受管内容再写成一个 Context Bundle。 */
export function exportContextBundleImportReexport(
  targetDir: string,
  id: string,
  options: { allowSensitive?: boolean; overwrite?: boolean } = {}
): ContextBundleExportResultView {
  try {
    const record = readContextBundleImportRecords().find((item) => item.id === id)
    if (!record) return { ...errorPreview('没有这个导入记录') }
    const prepared = buildReexportInput(record)
    const built = previewContextBundleExport(prepared.input)
    const written = writeContextBundle(targetDir, prepared.input, {
      ...(options.allowSensitive ? { allowSensitive: true } : {}),
      ...(options.overwrite ? { overwrite: true } : {})
    })
    const preview = mergePreview(built, {
      input: prepared.input,
      issues: prepared.issues,
      skipped: prepared.skipped,
      unresolvedLinks: []
    })
    return {
      ...preview,
      ok: written.ok,
      ...(written.error ? { error: written.error } : {}),
      ...(written.root ? { path: written.root } : {}),
      ...(written.manifest ? { manifest: written.manifest } : {})
    }
  } catch (err) {
    return { ...errorPreview(messageOf(err)) }
  }
}

/** 删除一条导入记录（同时移除其受管成果 / 指令副本）。已写入资料库的快照不随此自动删除。 */
export function forgetContextBundleImport(id: string): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: '缺少导入 id' }
  const records = readContextBundleImportRecords()
  const record = records.find((item) => item.id === id)
  if (!record) return { ok: false, error: '没有这个导入记录' }
  try {
    const root = importDirFor(record.id)
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true })
    writeContextBundleImportRecords(records.filter((item) => item.id !== id))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: messageOf(err) }
  }
}

/** 导出给测试 / 诊断使用的包 manifest 大小信息。 */
export function importedBundleSummary(): {
  imports: ContextBundleImportRecord[]
  manifestCount: number
} {
  const imports = readContextBundleImportRecords()
  return { imports, manifestCount: imports.length }
}
