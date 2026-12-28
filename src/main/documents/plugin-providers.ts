import fs from 'node:fs'
import path from 'node:path'
import {
  errorMessage,
  MAX_BLOCKS
} from './util'
import { mcpManager } from '../mcp/manager'
import { readInstallRecords } from '../capability/records'
import type {
  DocumentAccessContext,
  DocumentBlock,
  DocumentCreateRequest,
  DocumentEditRequest,
  DocumentEditResult,
  DocumentOutlineItem,
  DocumentPage,
  DocumentPluginProviderDeclaration,
  DocumentProviderInfo,
  DocumentReadOptions
} from '../../shared/documents'
import { parseMarkdownStructure } from './markdown'

const EXTENSION_NS = 'com.eccstartup.zhiliao'

export interface ResolvedPluginProvider {
  info: DocumentProviderInfo
  declaration: DocumentPluginProviderDeclaration
  installId: string
  serverFullName: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * 校验 com.eccstartup.zhiliao.documents 声明。坏声明只让对应提供方不可用，不执行任何代码，
 * 也不改变 Agent Plugins 标准字段的解析规则。
 */
export function validateDocumentProviders(
  extensionValue: unknown,
  installedServerNames: Set<string>
): { declarations: DocumentPluginProviderDeclaration[]; warnings: string[] } {
  const warnings: string[] = []
  if (!isObject(extensionValue) || extensionValue['documents'] === undefined) {
    return { declarations: [], warnings }
  }
  const rawList = extensionValue['documents']
  if (!Array.isArray(rawList)) {
    warnings.push('documents 必须是数组，已忽略')
    return { declarations: [], warnings }
  }
  const declarations: DocumentPluginProviderDeclaration[] = []
  const ids = new Set<string>()
  const extensions = new Set<string>()
  for (let index = 0; index < rawList.length; index++) {
    const raw = rawList[index]
    const label = `documents[${index}]`
    if (!isObject(raw)) {
      warnings.push(`${label} 必须是对象，已跳过`)
      continue
    }
    const id = cleanString(raw['id'])
    if (!id || !/^[a-z0-9](?:[a-z0-9-]{0,39})$/.test(id)) {
      warnings.push(`${label}.id 只能用小写字母、数字、连字符，最多 40 字符，已跳过`)
      continue
    }
    if (ids.has(id)) {
      warnings.push(`文稿提供方 id 重复：${id}，已跳过`)
      continue
    }
    const rawExtensions = Array.isArray(raw['extensions']) ? raw['extensions'] : []
    const normalized: string[] = []
    for (const item of rawExtensions) {
      if (typeof item !== 'string') continue
      let ext = item.trim().toLowerCase()
      if (!ext) continue
      if (!ext.startsWith('.')) ext = `.${ext}`
      if (!/^\.[a-z0-9][a-z0-9.+-]*$/.test(ext)) {
        warnings.push(`${label} 的扩展名无效：${item}，已跳过`)
        continue
      }
      if (!normalized.includes(ext)) normalized.push(ext)
    }
    if (!normalized.length) {
      warnings.push(`${label} 没有有效扩展名，已跳过`)
      continue
    }
    const duplicate = normalized.find((ext) => extensions.has(ext))
    if (duplicate) {
      warnings.push(`${label} 的扩展名 ${duplicate} 与同包其他提供方重复，已跳过`)
      continue
    }
    const server = cleanString(raw['server'])
    if (!server) {
      warnings.push(`${label} 缺少 server，已跳过`)
      continue
    }
    if (!installedServerNames.has(server)) {
      warnings.push(`${label} 引用的 MCP Server「${server}」不在同包 mcp.json 中，已跳过`)
      continue
    }
    const rawCapabilities = Array.isArray(raw['capabilities']) ? raw['capabilities'] : ['read']
    const capabilities = [...new Set(rawCapabilities.filter((item): item is 'read' | 'edit' | 'create' => item === 'read' || item === 'edit' || item === 'create'))]
    if (!capabilities.includes('read')) {
      warnings.push(`${label} 必须声明 read 能力，已跳过`)
      continue
    }
    const rawTools = isObject(raw['tools']) ? raw['tools'] : {}
    const tools: DocumentPluginProviderDeclaration['tools'] = {}
    for (const capability of ['read', 'edit', 'create'] as const) {
      const tool = cleanString(rawTools[capability])
      if (tool) tools[capability] = tool
      else if (capabilities.includes(capability)) {
        warnings.push(`${label} 声明了 ${capability} 但没有对应 tools.${capability}，已跳过`)
        tools[capability] = undefined
      }
    }
    if (capabilities.some((capability) => !tools[capability])) continue
    ids.add(id)
    for (const ext of normalized) extensions.add(ext)
    declarations.push({
      id,
      name: cleanString(raw['name']) ?? id,
      extensions: normalized,
      capabilities,
      server,
      tools
    })
  }
  return { declarations, warnings }
}

function readPluginRaw(root: string): {
  manifest?: { name?: string; version?: string; extensions?: Record<string, unknown> }
  error?: string
} {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')) as unknown
    if (!isObject(raw)) return { error: 'plugin.json 不是对象' }
    return {
      manifest: {
        name: cleanString(raw['name']),
        version: cleanString(raw['version']),
        extensions: isObject(raw['extensions']) ? (raw['extensions'] as Record<string, unknown>) : {}
      }
    }
  } catch (err) {
    return { error: errorMessage(err) }
  }
}

/** 列出所有安装声明（含停用的），供设置页和阅读器显示来源。 */
export function listDocumentPluginProviders(access?: DocumentAccessContext): ResolvedPluginProvider[] {
  const out: ResolvedPluginProvider[] = []
  const records = readInstallRecords().filter((record) => record.kind === 'agent-plugin')
  const configs = mcpManager.rawServers()
  for (const record of records) {
    const parsed = readPluginRaw(record.root)
    if (!parsed.manifest) continue
    const extensionValue = parsed.manifest.extensions?.[EXTENSION_NS]
    const { declarations } = validateDocumentProviders(
      extensionValue,
      new Set(record.mcpServers.map((name) => name.slice(record.name.length + 1)))
    )
    for (const declaration of declarations) {
      const serverFullName = `${record.name}.${declaration.server}`
      const serverInstalled = record.mcpServers.includes(serverFullName)
      const serverConfig = configs[serverFullName]
      let unavailableReason: string | undefined
      if (!record.enabled) unavailableReason = '能力包未启用'
      else if (!serverInstalled) unavailableReason = 'MCP Server 未安装'
      else if (!serverConfig || serverConfig.enabled === false) unavailableReason = 'MCP Server 未启用'
      else if (
        access?.agentId &&
        record.enabledAgentIds?.length &&
        !record.enabledAgentIds.includes(access.agentId)
      ) {
        unavailableReason = '当前身份不在该能力包的启用范围'
      } else if (
        Array.isArray(access?.mcpServers) &&
        !access.mcpServers.includes(serverFullName)
      ) {
        unavailableReason = '当前身份未启用这个 MCP Server'
      }
      out.push({
        info: {
          id: `plugin:${record.id}:${declaration.id}`,
          name: declaration.name ?? declaration.id,
          providerKind: 'plugin',
          pluginName: record.name,
          ...(parsed.manifest.version ? { version: parsed.manifest.version } : {}),
          description: `由能力包 ${record.name} 提供的 ${declaration.extensions.join(' / ')} 文稿支持`,
          extensions: declaration.extensions,
          capabilities: [...declaration.capabilities],
          available: !unavailableReason,
          ...(unavailableReason ? { unavailableReason } : {})
        },
        declaration,
        installId: record.id,
        serverFullName
      })
    }
  }
  return out
}

function parseJsonContent(content: string): Record<string, unknown> | null {
  const direct = content.trim()
  for (const candidate of [direct, direct.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1]?.trim() ?? '']) {
    if (!candidate) continue
    try {
      const value = JSON.parse(candidate) as unknown
      if (isObject(value)) return value
    } catch {
      /* 尝试下一个候选 */
    }
  }
  const start = direct.indexOf('{')
  const end = direct.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const value = JSON.parse(direct.slice(start, end + 1)) as unknown
      if (isObject(value)) return value
    } catch {
      /* ignore */
    }
  }
  return null
}

async function callProviderTool(
  provider: ResolvedPluginProvider,
  capability: 'read' | 'edit' | 'create',
  args: Record<string, unknown>
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  if (!provider.info.available) {
    return { ok: false, error: provider.info.unavailableReason ?? '文稿提供方不可用' }
  }
  const tool = provider.declaration.tools[capability]
  if (!tool) return { ok: false, error: `能力包 ${provider.info.pluginName ?? ''} 没有声明 ${capability} 工具` }
  try {
    const tools = await mcpManager.availableTools()
    const target = tools.find((item) => item.server === provider.serverFullName && item.original === tool)
    if (!target) {
      return {
        ok: false,
        error: `文稿提供方「${provider.info.name}」的 MCP 工具 ${provider.serverFullName}/${tool} 当前不可用；请确认能力包和 MCP Server 已启用`
      }
    }
    const result = await mcpManager.callTool(target.spec.name, args)
    if (!result.ok) return { ok: false, error: result.error ?? '能力包返回错误' }
    if ((result.content?.length ?? 0) > 4_000_000) {
      return { ok: false, error: '能力包返回的文稿结果超过 4MB，已拒绝' }
    }
    const data = parseJsonContent(result.content ?? '')
    if (!data) return { ok: false, error: '能力包没有按文稿协议返回 JSON' }
    if (data['ok'] === false) return { ok: false, error: cleanString(data['error']) ?? '能力包执行失败' }
    return { ok: true, data }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

function cleanText(value: unknown, max = 500_000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function cleanBlocks(raw: unknown): DocumentBlock[] {
  if (!Array.isArray(raw)) return []
  const blocks: DocumentBlock[] = []
  for (const item of raw) {
    if (blocks.length >= MAX_BLOCKS || !isObject(item)) break
    const type = item['type']
    if (type === 'heading') {
      blocks.push({ type, level: Math.max(1, Math.min(6, Number(item['level']) || 1)), text: cleanText(item['text'], 50_000) })
    } else if (type === 'paragraph') {
      blocks.push({ type, text: cleanText(item['text'], 500_000) })
    } else if (type === 'list') {
      const items = Array.isArray(item['items']) ? item['items'].map((entry) => cleanText(entry, 50_000)).filter(Boolean).slice(0, 1000) : []
      if (items.length) blocks.push({ type, ordered: item['ordered'] === true, items })
    } else if (type === 'table') {
      const rows = Array.isArray(item['rows'])
        ? item['rows'].slice(0, 500).map((row) =>
            Array.isArray(row) ? row.slice(0, 100).map((cell) => cleanText(cell, 20_000)) : []
          )
        : []
      if (rows.length) blocks.push({ type, rows, header: item['header'] === true })
    } else if (type === 'code') {
      blocks.push({
        type,
        text: cleanText(item['text'], 500_000),
        ...(typeof item['language'] === 'string' ? { language: item['language'].slice(0, 40) } : {})
      })
    } else if (type === 'quote') {
      blocks.push({ type, text: cleanText(item['text'], 200_000) })
    } else if (type === 'image') {
      const src = typeof item['src'] === 'string' ? item['src'] : ''
      if (/^(?:data:image\/|https?:\/\/)/i.test(src)) {
        blocks.push({
          type,
          src: src.slice(0, 4_000_000),
          ...(typeof item['alt'] === 'string' ? { alt: item['alt'].slice(0, 500) } : {})
        })
      }
    } else if (type === 'note') {
      blocks.push({ type, text: cleanText(item['text'], 100_000) })
    }
  }
  return blocks
}

function cleanPages(raw: unknown): DocumentPage[] {
  if (!Array.isArray(raw)) return []
  const pages: DocumentPage[] = []
  for (const item of raw) {
    if (pages.length >= 300 || !isObject(item)) break
    const kind = item['kind']
    pages.push({
      index: pages.length + 1,
      label: cleanText(item['label'], 200) || `第 ${pages.length + 1} 页`,
      kind: kind === 'page' || kind === 'slide' || kind === 'sheet' ? kind : 'document',
      blocks: cleanBlocks(item['blocks'])
    })
  }
  return pages
}

export async function readPluginDocument(
  provider: ResolvedPluginProvider,
  filePath: string,
  opts: DocumentReadOptions = {}
): Promise<{
  pages: DocumentPage[]
  outline: DocumentOutlineItem[]
  text: string
  title?: string
  metadata: Record<string, string | number | boolean>
  markdown?: string
  truncated: boolean
  warning?: string
}> {
  const args: Record<string, unknown> = { path: filePath, options: { ...opts } }
  const called = await callProviderTool(provider, 'read', args)
  if (!called.ok || !called.data) throw new Error(called.error ?? '能力包读取失败')
  const data = called.data
  let pages = cleanPages(data['pages'])
  let markdown = cleanText(data['markdown']) || undefined
  if (!pages.length && markdown) {
    pages = [{
      index: 1,
      label: '正文',
      kind: 'document',
      blocks: parseMarkdownStructure(markdown).blocks
    }]
  }
  if (!pages.length) {
    const text = cleanText(data['text'])
    pages = [{
      index: 1,
      label: cleanText(data['title'], 200) || '正文',
      kind: 'document',
      blocks: text
        ? text.split(/\n{2,}/).filter(Boolean).slice(0, 500).map((paragraph) => ({ type: 'paragraph', text: paragraph }))
        : []
    }]
  }
  const outlineRaw = Array.isArray(data['outline']) ? data['outline'] : []
  const outline: DocumentOutlineItem[] = []
  for (const raw of outlineRaw.slice(0, 500)) {
    if (!isObject(raw)) continue
    const title = cleanText(raw['title'], 500)
    if (!title) continue
    outline.push({
      title,
      level: Math.max(1, Math.min(6, Number(raw['level']) || 1)),
      ...(Number.isFinite(Number(raw['page'])) ? { page: Number(raw['page']) } : {})
    })
  }
  const metadataRaw = isObject(data['metadata']) ? data['metadata'] : {}
  const metadata: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(metadataRaw)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      metadata[key.slice(0, 80)] = typeof value === 'string' ? value.slice(0, 1000) : value
    }
  }
  const text = cleanText(data['text']) || pages
    .flatMap((page) => [page.label, ...page.blocks.map((block) => {
      if (block.type === 'heading' || block.type === 'paragraph' || block.type === 'quote' || block.type === 'note') return block.text
      if (block.type === 'list') return block.items.join('\n')
      if (block.type === 'table') return block.rows.map((row) => row.join(' | ')).join('\n')
      return ''
    })])
    .filter(Boolean)
    .join('\n\n')
  return {
    pages,
    outline,
    text,
    title: cleanText(data['title'], 500) || undefined,
    metadata,
    ...(markdown ? { markdown } : {}),
    truncated: data['truncated'] === true,
    ...(cleanText(data['warning']) ? { warning: cleanText(data['warning'], 1000) } : {})
  }
}

export async function editPluginDocument(
  provider: ResolvedPluginProvider,
  req: DocumentEditRequest,
  ctx: { beforeWrite?: (target: string, operation: string) => void } = {}
): Promise<DocumentEditResult> {
  const target = typeof req.output === 'string' && req.output.trim() ? path.resolve(req.output.trim()) : req.path
  const args: Record<string, unknown> = { ...req }
  delete args['provider']
  ctx.beforeWrite?.(target, req.operation)
  const called = await callProviderTool(provider, 'edit', args)
  if (!called.ok || !called.data) return { ok: false, error: called.error ?? '能力包编辑失败' }
  const returnedPath = cleanString(called.data['path'])
  const finalPath = returnedPath ? path.resolve(returnedPath) : target
  if (!fs.existsSync(finalPath)) return { ok: false, error: `能力包报告成功，但产物不存在：${finalPath}` }
  return {
    ok: true,
    path: finalPath,
    ...(cleanText(called.data['message']) ? { message: cleanText(called.data['message'], 1000) } : {}),
    ...(Number.isFinite(Number(called.data['changed'])) ? { changed: Number(called.data['changed']) } : {}),
    ...(cleanText(called.data['warning']) ? { warning: cleanText(called.data['warning'], 1000) } : {})
  }
}

export async function createPluginDocument(
  provider: ResolvedPluginProvider,
  req: DocumentCreateRequest,
  ctx: { beforeWrite?: (target: string, operation: string) => void } = {}
): Promise<DocumentEditResult> {
  const target = path.resolve(req.path)
  if (fs.existsSync(target)) return { ok: false, error: `文件已存在：${target}` }
  ctx.beforeWrite?.(target, 'create')
  const args: Record<string, unknown> = { ...req }
  delete args['provider']
  const called = await callProviderTool(provider, 'create', args)
  if (!called.ok || !called.data) return { ok: false, error: called.error ?? '能力包创建失败' }
  const returnedPath = cleanString(called.data['path'])
  const finalPath = returnedPath ? path.resolve(returnedPath) : target
  if (!fs.existsSync(finalPath)) return { ok: false, error: `能力包报告成功，但产物不存在：${finalPath}` }
  return {
    ok: true,
    path: finalPath,
    ...(cleanText(called.data['message']) ? { message: cleanText(called.data['message'], 1000) } : {})
  }
}
