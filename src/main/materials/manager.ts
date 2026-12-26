import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  MaterialChunk,
  MaterialCitation,
  MaterialCitationDetail,
  MaterialCitationState,
  MaterialCitationStatus,
  MaterialMeta,
  MaterialSearchHit,
  MaterialSnapshot,
  MaterialSource
} from '../../shared/agent'
import { dataPath, readDataJson, writeDataJson } from '../store'
import { Bm25Index } from '../memory/manager'
import { executeFetch } from '../web/fetch'

interface SnapshotData {
  snapshot: MaterialSnapshot
  content: string
  chunks: MaterialChunk[]
}

interface MaterialManifest {
  schemaVersion: number
  meta: MaterialMeta
  snapshots: MaterialSnapshot[]
}

interface MaterialRecord {
  meta: MaterialMeta
  snapshots: MaterialSnapshot[]
  data: Map<string, SnapshotData>
}

interface LegacyRecord {
  meta: MaterialMeta
  content: string
  chunks: MaterialChunk[]
}

const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_URL_CHARS = 60_000
const CHUNK_TARGET = 900
const CHUNK_OVERLAP = 120
const SAFE_ID = /^[A-Za-z0-9_.-]+$/
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.text',
  '.json',
  '.csv',
  '.log'
])

function safeName(value: string): string {
  return value.replace(/[\\/]/g, '_').slice(0, 80) || '资料'
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function normalize(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

function expandHome(value: string): string {
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value
}

function safeId(value: string): boolean {
  return SAFE_ID.test(value)
}

interface TextPiece {
  text: string
  start: number
  end: number
}

function splitLong(paragraph: string): TextPiece[] {
  if (paragraph.length <= CHUNK_TARGET) return [{ text: paragraph, start: 0, end: paragraph.length }]
  const out: TextPiece[] = []
  let start = 0
  while (start < paragraph.length) {
    const end = Math.min(paragraph.length, start + CHUNK_TARGET)
    out.push({ text: paragraph.slice(start, end), start, end })
    if (end >= paragraph.length) break
    start = Math.max(start + 1, end - CHUNK_OVERLAP)
  }
  return out
}

/**
 * 标题感知的轻量切块：Markdown 按标题分段，段落合并到约 900 字。
 * 同时保留 headingPath 与在归一化正文中的字符区间，供原文定位和引用回看。
 */
export function chunkMarkdown(text: string, materialId: string, snapshotId?: string): MaterialChunk[] {
  const clean = normalize(text)
  if (!clean) return []

  // 标出每个标题行的位置与层级，再切出各段正文的绝对偏移。
  const lineStarts: number[] = []
  let cursor = 0
  for (const line of clean.split('\n')) {
    lineStarts.push(cursor)
    cursor += line.length + 1
  }
  interface Section {
    headingPath: string[]
    bodyStart: number
    bodyEnd: number
  }
  const sections: Section[] = []
  const stack: Array<{ level: number; title: string }> = []
  let currentStart = 0
  const flush = (end: number): void => {
    const bodyStart = currentStart
    const body = clean.slice(bodyStart, end)
    if (body.trim()) {
      sections.push({ headingPath: stack.map((h) => h.title), bodyStart, bodyEnd: end })
    }
  }
  const lines = clean.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = /^(#{1,6})\s+(.+)$/.exec(line)
    if (!m) continue
    flush(lineStarts[i] ?? currentStart)
    const level = m[1].length
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    stack.push({ level, title: m[2].trim() })
    currentStart = (lineStarts[i] ?? currentStart) + line.length + 1
  }
  flush(clean.length)
  if (!sections.length) sections.push({ headingPath: [], bodyStart: 0, bodyEnd: clean.length })

  const chunks: MaterialChunk[] = []
  let ordinal = 0
  for (const section of sections) {
    const body = clean.slice(section.bodyStart, section.bodyEnd)
    // split 保留分隔符，因此可以精确累计段落偏移。
    const tokens = body.split(/(\n{2,})/)
    let offset = 0
    let current = ''
    let currentStart = -1
    let currentEnd = -1
    const push = (): void => {
      const t = current.trim()
      if (!t) return
      const start = currentStart >= 0 ? currentStart : section.bodyStart
      const end = currentEnd >= 0 ? currentEnd : start + t.length
      const headingPath = section.headingPath.length ? [...section.headingPath] : undefined
      chunks.push({
        id: `${materialId}_c${ordinal}`,
        ordinal,
        ...(snapshotId ? { snapshotId } : {}),
        ...(headingPath ? { headingPath, heading: headingPath.join(' › ') } : {}),
        charStart: start,
        charEnd: Math.max(start, end),
        text: t
      })
      ordinal++
      current = ''
      currentStart = -1
      currentEnd = -1
    }
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (i % 2 === 1) {
        offset += token.length
        continue
      }
      const tokenStart = offset
      offset += token.length
      const leading = token.length - token.trimStart().length
      const trailing = token.length - token.trimEnd().length
      const paragraph = token.slice(leading, token.length - trailing)
      if (!paragraph) continue
      const pStart = section.bodyStart + tokenStart + leading
      for (const piece of splitLong(paragraph)) {
        if (current && current.length + piece.text.length > CHUNK_TARGET) push()
        if (!current) currentStart = pStart + piece.start
        current = current ? `${current}\n\n${piece.text}` : piece.text
        currentEnd = pStart + piece.end
      }
    }
    push()
  }
  return chunks
}

function snapshotIdFor(contentHash: string, createdAt: number): string {
  return `snap_${contentHash.slice(0, 12)}_${createdAt.toString(36)}`
}

export class MaterialManager {
  private records = new Map<string, MaterialRecord>()
  private index = new Bm25Index()
  private loaded = false

  private root(): string {
    return dataPath('materials')
  }

  private manifestFile(id: string): string {
    return `materials/${id}.json`
  }

  private snapshotFile(materialId: string, snapshotId: string): string {
    return `materials/${materialId}/${snapshotId}.json`
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const dir = this.root()
      if (!fs.existsSync(dir)) return
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue
        const id = file.slice(0, -'.json'.length)
        if (!safeId(id)) continue
        const raw = readDataJson<Record<string, unknown> | null>(`materials/${file}`, null)
        if (!raw || typeof raw !== 'object') continue
        const meta = raw['meta'] as MaterialMeta | undefined
        if (!meta?.id || !safeId(meta.id)) continue
        if (Array.isArray(raw['snapshots'])) {
          const snapshots = (raw['snapshots'] as MaterialSnapshot[]).filter(
            (s) => s && typeof s.id === 'string' && safeId(s.id)
          )
          if (!snapshots.length) continue
          const record: MaterialRecord = {
            meta: this.normalizeMeta({ ...meta, snapshotCount: snapshots.length }),
            snapshots,
            data: new Map()
          }
          if (!record.snapshots.some((s) => s.id === record.meta.latestSnapshotId)) {
            record.meta.latestSnapshotId = record.snapshots[record.snapshots.length - 1].id
          }
          this.records.set(record.meta.id, record)
        } else if (typeof raw['content'] === 'string' && Array.isArray(raw['chunks'])) {
          this.migrateLegacy(raw as unknown as LegacyRecord)
        }
      }
    } catch {
      /* unreadable library entries are ignored */
    }
    this.rebuild()
  }

  private normalizeMeta(meta: MaterialMeta): MaterialMeta {
    return {
      ...meta,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      snapshotCount: meta.snapshotCount ?? 0,
      status: meta.status ?? 'ready'
    }
  }

  /** 旧版单快照记录迁移为清单 + 不可变快照文件，旧数据不丢。 */
  private migrateLegacy(raw: LegacyRecord): void {
    const meta = this.normalizeMeta(raw.meta)
    const text = normalize(raw.content ?? '')
    const createdAt = meta.createdAt || Date.now()
    const snapshotId = snapshotIdFor(sha256(text), createdAt)
    const chunks = chunkMarkdown(text, meta.id, snapshotId)
    const snapshot: MaterialSnapshot = {
      id: snapshotId,
      materialId: meta.id,
      contentHash: sha256(text),
      createdAt,
      extractor: 'markdown-text',
      extractorVersion: 1,
      chars: text.length,
      chunkCount: chunks.length,
      metadata: { title: meta.title }
    }
    const data: SnapshotData = { snapshot, content: text, chunks }
    const record: MaterialRecord = {
      meta: { ...meta, latestSnapshotId: snapshotId, snapshotCount: 1, contentHash: snapshot.contentHash, chars: snapshot.chars, chunkCount: snapshot.chunkCount },
      snapshots: [snapshot],
      data: new Map([[snapshotId, data]])
    }
    this.writeSnapshot(record, data)
    this.writeManifest(record)
    this.records.set(record.meta.id, record)
  }

  private writeManifest(record: MaterialRecord): void {
    const manifest: MaterialManifest = {
      schemaVersion: 2,
      meta: record.meta,
      snapshots: record.snapshots
    }
    writeDataJson(this.manifestFile(record.meta.id), manifest)
  }

  private writeSnapshot(record: MaterialRecord, data: SnapshotData): void {
    writeDataJson(this.snapshotFile(record.meta.id, data.snapshot.id), data)
  }

  private snapshotData(record: MaterialRecord, snapshotId: string): SnapshotData | null {
    if (!safeId(snapshotId)) return null
    const cached = record.data.get(snapshotId)
    if (cached) return cached
    const loaded = readDataJson<SnapshotData | null>(
      this.snapshotFile(record.meta.id, snapshotId),
      null
    )
    if (!loaded || !loaded.snapshot || typeof loaded.content !== 'string' || !Array.isArray(loaded.chunks)) {
      return null
    }
    record.data.set(snapshotId, loaded)
    return loaded
  }

  private latestSnapshot(record: MaterialRecord): MaterialSnapshot | undefined {
    return (
      record.snapshots.find((s) => s.id === record.meta.latestSnapshotId) ??
      record.snapshots[record.snapshots.length - 1]
    )
  }

  private syncMeta(record: MaterialRecord): void {
    const latest = this.latestSnapshot(record)
    if (!latest) return
    record.meta.latestSnapshotId = latest.id
    record.meta.contentHash = latest.contentHash
    record.meta.chars = latest.chars
    record.meta.chunkCount = latest.chunkCount
    record.meta.snapshotCount = record.snapshots.length
    record.meta.status = 'ready'
  }

  private rebuild(): void {
    const rows: Array<{ id: string; text: string }> = []
    for (const record of this.records.values()) {
      if (!record.meta.enabled) continue
      const latest = this.latestSnapshot(record)
      if (!latest) continue
      const data = this.snapshotData(record, latest.id)
      if (!data) continue
      for (const chunk of data.chunks) {
        rows.push({
          id: `${record.meta.id}:${chunk.id}`,
          text: `${record.meta.title}\n${chunk.heading ?? ''}\n${chunk.text}`
        })
      }
    }
    this.index.build(rows)
  }

  private visible(meta: MaterialMeta, agentId?: string): boolean {
    return !meta.ownerAgentId || !agentId || meta.ownerAgentId === agentId
  }

  list(agentId?: string): MaterialMeta[] {
    this.load()
    return [...this.records.values()]
      .map((r) => r.meta)
      .filter((m) => this.visible(m, agentId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getRecord(id: string, agentId?: string): MaterialRecord | null {
    this.load()
    if (!safeId(id)) return null
    const record = this.records.get(id)
    if (!record || !this.visible(record.meta, agentId)) return null
    return record
  }

  get(id: string, agentId?: string): MaterialMeta | null {
    return this.getRecord(id, agentId)?.meta ?? null
  }

  delete(id: string): { ok: boolean; error?: string } {
    this.load()
    if (!safeId(id)) return { ok: false, error: '资料 id 不合法' }
    if (!this.records.has(id)) return { ok: false, error: '资料不存在' }
    this.records.delete(id)
    try {
      fs.rmSync(dataPath(this.manifestFile(id)), { force: true })
      fs.rmSync(dataPath(`materials/${id}`), { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    this.rebuild()
    return { ok: true }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean; error?: string } {
    this.load()
    const record = this.getRecord(id)
    if (!record) return { ok: false, error: '资料不存在' }
    record.meta.enabled = enabled
    record.meta.updatedAt = Date.now()
    this.writeManifest(record)
    this.rebuild()
    return { ok: true }
  }

  private createSnapshot(
    materialId: string,
    text: string,
    now: number,
    extra: { sourceUpdatedAt?: number; title?: string; license?: string } = {}
  ): { snapshot: MaterialSnapshot; data: SnapshotData } {
    const contentHash = sha256(text)
    const snapshotId = snapshotIdFor(contentHash, now)
    const chunks = chunkMarkdown(text, materialId, snapshotId)
    const snapshot: MaterialSnapshot = {
      id: snapshotId,
      materialId,
      contentHash,
      createdAt: now,
      ...(extra.sourceUpdatedAt ? { sourceUpdatedAt: extra.sourceUpdatedAt } : {}),
      extractor: 'markdown-text',
      extractorVersion: 1,
      chars: text.length,
      chunkCount: chunks.length,
      metadata:
        extra.title || extra.license
          ? {
              ...(extra.title ? { title: extra.title } : {}),
              ...(extra.license ? { license: extra.license } : {})
            }
          : undefined
    }
    return { snapshot, data: { snapshot, content: text, chunks } }
  }

  importText(input: {
    title: string
    text: string
    source: MaterialSource
    ownerAgentId?: string
    tags?: string[]
  }): { ok: boolean; material?: MaterialMeta; duplicate?: boolean; error?: string } {
    this.load()
    const text = normalize(input.text)
    if (!text) return { ok: false, error: '资料内容为空' }
    if (text.length > MAX_FILE_BYTES) return { ok: false, error: '单份资料超过大小上限（约 2MB 文本）' }
    const contentHash = sha256(text)
    const existing = [...this.records.values()].find(
      (r) =>
        r.meta.contentHash === contentHash &&
        (r.meta.ownerAgentId ?? '') === (input.ownerAgentId ?? '')
    )
    if (existing) return { ok: true, material: existing.meta, duplicate: true }
    const id = `mat_${crypto.randomBytes(5).toString('hex')}`
    const now = Date.now()
    const { snapshot, data } = this.createSnapshot(id, text, now, { title: input.title })
    const meta: MaterialMeta = {
      id,
      title: safeName(input.title.trim() || '未命名资料'),
      source: input.source,
      ...(input.ownerAgentId ? { ownerAgentId: input.ownerAgentId } : {}),
      tags: (input.tags ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 12),
      enabled: true,
      contentHash: snapshot.contentHash,
      chars: text.length,
      chunkCount: snapshot.chunkCount,
      latestSnapshotId: snapshot.id,
      snapshotCount: 1,
      status: 'ready',
      createdAt: now,
      updatedAt: now
    }
    const record: MaterialRecord = {
      meta,
      snapshots: [snapshot],
      data: new Map([[snapshot.id, data]])
    }
    // 先写不可变快照，再写清单；中途崩溃不会产生指向不存在快照的清单。
    this.writeSnapshot(record, data)
    this.writeManifest(record)
    this.records.set(id, record)
    this.rebuild()
    return { ok: true, material: meta }
  }

  /**
   * 从可携带上下文包导入一个知识快照。
   *
   * 与 importText 不同：不归一化正文（保留原文与哈希可核对）、允许指定原始
   * snapshotAt、总是生成新的本地 material id 与本地快照 id，并保留来源 / 许可。
   * 这样导入不会覆盖或改写任何已有资料，导入后的本地新快照可以立即被检索和引用。
   */
  importSnapshot(input: {
    title: string
    content: string
    source: MaterialSource
    ownerAgentId?: string
    tags?: string[]
    snapshotAt?: number
    contentHash?: string
    license?: string
  }): {
    ok: boolean
    material?: MaterialMeta
    snapshot?: MaterialSnapshot
    error?: string
  } {
    this.load()
    const text = input.content
    if (!text.trim()) return { ok: false, error: '资料内容为空' }
    if (text.includes('\u0000')) return { ok: false, error: '知识快照不是文本' }
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
      return { ok: false, error: '单份资料超过大小上限（约 2MB 文本）' }
    }
    const contentHash = sha256(text)
    if (input.contentHash && input.contentHash !== contentHash) {
      return { ok: false, error: '知识快照的 sha256 与清单不一致' }
    }
    const now = Date.now()
    const snapshotAt =
      typeof input.snapshotAt === 'number' && Number.isFinite(input.snapshotAt) && input.snapshotAt > 0
        ? Math.floor(input.snapshotAt)
        : now
    const id = `mat_${crypto.randomBytes(5).toString('hex')}`
    const { snapshot, data } = this.createSnapshot(id, text, snapshotAt, {
      sourceUpdatedAt: snapshotAt,
      title: input.title,
      ...(input.license ? { license: input.license } : {})
    })
    const meta: MaterialMeta = {
      id,
      title: safeName(input.title.trim() || '未命名资料'),
      source: input.source,
      ...(input.ownerAgentId ? { ownerAgentId: input.ownerAgentId } : {}),
      tags: (input.tags ?? [])
        .map((tag) => String(tag).trim())
        .filter(Boolean)
        .slice(0, 12),
      enabled: true,
      contentHash: snapshot.contentHash,
      chars: text.length,
      chunkCount: snapshot.chunkCount,
      latestSnapshotId: snapshot.id,
      snapshotCount: 1,
      status: 'ready',
      createdAt: now,
      updatedAt: now
    }
    const record: MaterialRecord = {
      meta,
      snapshots: [snapshot],
      data: new Map([[snapshot.id, data]])
    }
    this.writeSnapshot(record, data)
    this.writeManifest(record)
    this.records.set(id, record)
    this.rebuild()
    return { ok: true, material: meta, snapshot }
  }

  /**
   * 读取某个不可变快照的原文（导出上下文包用）。不归一化、不截断；
   * 默认取最新快照。调用方负责只导出用户明确选择的资料。
   */
  getSnapshotContent(
    id: string,
    snapshotId?: string
  ): {
    ok: boolean
    meta?: MaterialMeta
    snapshot?: MaterialSnapshot
    content?: string
    error?: string
  } {
    this.load()
    const record = this.getRecord(id)
    if (!record) return { ok: false, error: '资料不存在' }
    const snapshot = snapshotId
      ? record.snapshots.find((item) => item.id === snapshotId)
      : this.latestSnapshot(record)
    if (!snapshot) return { ok: false, error: '资料快照不存在' }
    const data = this.snapshotData(record, snapshot.id)
    if (!data) return { ok: false, error: '资料快照内容不存在' }
    return { ok: true, meta: record.meta, snapshot, content: data.content }
  }

  private readFileSource(target: string): { ok: boolean; text?: string; mtime?: number; error?: string } {
    try {
      if (fs.lstatSync(target).isSymbolicLink()) {
        return { ok: false, error: '资料不能是符号链接' }
      }
      const stat = fs.statSync(target)
      if (!stat.isFile()) return { ok: false, error: '不是文件' }
      const ext = path.extname(target).toLowerCase()
      if (!TEXT_EXTENSIONS.has(ext)) {
        return { ok: false, error: `暂不支持 ${ext || '该'} 格式；目前支持 Markdown/TXT/JSON/CSV/LOG 文本` }
      }
      if (stat.size > MAX_FILE_BYTES) return { ok: false, error: '文件超过 2MB，请拆成更小的资料' }
      const text = fs.readFileSync(target, 'utf8')
      if (text.includes('\u0000')) return { ok: false, error: '检测到二进制内容，暂不支持' }
      return { ok: true, text, mtime: stat.mtimeMs }
    } catch (err) {
      return { ok: false, error: `读取失败：${err instanceof Error ? err.message : String(err)}` }
    }
  }

  importFile(filePath: string, opts: { ownerAgentId?: string; title?: string } = {}): {
    ok: boolean
    material?: MaterialMeta
    duplicate?: boolean
    error?: string
  } {
    const target = expandHome(filePath)
    const read = this.readFileSource(target)
    if (!read.ok || read.text === undefined) return { ok: false, error: read.error }
    return this.importText({
      title: opts.title ?? path.basename(target, path.extname(target)),
      text: read.text,
      source: { kind: 'file', path: target },
      ownerAgentId: opts.ownerAgentId
    })
  }

  async importUrl(url: string, opts: { ownerAgentId?: string; title?: string } = {}): Promise<{
    ok: boolean
    material?: MaterialMeta
    duplicate?: boolean
    error?: string
  }> {
    try {
      const res = await executeFetch({ url, maxChars: MAX_URL_CHARS })
      const text = res.content
      if (!text.trim()) return { ok: false, error: '网页没有可提取的正文' }
      return this.importText({
        title: opts.title ?? res.title ?? new URL(url).hostname,
        text,
        source: { kind: 'web', url: res.url },
        ownerAgentId: opts.ownerAgentId
      })
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * 手动刷新：内容未变不产生快照；内容变化追加新快照并把 latest 前移。
   * 旧快照与旧引用保持可读，不覆盖历史版本。
   */
  async refresh(id: string, opts: { agentId?: string } = {}): Promise<{
    ok: boolean
    material?: MaterialMeta
    changed?: boolean
    snapshotId?: string
    error?: string
  }> {
    this.load()
    const record = this.getRecord(id, opts.agentId)
    if (!record) return { ok: false, error: '资料不存在或不可见' }
    const source = record.meta.source
    let text: string | undefined
    let sourceUpdatedAt: number | undefined
    if (source.kind === 'file' && source.path) {
      const read = this.readFileSource(expandHome(source.path))
      if (!read.ok || read.text === undefined) return { ok: false, error: read.error }
      text = normalize(read.text)
      sourceUpdatedAt = read.mtime
    } else if (source.kind === 'web' && source.url) {
      try {
        const res = await executeFetch({ url: source.url, maxChars: MAX_URL_CHARS })
        if (!res.content.trim()) return { ok: false, error: '网页没有可提取的正文' }
        text = normalize(res.content)
        sourceUpdatedAt = Date.now()
        record.meta.source = { kind: 'web', url: res.url }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    } else {
      return { ok: false, error: '这份资料没有可刷新的来源（粘贴文本只能重新导入）' }
    }
    if (!text) return { ok: false, error: '来源内容为空' }
    const contentHash = sha256(text)
    if (contentHash === record.meta.contentHash) {
      return { ok: true, material: record.meta, changed: false }
    }
    const now = Date.now()
    const { snapshot, data } = this.createSnapshot(record.meta.id, text, now, {
      sourceUpdatedAt,
      title: record.meta.title
    })
    record.snapshots.push(snapshot)
    record.data.set(snapshot.id, data)
    record.meta.latestSnapshotId = snapshot.id
    record.meta.updatedAt = now
    this.syncMeta(record)
    this.writeSnapshot(record, data)
    this.writeManifest(record)
    this.rebuild()
    return { ok: true, material: record.meta, changed: true, snapshotId: snapshot.id }
  }

  listSnapshots(id: string, agentId?: string): MaterialSnapshot[] {
    const record = this.getRecord(id, agentId)
    return record ? record.snapshots.slice() : []
  }

  search(query: string, opts: { agentId?: string; limit?: number } = {}): MaterialSearchHit[] {
    this.load()
    const q = query.trim()
    if (!q) return []
    const limit = Math.max(1, Math.min(20, opts.limit ?? 6))
    const scores = this.index.search(q, Math.min(100, limit * 8))
    const hits: MaterialSearchHit[] = []
    for (const [rowId, score] of scores) {
      const sep = rowId.indexOf(':')
      if (sep <= 0) continue
      const materialId = rowId.slice(0, sep)
      const chunkId = rowId.slice(sep + 1)
      const record = this.records.get(materialId)
      if (!record || !record.meta.enabled || !this.visible(record.meta, opts.agentId)) continue
      const latest = this.latestSnapshot(record)
      if (!latest) continue
      const data = this.snapshotData(record, latest.id)
      if (!data) continue
      const chunk = data.chunks.find((c) => c.id === chunkId)
      if (!chunk) continue
      const anchor = chunk as MaterialChunk
      hits.push({
        materialId,
        snapshotId: latest.id,
        chunkId,
        title: record.meta.title,
        heading: anchor.heading,
        ...(anchor.headingPath ? { headingPath: anchor.headingPath } : {}),
        ...(anchor.charStart !== undefined ? { charStart: anchor.charStart } : {}),
        ...(anchor.charEnd !== undefined ? { charEnd: anchor.charEnd } : {}),
        snippet: chunk.text.slice(0, 1200),
        score,
        source: record.meta.source,
        snapshotCreatedAt: latest.createdAt
      })
      if (hits.length >= limit) break
    }
    return hits
  }

  read(
    id: string,
    opts: {
      agentId?: string
      chunkId?: string
      snapshotId?: string
      maxChars?: number
      offset?: number
      allowDisabled?: boolean
    } = {}
  ): {
    ok: boolean
    meta?: MaterialMeta
    snapshot?: MaterialSnapshot
    snapshotCreatedAt?: number
    source?: MaterialSource
    text?: string
    error?: string
    chunkId?: string
    heading?: string
    headingPath?: string[]
    charStart?: number
    charEnd?: number
    nextOffset?: number
    outdated?: boolean
    latestSnapshotId?: string
  } {
    const record = this.getRecord(id, opts.agentId)
    if (!record) return { ok: false, error: '资料不存在或不可见' }
    if (!record.meta.enabled && !opts.allowDisabled) return { ok: false, error: '资料已停用' }
    let snapshot = this.latestSnapshot(record)
    if (opts.snapshotId) {
      snapshot = record.snapshots.find((s) => s.id === opts.snapshotId)
      if (!snapshot) return { ok: false, error: '资料快照不存在（可能已清理）' }
    }
    if (!snapshot) return { ok: false, error: '资料没有可用快照' }
    const data = this.snapshotData(record, snapshot.id)
    if (!data) return { ok: false, error: '资料快照内容不存在（可能已清理）' }
    const max = Math.max(200, Math.min(20_000, opts.maxChars ?? 12_000))
    const outdated = record.meta.latestSnapshotId !== snapshot.id
    const base = {
      ok: true,
      meta: record.meta,
      snapshot,
      snapshotCreatedAt: snapshot.createdAt,
      source: record.meta.source,
      outdated,
      latestSnapshotId: record.meta.latestSnapshotId
    }
    if (opts.chunkId) {
      const chunk = data.chunks.find((c) => c.id === opts.chunkId)
      if (!chunk) return { ok: false, error: '章节不存在（可能属于旧版本）' }
      return {
        ...base,
        text: chunk.text.slice(0, max),
        chunkId: chunk.id,
        ...(chunk.heading ? { heading: chunk.heading } : {}),
        ...(chunk.headingPath ? { headingPath: chunk.headingPath } : {}),
        ...(chunk.charStart !== undefined ? { charStart: chunk.charStart } : {}),
        ...(chunk.charEnd !== undefined ? { charEnd: chunk.charEnd } : {})
      }
    }
    const offset = Math.max(
      0,
      Math.min(Number.isFinite(opts.offset) ? Math.floor(opts.offset ?? 0) : 0, data.content.length)
    )
    const end = Math.min(data.content.length, offset + max)
    return {
      ...base,
      text: data.content.slice(offset, end),
      charStart: offset,
      charEnd: end,
      ...(end < data.content.length ? { nextOffset: end } : {})
    }
  }

  snapshotExists(id: string, snapshotId: string): boolean {
    if (!safeId(id) || !safeId(snapshotId)) return false
    const record = this.getRecord(id)
    if (!record) return false
    if (!record.snapshots.some((s) => s.id === snapshotId)) return false
    return Boolean(this.snapshotData(record, snapshotId))
  }

  citationStatus(citation: MaterialCitation, opts: { agentId?: string } = {}): MaterialCitationStatus {
    this.load()
    const record = this.records.get(citation.materialId)
    if (!record || !this.visible(record.meta, opts.agentId)) {
      return { state: 'missing', materialExists: false, snapshotExists: false }
    }
    const snapshotExists = Boolean(
      record.snapshots.some((s) => s.id === citation.snapshotId) &&
        this.snapshotData(record, citation.snapshotId)
    )
    const latest = this.latestSnapshot(record)
    if (!snapshotExists) {
      return {
        state: 'missing',
        materialExists: true,
        snapshotExists: false,
        ...(latest ? { latestSnapshotId: latest.id, latestCreatedAt: latest.createdAt } : {}),
        currentTitle: record.meta.title
      }
    }
    const snapshot = record.snapshots.find((s) => s.id === citation.snapshotId)
    const state: MaterialCitationState = !record.meta.enabled
      ? 'disabled'
      : record.meta.latestSnapshotId === citation.snapshotId
        ? 'current'
        : 'outdated'
    return {
      state,
      materialExists: true,
      snapshotExists: true,
      ...(latest ? { latestSnapshotId: latest.id, latestCreatedAt: latest.createdAt } : {}),
      ...(snapshot ? { snapshotCreatedAt: snapshot.createdAt } : {}),
      currentTitle: record.meta.title
    }
  }

  citationDetail(
    citation: MaterialCitation,
    opts: { agentId?: string } = {}
  ): MaterialCitationDetail {
    this.load()
    const record = this.records.get(citation.materialId)
    if (record && !this.visible(record.meta, opts.agentId)) {
      return { ok: false, error: '无权查看这份资料' }
    }
    const status = this.citationStatus(citation, opts)
    if (!record || !status.snapshotExists) {
      return { ok: true, status, snapshotId: citation.snapshotId }
    }
    const snapshot = record.snapshots.find((s) => s.id === citation.snapshotId)
    const data = snapshot ? this.snapshotData(record, citation.snapshotId) : null
    if (!snapshot || !data) return { ok: true, status, snapshotId: citation.snapshotId }
    let text = ''
    if (citation.chunkId) {
      const chunk = data.chunks.find((c) => c.id === citation.chunkId)
      text = chunk ? chunk.text : ''
    }
    if (!text) {
      const start = Math.max(0, Math.min(citation.charStart ?? 0, data.content.length))
      const end = Math.max(start, Math.min(citation.charEnd ?? start + 4000, start + 8000, data.content.length))
      text = data.content.slice(start, end) || data.content.slice(0, 8000)
    }
    return {
      ok: true,
      status,
      text: text.slice(0, 8000),
      snapshotId: snapshot.id,
      snapshotCreatedAt: snapshot.createdAt,
      source: record.meta.source
    }
  }
}

export const materialManager = new MaterialManager()
