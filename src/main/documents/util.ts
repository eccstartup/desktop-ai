import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import {
  DOMParser,
  XMLSerializer,
  type Document as XmlDocument,
  type Element as XmlElement,
  type Node as XmlNode
} from '@xmldom/xmldom'
import type { DocumentBlock, DocumentPage } from '../../shared/documents'

export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
export const MAX_TEXT_BYTES = 20 * 1024 * 1024
export const MAX_TEXT_CHARS = 2_000_000
export const MAX_PAGES = 200
export const MAX_BLOCKS = 3000
export const MAX_IMAGES = 30
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function requireRegularFile(target: string, maxBytes = MAX_DOCUMENT_BYTES): fs.Stats {
  const stat = fs.statSync(target)
  if (!stat.isFile()) throw new Error(`不是普通文件：${target}`)
  if (stat.size > maxBytes) {
    throw new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限：${target}`)
  }
  return stat
}

export function atomicWrite(target: string, data: Uint8Array | string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.zhiliao-${crypto.randomBytes(4).toString('hex')}.tmp`
  const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  try {
    fs.writeFileSync(tmp, buffer)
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

export function extensionOf(target: string): string {
  return path.extname(target).toLowerCase()
}

export function stemOf(target: string): string {
  const base = path.basename(target)
  const ext = path.extname(base)
  return ext ? base.slice(0, -ext.length) : base
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export function clipText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  return { text: `${text.slice(0, maxChars)}\n…（内容过长，已截断 ${text.length - maxChars} 字）`, truncated: true }
}

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
const NO_SPACE_AFTER = /[\s([{（【《「『‘“]/u
const NO_SPACE_BEFORE = /[\s)\]},.!?:;，。！？：；、）】》」』’”、]/u

export function joinTextParts(parts: string[]): string {
  let out = ''
  for (const raw of parts) {
    const part = raw.replace(/\s+/g, ' ').trim()
    if (!part) continue
    if (!out) {
      out = part
      continue
    }
    const left = out.slice(-1)
    const right = part.slice(0, 1)
    const tight = CJK.test(left) || CJK.test(right) || NO_SPACE_AFTER.test(left) || NO_SPACE_BEFORE.test(right)
    out += tight ? part : ` ${part}`
  }
  return out
}

export function blockText(block: DocumentBlock): string {
  switch (block.type) {
    case 'heading':
      return `${'#'.repeat(Math.max(1, Math.min(6, block.level)))} ${block.text}`
    case 'paragraph':
      return block.text
    case 'list':
      return block.items.map((item, index) => `${block.ordered ? `${index + 1}.` : '-'} ${item}`).join('\n')
    case 'table':
      return block.rows.map((row) => row.join(' | ')).join('\n')
    case 'code':
      return `\`\`\`${block.language ?? ''}\n${block.text}\n\`\`\``
    case 'quote':
      return block.text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    case 'image':
      return block.alt ? `[图片：${block.alt}]` : '[图片]'
    case 'note':
      return `备注：${block.text}`
  }
}

export function pagesToText(pages: DocumentPage[], maxChars = MAX_TEXT_CHARS): { text: string; truncated: boolean } {
  const chunks: string[] = []
  let length = 0
  let truncated = false
  for (const page of pages) {
    const lines = [`[${page.label}]`, ...page.blocks.map(blockText)]
    const chunk = lines.join('\n\n')
    if (length + chunk.length > maxChars) {
      const rest = maxChars - length
      if (rest > 0) chunks.push(chunk.slice(0, rest))
      truncated = true
      break
    }
    chunks.push(chunk)
    length += chunk.length + 2
  }
  return { text: chunks.join('\n\n'), truncated }
}

export function blockCount(pages: DocumentPage[]): number {
  return pages.reduce((sum, page) => sum + page.blocks.length, 0)
}

export function capBlocks(pages: DocumentPage[], maxBlocks: number): { pages: DocumentPage[]; truncated: boolean } {
  const out: DocumentPage[] = []
  let count = 0
  let truncated = false
  for (const page of pages) {
    if (count >= maxBlocks) {
      truncated = true
      break
    }
    const remain = maxBlocks - count
    const blocks = page.blocks.slice(0, remain)
    if (blocks.length < page.blocks.length) truncated = true
    out.push({ ...page, blocks })
    count += blocks.length
  }
  return { pages: out, truncated }
}

export function parseXml(text: string): XmlDocument {
  const errors: string[] = []
  const parser = new DOMParser({
    onError: (level: string, message: string) => {
      if (level === 'error' || level === 'fatalError') errors.push(message)
    }
  })
  const doc = parser.parseFromString(text, 'application/xml')
  if (errors.length) throw new Error(`XML 解析失败：${errors[0]}`)
  return doc
}

export function serializeXml(doc: XmlDocument): string {
  return new XMLSerializer().serializeToString(doc)
}

export function elements(node: XmlNode | null | undefined, localName?: string): XmlElement[] {
  const out: XmlElement[] = []
  if (!node) return out
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue
    const element = child as XmlElement
    if (!localName || element.localName === localName || element.nodeName === localName) out.push(element)
  }
  return out
}

export function descendants(node: XmlNode | null | undefined, localName: string): XmlElement[] {
  const out: XmlElement[] = []
  if (!node) return out
  const visit = (parent: XmlNode): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue
      const element = child as XmlElement
      if (element.localName === localName || element.nodeName === localName) out.push(element)
      visit(element)
    }
  }
  visit(node)
  return out
}

export function firstDescendant(node: XmlNode | null | undefined, localName: string): XmlElement | undefined {
  return descendants(node, localName)[0]
}

export function attr(node: XmlNode | null | undefined, name: string): string | undefined {
  if (!node || node.nodeType !== 1) return undefined
  const element = node as XmlElement
  const value = element.hasAttribute(name) ? element.getAttribute(name) : element.getAttributeNS(null, name)
  return value ?? undefined
}

export function attrLocal(node: XmlNode | null | undefined, localName: string): string | undefined {
  if (!node || node.nodeType !== 1) return undefined
  const element = node as XmlElement
  for (let index = 0; index < element.attributes.length; index++) {
    const item = element.attributes.item(index)
    if (item && item.localName === localName) return item.value
  }
  return undefined
}

export function xmlText(node: XmlNode | null | undefined): string {
  if (!node) return ''
  return node.textContent ?? ''
}

export type ZipEntries = Record<string, Uint8Array>

export function readZip(buffer: Buffer): ZipEntries {
  try {
    const raw = unzipSync(new Uint8Array(buffer))
    const out: ZipEntries = {}
    for (const [name, data] of Object.entries(raw)) out[name.replace(/^\/+/, '')] = data
    return out
  } catch (err) {
    throw new Error(`文件不是有效的 Office 压缩包：${errorMessage(err)}`)
  }
}

export function writeZip(entries: ZipEntries): Buffer {
  const out: Record<string, Uint8Array> = {}
  for (const [name, data] of Object.entries(entries)) out[name] = data
  return Buffer.from(zipSync(out, { level: 6 }))
}

export function zipText(entries: ZipEntries, name: string): string | undefined {
  const data = entries[name]
  return data ? strFromU8(data) : undefined
}

export function setZipText(entries: ZipEntries, name: string, text: string): void {
  entries[name] = strToU8(text)
}

export function relsPathFor(partPath: string): string {
  const dir = path.posix.dirname(partPath)
  const base = path.posix.basename(partPath)
  return dir === '.' ? `_rels/${base}.rels` : `${dir}/_rels/${base}.rels`
}

export interface PackageRelationship {
  id: string
  type: string
  target: string
}

export function relationships(entries: ZipEntries, partPath = ''): PackageRelationship[] {
  const relsPath = partPath ? relsPathFor(partPath) : '_rels/.rels'
  const xml = zipText(entries, relsPath)
  if (!xml) return []
  const doc = parseXml(xml)
  const baseDir = partPath ? path.posix.dirname(partPath) : ''
  return descendants(doc, 'Relationship')
    .map((rel) => {
      const id = attr(rel, 'Id') ?? ''
      const type = attr(rel, 'Type') ?? ''
      const rawTarget = attr(rel, 'Target') ?? ''
      const target = rawTarget.startsWith('/')
        ? rawTarget.replace(/^\/+/, '')
        : path.posix.normalize(path.posix.join(baseDir, rawTarget))
      return { id, type, target }
    })
    .filter((rel) => Boolean(rel.id && rel.target))
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.emf': 'image/x-emf',
  '.wmf': 'image/x-wmf',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff'
}

export function imageMime(name: string): string {
  return MIME_BY_EXT[path.posix.extname(name).toLowerCase()] ?? 'application/octet-stream'
}

export function imageDataUrl(entries: ZipEntries, name: string): string | undefined {
  const data = entries[name]
  if (!data || data.length > MAX_IMAGE_BYTES) return undefined
  const mime = imageMime(name)
  if (mime === 'application/octet-stream') return undefined
  return `data:${mime};base64,${Buffer.from(data).toString('base64')}`
}

export function coreProperties(entries: ZipEntries): Record<string, string> {
  const xml = zipText(entries, 'docProps/core.xml')
  if (!xml) return {}
  const out: Record<string, string> = {}
  try {
    const doc = parseXml(xml)
    for (const key of [
      'title',
      'subject',
      'creator',
      'keywords',
      'description',
      'lastModifiedBy',
      'created',
      'modified'
    ]) {
      const node = descendants(doc, key).find((element) => element.parentNode?.nodeType === 1)
      const text = xmlText(node).trim()
      if (text) out[key] = text.slice(0, 1000)
    }
  } catch {
    /* 元数据损坏不影响正文读取 */
  }
  return out
}

export function replaceTextInXmlParts(
  entries: ZipEntries,
  partNames: (entries: ZipEntries) => string[],
  textLocalName: string,
  find: string,
  replacement: string,
  all = true
): number {
  if (!find) return 0
  let total = 0
  for (const partName of partNames(entries)) {
    const xml = zipText(entries, partName)
    if (!xml) continue
    const doc = parseXml(xml)
    const targets = descendants(doc, textLocalName)
    const paragraphs = new Set<XmlNode>()
    for (const target of targets) {
      let parent: XmlNode | null = target.parentNode
      while (parent) {
        if (parent.nodeType === 1 && (parent as XmlElement).localName === 'p') {
          paragraphs.add(parent)
          break
        }
        parent = parent.parentNode
      }
    }
    let changed = 0
    for (const paragraph of paragraphs) {
      // 找最近一层 p：外层容器（例如表格单元格）自己的 p 也会被单独处理。
      const textNodes = descendants(paragraph, textLocalName).filter((node) => {
        let parent: XmlNode | null = node.parentNode
        while (parent && parent !== paragraph) {
          if (parent.nodeType === 1 && (parent as XmlElement).localName === 'p') return false
          parent = parent.parentNode
        }
        return true
      })
      if (!textNodes.length) continue
      let paragraphText = textNodes.map((node) => node.textContent ?? '').join('')
      if (!paragraphText.includes(find)) continue
      let guard = 0
      let searchFrom = 0
      while (paragraphText.includes(find) && guard < 10_000) {
        guard++
        const start = paragraphText.indexOf(find, searchFrom)
        if (start < 0) break
        const end = start + find.length
        let offset = 0
        let inserted = false
        let lastTouched: XmlElement | null = null
        for (const node of textNodes) {
          const value = node.textContent ?? ''
          const nodeStart = offset
          const nodeEnd = offset + value.length
          offset = nodeEnd
          if (nodeEnd <= start) continue
          if (nodeStart >= end) break
          const localStart = Math.max(0, start - nodeStart)
          const localEnd = Math.min(value.length, end - nodeStart)
          let next = value.slice(0, localStart) + value.slice(localEnd)
          if (!inserted) {
            next = value.slice(0, localStart) + replacement + value.slice(localEnd)
            inserted = true
          }
          while (node.firstChild) node.removeChild(node.firstChild)
          node.appendChild(doc.createTextNode(next))
          lastTouched = node
        }
        if (!inserted && lastTouched) {
          while (lastTouched.firstChild) lastTouched.removeChild(lastTouched.firstChild)
          lastTouched.appendChild(doc.createTextNode(replacement))
        }
        paragraphText = textNodes.map((node) => node.textContent ?? '').join('')
        // 替换文本本身可能包含 find；下一轮从本次替换之后继续找，避免无限命中自己。
        searchFrom = start + replacement.length
        changed++
        total++
        if (!all) break
      }
      if (!all && changed) break
    }
    if (changed) setZipText(entries, partName, serializeXml(doc))
    if (!all && total) break
  }
  return total
}
