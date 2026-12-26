/**
 * 资料与 Context Bundle 成果的只读上下文 Provider。
 *
 * 这里只声明“这个任务按身份可见哪些知识快照 / 导入成果、来源和哈希是什么”，
 * 不把正文注入系统提示。知识正文仍由 search_materials / read_material 按需读取，
 * 成果仍按受管路径读取原文件。
 */

import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import type { CapabilityDescriptor } from '../../../../vendor/zhiliao-core/src/capability/types'
import type { ContextBundleImportRecord } from '../../../shared/capability'
import { materialManager } from '../../materials/manager'
import { readContextBundleImportRecords } from '../context-bundles'

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function safeImportRecords(): ContextBundleImportRecord[] {
  try {
    return readContextBundleImportRecords()
  } catch {
    return []
  }
}

function importedKnowledgeRecords(
  records: ContextBundleImportRecord[]
): Map<string, ContextBundleImportRecord> {
  const out = new Map<string, ContextBundleImportRecord>()
  for (const record of records) {
    for (const item of record.knowledge) {
      if (!out.has(item.materialId)) out.set(item.materialId, record)
    }
  }
  return out
}

/**
 * 资料库可见的不可变知识快照。停用的资料仍进入目录（enabled=false），
 * 由 Resolver 给出 disabled 原因，方便回答“为什么这次任务没有这份资料”。
 */
export function knowledgeContextDescriptors(agentId?: string): CapabilityDescriptor[] {
  const records = safeImportRecords()
  const imported = importedKnowledgeRecords(records)
  const out: CapabilityDescriptor[] = []
  for (const meta of materialManager.list(agentId)) {
    let snapshots: ReturnType<typeof materialManager.listSnapshots>
    try {
      snapshots = materialManager.listSnapshots(meta.id, agentId)
    } catch {
      snapshots = []
    }
    const snapshot =
      snapshots.find((item) => item.id === meta.latestSnapshotId) ??
      snapshots[snapshots.length - 1]
    if (!snapshot) continue
    const importRecord = imported.get(meta.id)
    const importedFromBundle = Boolean(importRecord)
    out.push({
      id: `context:material:${meta.id}@${snapshot.id}`,
      kind: 'context',
      packageId: `context:material:${meta.id}`,
      origin: importedFromBundle ? 'context-bundle' : 'local',
      title: meta.title,
      description: '资料库中的不可变知识快照；这里只声明来源与哈希，正文通过资料工具按需读取',
      provides: [`knowledge:${meta.id}`],
      health: 'ready',
      enabled: meta.enabled,
      ...(meta.enabled ? {} : { disabledReason: '这份资料已停用' }),
      source: importedFromBundle
        ? `资料库 · ${importRecord?.sourceName ?? 'Context Bundle 导入'}`
        : '资料库',
      context: {
        kind: 'knowledge',
        priority: 15,
        sha256: snapshot.contentHash,
        snapshotId: snapshot.id,
        snapshotAt: snapshot.createdAt,
        chars: snapshot.chars,
        ...(meta.source.kind === 'web' && meta.source.url ? { sourceUrl: meta.source.url } : {}),
        ...(snapshot.metadata?.license ? { license: snapshot.metadata.license } : {})
      }
    })
  }
  return out
}

/**
 * Context Bundle 导入的用户成果（受管目录原文件）。
 * 不读取、不包含内部 artifacts/ 工具输出证据。
 */
export function importedArtifactContextDescriptors(agentId?: string): CapabilityDescriptor[] {
  const out: CapabilityDescriptor[] = []
  for (const record of safeImportRecords()) {
    if (record.ownerAgentId && agentId && record.ownerAgentId !== agentId) continue
    for (const item of record.artifacts) {
      const id = `context:artifact:${record.id}:${item.relativePath}`
      const title = path.basename(item.relativePath) || item.relativePath
      let health: CapabilityDescriptor['health'] = 'ready'
      let healthReason: string | undefined
      try {
        const stat = fs.lstatSync(item.localPath)
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('不是普通文件')
        if (stat.size !== item.bytes) throw new Error('文件大小与导入记录不一致')
        const actualSha = crypto.createHash('sha256').update(fs.readFileSync(item.localPath)).digest('hex')
        if (actualSha !== item.sha256) throw new Error('内容哈希与导入记录不一致')
      } catch (err) {
        health = 'error'
        healthReason = `导入成果不可用：${messageOf(err)}`
      }
      out.push({
        id,
        kind: 'context',
        packageId: `context-bundle:${record.id}`,
        origin: 'context-bundle',
        title: `用户成果 · ${title}`,
        description: '从 Context Bundle 导入的用户成果（原文件；按路径读取）',
        provides: [`artifact:${item.relativePath}`],
        health,
        ...(healthReason ? { healthReason } : {}),
        enabled: true,
        source: record.sourceName
          ? `Context Bundle · ${record.sourceName}`
          : 'Context Bundle 导入',
        context: {
          kind: 'artifact',
          priority: 5,
          path: item.relativePath,
          sha256: item.sha256,
          bytes: item.bytes
        }
      })
    }
  }
  return out
}
