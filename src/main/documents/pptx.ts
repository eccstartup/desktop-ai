import fs from 'node:fs'
import path from 'node:path'
import PptxGenJS from 'pptxgenjs'
import type { Element as XmlElement } from '@xmldom/xmldom'
import type {
  DocumentBlock,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentReadOptions
} from '../../shared/documents'
import { parseMarkdownStructure } from './markdown'
import {
  MAX_BLOCKS,
  MAX_IMAGES,
  MAX_PAGES,
  atomicWrite,
  attrLocal,
  coreProperties,
  descendants,
  elements,
  errorMessage,
  extensionOf,
  firstDescendant,
  imageDataUrl,
  parseXml,
  readZip,
  relationships,
  replaceTextInXmlParts,
  requireRegularFile,
  stemOf,
  writeZip,
  zipText,
  type ZipEntries
} from './util'

export function slidePaths(entries: ZipEntries): string[] {
  const rels = new Map(relationships(entries, 'ppt/presentation.xml').map((rel) => [rel.id, rel.target]))
  const xml = zipText(entries, 'ppt/presentation.xml')
  if (xml) {
    try {
      const doc = parseXml(xml)
      const ids = descendants(doc, 'sldId')
        .map((node) => attrLocal(node, 'id'))
        .filter((id): id is string => Boolean(id))
      const ordered = ids.map((id) => rels.get(id)).filter((target): target is string => Boolean(target))
      if (ordered.length) return ordered
    } catch {
      /* 回退到按文件名排序 */
    }
  }
  return Object.keys(entries)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0))
}

function paragraphTexts(node: XmlElement): Array<{ text: string; level: number }> {
  const out: Array<{ text: string; level: number }> = []
  for (const paragraph of descendants(node, 'p')) {
    // 只取最近一层 txBody 就是当前节点的段落，避免嵌套文本框重复计算。
    let ancestor: XmlElement | null = paragraph.parentNode as XmlElement | null
    let owner: XmlElement | null = null
    while (ancestor) {
      if (ancestor.localName === 'txBody') {
        owner = ancestor
        break
      }
      ancestor = ancestor.parentNode as XmlElement | null
    }
    if (owner !== node) continue
    const text = descendants(paragraph, 't')
      .map((item) => item.textContent ?? '')
      .join('')
      .trim()
    if (!text) continue
    const pPr = elements(paragraph, 'pPr')[0]
    const level = Math.max(0, Number(attrLocal(pPr, 'lvl') ?? 0) || 0)
    out.push({ text, level })
  }
  return out
}

function shapeIsTitle(shape: XmlElement): boolean {
  const ph = firstDescendant(shape, 'ph')
  const type = ph ? attrLocal(ph, 'type') : undefined
  return type === 'title' || type === 'ctrTitle'
}

function tableFromGraphic(graphicFrame: XmlElement): DocumentBlock | null {
  const table = firstDescendant(graphicFrame, 'tbl')
  if (!table) return null
  const rows: string[][] = []
  for (const row of elements(table, 'tr')) {
    const cells = elements(row, 'tc').map((cell) =>
      descendants(cell, 't')
        .map((item) => item.textContent ?? '')
        .join('')
        .trim()
    )
    if (cells.length) rows.push(cells)
    if (rows.length >= 200) break
  }
  if (!rows.length) return null
  return { type: 'table', rows, header: true }
}

function readNotes(
  entries: ZipEntries,
  slidePath: string,
  slideRels: Array<{ id: string; type: string; target: string }>
): string[] {
  const target = slideRels.find((rel) => rel.type.endsWith('/notesSlide'))?.target
  const xml = target ? zipText(entries, target) : undefined
  if (!xml) return []
  try {
    const doc = parseXml(xml)
    const shapes = descendants(doc, 'sp')
    const bodyShapes = shapes.filter((shape) => {
      const ph = firstDescendant(shape, 'ph')
      return ph && ['body', 'notes'].includes(attrLocal(ph, 'type') ?? '')
    })
    const chosen = bodyShapes.length ? bodyShapes : shapes
    const lines = chosen.flatMap((shape) => {
      const txBody = firstDescendant(shape, 'txBody')
      return txBody ? paragraphTexts(txBody).map((item) => item.text) : []
    })
    return lines.filter((line) => !/^\d+$/.test(line))
  } catch {
    return []
  }
}

export function readPptxFile(
  filePath: string,
  opts: DocumentReadOptions = {}
): {
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  text: string
  title?: string
  metadata: Record<string, string | number | boolean>
  truncated: boolean
  warning?: string
} {
  requireRegularFile(filePath)
  const entries = readZip(fs.readFileSync(filePath))
  const allSlides = slidePaths(entries)
  if (!allSlides.length) throw new Error('PPTX 中没有找到幻灯片')
  const selectedNumbers = opts.pages === undefined
    ? undefined
    : (Array.isArray(opts.pages) ? opts.pages : [opts.pages])
  const selected = allSlides
    .map((slidePath, index) => ({ slidePath, number: index + 1 }))
    .filter((item) => !selectedNumbers || selectedNumbers.includes(item.number))
    .slice(0, Math.max(1, Math.min(MAX_PAGES, opts.maxPages ?? MAX_PAGES)))
  const maxBlocks = Math.max(30, Math.min(MAX_BLOCKS, opts.maxBlocks ?? MAX_BLOCKS))
  const imageBudget = { left: opts.includeImages === false ? 0 : MAX_IMAGES }
  const pages: DocumentPage[] = []
  const outline: DocumentOutlineItem[] = []
  let truncated = allSlides.length > selected.length

  for (const item of selected) {
    const xml = zipText(entries, item.slidePath)
    if (!xml) continue
    const doc = parseXml(xml)
    const slideRels = relationships(entries, item.slidePath)
    const rels = new Map(slideRels.map((rel) => [rel.id, rel.target]))
    const spTree = firstDescendant(doc, 'spTree')
    const blocks: DocumentBlock[] = []
    let title = ''
    if (spTree) {
      const visit = (container: XmlElement): void => {
        for (const child of elements(container)) {
          if (blocks.length >= maxBlocks) return
          if (child.localName === 'sp') {
            const txBody = firstDescendant(child, 'txBody')
            const texts = txBody ? paragraphTexts(txBody) : []
            if (shapeIsTitle(child)) {
              title = texts.map((entry) => entry.text).join(' ').trim()
              continue
            }
            for (const entry of texts) {
              blocks.push({
                type: 'paragraph',
                text: `${'  '.repeat(entry.level)}${entry.text}`
              })
              if (blocks.length >= maxBlocks) break
            }
          } else if (child.localName === 'pic') {
            if (imageBudget.left > 0) {
              const blip = firstDescendant(child, 'blip')
              const embed = blip ? attrLocal(blip, 'embed') : undefined
              const target = embed ? rels.get(embed) : undefined
              const src = target ? imageDataUrl(entries, target) : undefined
              if (src) {
                const docPr = firstDescendant(child, 'docPr')
                const alt = docPr ? attrLocal(docPr, 'descr') ?? attrLocal(docPr, 'name') : undefined
                blocks.push({ type: 'image', src, ...(alt ? { alt } : {}) })
                imageBudget.left--
              }
            }
          } else if (child.localName === 'graphicFrame') {
            const table = tableFromGraphic(child)
            if (table) blocks.push(table)
          } else if (child.localName === 'grpSp') {
            visit(child)
          }
        }
      }
      visit(spTree)
    }
    // 有些工具生成的 PPTX 不给标题框加 title 占位符；此时把第一个文本框作为标题，
    // 让目录仍然有意义，而不是只剩「幻灯片 N」。
    if (!title && blocks[0]?.type === 'paragraph') {
      title = blocks[0].text.trim()
      blocks.shift()
    }
    for (const note of readNotes(entries, item.slidePath, slideRels)) {
      blocks.push({ type: 'note', text: note })
    }
    const heading: DocumentBlock = {
      type: 'heading',
      level: 1,
      text: title || `幻灯片 ${item.number}`
    }
    const pageBlocks = [heading, ...blocks]
    if (blocks.length >= maxBlocks) truncated = true
    const page: DocumentPage = {
      index: pages.length + 1,
      label: `幻灯片 ${item.number}`,
      kind: 'slide',
      blocks: pageBlocks
    }
    pages.push(page)
    outline.push({ title: heading.text, level: 1, page: page.index })
  }
  const core = coreProperties(entries)
  const title = core.title ?? outline[0]?.title ?? stemOf(filePath)
  const text = pages
    .flatMap((page) => [
      `[${page.label}]`,
      ...page.blocks.map((block) => {
        if (block.type === 'heading') return block.text
        if (block.type === 'paragraph' || block.type === 'quote' || block.type === 'note') return block.text
        if (block.type === 'table') return block.rows.map((row) => row.join(' | ')).join('\n')
        if (block.type === 'list') return block.items.join('\n')
        if (block.type === 'image') return '[图片]'
        return ''
      })
    ])
    .filter(Boolean)
    .join('\n\n')
  return {
    pages,
    outline,
    text,
    title,
    metadata: { ...core, slides: allSlides.length },
    truncated,
    ...(truncated ? { warning: '演示文稿较长，只解析了部分幻灯片 / 内容块' } : {})
  }
}

export function editPptx(req: DocumentEditRequest, ctx: { beforeWrite?: (target: string, operation: string) => void } = {}): DocumentEditResult {
  try {
    const target = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : req.path
    if (path.resolve(target) !== path.resolve(req.path) && extensionOf(target) !== '.pptx') {
      throw new Error('编辑 PPTX 时输出文件必须是 .pptx')
    }
    if (req.operation !== 'replace_text') throw new Error(`PPTX 不支持操作 ${req.operation}`)
    const find = String(req.find ?? '')
    const replacement = String(req.replace ?? '')
    if (!find) throw new Error('find 不能为空')
    const entries = readZip(fs.readFileSync(req.path))
    const changed = replaceTextInXmlParts(
      entries,
      (zip) => Object.keys(zip).filter((name) => /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(name)),
      't',
      find,
      replacement,
      req.all !== false
    )
    if (!changed) return { ok: true, path: target, changed: 0, message: '没有匹配到要修改的文本' }
    ctx.beforeWrite?.(target, req.operation)
    atomicWrite(target, writeZip(entries))
    return { ok: true, path: target, changed, message: `替换了 ${changed} 处文本` }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

interface SlideDraft {
  title: string
  bullets: string[]
  tables: string[][][]
}

function draftSlides(content: string, fallbackTitle: string): SlideDraft[] {
  const structure = parseMarkdownStructure(content)
  const slides: SlideDraft[] = []
  let current: SlideDraft | null = null
  const ensure = (): SlideDraft => {
    if (!current) {
      current = { title: fallbackTitle, bullets: [], tables: [] }
      slides.push(current)
    }
    return current
  }
  for (const block of structure.blocks) {
    if (block.type === 'heading') {
      if (block.level <= 2) {
        current = { title: block.text, bullets: [], tables: [] }
        slides.push(current)
      } else {
        ensure().bullets.push(block.text)
      }
      continue
    }
    if (block.type === 'table') {
      ensure().tables.push(block.rows)
      continue
    }
    if (block.type === 'image') continue
    const slide = ensure()
    if (block.type === 'list') slide.bullets.push(...block.items.map((item) => item.trim()))
    else if (block.type === 'paragraph' || block.type === 'quote' || block.type === 'note') {
      if (block.text.trim()) slide.bullets.push(block.text.trim())
    } else if (block.type === 'code') {
      slide.bullets.push(...block.text.split('\n').filter(Boolean).slice(0, 20))
    }
  }
  return slides.filter((slide) => slide.title || slide.bullets.length || slide.tables.length)
}

export async function createPptxFile(req: DocumentCreateRequest): Promise<DocumentEditResult> {
  try {
    const target = path.resolve(req.path)
    if (fs.existsSync(target)) throw new Error(`文件已存在：${target}`)
    const fallbackTitle = req.title?.trim() || stemOf(target)
    const decks = draftSlides(String(req.content ?? ''), fallbackTitle)
    if (!decks.length) {
      decks.push({ title: fallbackTitle, bullets: [], tables: [] })
    }
    const pptx = new PptxGenJS()
    pptx.layout = 'LAYOUT_WIDE'
    pptx.title = fallbackTitle
    for (const deck of decks.slice(0, 80)) {
      const slide = pptx.addSlide()
      slide.addText(deck.title || fallbackTitle, {
        x: 0.5,
        y: 0.35,
        w: 9,
        h: 0.8,
        fontSize: 28,
        bold: true,
        color: '1F2937',
        margin: 0,
        valign: 'middle'
      })
      let top = 1.35
      if (deck.bullets.length) {
        const text = deck.bullets.slice(0, 30).map((item) => ({
          text: item,
          options: { bullet: { indent: 18 }, breakLine: true }
        }))
        const tableCount = Math.min(deck.tables.length, 2)
        slide.addText(text, {
          x: 0.65,
          y: top,
          w: 8.9,
          h: tableCount ? 3.1 : 5.1,
          fontSize: 16,
          color: '374151',
          valign: 'top',
          margin: 2,
          fit: 'shrink'
        })
        top += 3.2
      }
      for (const rows of deck.tables.slice(0, 2)) {
        if (!rows.length) continue
        const height = Math.min(2.2, Math.max(0.6, rows.length * 0.32))
        slide.addTable(rows.slice(0, 8).map((row) => row.slice(0, 8).map((text) => ({ text }))), {
          x: 0.65,
          y: top,
          w: 8.9,
          h: height,
          fontSize: 10,
          color: '374151',
          border: { pt: 1, color: 'D1D5DB' },
          autoPage: false
        })
        top += height + 0.15
      }
    }
    const output = await pptx.write({ outputType: 'nodebuffer' })
    atomicWrite(target, output as Uint8Array)
    return { ok: true, path: target, message: `已创建 ${path.basename(target)}（${decks.length} 张幻灯片）` }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
