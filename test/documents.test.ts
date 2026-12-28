import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { documentService } from '../src/main/documents'
import { validateDocumentProviders } from '../src/main/documents/plugin-providers'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { registerDocumentTools } from '../src/main/agent/tools/document-tools'
import { agentRuntime } from '../src/main/agent/runtime'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { previewCapabilityInstall } from '../src/main/capability/installations'
import { readInstallRecords, writeInstallRecords } from '../src/main/capability/records'
import { mcpManager } from '../src/main/mcp/manager'
import type { CapabilityInstallRecord, CapabilityInstallPreview } from '../src/shared/capability'
import type { DocumentProviderInfo } from '../src/shared/documents'

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-documents-'))
  dirs.push(dir)
  return dir
}

function makePdf(title: string, lines: string[]): Promise<Uint8Array> {
  return (async () => {
    const pdf = await PDFDocument.create()
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    for (const line of lines) {
      const page = pdf.addPage([420, 595])
      page.drawText(line, { x: 36, y: 540, size: 16, font })
    }
    pdf.setTitle(title)
    return pdf.save()
  })()
}

function toolRegistry(
  workspaceRoot: string,
  options: { agentId?: string; mcpServers?: string[] | null } = {}
): ToolRegistry {
  const registry = new ToolRegistry()
  registerDocumentTools(registry, { workspaceRoot, ...options })
  return registry
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('built-in document providers', () => {
  it('reads, creates and edits Markdown / plain text', async () => {
    const dir = tempDir()
    const md = path.join(dir, '方案.md')
    const created = await documentService.create({
      path: md,
      title: '项目方案',
      content: '## 背景\n\n第一版内容。\n\n## 计划\n\n- 调研\n- 实施'
    })
    expect(created.ok).toBe(true)
    const read = await documentService.read(md)
    expect(read.ok).toBe(true)
    expect(read.document?.format).toBe('markdown')
    expect(read.text).toContain('项目方案')
    expect(read.outline?.map((item) => item.title)).toEqual(['项目方案', '背景', '计划'])
    expect(read.pages?.[0].blocks.some((block) => block.type === 'list')).toBe(true)

    const replaced = await documentService.edit({ path: md, operation: 'replace_text', find: '第一版内容', replace: '第二版内容' })
    expect(replaced.ok).toBe(true)
    expect(replaced.changed).toBe(1)
    const section = await documentService.edit({
      path: md,
      operation: 'replace_section',
      heading: '计划',
      content: '1. 设计\n2. 验收'
    })
    expect(section.ok).toBe(true)
    const final = await documentService.read(md)
    expect(final.text).toContain('第二版内容')
    expect(final.text).toContain('设计')
    expect(final.text).not.toContain('调研')

    const txt = path.join(dir, '记录.txt')
    const txtCreated = await documentService.create({ path: txt, content: '第一行\n\n第二行' })
    expect(txtCreated.ok).toBe(true)
    const txtRead = await documentService.read(txt)
    expect(txtRead.document?.format).toBe('text')
    expect(txtRead.text).toContain('第二行')
    const txtEdited = await documentService.edit({ path: txt, operation: 'append', content: '追加一行' })
    expect(txtEdited.ok).toBe(true)
    expect((await documentService.read(txt)).text).toContain('追加一行')
  })

  it('creates, reads and edits DOCX without the text-only file tools', async () => {
    const dir = tempDir()
    const target = path.join(dir, '报告.docx')
    const created = await documentService.create({
      path: target,
      title: '季度报告',
      content: '# 摘要\n\n本季度**完成**了目标。\n\n## 明细\n\n| 项目 | 金额 |\n| --- | --- |\n| 设计 | 120 |\n| 实施 | 300 |\n\n- 第一项\n- 第二项'
    })
    expect(created.ok).toBe(true)
    const read = await documentService.read(target)
    expect(read.ok).toBe(true)
    expect(read.document?.format).toBe('docx')
    expect(read.document?.providerId).toBe('builtin:docx')
    expect(read.text).toContain('季度报告')
    expect(read.text).toContain('摘要')
    expect(read.text).toContain('设计 | 120')
    expect(read.text).not.toContain('**')
    const formatted = read.pages?.[0].blocks.find(
      (block) => block.type === 'paragraph' && block.runs?.some((run) => run.bold && run.text.includes('完成'))
    )
    expect(formatted).toBeTruthy()
    expect(read.pages?.[0].blocks.some((block) => block.type === 'table')).toBe(true)

    const replaced = await documentService.edit({ path: target, operation: 'replace_text', find: '完成', replace: '超额完成' })
    expect(replaced.ok).toBe(true)
    expect(replaced.changed).toBe(1)
    const appended = await documentService.edit({
      path: target,
      operation: 'append_heading',
      text: '下一步',
      level: 2
    })
    expect(appended.ok).toBe(true)
    const copy = path.join(dir, '报告-副本.docx')
    const edited = await documentService.edit({
      path: target,
      operation: 'append_paragraph',
      text: '按计划推进。',
      output: copy
    })
    expect(edited.ok).toBe(true)
    expect(edited.path).toBe(copy)
    const final = await documentService.read(copy)
    expect(final.text).toContain('超额完成')
    expect(final.text).not.toContain('**')
    expect(final.text).toContain('下一步')
    expect(final.text).toContain('按计划推进')
    const original = await documentService.read(target)
    expect(original.text).not.toContain('按计划推进')
  })

  it('reads, edits and creates XLSX workbooks with sheets and formulas', async () => {
    const dir = tempDir()
    const target = path.join(dir, '预算.xlsx')
    const created = await documentService.create({
      path: target,
      title: '预算表',
      sheets: [
        { name: '预算', rows: [['项目', '金额', '备注'], ['设计', '=10+20', '首期'], ['实施', 300, '']] },
        { name: '记录', rows: [['日期', '说明'], ['2026-12-27', '启动']] }
      ]
    })
    expect(created.ok).toBe(true)
    const read = await documentService.read(target)
    expect(read.ok).toBe(true)
    expect(read.document?.format).toBe('xlsx')
    expect(read.document?.count).toBe(2)
    expect(read.pages).toHaveLength(2)
    expect(read.text).toContain('[工作表 预算]')
    expect(read.text).toContain('项目 | 金额 | 备注')
    expect(read.text).toContain('=10+20')

    const single = await documentService.read(target, { sheet: '预算', range: 'A1:B2' })
    expect(single.ok).toBe(true)
    expect(single.pages).toHaveLength(1)
    expect(single.text).not.toContain('2026-12-27')
    expect(single.text).toContain('设计')

    const cells = await documentService.edit({
      path: target,
      operation: 'set_cells',
      sheet: '预算',
      cells: [{ cell: 'B2', value: '=5*8' }, { cell: 'C2', value: '已确认' }]
    })
    expect(cells.ok).toBe(true)
    expect(cells.changed).toBe(2)
    expect((await documentService.read(target, { sheet: '预算', range: 'B2:C2' })).text).toContain('=5*8')

    expect((await documentService.edit({ path: target, operation: 'add_sheet', name: '汇总' })).ok).toBe(true)
    expect((await documentService.edit({ path: target, operation: 'rename_sheet', sheet: '汇总', new_name: '总览' })).ok).toBe(true)
    expect((await documentService.read(target)).outline?.map((item) => item.title)).toContain('总览')
    expect((await documentService.edit({ path: target, operation: 'delete_sheet', sheet: '记录' })).ok).toBe(true)
    const final = await documentService.read(target)
    expect(final.document?.count).toBe(2)
    expect(final.text).not.toContain('[工作表 记录]')

    const rangeWrite = await documentService.edit({
      path: target,
      operation: 'set_cells',
      sheet: '预算',
      range: 'A4:B5',
      values: [['服务', 500], ['培训', 200]]
    })
    expect(rangeWrite.ok).toBe(true)
    const blocked = await documentService.edit({
      path: target,
      operation: 'set_cells',
      sheet: '预算',
      range: 'A1:A1',
      values: [['x', 'too many']]
    })
    expect(blocked.ok).toBe(false)
  })

  it('creates, reads and edits PPTX slides', async () => {
    const dir = tempDir()
    const target = path.join(dir, '路演.pptx')
    const created = await documentService.create({
      path: target,
      title: '产品路演',
      content: '# 市场机会\n\n- 用户需要更快的文稿阅读\n\n## 解决方案\n\n- 内置解析\n- 能力包扩展\n\n| 指标 | 数值 |\n| --- | --- |\n| 覆盖格式 | 6 |'
    })
    expect(created.ok).toBe(true)
    const read = await documentService.read(target)
    expect(read.ok).toBe(true)
    expect(read.document?.format).toBe('pptx')
    expect(read.document?.count).toBeGreaterThanOrEqual(2)
    expect(read.text).toContain('市场机会')
    expect(read.text).toContain('用户需要更快的文稿阅读')
    expect(read.text).toContain('指标 | 数值')
    expect(read.pages?.some((page) => page.blocks.some((block) => block.type === 'table'))).toBe(true)

    const edited = await documentService.edit({
      path: target,
      operation: 'replace_text',
      find: '更快的文稿阅读',
      replace: '统一文稿体验'
    })
    expect(edited.ok).toBe(true)
    expect(edited.changed).toBeGreaterThan(0)
    const final = await documentService.read(target)
    expect(final.text).toContain('统一文稿体验')
    expect(final.text).not.toContain('更快的文稿阅读')
  })

  it('extracts and renders PDF text, and performs page-level operations', async () => {
    const dir = tempDir()
    const first = path.join(dir, '甲.pdf')
    const second = path.join(dir, '乙.pdf')
    fs.writeFileSync(first, await makePdf('合同甲', ['Alpha page one', 'Alpha page two']))
    fs.writeFileSync(second, await makePdf('补充', ['Beta page']))

    const read = await documentService.read(first)
    expect(read.ok).toBe(true)
    expect(read.document?.format).toBe('pdf')
    expect(read.document?.count).toBe(2)
    expect(read.pages).toHaveLength(2)
    expect(read.text).toContain('Alpha page one')
    expect(read.text).toContain('Alpha page two')
    expect(read.metadata?.['pages']).toBe(2)
    expect(documentService.pdfPayload(first).ok).toBe(true)
    expect(documentService.pdfPayload(first).dataBase64?.length).toBeGreaterThan(100)
    const pageTwo = await documentService.read(first, { pages: 2 })
    expect(pageTwo.pages).toHaveLength(1)
    expect(pageTwo.text).toContain('Alpha page two')
    expect(pageTwo.text).not.toContain('Alpha page one')

    const extracted = path.join(dir, '提取.pdf')
    const extract = await documentService.edit({ path: first, operation: 'extract', pages: '2', output: extracted })
    expect(extract.ok).toBe(true)
    const extractedRead = await documentService.read(extracted)
    expect(extractedRead.document?.count).toBe(1)
    expect(extractedRead.text).toContain('Alpha page two')

    const merged = path.join(dir, '合并.pdf')
    const merge = await documentService.edit({ path: first, operation: 'merge', sources: [second], output: merged })
    expect(merge.ok).toBe(true)
    expect((await documentService.read(merged)).document?.count).toBe(3)
    expect((await documentService.read(merged)).text).toContain('Beta page')

    const rotated = path.join(dir, '旋转.pdf')
    expect((await documentService.edit({ path: first, operation: 'rotate', pages: '1', degrees: 90, output: rotated })).ok).toBe(true)
    const rotatedDoc = await PDFDocument.load(fs.readFileSync(rotated))
    expect(rotatedDoc.getPage(0).getRotation().angle).toBe(90)

    const trimmed = path.join(dir, '删除.pdf')
    expect((await documentService.edit({ path: first, operation: 'delete_pages', pages: '1', output: trimmed })).ok).toBe(true)
    expect((await documentService.read(trimmed)).document?.count).toBe(1)
    expect((await documentService.edit({ path: second, operation: 'delete_pages', pages: '1' })).ok).toBe(false)

    const meta = await documentService.edit({ path: rotated, operation: 'set_metadata', title: '新标题', author: '知了' })
    expect(meta.ok).toBe(true)
    expect((await documentService.read(rotated)).metadata?.['Title']).toBe('新标题')
    const update = await documentService.edit({ path: second, operation: 'add_sheet', name: 'x' })
    expect(update.ok).toBe(false)
  })
})

describe('agent document tools', () => {
  it('exposes providers and performs read / edit / create through ToolRegistry', async () => {
    const dir = tempDir()
    const registry = toolRegistry(dir)
    const ctx = {
      taskId: `doc-tools-${Date.now()}`,
      goal: '文稿测试',
      signal: new AbortController().signal,
      source: 'chat',
      workspaceRoot: dir,
      hooks: {}
    }
    expect(registry.has('document_read')).toBe(true)
    expect(registry.has('document_edit')).toBe(true)
    expect(registry.has('document_create')).toBe(true)
    expect(registry.has('document_providers')).toBe(true)
    expect(registry.has('document_view_pages')).toBe(true)

    const providers = await registry.execute('document_providers', {}, ctx, 'c-providers')
    expect(providers.ok).toBe(true)
    expect(providers.content).toContain('builtin:docx')
    expect(providers.content).toContain('builtin:pdf')
    expect(providers.content).toContain('builtin:markdown')

    const created = await registry.execute(
      'document_create',
      { path: '说明.md', title: '说明', content: '初始内容' },
      ctx,
      'c-create'
    )
    expect(created.ok).toBe(true)
    expect(fs.existsSync(path.join(dir, '说明.md'))).toBe(true)

    const read = await registry.execute('document_read', { path: '说明.md' }, ctx, 'c-read')
    expect(read.ok).toBe(true)
    expect(read.content).toContain('初始内容')

    const edited = await registry.execute(
      'document_edit',
      { path: '说明.md', operation: 'replace_text', find: '初始', replace: '更新' },
      ctx,
      'c-edit'
    )
    expect(edited.ok).toBe(true)
    const after = await registry.execute('document_read', { path: '说明.md' }, ctx, 'c-after')
    expect(after.content).toContain('更新内容')

    const pdfPath = path.join(dir, '扫描样例.pdf')
    fs.writeFileSync(pdfPath, await makePdf('扫描样例', ['PAGE-ONE IMAGE', 'PAGE-TWO IMAGE', 'PAGE-THREE', 'PAGE-FOUR', 'PAGE-FIVE']))
    const pdfRead = await registry.execute('document_read', { path: '扫描样例.pdf' }, ctx, 'c-pdf-read')
    expect(pdfRead.ok).toBe(true)
    expect(pdfRead.content).toContain('document_view_pages')

    const viewed = await registry.execute(
      'document_view_pages',
      { path: '扫描样例.pdf', pages: '1,3-4' },
      ctx,
      'c-view'
    )
    expect(viewed.ok).toBe(true)
    const contextImages = (viewed.meta as { contextImages?: string[] } | undefined)?.contextImages ?? []
    expect(contextImages).toHaveLength(3)
    expect(contextImages[0]?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect((viewed.meta as { pages?: number[] } | undefined)?.pages).toEqual([1, 3, 4])
    const tooMany = await registry.execute(
      'document_view_pages',
      { path: '扫描样例.pdf', pages: '1-5' },
      ctx,
      'c-view-many'
    )
    expect(tooMany.ok).toBe(false)
    expect(tooMany.error).toContain('最多查看 4 页')

    const outside = await registry.execute('document_read', { path: '/etc/hosts' }, ctx, 'c-outside')
    expect(outside.ok).toBe(false)
    expect(outside.error).toContain('工作区外')
  })

  it('routes declared third-party formats to an enabled plugin MCP provider', async () => {
    const dir = tempDir()
    const pluginName = `docdemo-${Date.now().toString(36)}`
    const pluginRoot = path.join(dir, 'plugin')
    fs.mkdirSync(pluginRoot, { recursive: true })
    fs.writeFileSync(
      path.join(pluginRoot, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
        name: pluginName,
        version: '0.1.0',
        description: '测试文稿格式',
        extensions: {
          'com.eccstartup.zhiliao': {
            documents: [
              {
                id: 'demo',
                name: '演示格式',
                extensions: ['.demo'],
                capabilities: ['read', 'edit'],
                server: 'docs',
                tools: { read: 'read_doc', edit: 'edit_doc' }
              }
            ]
          }
        }
      })
    )
    const record: CapabilityInstallRecord = {
      id: `agent-plugin:${pluginName}`,
      kind: 'agent-plugin',
      name: pluginName,
      version: '0.1.0',
      description: '测试文稿格式',
      sourcePath: dir,
      contentHash: 'test',
      installedAt: Date.now(),
      updatedAt: Date.now(),
      root: pluginRoot,
      dataDir: path.join(dir, 'data'),
      enabled: true,
      skills: [],
      mcpServers: [`${pluginName}.docs`],
      requirements: [],
      grantedPermissions: [],
      hooksPresent: false,
      unsupported: [],
      warnings: [],
      health: 'ready'
    }
    const previousRecords = readInstallRecords()
    const previousServers = mcpManager.rawServers()
    const file = path.join(dir, '示例.demo')
    fs.writeFileSync(file, 'third party bytes')
    const server = `${pluginName}.docs`
    try {
      writeInstallRecords([...previousRecords.filter((item) => item.id !== record.id), record])
      mcpManager.saveServers({
        ...previousServers,
        [server]: { type: 'stdio', command: 'node', enabled: true }
      })
      vi.spyOn(mcpManager, 'availableTools').mockResolvedValue([
        {
          spec: {
            name: 'mcp__docdemo__read_doc',
            title: 'read',
            description: 'read demo',
            inputSchema: { type: 'object', properties: {}, required: [] },
            source: 'mcp',
            risk: 'safe'
          },
          server,
          original: 'read_doc'
        },
        {
          spec: {
            name: 'mcp__docdemo__edit_doc',
            title: 'edit',
            description: 'edit demo',
            inputSchema: { type: 'object', properties: {}, required: [] },
            source: 'mcp',
            risk: 'write'
          },
          server,
          original: 'edit_doc'
        }
      ] as never)
      const callTool = vi.spyOn(mcpManager, 'callTool').mockImplementation(async (mapped, args) => {
        if (mapped.endsWith('read_doc')) {
          return {
            ok: true,
            content: JSON.stringify({
              ok: true,
              title: '能力包文稿',
              pages: [{ label: '第一页', kind: 'page', blocks: [{ type: 'paragraph', text: '来自能力包的正文' }] }],
              outline: [{ title: '能力包文稿', level: 1, page: 1 }],
              text: '来自能力包的正文'
            })
          }
        }
        if (mapped.endsWith('edit_doc')) {
          expect(args['operation']).toBe('custom_rewrite')
          return { ok: true, content: JSON.stringify({ ok: true, message: '能力包已修改', path: file }) }
        }
        return { ok: false, content: '', error: 'unexpected tool' }
      })

      const providers = documentService.listProviders()
      const plugin = providers.find((item) => item.pluginName === pluginName)
      expect(plugin).toBeTruthy()
      expect(plugin?.extensions).toContain('.demo')
      expect(plugin?.available).toBe(true)

      const registry = toolRegistry(dir, { agentId: 'agent-doc-a' })
      const ctx = {
        taskId: `doc-plugin-${Date.now()}`,
        goal: '读取插件格式',
        signal: new AbortController().signal,
        source: 'chat',
        workspaceRoot: dir,
        hooks: {}
      }
      const read = await registry.execute('document_read', { path: file }, ctx, 'p-read')
      expect(read.ok).toBe(true)
      expect(read.content).toContain('来自能力包的正文')
      expect(read.content).toContain('演示格式')
      const edit = await registry.execute(
        'document_edit',
        { path: file, operation: 'custom_rewrite', find: '旧', replace: '新' },
        ctx,
        'p-edit'
      )
      expect(edit.ok).toBe(true)
      expect(edit.content).toContain('能力包已修改')
      expect(callTool).toHaveBeenCalledTimes(2)

      // 能力包的“按身份启用范围”和身份的 MCP Server 选择必须同样约束文稿自动路由。
      writeInstallRecords([
        ...previousRecords.filter((item) => item.id !== record.id),
        { ...record, enabledAgentIds: ['agent-doc-a'] }
      ])
      const otherAgent = toolRegistry(dir, { agentId: 'agent-doc-b' })
      const blockedByAgent = await otherAgent.execute('document_read', { path: file }, ctx, 'p-agent')
      expect(blockedByAgent.ok).toBe(false)
      expect(blockedByAgent.error).toContain('当前身份不在该能力包的启用范围')

      writeInstallRecords([...previousRecords.filter((item) => item.id !== record.id), record])
      const noServer = toolRegistry(dir, { agentId: 'agent-doc-a', mcpServers: [] })
      const blockedByServer = await noServer.execute('document_read', { path: file }, ctx, 'p-server')
      expect(blockedByServer.ok).toBe(false)
      expect(blockedByServer.error).toContain('当前身份未启用这个 MCP Server')
    } finally {
      writeInstallRecords(previousRecords)
      mcpManager.saveServers(previousServers)
    }
  })
})

describe('document provider plugin declaration', () => {
  it('validates declarations without executing anything, and previews them in install flow', () => {
    const dir = tempDir()
    const extensionValue = {
      documents: [
        { id: 'epub', name: 'EPUB', extensions: ['.EPUB'], capabilities: ['read'], server: 'reader', tools: { read: 'read_epub' } },
        { id: 'bad', extensions: ['.bad'], capabilities: ['read'], server: 'missing', tools: { read: 'read' } },
        { id: 'no-tool', extensions: ['.x'], capabilities: ['read', 'edit'], server: 'reader', tools: { read: 'read' } }
      ]
    }
    const parsed = validateDocumentProviders(extensionValue, new Set(['reader']))
    expect(parsed.declarations).toHaveLength(1)
    expect(parsed.declarations[0]).toMatchObject({ id: 'epub', extensions: ['.epub'], server: 'reader' })
    expect(parsed.warnings.join(' ')).toContain('MCP Server')
    expect(parsed.warnings.join(' ')).toContain('tools.edit')

    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
        name: 'preview-docs',
        description: 'preview',
        extensions: {
          'com.eccstartup.zhiliao': {
            documents: [
              { id: 'epub', name: 'EPUB', extensions: ['.epub'], capabilities: ['read', 'edit'], server: 'reader', tools: { read: 'read_epub', edit: 'edit_epub' } }
            ]
          }
        }
      })
    )
    fs.writeFileSync(
      path.join(dir, 'mcp.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
        mcpServers: { reader: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/server.mjs'] } }
      })
    )
    const preview: CapabilityInstallPreview = previewCapabilityInstall(dir)
    expect(preview.ok).toBe(true)
    expect(preview.documentProviders).toHaveLength(1)
    expect(preview.documentProviders?.[0]).toMatchObject({
      id: 'epub',
      name: 'EPUB',
      extensions: ['.epub'],
      capabilities: ['read', 'edit'],
      server: 'reader'
    })
  })
})

describe('PDF page images in agent vision context', () => {
  it('puts document_view_pages images into the next model request', async () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'view.pdf'), await makePdf('页面图片', ['VIEW-TOKEN ON PAGE ONE']))
    const id = `doc-view-${Date.now().toString(36)}`
    expect(
      createAgent({ id, name: '文稿识图测试', environment: { workspaceRoot: dir } }).ok
    ).toBe(true)
    const desktop = 'doc-view-desktop'
    presenceManager.registerDesktop(desktop)
    presenceManager.setMode('multi')
    presenceManager.showAgent(id, desktop)

    const sse = (events: unknown[]): Response => {
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of events) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
          }
          controller.enqueue(enc.encode('data: [DONE]\n\n'))
          controller.close()
        }
      })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }
    const usage = {
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 10
    }
    const originalKey = process.env['DEEPSEEK_API_KEY']
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let calls = 0
    let sawImage = false
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: unknown }
      if (String(JSON.stringify(body.messages ?? '')).includes('data:image/jpeg;base64,')) {
        sawImage = true
      }
      if (calls === 1) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_view',
                      function: {
                        name: 'document_view_pages',
                        arguments: '{"path":"view.pdf","pages":"1"}'
                      }
                    }
                  ]
                }
              }
            ],
            usage
          }
        ])
      }
      if (calls === 2) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_finish',
                      function: { name: 'finish', arguments: '{"summary":"看到了图片"}' }
                    }
                  ]
                }
              }
            ],
            usage
          }
        ])
      }
      return sse([{ choices: [{ delta: { content: 'ok' } }], usage }])
    }) as typeof fetch
    try {
      const done = new Promise<string>((resolve) => {
        const off = agentRuntime.onEvent((event) => {
          if (event['type'] === 'agent:done') {
            off()
            resolve(String(event['taskId']))
          }
        })
      })
      const start = await agentRuntime.startTask('查看这份 PDF 第 1 页图片', {
        source: 'chat',
        agentId: id,
        observe: false,
        noMemory: true,
        silentDone: true,
        suppressNotify: true,
        suppressScreenText: true,
        allowTools: ['document_view_pages', 'finish']
      })
      expect(start.error).toBeUndefined()
      expect(await done).toBe(start.taskId)
      expect(sawImage).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
      if (originalKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = originalKey
      presenceManager.forgetAgent(id)
      deleteAgent(id)
      resetAgentRegistry()
      presenceManager.setMode('single')
      presenceManager.setSingleVisible(true)
    }
  }, 20_000)
})
