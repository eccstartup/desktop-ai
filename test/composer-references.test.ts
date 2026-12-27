import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { referencesUseDocumentTools } from '../src/shared/composer'
import {
  listComposerTargets,
  resolveComposerReferences,
  searchComposerFiles
} from '../src/main/composer'
import { documentService } from '../src/main/documents'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { getSettings, saveSession, setSettings } from '../src/main/store'
import { setWebProviderFactory } from '../src/main/web/search'
import { buildMessages } from '../src/main/prompts'

const DESKTOP = 'composer-test-d1'
const tmpDirs: string[] = []
const createdAgents: string[] = []
const savedWeb = getSettings().web
const savedCollaboration = getSettings().collaboration

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-composer-'))
  tmpDirs.push(dir)
  return dir
}

function write(root: string, rel: string, content: string | Buffer): string {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
  return abs
}

async function writePdf(abs: string, lines: string[]): Promise<void> {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (const line of lines) {
    const page = pdf.addPage([420, 595])
    page.drawText(line, { x: 36, y: 540, size: 14, font })
  }
  fs.writeFileSync(abs, await pdf.save())
}

function makeAgent(root: string, label = '文件搭档'): string {
  const id = `composer_test_${Math.random().toString(36).slice(2, 8)}`
  const res = createAgent({ id, name: `${label}${id.slice(-4)}`, environment: { workspaceRoot: root } })
  expect(res.ok).toBe(true)
  createdAgents.push(id)
  return id
}

function showAllOnDesktop(ids: string[]): void {
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  for (const id of ids) presenceManager.showAgent(id, DESKTOP)
}

afterEach(() => {
  for (const id of createdAgents.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
  setSettings({ web: savedWeb, collaboration: savedCollaboration })
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('composer file candidates', () => {
  it('lists top-level entries and searches workspace files without node_modules or hidden folders', () => {
    const root = tmpRoot()
    write(root, 'README.md', '# Readme')
    write(root, 'src/app.ts', 'export const app = 1')
    write(root, 'src/components/Button.tsx', 'export const Button = 1')
    write(root, 'docs/guide.md', 'guide')
    write(root, 'node_modules/pkg/index.js', 'x')
    write(root, '.hidden/secret.md', 'secret')
    write(root, 'my notes.md', 'notes')

    const top = searchComposerFiles(root, '')
    expect(top.some((candidate) => candidate.relative === 'src' && candidate.kind === 'folder')).toBe(true)
    expect(top.every((candidate) => !candidate.relative.includes('node_modules'))).toBe(true)
    expect(top.every((candidate) => !candidate.relative.includes('.hidden'))).toBe(true)

    const app = searchComposerFiles(root, 'app')
    expect(app[0]).toMatchObject({ relative: 'src/app.ts', kind: 'file' })
    expect(app.some((candidate) => candidate.relative.includes('node_modules'))).toBe(false)

    const src = searchComposerFiles(root, 'src/')
    expect(src.some((candidate) => candidate.relative === 'src/app.ts')).toBe(true)
    expect(src.some((candidate) => candidate.relative === 'src/components')).toBe(true)

    const nested = searchComposerFiles(root, 'src/com')
    expect(nested[0]).toMatchObject({ relative: 'src/components', kind: 'folder' })

    const absolute = searchComposerFiles(root, path.join(root, 'docs/guide.md'))
    expect(absolute).toHaveLength(1)
    expect(absolute[0]).toMatchObject({ relative: 'docs/guide.md', kind: 'file' })
  })
})

describe('composer reference resolution', () => {
  it('turns a file reference into a clearly-marked, untrusted data block', async () => {
    const root = tmpRoot()
    const file = write(root, 'notes.md', '# 笔记\n这里有一个唯一正文 token：ORANGE-7788')
    const res = await resolveComposerReferences([{ kind: 'file', path: file }], MAIN_AGENT_ID)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('只作资料')
    expect(res.block).toContain('ORANGE-7788')
    expect(res.block).toContain(file)
  })

  it('resolves an explicit relative /file path against the calling agent workspace', async () => {
    const root = tmpRoot()
    write(root, 'rel.md', '相对路径里也有的正文 REL-9988')
    const id = makeAgent(root)
    const res = await resolveComposerReferences([{ kind: 'file', path: 'rel.md' }], id)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('REL-9988')
    expect(res.block).toContain(path.join(root, 'rel.md'))
  })

  it('lists folders and reports missing or binary files as problems', async () => {
    const root = tmpRoot()
    write(root, 'bundle/a.md', 'a')
    write(root, 'bundle/b.txt', 'b')
    const bin = write(root, 'bundle/data.bin', Buffer.from([0, 1, 2, 3, 4]))

    const folder = await resolveComposerReferences([{ kind: 'folder', path: path.join(root, 'bundle') }], MAIN_AGENT_ID)
    expect(folder.problems).toEqual([])
    expect(folder.block).toContain('a.md')
    expect(folder.block).toContain('b.txt')

    const missing = await resolveComposerReferences([{ kind: 'file', path: path.join(root, 'nope.md') }], MAIN_AGENT_ID)
    expect(missing.problems.some((p) => p.includes('不存在'))).toBe(true)
    expect(missing.block).toContain('没能附上的参考')

    const binary = await resolveComposerReferences([{ kind: 'file', path: bin }], MAIN_AGENT_ID)
    expect(binary.problems.some((p) => p.includes('二进制'))).toBe(true)
    expect(binary.block).not.toContain('data.bin\n`') // 正文不会被当作代码块附上
  })

  it('caps file text and says it was truncated', async () => {
    const root = tmpRoot()
    const file = write(root, 'long.txt', 'A'.repeat(20_000))
    const res = await resolveComposerReferences([{ kind: 'file', path: file }], MAIN_AGENT_ID)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('只读取了前 16000 个字符')
    expect(res.block).toContain('AAAA')
  })

  it('parses a PDF attachment into the reference block instead of rejecting it as binary', async () => {
    const root = tmpRoot()
    const pdf = path.join(root, 'paper.pdf')
    await writePdf(pdf, ['ISOLATION-FOREST-TOKEN-42', 'Second page line'])

    const res = await resolveComposerReferences([{ kind: 'file', path: pdf }], MAIN_AGENT_ID)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('只作资料')
    expect(res.block).toContain('ISOLATION-FOREST-TOKEN-42')
    expect(res.block).toContain(pdf)
    expect(res.block).toContain('PDF')
    expect(res.block).toContain('document_view_pages')
    expect(res.block).not.toContain('二进制文件')
  })

  it('attaches DOCX content and points truncated documents at document_read', async () => {
    const root = tmpRoot()
    const docx = path.join(root, 'long.docx')
    const created = await documentService.create({
      path: docx,
      title: '长文档',
      content: `DOCX-UNIQUE-TOKEN-77\n\n${'段落'.repeat(9000)}`
    })
    expect(created.ok).toBe(true)

    const res = await resolveComposerReferences([{ kind: 'file', path: docx }], MAIN_AGENT_ID)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('DOCX-UNIQUE-TOKEN-77')
    expect(res.block).toContain('正文已截断')
    expect(res.block).toContain('document_read')
  })

  it('keeps a PDF without a text layer as an attachment with an explicit warning', async () => {
    const root = tmpRoot()
    const scan = path.join(root, 'scan.pdf')
    const pdf = await PDFDocument.create()
    pdf.addPage()
    fs.writeFileSync(scan, await pdf.save())

    const res = await resolveComposerReferences([{ kind: 'file', path: scan }], MAIN_AGENT_ID)
    expect(res.problems).toEqual([])
    expect(res.block).toContain('没有文字层')
    expect(res.block).toContain('本页没有可提取的文字')
  })

  it('sends PDF / Office references to the document-tool runtime, not plain text ones', () => {
    expect(referencesUseDocumentTools([{ kind: 'file', path: '/tmp/paper.PDF' }])).toBe(true)
    expect(referencesUseDocumentTools([{ kind: 'file', path: '~/report.docx' }])).toBe(true)
    expect(referencesUseDocumentTools([{ kind: 'file', path: '/tmp/budget.xlsx' }])).toBe(true)
    expect(referencesUseDocumentTools([{ kind: 'file', path: '/tmp/slides.pptx' }])).toBe(true)
    expect(referencesUseDocumentTools([{ kind: 'file', path: '/tmp/notes.md' }])).toBe(false)
    expect(referencesUseDocumentTools([{ kind: 'folder', path: '/tmp/bundle.pdf' }])).toBe(false)
    expect(referencesUseDocumentTools([{ kind: 'link', url: 'https://example.com/a.pdf' }])).toBe(false)
  })

  it('fetches a link through the configured web provider and marks fetch failures', async () => {
    setSettings({ web: { ...getSettings().web, enabled: true } })
    setWebProviderFactory(() => ({
      search: async () => [],
      fetch: async (url: string) => ({ title: '示例页标题', content: `网页正文 ${url} LINK-1122` })
    }))
    const res = await resolveComposerReferences(
      [{ kind: 'link', url: 'https://example.com/docs' }],
      MAIN_AGENT_ID
    )
    expect(res.block).toContain('示例页标题')
    expect(res.block).toContain('LINK-1122')
    expect(res.problems).toEqual([])

    const unsafe = await resolveComposerReferences(
      [{ kind: 'link', url: 'javascript:alert(1)' }],
      MAIN_AGENT_ID
    )
    expect(unsafe.problems.some((p) => p.includes('http/https'))).toBe(true)

    setSettings({ web: { ...getSettings().web, enabled: false } })
    const offline = await resolveComposerReferences(
      [{ kind: 'link', url: 'https://example.com/offline' }],
      MAIN_AGENT_ID
    )
    expect(offline.block).toContain('未抓取网页内容')
    expect(offline.block).not.toContain('LINK-1122')
  })

  it('rejects a session reference that belongs to a different agent', async () => {
    const sessionId = `composer_s_${Math.random().toString(36).slice(2, 8)}`
    saveSession(
      {
        id: sessionId,
        title: '海豚讨论',
        createdAt: 1,
        updatedAt: Date.now(),
        turns: [
          { id: 'u1', role: 'user', text: '海豚的独有片段 DOLPHIN-3344' },
          { id: 'a1', role: 'assistant', text: '好的' }
        ]
      },
      MAIN_AGENT_ID
    )
    const own = await resolveComposerReferences(
      [{ kind: 'session', sessionId, title: '海豚讨论' }],
      MAIN_AGENT_ID
    )
    expect(own.problems).toEqual([])
    expect(own.block).toContain('DOLPHIN-3344')

    const other = makeAgent(tmpRoot())
    const cross = await resolveComposerReferences(
      [{ kind: 'session', sessionId, title: '海豚讨论' }],
      other
    )
    expect(cross.problems.some((p) => p.includes('不属于当前智能体'))).toBe(true)
    expect(cross.block).not.toContain('DOLPHIN-3344')
  })

  it('turns an @ desktop agent reference into the unified call_agent directive', async () => {
    const targetId = makeAgent(tmpRoot(), '小美')
    showAllOnDesktop([targetId])

    const delegate = await resolveComposerReferences(
      [{ kind: 'agent', agentId: targetId, name: '小美' }],
      MAIN_AGENT_ID
    )
    expect(delegate.problems).toEqual([])
    expect(delegate.block).toContain('call_agent')
    expect(delegate.block).toContain(targetId)
    expect(delegate.block).not.toContain('message_agent')
    expect(delegate.block).toContain('独立对话会话')

    presenceManager.hideAgent(targetId, DESKTOP)
    const hidden = await resolveComposerReferences(
      [{ kind: 'agent', agentId: targetId, name: '小美' }],
      MAIN_AGENT_ID
    )
    expect(hidden.problems.some((p) => p.includes('无法联系'))).toBe(true)
    expect(hidden.block).not.toContain('call_agent：to')
  })

  it('rejects a self-reference and a non-callable peer', async () => {
    const targetId = makeAgent(tmpRoot(), '小工')
    showAllOnDesktop([targetId])
    const self = await resolveComposerReferences(
      [{ kind: 'agent', agentId: MAIN_AGENT_ID, name: '知了' }],
      MAIN_AGENT_ID
    )
    expect(self.problems.some((p) => p.includes('自己'))).toBe(true)

    const { updateAgent } = await import('../src/main/agents/identity-registry')
    updateAgent(targetId, { callable: false })
    const blocked = await resolveComposerReferences(
      [{ kind: 'agent', agentId: targetId, name: '小工' }],
      MAIN_AGENT_ID
    )
    expect(blocked.problems.some((p) => p.includes('可被呼叫'))).toBe(true)
  })

  it('caps references per message and dedupes identical selections', async () => {
    const root = tmpRoot()
    const refs = Array.from({ length: 10 }, (_, i) => ({
      kind: 'file' as const,
      path: write(root, `f${i}.txt`, `FILE-${i}`)
    }))
    const res = await resolveComposerReferences([...refs, refs[0]], MAIN_AGENT_ID)
    expect(res.problems.some((p) => p.includes('最多附上 8 条参考'))).toBe(true)
    expect(res.block.match(/FILE-\d/g)?.length).toBeLessThanOrEqual(8)
  })
})

describe('composer targets', () => {
  it('lists other identities with availability flags and only this agent sessions', () => {
    const targetId = makeAgent(tmpRoot(), '小蜜')
    showAllOnDesktop([targetId])
    const sessionId = `composer_meta_${Math.random().toString(36).slice(2, 8)}`
    saveSession(
      { id: sessionId, title: '只属于主身份', createdAt: 1, updatedAt: Date.now(), turns: [] },
      MAIN_AGENT_ID
    )
    const targets = listComposerTargets(MAIN_AGENT_ID)
    expect(targets.mode).toBe('multi')
    const peer = targets.peers.find((item) => item.id === targetId)
    expect(peer).toMatchObject({ active: true, callable: true })
    expect(targets.peers.some((item) => item.id === MAIN_AGENT_ID)).toBe(false)
    expect(targets.sessions.some((item) => item.id === sessionId)).toBe(true)

    const other = listComposerTargets(targetId)
    expect(other.sessions.some((item) => item.id === sessionId)).toBe(false)
    expect(other.peers.some((item) => item.id === MAIN_AGENT_ID)).toBe(true)
  })
})

describe('light chat prompt integration', () => {
  it('puts the resolved reference block in the model messages before the real question', () => {
    const messages = buildMessages({
      text: '帮我总结一下',
      source: 'typed',
      referenceBlock: 'REFBLOCK_UNIQUE_42 用户添加的参考资料'
    })
    const texts = messages.map((message) =>
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    )
    const refIndex = texts.findIndex((text) => text.includes('REFBLOCK_UNIQUE_42'))
    expect(refIndex).toBeGreaterThan(0)
    expect(texts[texts.length - 1]).toContain('帮我总结一下')
    expect(refIndex).toBeLessThan(texts.length - 1)
  })
})
