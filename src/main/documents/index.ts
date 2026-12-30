import fs from 'node:fs'
import path from 'node:path'
import type {
  DocumentAccessContext,
  DocumentCapability,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentFormat,
  DocumentInfo,
  DocumentOutlineItem,
  DocumentPage,
  DocumentPdfPayload,
  DocumentProviderInfo,
  DocumentReadOptions,
  DocumentReadResult
} from '../../shared/documents'
import { BUILTIN_DOCUMENT_EXTENSIONS } from '../../shared/documents'
import {
  MAX_BLOCKS,
  MAX_DOCUMENT_BYTES,
  MAX_TEXT_CHARS,
  blockCount,
  capBlocks,
  clipText,
  errorMessage,
  extensionOf,
  pagesToText,
  requireRegularFile
} from './util'
import { createMarkdownOrText, editMarkdownOrText, readMarkdownFile, readPlainTextFile } from './markdown'
import {
  createPluginDocument,
  editPluginDocument,
  listDocumentPluginProviders,
  readPluginDocument,
  type ResolvedPluginProvider
} from './plugin-providers'

export interface DocumentWriteContext {
  beforeWrite?: (target: string, operation: string) => void
  access?: DocumentAccessContext
}

type BuiltinId = 'markdown' | 'text' | 'pdf' | 'docx' | 'xlsx' | 'pptx'

interface BuiltinDefinition {
  id: BuiltinId
  name: string
  description: string
  extensions: string[]
  capabilities: DocumentCapability[]
  format: DocumentFormat
  unit: DocumentInfo['unit']
}

const BUILTINS: BuiltinDefinition[] = [
  {
    id: 'markdown',
    name: 'Markdown',
    description: '解析标题、段落、列表、表格和代码块，可阅读、创建与按文本 / 章节修改。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.markdown],
    capabilities: ['read', 'render', 'edit', 'create'],
    format: 'markdown',
    unit: 'document'
  },
  {
    id: 'text',
    name: '纯文本',
    description: '读取和编辑 TXT、日志、CSV、TSV 等纯文本文件。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.text],
    capabilities: ['read', 'render', 'edit', 'create'],
    format: 'text',
    unit: 'document'
  },
  {
    id: 'pdf',
    name: 'PDF',
    description: '提取文字与目录，阅读器逐页渲染；支持合并、提取、删除、旋转和元数据操作，不直接重排正文。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.pdf],
    capabilities: ['read', 'render', 'edit'],
    format: 'pdf',
    unit: 'page'
  },
  {
    id: 'docx',
    name: 'Word',
    description: '解析 DOCX 的标题、段落、列表、表格与图片；支持替换文本、追加段落和按 Markdown 新建。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.docx],
    capabilities: ['read', 'render', 'edit', 'create'],
    format: 'docx',
    unit: 'document'
  },
  {
    id: 'xlsx',
    name: 'Excel',
    description: '按工作表读取 XLSX 单元格、公式与取值；支持写入单元格、增删改名工作表和新建。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.xlsx],
    capabilities: ['read', 'render', 'edit', 'create'],
    format: 'xlsx',
    unit: 'sheet'
  },
  {
    id: 'pptx',
    name: 'PowerPoint',
    description: '按幻灯片读取 PPTX 文字、表格、备注和图片；支持替换文本及按 Markdown 新建演示文稿。',
    extensions: [...BUILTIN_DOCUMENT_EXTENSIONS.pptx],
    capabilities: ['read', 'render', 'edit', 'create'],
    format: 'pptx',
    unit: 'slide'
  }
]

function builtinInfo(def: BuiltinDefinition): DocumentProviderInfo {
  return {
    id: `builtin:${def.id}`,
    name: def.name,
    providerKind: 'builtin',
    description: def.description,
    extensions: def.extensions,
    capabilities: def.capabilities,
    available: true
  }
}

function uniqueCapabilities(values: DocumentCapability[]): DocumentCapability[] {
  return [...new Set(values)]
}

function pluginInfo(provider: ResolvedPluginProvider): ResolvedPluginProvider {
  return {
    ...provider,
    info: {
      ...provider.info,
      capabilities: uniqueCapabilities(['read', 'render', ...provider.info.capabilities])
    }
  }
}

type ProviderChoice =
  | { kind: 'builtin'; definition: BuiltinDefinition }
  | { kind: 'plugin'; provider: ResolvedPluginProvider }

function findProviderById(
  id: string,
  plugins: ResolvedPluginProvider[]
): ProviderChoice | null {
  const builtin = BUILTINS.find((item) => `builtin:${item.id}` === id || item.id === id)
  if (builtin) return { kind: 'builtin', definition: builtin }
  const plugin = plugins.find((item) => item.info.id === id)
  return plugin ? { kind: 'plugin', provider: plugin } : null
}

function chooseProvider(
  target: string,
  preferred: string | undefined,
  plugins: ResolvedPluginProvider[],
  purpose: 'read' | 'edit' | 'create'
): ProviderChoice {
  const ext = extensionOf(target)
  if (preferred?.trim()) {
    const found = findProviderById(preferred.trim(), plugins)
    if (!found) throw new Error(`没有找到文稿提供方：${preferred}`)
    if (found.kind === 'plugin' && !found.provider.info.available) {
      throw new Error(found.provider.info.unavailableReason ?? `文稿提供方「${found.provider.info.name}」不可用`)
    }
    const info = found.kind === 'builtin' ? builtinInfo(found.definition) : found.provider.info
    if (!info.extensions.includes(ext)) {
      throw new Error(`提供方「${info.name}」不支持 ${ext || '无扩展名'} 文件`)
    }
    if (!info.capabilities.includes(purpose)) {
      throw new Error(`提供方「${info.name}」不支持${purpose === 'read' ? '读取' : purpose === 'edit' ? '编辑' : '创建'} ${ext} 文件`)
    }
    return found
  }
  const builtin = BUILTINS.find((item) => item.extensions.includes(ext))
  if (builtin) {
    if (!builtin.capabilities.includes(purpose)) {
      throw new Error(`内置 ${builtin.name} 文稿暂时不支持${purpose === 'read' ? '读取' : purpose === 'edit' ? '编辑' : '创建'}`)
    }
    return { kind: 'builtin', definition: builtin }
  }
  const candidates = plugins.filter(
    (item) =>
      item.info.available &&
      item.info.extensions.includes(ext) &&
      item.info.capabilities.includes(purpose)
  )
  if (candidates.length === 1) return { kind: 'plugin', provider: candidates[0]! }
  if (candidates.length > 1) {
    throw new Error(
      `有多个能力包声明支持 ${ext}：${candidates.map((item) => `${item.info.name}（${item.info.id}）`).join('、')}；请用 provider 指定`
    )
  }
  const disabled = plugins.filter((item) => item.info.extensions.includes(ext) && !item.info.available)
  if (disabled.length) {
    throw new Error(
      `支持 ${ext} 的能力包提供方当前不可用：${disabled.map((item) => `${item.info.name}（${item.info.unavailableReason ?? '不可用'}）`).join('、')}`
    )
  }
  throw new Error(
    `暂不支持 ${ext || '无扩展名'} 文稿；内置支持 ${BUILTINS.flatMap((item) => item.extensions).join('、')}。其他格式可由能力包安装文稿提供方`
  )
}

function formatOf(choice: ProviderChoice): DocumentFormat {
  return choice.kind === 'builtin' ? choice.definition.format : 'plugin'
}

function providerInfoOf(choice: ProviderChoice): DocumentProviderInfo {
  return choice.kind === 'builtin' ? builtinInfo(choice.definition) : choice.provider.info
}

function outlineFromPages(pages: DocumentPage[]): DocumentOutlineItem[] {
  const out: DocumentOutlineItem[] = []
  for (const page of pages) {
    for (const block of page.blocks) {
      if (block.type === 'heading' && block.level <= 3) {
        out.push({ title: block.text, level: block.level, page: page.index })
      }
    }
  }
  return out
}

function countOf(
  choice: ProviderChoice,
  metadata?: Record<string, string | number | boolean>,
  pageCount?: number
): number {
  if (!metadata) return choice.kind === 'builtin' ? 1 : Math.max(1, pageCount ?? 1)
  if (choice.kind === 'builtin') {
    if (choice.definition.id === 'pdf' && Number.isFinite(Number(metadata['pages']))) return Number(metadata['pages'])
    if (choice.definition.id === 'pptx' && Number.isFinite(Number(metadata['slides']))) return Number(metadata['slides'])
    if (choice.definition.id === 'xlsx' && Number.isFinite(Number(metadata['sheets']))) return Number(metadata['sheets'])
  }
  for (const key of ['pages', 'slides', 'sheets', 'count']) {
    if (Number.isFinite(Number(metadata[key]))) return Number(metadata[key])
  }
  return Math.max(1, pageCount ?? 1)
}

function infoFor(
  choice: ProviderChoice,
  filePath: string,
  stat: fs.Stats,
  title: string | undefined,
  metadata: Record<string, string | number | boolean> | undefined,
  warning: string | undefined,
  pageCount?: number
): DocumentInfo {
  const info = providerInfoOf(choice)
  return {
    path: path.resolve(filePath),
    name: path.basename(filePath),
    format: formatOf(choice),
    providerId: info.id,
    providerName: info.name,
    providerKind: info.providerKind,
    ...(title ? { title } : {}),
    size: stat.size,
    modifiedAt: stat.mtimeMs,
    capabilities: info.capabilities,
    count: countOf(choice, metadata, pageCount),
    unit: choice.kind === 'builtin' ? choice.definition.unit : 'document',
    extension: extensionOf(filePath),
    ...(warning ? { warning } : {})
  }
}

export class DocumentService {
  listProviders(access?: DocumentAccessContext): DocumentProviderInfo[] {
    return [
      ...BUILTINS.map(builtinInfo),
      ...listDocumentPluginProviders(access).map((item) => pluginInfo(item).info)
    ]
  }

  async read(
    filePath: string,
    opts: DocumentReadOptions = {},
    access?: DocumentAccessContext
  ): Promise<DocumentReadResult> {
    try {
      const target = path.resolve(filePath)
      const stat = requireRegularFile(target)
      const plugins = listDocumentPluginProviders(access)
      const choice = chooseProvider(target, opts.provider, plugins, 'read')
      let parsed: {
        pages: DocumentPage[]
        outline: DocumentOutlineItem[]
        text: string
        title?: string
        metadata?: Record<string, string | number | boolean>
        markdown?: string
        truncated?: boolean
        warning?: string
      }
      if (choice.kind === 'builtin') {
        switch (choice.definition.id) {
          case 'markdown':
            parsed = readMarkdownFile(target, { maxChars: opts.maxChars })
            break
          case 'text':
            parsed = readPlainTextFile(target, { maxChars: opts.maxChars })
            break
          case 'pdf':
            {
              const { readPdfFile } = await import('./pdf')
              parsed = await readPdfFile(target, opts)
            }
            break
          case 'docx':
            {
              const { readDocxFile } = await import('./docx')
              parsed = readDocxFile(target, { includeImages: opts.includeImages, maxBlocks: opts.maxBlocks })
            }
            break
          case 'xlsx':
            {
              const { readXlsxFile } = await import('./xlsx')
              parsed = await readXlsxFile(target, opts)
            }
            break
          case 'pptx':
            {
              const { readPptxFile } = await import('./pptx')
              parsed = readPptxFile(target, opts)
            }
            break
        }
      } else {
        parsed = await readPluginDocument(pluginInfo(choice.provider), target, opts)
      }
      const maxBlocks = Math.max(20, Math.min(MAX_BLOCKS, opts.maxBlocks ?? MAX_BLOCKS))
      const capped = capBlocks(parsed.pages, maxBlocks)
      let pages = capped.pages
      let truncated = Boolean(parsed.truncated || capped.truncated || opts.maxBlocks && blockCount(parsed.pages) > maxBlocks)
      let text = opts.maxChars
        ? clipText(parsed.text, opts.maxChars).text
        : parsed.text.slice(0, MAX_TEXT_CHARS)
      if (!text.trim() && pages.length) {
        const generated = pagesToText(pages)
        text = generated.text
        truncated = truncated || generated.truncated
      }
      if ((parsed.text?.length ?? 0) > Math.min(opts.maxChars ?? MAX_TEXT_CHARS, MAX_TEXT_CHARS)) truncated = true
      const outline = parsed.outline?.length ? parsed.outline : outlineFromPages(pages)
      const info = infoFor(choice, target, stat, parsed.title, parsed.metadata, parsed.warning, parsed.pages.length)
      return {
        ok: true,
        document: { ...info, ...(truncated ? { warning: parsed.warning ?? info.warning } : {}) },
        pages,
        outline,
        text,
        ...(parsed.markdown !== undefined ? { markdown: parsed.markdown } : {}),
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
        ...(truncated ? { truncated: true } : {}),
        ...(parsed.warning ?? info.warning ? { warning: parsed.warning ?? info.warning } : {})
      }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
  }

  pdfPayload(filePath: string): DocumentPdfPayload {
    try {
      const target = path.resolve(filePath)
      const plugins = listDocumentPluginProviders()
      const choice = chooseProvider(target, undefined, plugins, 'read')
      if (choice.kind !== 'builtin' || choice.definition.id !== 'pdf') {
        return { ok: false, error: '只有内置 PDF 文稿可以按页渲染' }
      }
      const stat = requireRegularFile(target)
      if (stat.size > MAX_DOCUMENT_BYTES) return { ok: false, error: 'PDF 过大' }
      return { ok: true, dataBase64: fs.readFileSync(target).toString('base64') }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
  }

  async edit(req: DocumentEditRequest, ctx: DocumentWriteContext = {}): Promise<DocumentEditResult> {
    try {
      const target = path.resolve(req.path)
      requireRegularFile(target)
      const plugins = listDocumentPluginProviders(ctx.access)
      const choice = chooseProvider(target, typeof req.provider === 'string' ? req.provider : undefined, plugins, 'edit')
      const normalized: DocumentEditRequest = { ...req, path: target }
      const normalizedCtx = { beforeWrite: ctx.beforeWrite }
      if (choice.kind === 'plugin') {
        return await editPluginDocument(pluginInfo(choice.provider), normalized, normalizedCtx)
      }
      switch (choice.definition.id) {
        case 'markdown':
        case 'text':
          return editMarkdownOrText(normalized, normalizedCtx)
        case 'docx':
          {
            const { editDocx } = await import('./docx')
            return editDocx(normalized, normalizedCtx)
          }
        case 'pptx':
          {
            const { editPptx } = await import('./pptx')
            return editPptx(normalized, normalizedCtx)
          }
        case 'xlsx':
          {
            const { editXlsx } = await import('./xlsx')
            return await editXlsx(normalized, normalizedCtx)
          }
        case 'pdf':
          {
            const { editPdf } = await import('./pdf')
            return await editPdf(normalized, normalizedCtx)
          }
      }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
  }

  async create(req: DocumentCreateRequest, ctx: DocumentWriteContext = {}): Promise<DocumentEditResult> {
    try {
      const target = path.resolve(req.path)
      const plugins = listDocumentPluginProviders(ctx.access)
      const choice = chooseProvider(target, typeof req.provider === 'string' ? req.provider : undefined, plugins, 'create')
      const normalized: DocumentCreateRequest = { ...req, path: target }
      if (choice.kind === 'plugin') {
        return await createPluginDocument(pluginInfo(choice.provider), normalized, { beforeWrite: ctx.beforeWrite })
      }
      switch (choice.definition.id) {
        case 'markdown':
        case 'text':
          return createMarkdownOrText(normalized)
        case 'docx':
          {
            const { createDocxFile } = await import('./docx')
            return await createDocxFile(normalized)
          }
        case 'pptx':
          {
            const { createPptxFile } = await import('./pptx')
            return await createPptxFile(normalized)
          }
        case 'xlsx':
          {
            const { createXlsxFile } = await import('./xlsx')
            return await createXlsxFile(normalized)
          }
        default:
          throw new Error(`内置 ${choice.definition.name} 文稿不支持创建`)
      }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
  }
}

export const documentService = new DocumentService()
