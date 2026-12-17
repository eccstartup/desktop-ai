import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MaterialChunk, MaterialMeta, MaterialSearchHit, MaterialSource } from '../../shared/agent'
import { dataPath, readDataJson, writeDataJson } from '../store'
import { Bm25Index } from '../memory/manager'
import { executeFetch } from '../web/fetch'

interface MaterialRecord {
  meta: MaterialMeta
  content: string
  chunks: MaterialChunk[]
}

const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_URL_CHARS = 60_000
const CHUNK_TARGET = 900
const CHUNK_OVERLAP = 120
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

function splitLong(paragraph: string): string[] {
  if (paragraph.length <= CHUNK_TARGET) return [paragraph]
  const out: string[] = []
  let start = 0
  while (start < paragraph.length) {
    const end = Math.min(paragraph.length, start + CHUNK_TARGET)
    out.push(paragraph.slice(start, end))
    if (end >= paragraph.length) break
    start = Math.max(start + 1, end - CHUNK_OVERLAP)
  }
  return out
}

/** 标题感知的轻量切块：Markdown 按标题分段，段落合并到约 900 字。 */
export function chunkMarkdown(text: string, materialId: string): MaterialChunk[] {
  const clean = normalize(text)
  if (!clean) return []
  const sections: Array<{ heading: string; body: string }> = []
  let heading = ''
  let buffer: string[] = []
  const flush = (): void => {
    const body = buffer.join('\n').trim()
    if (body) sections.push({ heading, body })
    buffer = []
  }
  for (const line of clean.split('\n')) {
    const m = /^(#{1,6})\s+(.+)$/.exec(line)
    if (m) {
      flush()
      heading = `${m[1].length > 1 ? '  '.repeat(m[1].length - 1) : ''}${m[2].trim()}`
    } else {
      buffer.push(line)
    }
  }
  flush()
  if (!sections.length) sections.push({ heading: '', body: clean })
  const chunks: MaterialChunk[] = []
  let ordinal = 0
  for (const section of sections) {
    const paragraphs = section.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    let current = ''
    const push = (): void => {
      const t = current.trim()
      if (!t) return
      chunks.push({
        id: `${materialId}_c${ordinal}`,
        ordinal,
        heading: section.heading || undefined,
        text: t
      })
      ordinal++
      current = ''
    }
    for (const para of paragraphs) {
      for (const piece of splitLong(para)) {
        if (current && current.length + piece.length > CHUNK_TARGET) push()
        current = current ? `${current}\n\n${piece}` : piece
      }
    }
    push()
  }
  return chunks
}

export class MaterialManager {
  private records = new Map<string, MaterialRecord>()
  private index = new Bm25Index()
  private loaded = false

  private root(): string {
    return dataPath('materials')
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const dir = this.root()
      if (!fs.existsSync(dir)) return
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue
        const record = readDataJson<MaterialRecord | null>(`materials/${file}`, null)
        if (record?.meta?.id && Array.isArray(record.chunks)) {
          this.records.set(record.meta.id, record)
        }
      }
    } catch {
      /* unreadable library entries are ignored */
    }
    this.rebuild()
  }

  private rebuild(): void {
    const rows: Array<{ id: string; text: string }> = []
    for (const record of this.records.values()) {
      if (!record.meta.enabled) continue
      for (const chunk of record.chunks) {
        rows.push({ id: `${record.meta.id}:${chunk.id}`, text: `${record.meta.title}\n${chunk.heading ?? ''}\n${chunk.text}` })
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
    const record = this.records.get(id)
    if (!record || !this.visible(record.meta, agentId)) return null
    return record
  }

  delete(id: string): { ok: boolean; error?: string } {
    this.load()
    if (!this.records.has(id)) return { ok: false, error: '资料不存在' }
    this.records.delete(id)
    try {
      fs.rmSync(path.join(this.root(), `${id}.json`), { force: true })
    } catch {
      /* ignore */
    }
    this.rebuild()
    return { ok: true }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean; error?: string } {
    this.load()
    const record = this.records.get(id)
    if (!record) return { ok: false, error: '资料不存在' }
    record.meta.enabled = enabled
    record.meta.updatedAt = Date.now()
    this.writeRecord(record)
    this.rebuild()
    return { ok: true }
  }

  private writeRecord(record: MaterialRecord): void {
    writeDataJson(`materials/${record.meta.id}.json`, record)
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
    const chunks = chunkMarkdown(text, id)
    const now = Date.now()
    const meta: MaterialMeta = {
      id,
      title: safeName(input.title.trim() || '未命名资料'),
      source: input.source,
      ...(input.ownerAgentId ? { ownerAgentId: input.ownerAgentId } : {}),
      tags: (input.tags ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 12),
      enabled: true,
      contentHash,
      chars: text.length,
      chunkCount: chunks.length,
      createdAt: now,
      updatedAt: now
    }
    const record: MaterialRecord = { meta, content: text, chunks }
    this.records.set(id, record)
    this.writeRecord(record)
    this.rebuild()
    return { ok: true, material: meta }
  }

  importFile(filePath: string, opts: { ownerAgentId?: string; title?: string } = {}): {
    ok: boolean
    material?: MaterialMeta
    duplicate?: boolean
    error?: string
  } {
    const target = expandHome(filePath)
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
      return this.importText({
        title: opts.title ?? path.basename(target, ext),
        text,
        source: { kind: 'file', path: target },
        ownerAgentId: opts.ownerAgentId
      })
    } catch (err) {
      return { ok: false, error: `读取失败：${err instanceof Error ? err.message : String(err)}` }
    }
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

  search(query: string, opts: { agentId?: string; limit?: number } = {}): MaterialSearchHit[] {
    this.load()
    const q = query.trim()
    if (!q) return []
    const limit = Math.max(1, Math.min(20, opts.limit ?? 6))
    const scores = this.index.search(q, Math.min(100, limit * 8))
    const hits: MaterialSearchHit[] = []
    for (const [rowId, score] of scores) {
      const [materialId, chunkId] = rowId.split(':')
      if (!materialId || !chunkId) continue
      const record = this.records.get(materialId)
      if (!record || !record.meta.enabled || !this.visible(record.meta, opts.agentId)) continue
      const chunk = record.chunks.find((c) => c.id === chunkId)
      if (!chunk) continue
      hits.push({
        materialId,
        chunkId,
        title: record.meta.title,
        heading: chunk.heading,
        snippet: chunk.text.slice(0, 1200),
        score
      })
      if (hits.length >= limit) break
    }
    return hits
  }

  read(
    id: string,
    opts: { agentId?: string; chunkId?: string; maxChars?: number } = {}
  ): { ok: boolean; meta?: MaterialMeta; text?: string; error?: string } {
    const record = this.getRecord(id, opts.agentId)
    if (!record) return { ok: false, error: '资料不存在或不可见' }
    if (!record.meta.enabled) return { ok: false, error: '资料已停用' }
    const max = Math.max(200, Math.min(20_000, opts.maxChars ?? 12_000))
    if (opts.chunkId) {
      const chunk = record.chunks.find((c) => c.id === opts.chunkId)
      if (!chunk) return { ok: false, error: '章节不存在' }
      return { ok: true, meta: record.meta, text: chunk.text.slice(0, max) }
    }
    return { ok: true, meta: record.meta, text: record.content.slice(0, max) }
  }
}

export const materialManager = new MaterialManager()
