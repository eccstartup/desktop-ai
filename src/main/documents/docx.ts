import fs from 'node:fs'
import path from 'node:path'
import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun
} from 'docx'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import type {
  DocumentBlock,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentTextRun
} from '../../shared/documents'
import { parseMarkdownStructure } from './markdown'
import {
  MAX_BLOCKS,
  MAX_IMAGES,
  atomicWrite,
  attrLocal,
  blockCount,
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
  serializeXml,
  setZipText,
  stemOf,
  writeZip,
  zipText,
  type ZipEntries
} from './util'

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

interface WordStyleInfo {
  name?: string
  outlineLevel?: number
}

function readStyles(entries: ZipEntries): Map<string, WordStyleInfo> {
  const out = new Map<string, WordStyleInfo>()
  const xml = zipText(entries, 'word/styles.xml')
  if (!xml) return out
  try {
    const doc = parseXml(xml)
    for (const style of descendants(doc, 'style')) {
      const id = attrLocal(style, 'styleId')
      if (!id) continue
      const name = attrLocal(firstDescendant(style, 'name') ?? undefined, 'val')
      const pPr = firstDescendant(style, 'pPr')
      const outline = pPr ? attrLocal(firstDescendant(pPr, 'outlineLvl') ?? undefined, 'val') : undefined
      const parsedOutline = outline !== undefined ? Number(outline) : Number.NaN
      out.set(id, {
        ...(name ? { name } : {}),
        ...(Number.isFinite(parsedOutline) ? { outlineLevel: parsedOutline } : {})
      })
    }
  } catch {
    /* 样式损坏时仍按正文读取 */
  }
  return out
}

interface WordNumbering {
  nums: Map<string, string>
  abstractNums: Map<string, Map<number, string>>
}

function readNumbering(entries: ZipEntries): WordNumbering {
  const nums = new Map<string, string>()
  const abstractNums = new Map<string, Map<number, string>>()
  const xml = zipText(entries, 'word/numbering.xml')
  if (!xml) return { nums, abstractNums }
  try {
    const doc = parseXml(xml)
    for (const abstract of descendants(doc, 'abstractNum')) {
      const id = attrLocal(abstract, 'abstractNumId')
      if (!id) continue
      const levels = new Map<number, string>()
      for (const lvl of descendants(abstract, 'lvl')) {
        const ilvl = Number(attrLocal(lvl, 'ilvl') ?? 0)
        const format = attrLocal(firstDescendant(lvl, 'numFmt') ?? undefined, 'val') ?? 'bullet'
        levels.set(ilvl, format)
      }
      abstractNums.set(id, levels)
    }
    for (const num of descendants(doc, 'num')) {
      const numId = attrLocal(num, 'numId')
      const abstractId = attrLocal(firstDescendant(num, 'abstractNumId') ?? undefined, 'val')
      if (numId && abstractId) nums.set(numId, abstractId)
    }
  } catch {
    /* ignore */
  }
  return { nums, abstractNums }
}

function wordAttr(node: XmlElement | undefined, name: string): string | undefined {
  return attrLocal(node, name)
}

function paragraphText(paragraph: XmlElement): string {
  let out = ''
  const visit = (node: XmlElement): void => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue
      const element = child as XmlElement
      switch (element.localName) {
        case 't':
          out += element.textContent ?? ''
          break
        case 'tab':
          out += '\t'
          break
        case 'br':
        case 'cr':
          out += '\n'
          break
        case 'noBreakHyphen':
          out += '-'
          break
        default:
          visit(element)
      }
    }
  }
  visit(paragraph)
  return out
}

function runFlag(rPr: XmlElement | undefined, name: string): boolean {
  if (!rPr) return false
  const node = elements(rPr, name)[0]
  if (!node) return false
  const value = wordAttr(node, 'val')
  return value === undefined || !['0', 'false', 'off'].includes(value.toLowerCase())
}

function paragraphRuns(paragraph: XmlElement): DocumentTextRun[] {
  const runs: DocumentTextRun[] = []
  for (const run of descendants(paragraph, 'r')) {
    let owner: XmlElement | null = run.parentNode as XmlElement | null
    while (owner && owner.localName !== 'p') owner = owner.parentNode as XmlElement | null
    if (owner !== paragraph) continue
    let text = ''
    for (const node of descendants(run, 't')) text += node.textContent ?? ''
    text += '\t'.repeat(descendants(run, 'tab').length)
    text += '\n'.repeat(descendants(run, 'br').length)
    if (!text) continue
    const rPr = elements(run, 'rPr')[0]
    const bold = runFlag(rPr, 'b')
    const italic = runFlag(rPr, 'i')
    const previous = runs[runs.length - 1]
    if (
      previous &&
      Boolean(previous.bold) === bold &&
      Boolean(previous.italic) === italic
    ) {
      previous.text += text
    } else {
      runs.push({
        text,
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {})
      })
    }
  }
  return runs
}

function paragraphStyleId(paragraph: XmlElement): string | undefined {
  const pPr = elements(paragraph, 'pPr')[0]
  return pPr ? wordAttr(firstDescendant(pPr, 'pStyle') ?? undefined, 'val') : undefined
}

function headingLevel(
  paragraph: XmlElement,
  styleId: string | undefined,
  styles: Map<string, WordStyleInfo>
): number | undefined {
  const style = styleId ? styles.get(styleId) : undefined
  if (style?.outlineLevel !== undefined) return Math.max(1, Math.min(6, style.outlineLevel + 1))
  const name = style?.name ?? styleId ?? ''
  const match = name.match(/(?:heading|标题)\s*([1-9])/i) ?? name.match(/^Heading([1-9])$/i)
  if (match) return Math.max(1, Math.min(6, Number(match[1])))
  if (/^title$/i.test(name) || /^标题$/i.test(name)) return 1
  const pPr = elements(paragraph, 'pPr')[0]
  const direct = pPr ? wordAttr(firstDescendant(pPr, 'outlineLvl') ?? undefined, 'val') : undefined
  if (direct !== undefined) {
    const value = Number(direct)
    if (Number.isFinite(value)) return Math.max(1, Math.min(6, value + 1))
  }
  return undefined
}

function listInfo(
  paragraph: XmlElement,
  styleId: string | undefined,
  styles: Map<string, WordStyleInfo>,
  numbering: WordNumbering
): { ordered: boolean; level: number } | null {
  const pPr = elements(paragraph, 'pPr')[0]
  const numPr = pPr ? firstDescendant(pPr, 'numPr') : undefined
  const styleName = (styleId ? styles.get(styleId)?.name : undefined) ?? styleId ?? ''
  if (!numPr) {
    if (/list\s*bullet|列表项目符号/i.test(styleName)) return { ordered: false, level: 0 }
    if (/list\s*number|列表编号/i.test(styleName)) return { ordered: true, level: 0 }
    return null
  }
  const numId = wordAttr(firstDescendant(numPr, 'numId') ?? undefined, 'val')
  const ilvl = Math.max(0, Number(wordAttr(firstDescendant(numPr, 'ilvl') ?? undefined, 'val') ?? 0) || 0)
  const abstractId = numId ? numbering.nums.get(numId) : undefined
  const format = abstractId ? numbering.abstractNums.get(abstractId)?.get(ilvl) : undefined
  return { ordered: Boolean(format && format !== 'bullet' && format !== 'none'), level: ilvl }
}

function tableBlock(table: XmlElement): DocumentBlock {
  const rows: string[][] = []
  for (const row of elements(table, 'tr')) {
    const cells: string[] = []
    for (const cell of elements(row, 'tc')) {
      const parts = elements(cell, 'p')
        .map(paragraphText)
        .map((text) => text.trim())
        .filter(Boolean)
      cells.push(parts.join('\n'))
      if (cells.length >= 60) break
    }
    if (cells.length) rows.push(cells)
    if (rows.length >= 200) break
  }
  return { type: 'table', rows, header: rows.length > 0 }
}

function paragraphImages(paragraph: XmlElement, rels: Map<string, string>, entries: ZipEntries, budget: { left: number }): DocumentBlock[] {
  const out: DocumentBlock[] = []
  for (const blip of descendants(paragraph, 'blip')) {
    if (budget.left <= 0) break
    const embed = wordAttr(blip, 'embed')
    const target = embed ? rels.get(embed) : undefined
    if (!target) continue
    const src = imageDataUrl(entries, target)
    if (!src) continue
    const docPr = firstDescendant(paragraph, 'docPr')
    const alt = docPr ? attrLocal(docPr, 'descr') ?? attrLocal(docPr, 'name') : undefined
    out.push({ type: 'image', src, ...(alt ? { alt } : {}) })
    budget.left--
  }
  return out
}

function readDocumentPart(entries: ZipEntries): XmlElement {
  const xml = zipText(entries, 'word/document.xml')
  if (!xml) throw new Error('DOCX 缺少 word/document.xml')
  const doc = parseXml(xml)
  const body = firstDescendant(doc, 'body')
  if (!body) throw new Error('DOCX 缺少正文')
  return body
}

export function readDocxFile(
  filePath: string,
  opts: { includeImages?: boolean; maxBlocks?: number } = {}
): {
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  text: string
  title?: string
  metadata: Record<string, string | number | boolean>
  warning?: string
  truncated: boolean
} {
  requireRegularFile(filePath)
  const entries = readZip(fs.readFileSync(filePath))
  const body = readDocumentPart(entries)
  const styles = readStyles(entries)
  const numbering = readNumbering(entries)
  const rels = new Map<string, string>()
  for (const rel of relationships(entries, 'word/document.xml')) {
    if (rel.type.endsWith('/image')) rels.set(rel.id, rel.target)
  }
  const budget = { left: opts.includeImages === false ? 0 : MAX_IMAGES }
  const blocks: DocumentBlock[] = []
  const outline: DocumentOutlineItem[] = []
  const maxBlocks = Math.max(50, Math.min(MAX_BLOCKS, opts.maxBlocks ?? MAX_BLOCKS))
  let truncated = false

  for (const child of elements(body)) {
    if (blocks.length >= maxBlocks) {
      truncated = true
      break
    }
    if (child.localName === 'p') {
      const text = paragraphText(child).trim()
      const styleId = paragraphStyleId(child)
      const level = headingLevel(child, styleId, styles)
      const list = listInfo(child, styleId, styles, numbering)
      const images = paragraphImages(child, rels, entries, budget)
      if (text) {
        if (list) {
          const last = blocks[blocks.length - 1]
          const item = `${'  '.repeat(list.level)}${text}`
          if (last?.type === 'list' && last.ordered === list.ordered) last.items.push(item)
          else blocks.push({ type: 'list', ordered: list.ordered, items: [item] })
        } else if (level) {
          blocks.push({ type: 'heading', level, text })
          if (level <= 3) outline.push({ title: text, level, page: 1 })
        } else {
          const runs = paragraphRuns(child)
          const formatted = runs.some((run) => run.bold || run.italic)
          blocks.push({
            type: 'paragraph',
            text,
            ...(formatted && runs.length ? { runs } : {})
          })
        }
      }
      blocks.push(...images)
      continue
    }
    if (child.localName === 'tbl') {
      const block = tableBlock(child)
      if (block.type === 'table' && block.rows.length) blocks.push(block)
      continue
    }
  }

  const core = coreProperties(entries)
  const title =
    core.title ??
    outline.find((item) => item.level === 1)?.title ??
    blocks.find((block) => block.type === 'heading')?.text ??
    stemOf(filePath)
  const page: DocumentPage = { index: 1, label: '正文', kind: 'document', blocks }
  const text = blocks
    .map((block) => {
      if (block.type === 'heading') return `${'#'.repeat(block.level)} ${block.text}`
      if (block.type === 'paragraph') return block.text
      if (block.type === 'list') return block.items.map((item) => `- ${item.trim()}`).join('\n')
      if (block.type === 'table') return block.rows.map((row) => row.join(' | ')).join('\n')
      if (block.type === 'image') return block.alt ? `[图片：${block.alt}]` : '[图片]'
      if (block.type === 'note') return `备注：${block.text}`
      return block.type === 'quote' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n\n')
  return {
    pages: [page],
    outline,
    text,
    title,
    metadata: { ...core, paragraphs: blocks.filter((block) => block.type === 'paragraph').length, tables: blocks.filter((block) => block.type === 'table').length },
    truncated,
    ...(truncated ? { warning: `文档较长，只解析了前 ${blocks.length} 个内容块` } : {})
  }
}

function headingStyleId(entries: ZipEntries, level: number): string {
  const styles = readStyles(entries)
  for (const [id, info] of styles) {
    const name = info.name ?? ''
    if (
      info.outlineLevel === level - 1 ||
      new RegExp(`^(?:heading|标题)\\s*${level}$`, 'i').test(name)
    ) {
      return id
    }
  }
  return `Heading${level}`
}

function appendParagraphXml(
  doc: XmlDocument,
  body: XmlElement,
  text: string,
  level?: number,
  styleId?: string
): void {
  const paragraph = doc.createElementNS(W_NS, 'w:p')
  if (level) {
    const pPr = doc.createElementNS(W_NS, 'w:pPr')
    const style = doc.createElementNS(W_NS, 'w:pStyle')
    style.setAttribute('w:val', styleId ?? `Heading${level}`)
    pPr.appendChild(style)
    paragraph.appendChild(pPr)
  }
  const run = doc.createElementNS(W_NS, 'w:r')
  const node = doc.createElementNS(W_NS, 'w:t')
  node.setAttribute('xml:space', 'preserve')
  node.appendChild(doc.createTextNode(text))
  run.appendChild(node)
  paragraph.appendChild(run)
  const sect = elements(body, 'sectPr')[0]
  if (sect) body.insertBefore(paragraph, sect)
  else body.appendChild(paragraph)
}

export function editDocx(req: DocumentEditRequest, ctx: { beforeWrite?: (target: string, operation: string) => void } = {}): DocumentEditResult {
  try {
    const target = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : req.path
    if (path.resolve(target) !== path.resolve(req.path) && extensionOf(target) !== '.docx') {
      throw new Error('编辑 DOCX 时输出文件必须是 .docx')
    }
    const entries = readZip(fs.readFileSync(req.path))
    let changed = 0
    let message = ''
    if (req.operation === 'replace_text') {
      const find = String(req.find ?? '')
      const replacement = String(req.replace ?? '')
      if (!find) throw new Error('find 不能为空')
      changed = replaceTextInXmlParts(
        entries,
        (zip) =>
          Object.keys(zip).filter((name) =>
            /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name)
          ),
        't',
        find,
        replacement,
        req.all !== false
      )
      if (!changed) return { ok: true, path: target, changed: 0, message: '没有匹配到要修改的文本' }
      message = `替换了 ${changed} 处文本`
    } else if (req.operation === 'append_paragraph' || req.operation === 'append_heading') {
      const text = String(req.text ?? '').trim()
      if (!text) throw new Error('text 不能为空')
      const body = readDocumentPart(entries)
      const doc = body.ownerDocument
      if (!doc) throw new Error('DOCX 正文没有所属文档')
      const rawLevel = req.operation === 'append_heading' ? Number(req.level ?? 1) : 0
      const level = rawLevel ? Math.max(1, Math.min(6, rawLevel)) : 0
      const styleId = level ? headingStyleId(entries, level) : undefined
      for (const line of text.split(/\n+/).map((item) => item.trim()).filter(Boolean)) {
        appendParagraphXml(doc, body, line, level || undefined, styleId)
        changed++
      }
      const docXml = serializeXml(doc)
      setZipText(entries, 'word/document.xml', docXml)
      message = `追加了 ${changed} 个段落`
    } else {
      throw new Error(`DOCX 不支持操作 ${req.operation}`)
    }
    ctx.beforeWrite?.(target, req.operation)
    atomicWrite(target, writeZip(entries))
    return { ok: true, path: target, changed, message }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

function docxChildren(blocks: DocumentBlock[], title?: string): Array<Paragraph | Table> {
  const children: Array<Paragraph | Table> = []
  if (title) {
    children.push(
      new Paragraph({
        text: title,
        heading: HeadingLevel.TITLE,
        alignment: AlignmentType.CENTER
      })
    )
  }
  for (const block of blocks) {
    if (block.type === 'heading') {
      const map = {
        1: HeadingLevel.HEADING_1,
        2: HeadingLevel.HEADING_2,
        3: HeadingLevel.HEADING_3,
        4: HeadingLevel.HEADING_4,
        5: HeadingLevel.HEADING_5,
        6: HeadingLevel.HEADING_6
      } as const
      children.push(new Paragraph({ text: block.text, heading: map[block.level as keyof typeof map] ?? HeadingLevel.HEADING_1 }))
    } else if (block.type === 'paragraph') {
      children.push(
        new Paragraph({
          children: block.runs?.length
            ? block.runs.map(
                (run) =>
                  new TextRun({
                    text: run.text,
                    ...(run.bold ? { bold: true } : {}),
                    ...(run.italic ? { italics: true } : {}),
                    ...(run.code ? { font: 'Courier New' } : {}),
                    ...(run.href ? { color: '0563C1' } : {})
                  })
              )
            : [new TextRun(block.text)]
        })
      )
    } else if (block.type === 'list') {
      block.items.forEach((item, index) => {
        children.push(
          new Paragraph({
            text: block.ordered ? `${index + 1}. ${item.trim()}` : item.trim(),
            ...(block.ordered ? {} : { bullet: { level: 0 } })
          })
        )
      })
    } else if (block.type === 'quote') {
      children.push(
        new Paragraph({ children: [new TextRun(block.text)], indent: { left: 720 }, alignment: AlignmentType.LEFT })
      )
    } else if (block.type === 'code') {
      children.push(new Paragraph({ children: [new TextRun({ text: block.text, font: 'Courier New', size: 20 })] }))
    } else if (block.type === 'table' && block.rows.length) {
      const width = Math.max(...block.rows.map((row) => row.length), 1)
      children.push(
        new Table({
          rows: block.rows.map(
            (row) =>
              new TableRow({
                children: Array.from({ length: width }, (_, index) =>
                  new TableCell({ children: [new Paragraph(row[index] ?? '')] })
                )
              })
          )
        })
      )
    }
  }
  return children
}

export async function createDocxFile(req: DocumentCreateRequest): Promise<DocumentEditResult> {
  try {
    const target = path.resolve(req.path)
    if (fs.existsSync(target)) throw new Error(`文件已存在：${target}`)
    const structure = parseMarkdownStructure(String(req.content ?? ''))
    const doc = new Document({
      sections: [{ children: docxChildren(structure.blocks, req.title?.trim() || undefined) }]
    })
    const buffer = await Packer.toBuffer(doc)
    atomicWrite(target, buffer)
    return {
      ok: true,
      path: target,
      message: `已创建 ${path.basename(target)}（${blockCount([{ index: 1, label: '', kind: 'document', blocks: structure.blocks }])} 个内容块）`,
      ...(structure.blocks.some((block) => block.type === 'image')
        ? { warning: '图片链接未下载，DOCX 中只保留了文字内容' }
        : {})
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
