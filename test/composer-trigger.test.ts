import { describe, expect, it } from 'vitest'
import {
  COMPOSER_COMMANDS,
  applyComposerTrigger,
  buildAtMentionMenu,
  composerAgentMentionText,
  composerCommandMenuItems,
  composerMentionText,
  composerReferenceKey,
  composerReferenceLabel,
  composerTextWithoutAgentMentions,
  composerTriggerKey,
  dedupeComposerReferences,
  detectComposerTrigger,
  filterComposerCommands,
  findComposerCommand,
  isSingleUrl,
  parseSlashCommand,
  splitAgentCommandInput,
  stripAgentMentions,
  type ComposerReference,
  type ComposerTargets
} from '../src/shared/composer'

describe('composer trigger detection', () => {
  it('opens a slash command only in the leading token of the draft', () => {
    expect(detectComposerTrigger('/new', 4)).toMatchObject({
      kind: 'slash',
      start: 0,
      end: 4,
      query: 'new'
    })
    expect(detectComposerTrigger('  /链', 4)).toMatchObject({ kind: 'slash', start: 2, end: 4, query: '链' })
    expect(detectComposerTrigger('/文件 notes', 2)).toMatchObject({ kind: 'slash', query: '文' })
    // 参数已经开始，菜单交给回车解析
    expect(detectComposerTrigger('/file notes.md', 14)).toBeNull()
    // 不是草稿开头的 / 不触发
    expect(detectComposerTrigger('你好 /new', 8)).toBeNull()
  })

  it('detects @ at the start of a token but not inside an email address', () => {
    expect(detectComposerTrigger('@小美 帮我', 3)).toMatchObject({
      kind: 'at',
      start: 0,
      end: 3,
      query: '小美'
    })
    expect(detectComposerTrigger('hello @xiaomei', 14)).toMatchObject({ kind: 'at', query: 'xiaomei' })
    expect(detectComposerTrigger('a@b.com', 4)).toBeNull()
    // 光标已经离开 token（到了正文）就不再触发
    expect(detectComposerTrigger('@小美，帮我', 5)).toBeNull()
    expect(detectComposerTrigger('@小美 ', 4)).toBeNull()
  })

  it('supports quoted mentions and keeps full-width punctuation as body text', () => {
    const open = detectComposerTrigger('@"my file', 9)
    expect(open).toMatchObject({ kind: 'at', start: 0, end: 9, query: 'my file' })
    const closed = detectComposerTrigger('@"my file" 看一下', 10)
    expect(closed).toMatchObject({ kind: 'at', start: 0, end: 10, query: 'my file' })
    expect(detectComposerTrigger('@小美，帮我', 3)).toMatchObject({ kind: 'at', end: 3 })
  })

  it('replaces the trigger token and leaves surrounding text intact', () => {
    const trigger = detectComposerTrigger('@小美，帮我看看', 3)!
    const next = applyComposerTrigger('@小美，帮我看看', trigger, '@小雅')
    expect(next.text).toBe('@小雅，帮我看看')
    expect(next.text.slice(0, next.caret)).toBe('@小雅')

    const empty = detectComposerTrigger('@小', 2)!
    const picked = applyComposerTrigger('@小', empty, '@小美')
    expect(picked.text).toBe('@小美 ')
    expect(picked.caret).toBe(picked.text.length)

    const slash = detectComposerTrigger('/ne', 3)!
    expect(applyComposerTrigger('/ne', slash, '/new').text).toBe('/new ')
  })
})

describe('slash command catalog', () => {
  it('parses known commands and leaves unknown slash text alone', () => {
    expect(parseSlashCommand('/new')).toMatchObject({
      command: { id: 'new' },
      name: 'new',
      rawInput: ''
    })
    expect(parseSlashCommand('  /新对话  ')).toMatchObject({ command: { id: 'new' } })
    expect(parseSlashCommand('/file notes.md')).toMatchObject({
      command: { id: 'file' },
      rawInput: 'notes.md'
    })
    expect(parseSlashCommand('/subagent 调研一下 这个仓库')).toMatchObject({
      command: { id: 'subagent' },
      rawInput: '调研一下 这个仓库'
    })
    // 不能吞掉用户以 / 开头的路径或普通句子
    expect(parseSlashCommand('/Users/ecc/notes.md')).toBeNull()
    expect(parseSlashCommand('看看 /new')).toBeNull()
    expect(parseSlashCommand('/auto')).toBeNull()
    expect(parseSlashCommand('')).toBeNull()
  })

  it('filters by both English aliases and Chinese titles', () => {
    expect(filterComposerCommands('file').map((def) => def.id)).toContain('file')
    expect(filterComposerCommands('文件')[0].id).toBe('file')
    expect(filterComposerCommands('子智能体')[0].id).toBe('subagent')
    expect(filterComposerCommands('新对话')[0].id).toBe('new')
    expect(filterComposerCommands('不存在的指令')).toEqual([])
    expect(filterComposerCommands('').length).toBe(COMPOSER_COMMANDS.length)
    expect(findComposerCommand('/new')?.id).toBe('new')
  })

  it('keeps command menu groups contiguous and aliases visible', () => {
    const items = composerCommandMenuItems('')
    expect(items.length).toBe(COMPOSER_COMMANDS.length)
    const groups = items.map((item) => item.group)
    const seen = new Set<string>()
    for (const group of groups) {
      if (seen.has(group)) continue
      // 每组第一次出现之后不应再夹着别的组
      seen.add(group)
    }
    const uniqueOrdered = [...new Set(groups)]
    expect(groups).toEqual(uniqueOrdered.flatMap((group) => groups.filter((g) => g === group)))
    expect(items.find((item) => item.id === 'command:file')?.alias).toBe('/file')
    expect(items.find((item) => item.id === 'command:subagent')?.description).toContain('子智能体')
  })
})

const target = (patch: Partial<ComposerTargets['peers'][number]> = {}) => ({
  id: 'peer-a',
  name: '小美',
  description: '读文档、查资料的搭档',
  color: '#888888',
  kind: 'agent' as const,
  active: true,
  callable: true,
  shareWork: true,
  busy: false,
  currentDesktopKeys: ['d1'],
  ...patch
})

const sampleTargets: ComposerTargets = {
  mode: 'multi',
  peers: [
    target(),
    target({ id: 'peer-b', name: '小工', description: '写代码的搭档', active: false }),
    target({ id: 'peer-c', name: '小蜜', description: '关闭了呼叫', callable: false })
  ],
  sessions: [
    { id: 's1', title: '上次评审记录', updatedAt: 100 },
    { id: 's2', title: '读书笔记', updatedAt: 90 }
  ]
}

describe('@ mention menu', () => {
  it('groups files, one call action per active peer, and recent sessions', () => {
    const file = { path: '/w/src/a.ts', relative: 'src/a.ts', name: 'a.ts', kind: 'file' as const, size: 1024 }
    const items = buildAtMentionMenu({
      query: '',
      files: [file],
      targets: sampleTargets,
      selfAgentId: 'zhiliao'
    })
    expect(items[0].group).toBe('文件与文件夹')
    expect(items.find((item) => item.action.type === 'file')?.action).toMatchObject({
      type: 'file',
      candidate: { path: '/w/src/a.ts' }
    })
    expect(items.filter((item) => item.group === '桌面智能体').map((item) => item.label)).toEqual([
      '小美 · 呼叫'
    ])
    // 隐藏的或者关闭呼叫的身份不出现在可选菜单里
    expect(items.some((item) => item.label.includes('小工') || item.label.includes('小蜜'))).toBe(false)
    expect(items.filter((item) => item.group === '最近对话').map((item) => item.id)).toEqual([
      'session:s1',
      'session:s2'
    ])
  })

  it('adds a link candidate for a typed URL and filters peers/sessions by name', () => {
    const url = 'https://example.com/docs/page'
    const linkItems = buildAtMentionMenu({ query: url, files: [], targets: sampleTargets })
    expect(linkItems[0]).toMatchObject({
      group: '链接',
      action: { type: 'link', url }
    })
    const peerItems = buildAtMentionMenu({ query: '小美', files: [], targets: sampleTargets })
    expect(peerItems.every((item) => item.group !== '最近对话')).toBe(true)
    expect(peerItems.some((item) => item.label.startsWith('小美 · '))).toBe(true)
    const sessionItems = buildAtMentionMenu({ query: '读书', files: [], targets: sampleTargets })
    expect(sessionItems.map((item) => item.id)).toEqual(['session:s2'])
  })

  it('formats mention text for paths with spaces and for agents', () => {
    expect(composerMentionText('src/a.ts', 'file')).toBe('@src/a.ts')
    expect(composerMentionText('src/my dir', 'folder')).toBe('@"src/my dir/"')
    expect(composerAgentMentionText('小美')).toBe('@小美')
  })
})

describe('composer reference helpers', () => {
  it('dedupes references and strips agent mentions from the goal text', () => {
    const refs: ComposerReference[] = [
      { kind: 'file', path: '/w/a.ts' },
      { kind: 'file', path: '/w/a.ts' },
      { kind: 'agent', agentId: 'peer-a', name: '小美' },
      { kind: 'agent', agentId: 'peer-a', name: '小美' }
    ]
    expect(dedupeComposerReferences(refs)).toHaveLength(2)
    expect(new Set(refs.map(composerReferenceKey)).size).toBe(2)
    expect(composerReferenceLabel(refs[0])).toBe('a.ts')
    expect(composerReferenceLabel(refs[2])).toBe('@小美')
    expect(composerTextWithoutAgentMentions('@小美 帮我看看这个文件', refs)).toBe('帮我看看这个文件')
    expect(stripAgentMentions('@小美，帮我看看', ['小美'])).toBe('，帮我看看')
    expect(composerTextWithoutAgentMentions('没有点名', [refs[0]])).toBe('没有点名')
  })

  it('splits the unified /call arguments into targets, body, and new-session flag', () => {
    expect(splitAgentCommandInput('小美 帮我核对一下这个数字')).toEqual({
      targets: ['小美'],
      text: '帮我核对一下这个数字',
      newSession: false
    })
    expect(splitAgentCommandInput('@小工 修一下测试')).toEqual({
      targets: ['小工'],
      text: '修一下测试',
      newSession: false
    })
    expect(splitAgentCommandInput('--new 小美 换个话题')).toEqual({
      targets: ['小美'],
      text: '换个话题',
      newSession: true
    })
    expect(splitAgentCommandInput('小美,小工 一起看下')).toEqual({
      targets: ['小美', '小工'],
      text: '一起看下',
      newSession: false
    })
    expect(splitAgentCommandInput('小美')).toEqual({ targets: ['小美'], text: '', newSession: false })
    expect(splitAgentCommandInput('')).toEqual({ targets: [], text: '', newSession: false })
  })

  it('recognises only a bare http(s) URL and builds stable menu keys', () => {
    expect(isSingleUrl(' https://example.com/a ')).toBe('https://example.com/a')
    expect(isSingleUrl('https://example.com/a 帮我总结')).toBeNull()
    expect(isSingleUrl('ftp://example.com/a')).toBeNull()
    expect(composerTriggerKey(detectComposerTrigger('@小美', 3))).toBe('at:0:3:小美')
  })
})
