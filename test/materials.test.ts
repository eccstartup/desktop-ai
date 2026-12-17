import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { materialManager } from '../src/main/materials/manager'

describe('materials library', () => {
  it('imports, chunks, searches, reads and isolates owned materials', () => {
    const token = `预算审批-${Date.now()}`
    const imported = materialManager.importText({
      title: `测试合同-${Date.now()}`,
      text: `# 总则\n这是${token}的说明。\n\n## 付款\n首付款为 30%。`,
      source: { kind: 'text' },
      ownerAgentId: 'agent_materials_a'
    })
    expect(imported.ok).toBe(true)
    const id = imported.material!.id
    expect(imported.material!.chunkCount).toBeGreaterThanOrEqual(2)
    const hits = materialManager.search(token, { agentId: 'agent_materials_a' })
    expect(hits.some((h) => h.materialId === id)).toBe(true)
    expect(materialManager.search(token, { agentId: 'agent_materials_b' })).toEqual([])
    const read = materialManager.read(id, { agentId: 'agent_materials_a' })
    expect(read.ok).toBe(true)
    expect(read.text).toContain(token)
    materialManager.delete(id)
    expect(materialManager.read(id, { agentId: 'agent_materials_a' }).ok).toBe(false)
  })

  it('imports a text file and deduplicates identical content', () => {
    const file = path.join(os.tmpdir(), `zhiliao-material-${Date.now()}.md`)
    fs.writeFileSync(file, '# 项目说明\n\n这是一份唯一的资料内容 zxqv-测试。', 'utf8')
    try {
      const first = materialManager.importFile(file)
      expect(first.ok).toBe(true)
      const second = materialManager.importFile(file)
      expect(second.ok).toBe(true)
      expect(second.duplicate).toBe(true)
      if (first.material) materialManager.delete(first.material.id)
    } finally {
      fs.rmSync(file, { force: true })
    }
  })
})
