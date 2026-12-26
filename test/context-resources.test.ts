import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import { knowledgeContextDescriptors } from '../src/main/capability/providers/resources'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import {
  commitContextBundleImport,
  forgetContextBundleImport,
  previewContextBundleImportDirectory,
  readContextBundleImportRecords
} from '../src/main/capability/context-bundles'
import { materialManager } from '../src/main/materials/manager'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'

const FIXTURE = path.join(__dirname, 'fixtures', 'interoperable', 'context-bundle-meeting-2026')
const dirs: string[] = []
const materialIds: string[] = []
const importIds: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-context-resource-'))
  dirs.push(dir)
  return dir
}

function fakeEnv(workspaceRoot: string): ResolvedAgentEnvironment {
  return {
    agentId: MAIN_AGENT_ID,
    agentName: '测试',
    agentKind: 'main',
    workspaceRoot,
    tools: { enabled: '*' },
    permissionProfile: { id: 'default', name: '默认', description: '' },
    allowOutsideWorkspace: false
  }
}

function policyFor(env: ResolvedAgentEnvironment): ToolPolicyContext {
  return {
    source: 'chat',
    cuaEnabled: true,
    env,
    features: { memory: true, skills: true, web: true }
  }
}

function catalogFor(workspaceRoot: string) {
  return buildRuntimeCapabilityCatalog({
    registry: new ToolRegistry(),
    workspaceRoot,
    settings: {
      ...getSettings(),
      project: { ...getSettings().project, enabled: false, instructions: '' }
    },
    config: getConfig(),
    skills: [],
    mcpServers: [],
    agentId: MAIN_AGENT_ID
  }).catalog
}

afterEach(() => {
  for (const id of importIds.splice(0)) forgetContextBundleImport(id)
  for (const id of materialIds.splice(0)) materialManager.delete(id)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('知识资料与用户成果进入 TaskCapabilityPlan.context', () => {
  it('declares enabled knowledge snapshots with provenance, but keeps body out of the plan', () => {
    const workspace = tmp()
    const imported = materialManager.importText({
      title: '季度报告参考资料',
      text: '# 参考资料\n\nBODY-NOT-COPIED-INTO-PLAN\n',
      source: { kind: 'web', url: 'https://example.com/source' },
      tags: ['报告']
    })
    expect(imported.ok).toBe(true)
    const material = imported.material!
    materialIds.push(material.id)
    const snapshots = materialManager.listSnapshots(material.id)
    const snapshot = snapshots.find((item) => item.id === material.latestSnapshotId)!
    expect(snapshot).toBeTruthy()

    const env = fakeEnv(workspace)
    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'context-resource-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '写季度报告',
      catalog: catalogFor(workspace),
      env,
      policy: policyFor(env),
      now: 1
    })
    const source = `context:material:${material.id}@${snapshot.id}`
    const binding = plan.context.find((item) => item.source === source)
    expect(binding).toMatchObject({
      source,
      kind: 'knowledge',
      title: '季度报告参考资料',
      sha256: snapshot.contentHash,
      snapshotId: snapshot.id,
      snapshotAt: snapshot.createdAt,
      chars: snapshot.chars,
      sourceUrl: 'https://example.com/source'
    })
    expect(binding?.content).toBeUndefined()
    expect(plan.grants[source]).toEqual(['context:read'])

    const descriptor = knowledgeContextDescriptors(MAIN_AGENT_ID).find((item) => item.id === source)
    expect(descriptor?.origin).toBe('local')

    // 停用后的资料仍在目录里，但不会进入计划，并给出稳定原因。
    expect(materialManager.setEnabled(material.id, false).ok).toBe(true)
    const off = resolveRuntimeCapabilityPlan({
      taskId: 'context-resource-2',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '写季度报告',
      catalog: catalogFor(workspace),
      env,
      policy: policyFor(env),
      now: 2
    })
    expect(off.context.some((item) => item.source === source)).toBe(false)
    expect(off.excluded.find((item) => item.id === source)?.code).toBe('disabled')

    // 按身份可见性过滤：别的身份拥有的资料不会出现在主身份计划里。
    const owned = materialManager.importText({
      title: '别的身份的资料',
      text: '# 私有\n\nOTHER-IDENTITY-ONLY\n',
      source: { kind: 'text' },
      ownerAgentId: 'agent-other'
    })
    expect(owned.ok).toBe(true)
    materialIds.push(owned.material!.id)
    expect(
      knowledgeContextDescriptors(MAIN_AGENT_ID).some((item) =>
        item.provides.includes(`knowledge:${owned.material!.id}`)
      )
    ).toBe(false)
    expect(
      knowledgeContextDescriptors('agent-other').some((item) =>
        item.provides.includes(`knowledge:${owned.material!.id}`)
      )
    ).toBe(true)
  })

  it('declares imported Context Bundle artifacts, then removes them when the import record is forgotten', () => {
    const workspace = tmp()
    const staged = previewContextBundleImportDirectory(FIXTURE)
    expect(staged.ok).toBe(true)
    const imported = commitContextBundleImport({ token: staged.token!, includeSkills: false })
    expect(imported.ok, imported.error).toBe(true)
    const recordId = imported.recordId!
    importIds.push(recordId)
    for (const item of imported.knowledge) materialIds.push(item.materialId)
    expect(imported.artifacts.length).toBeGreaterThan(0)

    const record = readContextBundleImportRecords().find((item) => item.id === recordId)!
    const artifact = record.artifacts[0]!
    const source = `context:artifact:${recordId}:${artifact.relativePath}`

    const env = fakeEnv(workspace)
    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'context-resource-artifact-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '继续会议成果',
      catalog: catalogFor(workspace),
      env,
      policy: policyFor(env),
      now: 3
    })
    const binding = plan.context.find((item) => item.source === source)
    expect(binding).toMatchObject({
      source,
      kind: 'artifact',
      path: artifact.relativePath,
      sha256: artifact.sha256,
      bytes: artifact.bytes
    })
    expect(binding?.content).toBeUndefined()
    expect(plan.grants[source]).toEqual(['context:read'])

    // 导入的资料也被标记为 context-bundle 来源，而不是变成无来源的本地知识。
    const knowledge = imported.knowledge[0]!
    const knowledgeDescriptor = knowledgeContextDescriptors(MAIN_AGENT_ID).find(
      (item) => item.provides[0] === `knowledge:${knowledge.materialId}`
    )
    expect(knowledgeDescriptor?.origin).toBe('context-bundle')
    const knowledgeBinding = plan.context.find(
      (item) => item.source === knowledgeDescriptor?.id
    )
    expect(knowledgeBinding).toMatchObject({
      kind: 'knowledge',
      sha256: knowledge.contentHash
    })

    expect(forgetContextBundleImport(recordId).ok).toBe(true)
    importIds.splice(importIds.indexOf(recordId), 1)
    const after = resolveRuntimeCapabilityPlan({
      taskId: 'context-resource-artifact-2',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '继续会议成果',
      catalog: catalogFor(workspace),
      env,
      policy: policyFor(env),
      now: 4
    })
    expect(after.context.some((item) => item.source === source)).toBe(false)
  })
})
