import fs from 'node:fs'
import path from 'node:path'
import MarkdownIt from 'markdown-it'
import type {
  DocumentBlock,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentTextRun
} from '../../shared/documents'
import {
  MAX_IMAGES,
  MAX_TEXT_BYTES,
  MAX_TEXT_CHARS,
  atomicWrite,
  clipText,
  errorMessage,
  extensionOf,
  normalizeLineEndings,
  requireRegularFile,
  stemOf
} from './util'

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false })

export interface MarkdownStructure {
  blocks: DocumentBlock[]
  outline: DocumentOutlineItem[]
}

function inlineImages(token: { children?: unknown[] | null }): DocumentBlock[] {
  const images: DocumentBlock[] = []
  for (const raw of token.children ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const child = raw as { type?: unknown; attrGet?: (name: string) => string | number | null }
    if (child.type !== 'image') continue
    const src = String(child.attrGet?.('src') ?? '')
    const alt = String(child.attrGet?.('alt') ?? '')
    if (!src) continue
    images.push({ type: 'image', src, alt: alt || undefined })
    if (images.length >= MAX_IMAGES) break
  }
  return images
}

interface InlineChild {
  type?: unknown
  content?: unknown
  attrGet?: (name: string) => string | number | null
}

/** 把内联 token 变成不带 Markdown 标记的文本和可选样式；供 Office 创建 / 目录使用。 */
function inlineRuns(token: { children?: unknown[] | null }): DocumentTextRun[] {
  const runs: DocumentTextRun[] = []
  let bold = 0
  let italic = 0
  const links: string[] = []
  const push = (text: string, code = false): void => {
    if (!text) return
    const href = links[links.length - 1]
    const next: DocumentTextRun = {
      text,
      ...(bold > 0 ? { bold: true } : {}),
      ...(italic > 0 ? { italic: true } : {}),
      ...(code ? { code: true } : {}),
      ...(href ? { href } : {})
    }
    const previous = runs[runs.length - 1]
    if (
      previous &&
      Boolean(previous.bold) === Boolean(next.bold) &&
      Boolean(previous.italic) === Boolean(next.italic) &&
      Boolean(previous.code) === Boolean(next.code) &&
      (previous.href ?? '') === (next.href ?? '')
    ) {
      previous.text += next.text
    } else runs.push(next)
  }
  for (const raw of token.children ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const child = raw as InlineChild
    switch (child.type) {
      case 'text':
        push(String(child.content ?? ''))
        break
      case 'code_inline':
        push(String(child.content ?? ''), true)
        break
      case 'softbreak':
      case 'hardbreak':
        push('\n')
        break
      case 'strong_open':
        bold++
        break
      case 'strong_close':
        bold = Math.max(0, bold - 1)
        break
      case 'em_open':
        italic++
        break
      case 'em_close':
        italic = Math.max(0, italic - 1)
        break
      case 'link_open':
        links.push(String(child.attrGet?.('href') ?? ''))
        break
      case 'link_close':
        links.pop()
        break
      default:
        // 图片单独成块；其它不支持的内联标记只保留其中的文字。
        break
    }
  }
  return runs
}

function inlineText(token: { children?: unknown[] | null } | undefined): string {
  return token ? inlineRuns(token).map((run) => run.text).join('') : ''
}

function readList(tokens: ReturnType<typeof markdown.parse>, start: number): { block: DocumentBlock; next: number } {
  const ordered = tokens[start]?.type === 'ordered_list_open'
  let depth = 0
  let current: string[] | null = null
  const items: string[] = []
  let index = start
  for (; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      depth++
      continue
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      depth--
      if (depth === 0) break
      continue
    }
    if (token.type === 'list_item_open' && depth === 1) {
      if (current) items.push(current.join(' '))
      current = []
      continue
    }
    if (token.type === 'inline' && current) {
      const text = inlineText(token).trim()
      if (text) current.push(`${'  '.repeat(Math.max(0, depth - 1))}${text}`)
    }
  }
  if (current) items.push(current.join(' '))
  return {
    block: { type: 'list', ordered, items: items.filter(Boolean) },
    next: Math.min(tokens.length, index + 1)
  }
}

function readTable(tokens: ReturnType<typeof markdown.parse>, start: number): { block: DocumentBlock; next: number } {
  const rows: string[][] = []
  let row: string[] | null = null
  let index = start
  for (; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token.type === 'tr_open') row = []
    else if (token.type === 'tr_close') {
      if (row) rows.push(row)
      row = null
    } else if (token.type === 'inline' && row) {
      row.push(inlineText(token).trim())
    } else if (token.type === 'table_close') {
      index++
      break
    }
  }
  return {
    block: { type: 'table', rows, header: rows.length > 0 },
    next: index
  }
}

/** 把 Markdown 解析成与 Office / PDF 共用的块结构；不执行 HTML。 */
export function parseMarkdownStructure(source: string): MarkdownStructure {
  const tokens = markdown.parse(normalizeLineEndings(source), {})
  const blocks: DocumentBlock[] = []
  const outline: DocumentOutlineItem[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (token.type === 'heading_open') {
      const inline = tokens[index + 1]
      const level = Number(token.tag.slice(1)) || 1
      const text = inlineText(inline).trim()
      if (text) {
        blocks.push({ type: 'heading', level, text })
        if (level <= 3) outline.push({ title: text, level, page: 1 })
      }
      index += 3
      continue
    }
    if (token.type === 'paragraph_open') {
      const inline = tokens[index + 1]
      const runs = inline ? inlineRuns(inline) : []
      const text = runs.map((run) => run.text).join('').trim()
      const images = inline ? inlineImages(inline) : []
      const formatted = runs.some((run) => run.bold || run.italic || run.code || run.href)
      if (text) {
        blocks.push({
          type: 'paragraph',
          text,
          ...(formatted ? { runs } : {})
        })
      }
      blocks.push(...images)
      index += 3
      continue
    }
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      const read = readList(tokens, index)
      blocks.push(read.block)
      index = read.next
      continue
    }
    if (token.type === 'table_open') {
      const read = readTable(tokens, index)
      blocks.push(read.block)
      index = read.next
      continue
    }
    if (token.type === 'blockquote_open') {
      const parts: string[] = []
      let cursor = index + 1
      let nested = 1
      for (; cursor < tokens.length; cursor++) {
        const item = tokens[cursor]!
        if (item.type === 'blockquote_open') nested++
        if (item.type === 'blockquote_close') {
          nested--
          if (nested === 0) break
        }
        if (item.type === 'inline') {
          const text = inlineText(item).trim()
          if (text) parts.push(text)
        }
      }
      if (parts.length) blocks.push({ type: 'quote', text: parts.join('\n') })
      index = cursor + 1
      continue
    }
    if (token.type === 'fence' || token.type === 'code_block') {
      const language = token.type === 'fence' ? String(token.info ?? '').trim().split(/\s+/)[0] : undefined
      blocks.push({ type: 'code', text: token.content.replace(/\n$/, ''), ...(language ? { language } : {}) })
      index++
      continue
    }
    index++
  }
  return { blocks, outline }
}

function readTextFile(target: string, maxBytes: number): string {
  requireRegularFile(target, maxBytes)
  const text = normalizeLineEndings(fs.readFileSync(target, 'utf8'))
  if (text.includes('\u0000')) throw new Error('这是二进制文件，不能按文稿文本读取')
  return text
}

function textToBlocks(text: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = []
  for (const part of text.split(/\n{2,}/)) {
    const trimmed = part.replace(/^\n+|\n+$/g, '')
    if (!trimmed.trim()) continue
    blocks.push({ type: 'paragraph', text: trimmed })
    if (blocks.length >= 500) break
  }
  return blocks
}

export function readMarkdownFile(
  filePath: string,
  opts: { maxChars?: number } = {}
): {
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  markdown: string
  text: string
  truncated: boolean
  title?: string
} {
  const source = readTextFile(filePath, MAX_TEXT_BYTES)
  const structure = parseMarkdownStructure(source)
  const page: DocumentPage = { index: 1, label: '正文', kind: 'document', blocks: structure.blocks }
  const maxChars = Math.max(1000, Math.min(MAX_TEXT_CHARS, opts.maxChars ?? MAX_TEXT_CHARS))
  const clip = clipText(source, maxChars)
  const title = structure.blocks.find((block) => block.type === 'heading' && block.level === 1)
  return {
    pages: [page],
    outline: structure.outline,
    markdown: source,
    text: source.slice(0, maxChars),
    truncated: clip.truncated,
    ...(title && title.type === 'heading' ? { title: title.text } : {})
  }
}

export function readPlainTextFile(
  filePath: string,
  opts: { maxChars?: number } = {}
): { pages: DocumentPage[]; outline: DocumentOutlineItem[]; text: string; truncated: boolean; title?: string } {
  const source = readTextFile(filePath, MAX_TEXT_BYTES)
  const maxChars = Math.max(1000, Math.min(MAX_TEXT_CHARS, opts.maxChars ?? MAX_TEXT_CHARS))
  const clip = clipText(source, maxChars)
  const page: DocumentPage = { index: 1, label: '正文', kind: 'document', blocks: textToBlocks(clip.text) }
  return {
    pages: [page],
    outline: [],
    text: clip.text,
    truncated: clip.truncated,
    title: stemOf(filePath)
  }
}

interface EditContext {
  beforeWrite?: (target: string, operation: string) => void
}

function outputPath(req: DocumentEditRequest): string {
  const sourceExt = extensionOf(req.path)
  const target = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : req.path
  if (path.resolve(target) !== path.resolve(req.path) && extensionOf(target) !== sourceExt) {
    throw new Error(`编辑 ${sourceExt || '该'} 文稿时不能把输出改成 ${extensionOf(target) || '无扩展名'}；请用 document_create 生成其他格式`)
  }
  return target
}

function writeEdited(req: DocumentEditRequest, content: string, ctx: EditContext, op: string): DocumentEditResult {
  const target = outputPath(req)
  ctx.beforeWrite?.(target, op)
  atomicWrite(target, content)
  return { ok: true, path: target, message: `已保存 ${path.basename(target)}` }
}

function replaceAll(source: string, find: string, replacement: string, all: boolean): { text: string; count: number } {
  if (!find) throw new Error('find 不能为空')
  if (!all) {
    const at = source.indexOf(find)
    if (at < 0) return { text: source, count: 0 }
    return { text: source.slice(0, at) + replacement + source.slice(at + find.length), count: 1 }
  }
  const parts = source.split(find)
  return { text: parts.join(replacement), count: parts.length - 1 }
}

function replaceMarkdownSection(source: string, heading: string, content: string, occurrence: number): string {
  const wanted = heading.replace(/^#+\s*/, '').trim().toLowerCase()
  if (!wanted) throw new Error('heading 不能为空')
  const lines = source.split('\n')
  let fence: string | null = null
  let seen = 0
  let start = -1
  let level = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMatch = line.match(/^\s*(```+|~~~+)/)
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1]![0]!
      else if (fence === fenceMatch[1]![0]) fence = null
      continue
    }
    if (fence) continue
    const match = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (!match) continue
    if (match[2]!.trim().toLowerCase() !== wanted) continue
    if (seen === occurrence) {
      start = index
      level = match[1]!.length
      break
    }
    seen++
  }
  if (start < 0) throw new Error(`找不到标题「${heading}」`)
  let end = lines.length
  fence = null
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMatch = line.match(/^\s*(```+|~~~+)/)
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1]![0]!
      else if (fence === fenceMatch[1]![0]) fence = null
      continue
    }
    if (fence) continue
    const match = line.match(/^(#{1,6})\s+/)
    if (match && match[1]!.length <= level) {
      end = index
      break
    }
  }
  const body = normalizeLineEndings(content).replace(/^\n+|\n+$/g, '')
  const next = [...lines.slice(0, start + 1)]
  if (body) next.push('', ...body.split('\n'), '')
  if (end < lines.length) {
    if (next[next.length - 1] !== '') next.push('')
    next.push(...lines.slice(end))
  } else {
    while (next.length > start + 1 && next[next.length - 1] === '') next.pop()
  }
  return next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n')
}

export function editMarkdownOrText(req: DocumentEditRequest, ctx: EditContext = {}): DocumentEditResult {
  try {
    const source = readTextFile(req.path, MAX_TEXT_BYTES)
    const operation = req.operation
    const isMarkdown = ['.md', '.markdown', '.mdown', '.mkd'].includes(extensionOf(req.path))
    let next = source
    let changed = 0
    let message = ''
    if (operation === 'replace_text') {
      const find = String(req.find ?? '')
      const replacement = String(req.replace ?? '')
      const result = replaceAll(source, find, replacement, req.all !== false)
      next = result.text
      changed = result.count
      message = `替换了 ${changed} 处文本`
    } else if (operation === 'append' || operation === 'prepend') {
      const content = normalizeLineEndings(String(req.content ?? ''))
      if (!content) throw new Error('content 不能为空')
      if (operation === 'append') {
        const separator = !source ? '' : source.endsWith('\n') ? (source.endsWith('\n\n') ? '' : '\n') : '\n\n'
        next = source + separator + content.replace(/^\n+/, '') + (content.endsWith('\n') ? '' : '\n')
      } else {
        next = content.replace(/\n+$/, '\n\n') + source.replace(/^\n+/, '')
      }
      changed = 1
      message = operation === 'append' ? '已在末尾追加内容' : '已在开头插入内容'
    } else if (operation === 'replace_section') {
      if (!isMarkdown) throw new Error('replace_section 只适用于 Markdown；纯文本请用 replace_text')
      next = replaceMarkdownSection(
        source,
        String(req.heading ?? ''),
        String(req.content ?? ''),
        Math.max(0, Number(req.occurrence ?? 0) || 0)
      )
      changed = 1
      message = '已替换章节内容'
    } else {
      throw new Error(`Markdown / 文本不支持操作 ${operation}`)
    }
    if (!changed) return { ok: true, path: req.path, changed: 0, message: '没有匹配到要修改的内容' }
    return { ...writeEdited(req, next, ctx, operation), changed, message }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

export function createMarkdownOrText(req: DocumentCreateRequest): DocumentEditResult {
  try {
    const target = path.resolve(req.path)
    if (fs.existsSync(target)) throw new Error(`文件已存在：${target}`)
    let content = normalizeLineEndings(String(req.content ?? ''))
    const isMarkdown = ['.md', '.markdown', '.mdown', '.mkd'].includes(extensionOf(target))
    if (isMarkdown && req.title && !/^#\s/.test(content.trimStart())) {
      content = `# ${req.title}\n\n${content}`
    }
    if (!content.endsWith('\n')) content += '\n'
    atomicWrite(target, content)
    return { ok: true, path: target, message: `已创建 ${path.basename(target)}` }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}
