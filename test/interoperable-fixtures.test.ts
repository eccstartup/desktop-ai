import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  readContextBundle,
  validateAgentSkill
} from '../vendor/zhiliao-core/src/capability/index'
import { readZhiliaoField, zhiliaoMetadataKey } from '../vendor/zhiliao-core/src/capability/namespace'
import { previewCapabilityInstall } from '../src/main/capability/installations'

const FIXTURES = path.join(process.cwd(), 'test', 'fixtures', 'interoperable')

describe('标准样例包（阶段 0 冻结边界）', () => {
  it('Agent Plugins 1.1.0 样例包含 Skills / MCP / hooks，预览报告 hooks 不支持且不执行', () => {
    const preview = previewCapabilityInstall(path.join(FIXTURES, 'agent-plugin-meeting-notes'))
    expect(preview.ok).toBe(true)
    expect(preview.kind).toBe('agent-plugin')
    expect(preview.name).toBe('meeting-notes-demo')
    expect(preview.version).toBe('1.0.0')
    expect(preview.skills.map((item) => item.name)).toEqual(['meeting-notes'])
    expect(preview.mcpServers).toHaveLength(1)
    expect(preview.mcpServers[0]).toMatchObject({
      name: 'meeting-notes-demo.notes',
      server: 'notes',
      transport: 'stdio'
    })
    expect(preview.hooksPresent).toBe(true)
    expect(preview.unsupported).toContain('hooks')
    expect(preview.requirements.length).toBeGreaterThan(0)
  })

  it('无效的 Agent Plugins 包被拒绝', () => {
    const preview = previewCapabilityInstall(path.join(FIXTURES, 'invalid-agent-plugin'))
    expect(preview.ok).toBe(false)
    expect(preview.error).toBeTruthy()
  })

  it('Context Bundle v1 样例的清单、哈希、来源与目录都可核对', () => {
    const bundle = readContextBundle(path.join(FIXTURES, 'context-bundle-meeting-2026'))
    expect(bundle.ok).toBe(true)
    expect(bundle.error).toBeUndefined()
    expect(bundle.instructions?.sha256).toBeTruthy()
    expect(bundle.skills.map((item) => item.name)).toEqual(['meeting-summary'])
    expect(bundle.knowledge).toHaveLength(1)
    expect(bundle.knowledge[0]).toMatchObject({
      id: 'decisions',
      title: '2026 Q4 规划会议决定',
      source: { kind: 'web', url: 'https://example.com/q4-planning' },
      tags: ['meeting', 'decision'],
      license: 'CC-BY-4.0'
    })
    expect(bundle.knowledge[0]?.contentHash).toMatch(/^[a-f0-9]{64}$/)
    expect(bundle.artifacts.map((item) => item.relativePath)).toEqual(['action-items.md'])
    expect(bundle.unsupported).toEqual([])
    expect(bundle.issues.filter((item) => item.severity === 'error')).toEqual([])
  })

  it('Agent Skills 的知了私有提示通过自有命名空间读取，不写进标准字段', () => {
    const raw = [
      '---',
      'name: namespaced-skill',
      'description: namespaced host fields',
      'metadata:',
      `  ${zhiliaoMetadataKey('risk')}: write`,
      '---',
      '',
      '正文'
    ].join('\n')
    const validation = validateAgentSkill(raw, { directoryName: 'namespaced-skill' })
    expect(validation.ok).toBe(true)
    const doc = validation.skill!
    expect(doc.extensions).toEqual({})
    expect(readZhiliaoField(doc.metadata, doc.extensions, 'risk')).toBe('write')
    // 旧式非标准顶层字段仍能读取，保持历史 Skill 兼容。
    expect(readZhiliaoField(undefined, { risk: 'safe' }, 'risk')).toBe('safe')
  })
})
