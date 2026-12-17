import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { materialManager } from '../src/main/materials/manager'
import { MaterialCitationRegistry } from '../src/main/materials/citations'
import type { MaterialCitation } from '../src/shared/agent'

describe('materials library', () => {
  it('allocates stable refs and restores them after resume', () => {
    const registry = new MaterialCitationRegistry()
    const seed = {
      materialId: 'mat_x',
      snapshotId: 'snap_x',
      title: '合同',
      source: { kind: 'file' as const, path: '/tmp/x.md' },
      chunkId: 'mat_x_c0',
      excerpt: '付款条件'
    }
    const first = registry.register(seed)
    expect(first.ref).toBe('M1')
    expect(registry.register(seed).ref).toBe('M1')
    const second = registry.register({ ...seed, chunkId: 'mat_x_c1' })
    expect(second.ref).toBe('M2')
    expect(registry.refsIn('看 [资料 M2]，而不是 [资料 M9] 或 [M1]')).toEqual(['M2', 'M9', 'M1'])
    expect(registry.invalidRefsIn('看 [资料 M2] 和 [资料 M9]')).toEqual(['M9'])
    expect(registry.referencedIn('[资料 M1] 和 [资料 M2]').map((c) => c.ref)).toEqual(['M1', 'M2'])

    const restored = new MaterialCitationRegistry()
    restored.restore(registry.list())
    expect(restored.list().map((c) => c.ref)).toEqual(['M1', 'M2'])
    expect(restored.register({ ...seed, chunkId: 'mat_x_c2' }).ref).toBe('M3')
  })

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

  it('keeps immutable snapshots on refresh and locates cited excerpts', async () => {
    const file = path.join(os.tmpdir(), `zhiliao-material-refresh-${Date.now()}.md`)
    const tokenV1 = `首版条款-${Date.now()}`
    const tokenV2 = `第二版条款-${Date.now()}`
    fs.writeFileSync(file, `# 合同\n\n## 付款\n${tokenV1}：首付款 30%。`, 'utf8')
    try {
      const imported = materialManager.importFile(file)
      expect(imported.ok).toBe(true)
      const id = imported.material!.id
      const firstSnapshot = imported.material!.latestSnapshotId!
      expect(imported.material!.snapshotCount).toBe(1)

      const hits = materialManager.search(tokenV1)
      const hit = hits.find((h) => h.materialId === id)
      expect(hit).toBeTruthy()
      expect(hit!.snapshotId).toBe(firstSnapshot)
      expect(hit!.headingPath).toEqual(['合同', '付款'])
      expect(hit!.charStart).toBeGreaterThanOrEqual(0)
      expect(hit!.charEnd!).toBeGreaterThan(hit!.charStart!)
      const located = materialManager.read(id, { offset: hit!.charStart, maxChars: hit!.charEnd! - hit!.charStart! })
      expect(located.ok).toBe(true)
      expect(located.text).toContain(tokenV1)

      fs.writeFileSync(file, `# 合同\n\n## 付款\n${tokenV2}：首付款 50%。`, 'utf8')
      const refreshed = await materialManager.refresh(id)
      expect(refreshed.ok).toBe(true)
      expect(refreshed.changed).toBe(true)
      const secondSnapshot = refreshed.material!.latestSnapshotId!
      expect(secondSnapshot).not.toBe(firstSnapshot)
      expect(refreshed.material!.snapshotCount).toBe(2)
      expect(materialManager.listSnapshots(id).map((s) => s.id)).toEqual([
        firstSnapshot,
        secondSnapshot
      ])

      const oldRead = materialManager.read(id, { snapshotId: firstSnapshot })
      expect(oldRead.ok).toBe(true)
      expect(oldRead.text).toContain(tokenV1)
      expect(oldRead.outdated).toBe(true)
      const newRead = materialManager.read(id)
      expect(newRead.text).toContain(tokenV2)
      expect(newRead.text).not.toContain(tokenV1)

      const citation: MaterialCitation = {
        ref: 'M1',
        materialId: id,
        snapshotId: firstSnapshot,
        title: imported.material!.title,
        source: imported.material!.source,
        chunkId: hit!.chunkId,
        headingPath: hit!.headingPath,
        charStart: hit!.charStart,
        charEnd: hit!.charEnd,
        excerpt: tokenV1,
        checkedAt: Date.now()
      }
      expect(materialManager.citationStatus(citation).state).toBe('outdated')
      const detail = materialManager.citationDetail(citation)
      expect(detail.ok).toBe(true)
      expect(detail.text).toContain(tokenV1)
      expect(detail.text).not.toContain(tokenV2)
      expect(detail.status?.latestSnapshotId).toBe(secondSnapshot)

      const unchanged = await materialManager.refresh(id)
      expect(unchanged.ok).toBe(true)
      expect(unchanged.changed).toBe(false)
      expect(materialManager.listSnapshots(id)).toHaveLength(2)

      materialManager.delete(id)
      expect(materialManager.citationStatus(citation).state).toBe('missing')
      expect(oldRead.ok).toBe(true)
    } finally {
      fs.rmSync(file, { force: true })
    }
  })
})
