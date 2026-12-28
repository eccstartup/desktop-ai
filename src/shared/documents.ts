/**
 * 知了文稿层：解析器、阅读器与操作工具共用的纯数据类型。
 *
 * 这里不绑定具体库。内置格式与能力包提供的格式都输出同一份结构，
 * 阅读器因此不需要认识某个 Office 库或某个插件的私有结果。
 */

export type DocumentCapability = 'read' | 'render' | 'edit' | 'create'

export type DocumentFormat =
  | 'markdown'
  | 'text'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'plugin'

export type DocumentPageKind = 'document' | 'page' | 'slide' | 'sheet'

/** 内置文稿格式的扩展名；主进程的提供方表和输入框引用共用这一份清单。 */
export const BUILTIN_DOCUMENT_EXTENSIONS = {
  markdown: ['.md', '.markdown', '.mdown', '.mkd'],
  text: ['.txt', '.text', '.log', '.csv', '.tsv'],
  pdf: ['.pdf'],
  docx: ['.docx'],
  xlsx: ['.xlsx'],
  pptx: ['.pptx']
} as const

/** 二进制文稿：输入框引用会走文稿解析，并交给带 document_* 工具的 Agent Runtime。 */
export const BINARY_DOCUMENT_EXTENSIONS: readonly string[] = [
  ...BUILTIN_DOCUMENT_EXTENSIONS.pdf,
  ...BUILTIN_DOCUMENT_EXTENSIONS.docx,
  ...BUILTIN_DOCUMENT_EXTENSIONS.xlsx,
  ...BUILTIN_DOCUMENT_EXTENSIONS.pptx
]

export interface DocumentTextRun {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  href?: string
}

export type DocumentBlock =
  | { type: 'heading'; level: number; text: string; ref?: string }
  | { type: 'paragraph'; text: string; runs?: DocumentTextRun[]; ref?: string }
  | { type: 'list'; ordered: boolean; items: string[]; ref?: string }
  | { type: 'table'; rows: string[][]; header?: boolean; ref?: string }
  | { type: 'code'; text: string; language?: string; ref?: string }
  | { type: 'quote'; text: string; ref?: string }
  | { type: 'image'; src: string; alt?: string; ref?: string }
  | { type: 'note'; text: string; ref?: string }

export interface DocumentPage {
  index: number
  label: string
  kind: DocumentPageKind
  blocks: DocumentBlock[]
  width?: number
  height?: number
}

export interface DocumentOutlineItem {
  title: string
  level: number
  page?: number
}

export interface DocumentInfo {
  path: string
  name: string
  format: DocumentFormat
  /** 实际解析格式的提供方，内置为 builtin:*，第三方为 plugin:<安装 id>:<提供方 id>。 */
  providerId: string
  providerName: string
  providerKind: 'builtin' | 'plugin'
  title?: string
  size: number
  modifiedAt: number
  capabilities: DocumentCapability[]
  /** 主页数 / 幻灯片数 / 工作表数 / 1。 */
  count: number
  unit: 'page' | 'slide' | 'sheet' | 'document'
  extension: string
  warning?: string
}

export interface DocumentReadOptions {
  /** 只读指定页 / 幻灯片（1-based），供 PDF 和 PPTX 使用。 */
  pages?: number | number[]
  /** 只读指定工作表；供 XLSX 使用。 */
  sheet?: string
  /** A1:C20；必须和 sheet 一起使用。 */
  range?: string
  /** 不指定提供方时按扩展名解析；内置优先。 */
  provider?: string
  /** 阅读器需要图片和完整结构；Agent 读正文时通常关闭以减少输出。 */
  includeImages?: boolean
  /** 解析上限；未指定时由各解析器使用安全默认值。 */
  maxPages?: number
  maxBlocks?: number
  maxChars?: number
}

/** 调用文稿能力时的身份范围。不传表示用户界面 / 系统级访问；智能体工具必须传。 */
export interface DocumentAccessContext {
  agentId?: string
  /** 该身份允许的 MCP Server；null / 省略表示全部已启用的 Server。 */
  mcpServers?: string[] | null
}

export interface DocumentReadResult {
  ok: boolean
  error?: string
  document?: DocumentInfo
  pages?: DocumentPage[]
  outline?: DocumentOutlineItem[]
  /** 纯文本，供 Agent 检索、摘要和问答使用。 */
  text?: string
  /** Markdown 原文；阅读器可用安全 Markdown 渲染。 */
  markdown?: string
  /** 供阅读器展示的键值信息。 */
  metadata?: Record<string, string | number | boolean>
  truncated?: boolean
  warning?: string
}

export interface DocumentEditResult {
  ok: boolean
  error?: string
  /** 实际写入的文件。 */
  path?: string
  message?: string
  changed?: number
  warning?: string
  metadata?: Record<string, string | number | boolean>
}

export interface DocumentCreateRequest {
  path: string
  title?: string
  /** Markdown / 纯文本正文；DOCX / PPTX 按 Markdown 结构生成。 */
  content?: string
  /** XLSX 使用二维数组；值以 = 开头时写成公式（不计算缓存值）。 */
  sheets?: Array<{ name?: string; rows: unknown[][] }>
  provider?: string
}

export interface DocumentEditRequest {
  path: string
  operation: string
  /** 编辑时写入的新文件；省略即覆盖原文件（先备份）。 */
  output?: string
  provider?: string
  [key: string]: unknown
}

export interface DocumentProviderInfo {
  id: string
  name: string
  providerKind: 'builtin' | 'plugin'
  pluginName?: string
  version?: string
  description: string
  extensions: string[]
  capabilities: DocumentCapability[]
  available: boolean
  unavailableReason?: string
}

export interface DocumentPdfPayload {
  ok: boolean
  dataBase64?: string
  error?: string
}

/** Agent Plugin 的 com.eccstartup.zhiliao.documents 扩展声明。 */
export interface DocumentPluginToolMap {
  read?: string
  edit?: string
  create?: string
}

export interface DocumentPluginProviderDeclaration {
  id: string
  name?: string
  extensions: string[]
  capabilities: Array<'read' | 'edit' | 'create'>
  /** 同包 mcp.json 里的 Server 名（不带插件名前缀）。 */
  server: string
  tools: DocumentPluginToolMap
}
