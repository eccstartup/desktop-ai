import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument, degrees } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type {
  DocumentBlock,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentReadOptions
} from '../../shared/documents'
import {
  MAX_BLOCKS,
  MAX_PAGES,
  atomicWrite,
  errorMessage,
  extensionOf,
  joinTextParts,
  requireRegularFile,
  stemOf
} from './util'

interface TextLine {
  y: number
  x: number
  height: number
  text: string
}

function extractLines(items: Array<Record<string, unknown>>): TextLine[] {
  const lines: TextLine[] = []
  for (const item of items) {
    if (typeof item['str'] !== 'string') continue
    const text = item['str'].replace(/\s+/g, ' ').trim()
    if (!text) continue
    const transform = Array.isArray(item['transform']) ? (item['transform'] as number[]) : []
    const height = Math.hypot(transform[2] ?? 0, transform[3] ?? 0) || Math.abs(transform[3] ?? 0) || 10
    lines.push({
      x: Number(transform[4] ?? 0),
      y: Number(transform[5] ?? 0),
      height,
      text
    })
  }
  lines.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 2) return b.y - a.y
    return a.x - b.x
  })
  const grouped: TextLine[] = []
  for (const line of lines) {
    const last = grouped[grouped.length - 1]
    if (last && Math.abs(last.y - line.y) <= Math.max(1.5, Math.min(last.height, line.height) * 0.35)) {
      last.text = joinTextParts([last.text, line.text])
      last.height = Math.max(last.height, line.height)
      last.y = (last.y + line.y) / 2
    } else {
      grouped.push({ ...line })
    }
  }
  return grouped
}

function linesToParagraphs(lines: TextLine[]): string[] {
  const paragraphs: string[] = []
  let current: string[] = []
  let previous: TextLine | null = null
  const heights = lines.map((line) => line.height).filter((height) => height > 0).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)] ?? 10
  for (const line of lines) {
    if (previous) {
      const gap = previous.y - line.y
      if (gap > Math.max(median * 1.9, 16)) {
        if (current.length) paragraphs.push(current.join('\n'))
        current = []
      }
    }
    current.push(line.text)
    previous = line
  }
  if (current.length) paragraphs.push(current.join('\n'))
  return paragraphs
}

interface PdfOutlineReader {
  getDestination(name: string): Promise<unknown>
  getPageIndex(ref: unknown): Promise<number>
}

async function outlineFor(
  pdf: PdfOutlineReader,
  items: unknown[],
  level = 1,
  out: DocumentOutlineItem[] = []
): Promise<DocumentOutlineItem[]> {
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as {
      title?: unknown
      dest?: unknown
      items?: unknown[]
    }
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    let page: number | undefined
    try {
      let destination = item.dest
      if (typeof destination === 'string') destination = await pdf.getDestination(destination)
      if (Array.isArray(destination) && destination[0]) {
        const index = await pdf.getPageIndex(destination[0])
        page = index + 1
      }
    } catch {
      /* 目录目标无效时仍保留标题 */
    }
    if (title) {
      out.push({ title, level, ...(page ? { page } : {}) })
      if (out.length >= 300) return out
    }
    if (Array.isArray(item.items) && item.items.length) {
      await outlineFor(pdf, item.items, level + 1, out)
      if (out.length >= 300) return out
    }
  }
  return out
}

export async function readPdfFile(
  filePath: string,
  opts: DocumentReadOptions = {}
): Promise<{
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  text: string
  title?: string
  metadata: Record<string, string | number | boolean>
  truncated: boolean
  warning?: string
}> {
  requireRegularFile(filePath)
  const data = new Uint8Array(fs.readFileSync(filePath))
  const task = getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0
  })
  try {
    let pdf: Awaited<typeof task.promise>
    try {
      pdf = await task.promise
    } catch (err) {
      const message = errorMessage(err)
      if (/password/i.test(message)) throw new Error('PDF 已加密，需要密码；内置 PDF 解析器暂不支持密码 PDF')
      throw new Error(`PDF 无法打开：${message}`)
    }
    const totalPages = pdf.numPages
    const requested = opts.pages === undefined
      ? undefined
      : (Array.isArray(opts.pages) ? opts.pages : [opts.pages])
    const numbers = requested
      ? [...new Set(requested)].filter((n) => Number.isInteger(n) && n >= 1 && n <= totalPages).sort((a, b) => a - b)
      : Array.from({ length: Math.min(totalPages, Math.max(1, Math.min(MAX_PAGES, opts.maxPages ?? MAX_PAGES))) }, (_, index) => index + 1)
    if (!numbers.length) throw new Error(`没有有效页码；这份 PDF 共 ${totalPages} 页`)
    const maxBlocks = Math.max(30, Math.min(MAX_BLOCKS, opts.maxBlocks ?? MAX_BLOCKS))
    const pages: DocumentPage[] = []
    let truncated = numbers.length < totalPages || totalPages > numbers[numbers.length - 1]!
    let emptyPages = 0
    for (const number of numbers) {
      if (pages.length >= MAX_PAGES) {
        truncated = true
        break
      }
      const page = await pdf.getPage(number)
      const viewport = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const lines = extractLines(content.items as unknown as Array<Record<string, unknown>>)
      const paragraphs = linesToParagraphs(lines)
      const blocks: DocumentBlock[] = []
      for (const paragraph of paragraphs) {
        blocks.push({ type: 'paragraph', text: paragraph })
        if (blocks.length >= maxBlocks) break
      }
      if (!blocks.length) {
        emptyPages++
        blocks.push({ type: 'note', text: '本页没有可提取的文字，可能是扫描件或纯图片；内置 PDF 解析器不做 OCR。' })
      }
      pages.push({
        index: pages.length + 1,
        label: `第 ${number} 页`,
        kind: 'page',
        blocks,
        width: Math.round(viewport.width),
        height: Math.round(viewport.height)
      })
      if (blocks.length >= maxBlocks) truncated = true
    }
    const metadataInfo = await pdf.getMetadata().catch(() => null)
    const info = (metadataInfo?.info ?? {}) as Record<string, unknown>
    const metadata: Record<string, string | number | boolean> = { pages: totalPages }
    for (const key of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
      const value = info[key]
      if (typeof value === 'string' && value.trim()) metadata[key] = value.trim().slice(0, 1000)
    }
    let outline: DocumentOutlineItem[] = []
    try {
      const rawOutline = await pdf.getOutline()
      if (rawOutline) outline = await outlineFor(pdf, rawOutline)
    } catch {
      /* 目录损坏不影响正文 */
    }
    const title =
      (typeof metadata['Title'] === 'string' && metadata['Title']) ||
      outline[0]?.title ||
      stemOf(filePath)
    const text = pages
      .map((page) => `[${page.label}]\n${page.blocks.map((block) => (block.type === 'paragraph' || block.type === 'note' ? block.text : '')).join('\n\n')}`)
      .join('\n\n')
    const warning = emptyPages
      ? `${emptyPages} 页没有文字层；扫描件需要 OCR 或对应能力包`
      : truncated
        ? 'PDF 较长，只读取了选定的部分页面'
        : undefined
    return {
      pages,
      outline,
      text,
      title,
      metadata,
      truncated,
      ...(warning ? { warning } : {})
    }
  } finally {
    await task.destroy().catch(() => undefined)
  }
}

function parsePageSelection(value: unknown, total: number, label: string): number[] {
  const raw: unknown[] = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
  const pages = new Set<number>()
  for (const item of raw) {
    if (typeof item === 'number') {
      pages.add(item)
      continue
    }
    if (typeof item === 'string') {
      for (const part of item.split(',')) {
        const token = part.trim()
        const range = token.match(/^(\d+)\s*[-–]\s*(\d+)$/)
        if (range) {
          const start = Number(range[1])
          const end = Number(range[2])
          if (end < start) throw new Error(`${label}范围无效：${token}`)
          for (let page = start; page <= end; page++) pages.add(page)
        } else if (/^\d+$/.test(token)) {
          pages.add(Number(token))
        } else if (token) {
          throw new Error(`${label}格式不对：${token}（示例 1,3-5）`)
        }
      }
    }
  }
  if (!pages.size) throw new Error(`需要 ${label}`)
  const list = [...pages].sort((a, b) => a - b)
  const invalid = list.filter((page) => !Number.isInteger(page) || page < 1 || page > total)
  if (invalid.length) throw new Error(`${label}超出范围：${invalid.join(', ')}（共 ${total} 页）`)
  return list
}

async function loadPdf(filePath: string): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(fs.readFileSync(filePath), { updateMetadata: false })
  } catch (err) {
    const message = errorMessage(err)
    if (/encrypt/i.test(message)) throw new Error('PDF 已加密，内置编辑器不能修改；请先解除密码或使用插件')
    throw new Error(`PDF 无法打开：${message}`)
  }
}

export async function editPdf(
  req: DocumentEditRequest,
  ctx: { beforeWrite?: (target: string, operation: string) => void } = {}
): Promise<DocumentEditResult> {
  try {
    requireRegularFile(req.path)
    const operation = req.operation
    const outputArg = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : ''
    const target = outputArg || req.path
    if (extensionOf(target) !== '.pdf') throw new Error('PDF 操作的输出文件必须是 .pdf')
    if ((operation === 'merge' || operation === 'extract') && !outputArg) {
      throw new Error(`${operation} 会生成新文件，必须指定 output`)
    }
    if (outputArg && path.resolve(outputArg) === path.resolve(req.path)) {
      throw new Error('output 不能和源 PDF 是同一个文件；需要原地修改请省略 output')
    }
    let saved: Uint8Array
    let message = ''
    let metadata: Record<string, string | number | boolean> = {}
    if (operation === 'merge') {
      const sources = Array.isArray(req.sources) ? req.sources : []
      if (!sources.length) throw new Error('merge 需要 sources（要合并进来的 PDF 路径数组）')
      const out = await loadPdf(req.path)
      let added = 0
      for (const entry of sources) {
        if (typeof entry !== 'string' || !entry.trim()) continue
        const extraPath = path.resolve(entry.trim())
        if (extraPath === path.resolve(req.path)) throw new Error('不能把 PDF 合并到自身')
        requireRegularFile(extraPath)
        const extra = await loadPdf(extraPath)
        const copied = await out.copyPages(extra, extra.getPageIndices())
        for (const page of copied) {
          out.addPage(page)
          added++
        }
      }
      if (!added) throw new Error('sources 里没有有效 PDF')
      saved = await out.save()
      message = `合并了 ${sources.length} 个 PDF，共增加 ${added} 页`
      metadata = { pages: out.getPageCount() }
    } else if (operation === 'extract') {
      const pdf = await loadPdf(req.path)
      const pages = parsePageSelection(req.pages, pdf.getPageCount(), 'pages')
      const out = await PDFDocument.create()
      const copied = await out.copyPages(pdf, pages.map((page) => page - 1))
      for (const page of copied) out.addPage(page)
      saved = await out.save()
      message = `提取了 ${pages.length} 页`
      metadata = { pages: out.getPageCount() }
    } else {
      const pdf = await loadPdf(req.path)
      const total = pdf.getPageCount()
      if (operation === 'delete_pages') {
        const pages = parsePageSelection(req.pages, total, 'pages')
        if (pages.length >= total) throw new Error('不能删除全部页面')
        for (const page of pages.slice().reverse()) pdf.removePage(page - 1)
        message = `删除了 ${pages.length} 页`
        metadata = { pages: pdf.getPageCount() }
      } else if (operation === 'rotate') {
        const pages = req.pages === undefined ? Array.from({ length: total }, (_, index) => index + 1) : parsePageSelection(req.pages, total, 'pages')
        const delta = Number(req.degrees)
        if (![90, 180, 270, -90, -180, -270].includes(delta)) throw new Error('degrees 只能是 ±90 / ±180 / ±270')
        for (const pageNumber of pages) {
          const page = pdf.getPage(pageNumber - 1)
          const next = (((page.getRotation().angle + delta) % 360) + 360) % 360
          page.setRotation(degrees(next))
        }
        message = `旋转了 ${pages.length} 页（${delta}°）`
      } else if (operation === 'set_metadata') {
        const fields: Array<[string, 'setTitle' | 'setAuthor' | 'setSubject' | 'setKeywords' | 'setCreator' | 'setProducer']> = [
          ['title', 'setTitle'],
          ['author', 'setAuthor'],
          ['subject', 'setSubject'],
          ['keywords', 'setKeywords'],
          ['creator', 'setCreator'],
          ['producer', 'setProducer']
        ]
        let count = 0
        const setterMap = pdf as unknown as Record<string, (value: string) => void>
        for (const [key, setter] of fields) {
          if (typeof req[key] !== 'string') continue
          setterMap[setter]!(String(req[key]).slice(0, 2000))
          count++
        }
        if (!count) throw new Error('set_metadata 至少需要 title / author / subject / keywords / creator / producer 之一')
        message = `更新了 ${count} 项 PDF 元数据`
      } else {
        throw new Error(`PDF 不支持操作 ${operation}`)
      }
      saved = await pdf.save()
    }
    ctx.beforeWrite?.(target, operation)
    atomicWrite(target, saved)
    return { ok: true, path: target, message, metadata }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
