import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readContextBundle,
  writeContextBundle
} from '../vendor/zhiliao-core/src/capability/context-bundle'
import {
  commitContextBundleImport,
  exportContextBundleImportReexport,
  forgetContextBundleImport,
  importedBundleInstructionDescriptors,
  previewContextBundleImportDirectory,
  previewContextBundleImportReexport,
  readContextBundleImportRecords,
  setContextBundleInstructionEnabled
} from '../src/main/capability/context-bundles'
import {
  listCapabilityInstallations,
  uninstallCapability
} from '../src/main/capability/installations'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { materialManager } from '../src/main/materials/manager'
import { skillManager } from '../src/main/skills/manager'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'

const FIXTURE = path.join(
  process.cwd(),
  'test',
  'fixtures',
  'interoperable',
  'context-bundle-meeting-2026'
)
const dirs: string[] = []
const importIds: string[] = []
const materialIds: string[] = []
const skillNames: string[] = []

function tmp(prefix = 'zhiliao-context-history-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

function copyFixtureTo(target: string): void {
  fs.cpSync(FIXTURE, target, { recursive: true })
}

/** 改一份 fixture 的 SKILL.md 并同步 context.json 的哈希 / 大小 / totals。 */
function rewriteSkillMarker(bundleRoot: string, marker: string): void {
  const skillPath = path.join(bundleRoot, 'skills', 'meeting-summary', 'SKILL.md')
  const content = fs.readFileSync(skillPath, 'utf8') + `\n${marker}\n`
  fs.writeFileSync(skillPath, content, 'utf8')
  const manifestPath = path.join(bundleRoot, 'context.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    skills: Array<{ files: Array<{ path: string; sha256: string; bytes: number }> }>
    totals: { files: number; bytes: number }
  }
  const file = manifest.skills[0]!.files.find(
    (item) => item.path === 'skills/meeting-summary/SKILL.md'
  )!
  const buffer = Buffer.from(content, 'utf8')
  file.bytes = buffer.length
  file.sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
  // 重算 totals：直接遍历目录里除 context.json 外的所有文件。
  let files = 0
  let bytes = 0
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(bundleRoot, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(child)
      else if (child !== 'context.json') {
        files += 1
        bytes += fs.statSync(path.join(bundleRoot, child)).size
      }
    }
  }
  walk('')
  manifest.totals = { files, bytes }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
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

afterEach(() => {
  // 每个测试文件有独立的 data 目录；清理本文件创建的全部导入、安装与资料。
  for (const record of readContextBundleImportRecords()) {
    for (const item of record.knowledge) materialManager.delete(item.materialId)
    for (const item of record.skills) {
      if (item.ok && item.installationId) {
        uninstallCapability(item.installationId, { purgeData: true })
      }
    }
    forgetContextBundleImport(record.id)
  }
  importIds.splice(0)
  for (const id of materialIds.splice(0)) materialManager.delete(id)
  for (const name of skillNames.splice(0)) skillManager.delete(name)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Context Bundle 导入历史与冲突替换', () => {
  it('导入样例包后可按文档启停 AGENTS.md，并反映在能力目录与任务计划里', () => {
    const staged = previewContextBundleImportDirectory(FIXTURE)
    expect(staged.ok).toBe(true)
    const result = commitContextBundleImport({ token: staged.token! })
    expect(result.ok).toBe(true)
    importIds.push(result.recordId!)
    for (const item of result.knowledge) materialIds.push(item.materialId)

    const record = readContextBundleImportRecords().find((item) => item.id === result.recordId)!
    expect(record.instructions?.enabled).not.toBe(false)

    const descriptors = importedBundleInstructionDescriptors()
    expect(descriptors).toHaveLength(1)
    expect(descriptors[0]?.enabled).toBe(true)

    const dir = tmp()
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: { ...getSettings(), project: { ...getSettings().project, enabled: false, instructions: '' } },
      config: getConfig(),
      skills: [],
      mcpServers: []
    })
    const env = fakeEnv(dir)
    const policy: ToolPolicyContext = {
      source: 'chat',
      cuaEnabled: true,
      env,
      features: { memory: true, skills: true, web: true }
    }
    const before = resolveRuntimeCapabilityPlan({
      taskId: 'ctx-import-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '整理会议',
      catalog,
      env,
      policy,
      now: 1
    })
    const sourceId = `context:context-bundle:${result.recordId}`
    expect(before.context.map((item) => item.source)).toContain(sourceId)

    const off = setContextBundleInstructionEnabled(result.recordId!, false)
    expect(off.ok).toBe(true)
    expect(importedBundleInstructionDescriptors()[0]?.enabled).toBe(false)
    expect(importedBundleInstructionDescriptors()[0]?.disabledReason).toContain('停用')

    const afterCatalog = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: { ...getSettings(), project: { ...getSettings().project, enabled: false, instructions: '' } },
      config: getConfig(),
      skills: [],
      mcpServers: []
    }).catalog
    const after = resolveRuntimeCapabilityPlan({
      taskId: 'ctx-import-2',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '整理会议',
      catalog: afterCatalog,
      env,
      policy,
      now: 2
    })
    expect(after.context.map((item) => item.source)).not.toContain(sourceId)
    expect(after.excluded.find((item) => item.id === sourceId)?.code).toBe('disabled')

    // 重新启用后恢复。
    expect(setContextBundleInstructionEnabled(result.recordId!, true).ok).toBe(true)
    expect(importedBundleInstructionDescriptors()[0]?.enabled).toBe(true)
  })

  it('同名 Skill 冲突可显式替换受管安装，但不会替换本地 Skill', () => {
    const staged = previewContextBundleImportDirectory(FIXTURE)
    expect(staged.ok).toBe(true)
    expect(staged.preview?.skills[0]).toMatchObject({ conflict: false })
    const first = commitContextBundleImport({ token: staged.token! })
    expect(first.ok).toBe(true)
    importIds.push(first.recordId!)
    for (const item of first.knowledge) materialIds.push(item.materialId)
    expect(first.skills[0]?.ok).toBe(true)
    const installationId = first.skills[0]!.installationId!

    // 换一份改了正文的包：应先报告“已安装，可替换”。
    const changedRoot = tmp()
    copyFixtureTo(changedRoot)
    rewriteSkillMarker(changedRoot, 'NEW-MARKER-FROM-V2')
    const second = previewContextBundleImportDirectory(changedRoot)
    expect(second.ok).toBe(true)
    expect(second.preview?.skills[0]).toMatchObject({
      name: 'meeting-summary',
      conflict: true,
      conflictKind: 'installed',
      replaceable: true
    })

    // 默认策略仍然是跳过，不覆盖。
    const skipped = commitContextBundleImport({ token: second.token! })
    expect(skipped.ok).toBe(true)
    importIds.push(skipped.recordId!)
    expect(skipped.skills[0]?.ok).toBe(false)

    // 显式 replace → 升级既有安装，内容变成新版。
    const third = previewContextBundleImportDirectory(changedRoot)
    expect(third.ok).toBe(true)
    const replaced = commitContextBundleImport({
      token: third.token!,
      conflictPolicy: 'replace'
    })
    expect(replaced.ok).toBe(true)
    importIds.push(replaced.recordId!)
    for (const item of replaced.knowledge) materialIds.push(item.materialId)
    expect(replaced.skills[0]).toMatchObject({ name: 'meeting-summary', ok: true })
    expect(replaced.skills[0]?.installationId).toBe(installationId)
    const record = listCapabilityInstallations().find((item) => item.id === installationId)!
    const body = fs.readFileSync(path.join(record.skills[0]!.dir, 'SKILL.md'), 'utf8')
    expect(body).toContain('NEW-MARKER-FROM-V2')
    // 默认导入的安装是停用的；替换保留原启用状态（仍为停用）。
    expect(record.enabled).toBe(false)

    // 本地 / 内置同名 Skill：冲突可报告，但不可替换，也不会被覆盖。
    const localName = unique('cb-local').replace(/[^a-z0-9-]/g, '-')
    const saved = skillManager.save(
      localName,
      `---\nname: ${localName}\ndescription: local conflict skill\n---\n\n本地正文\n`
    )
    expect(saved.ok).toBe(true)
    skillNames.push(localName)
    const localDir = skillManager.listAll().find((item) => item.name === localName)!.dir!
    const localBundle = path.join(tmp(), 'local-conflict-bundle')
    const written = writeContextBundle(localBundle, { skills: [{ dir: localDir }] })
    expect(written.ok).toBe(true)
    const localPreview = previewContextBundleImportDirectory(localBundle)
    expect(localPreview.ok).toBe(true)
    expect(localPreview.preview?.skills[0]).toMatchObject({
      name: localName,
      conflict: true,
      conflictKind: 'local'
    })
    expect(localPreview.preview?.skills[0]?.replaceable).not.toBe(true)
    const localImport = commitContextBundleImport({
      token: localPreview.token!,
      conflictPolicy: 'replace'
    })
    expect(localImport.ok).toBe(true)
    importIds.push(localImport.recordId!)
    expect(localImport.skills[0]?.ok).toBe(false)
    expect(fs.readFileSync(path.join(localDir, 'SKILL.md'), 'utf8')).toContain('本地正文')
  })

  it('导入记录可以按本地已导入内容一键重新导出，哈希与来源可核对', () => {
    const staged = previewContextBundleImportDirectory(FIXTURE)
    const result = commitContextBundleImport({ token: staged.token! })
    expect(result.ok).toBe(true)
    importIds.push(result.recordId!)
    for (const item of result.knowledge) materialIds.push(item.materialId)

    const preview = previewContextBundleImportReexport(result.recordId!)
    expect(preview.ok).toBe(true)
    expect(preview.error).toBeUndefined()
    expect(preview.files.some((file) => file.path === 'AGENTS.md')).toBe(true)
    expect(preview.files.some((file) => file.path === 'artifacts/action-items.md')).toBe(true)
    expect(preview.manifest?.knowledge[0]?.title).toBe('2026 Q4 规划会议决定')
    expect(preview.manifest?.knowledge[0]?.source).toEqual({
      kind: 'web',
      url: 'https://example.com/q4-planning'
    })

    const outDir = tmp()
    const target = path.join(outDir, 'reexport')
    const exported = exportContextBundleImportReexport(target, result.recordId!)
    expect(exported.ok).toBe(true)
    expect(exported.error).toBeUndefined()

    const roundTrip = readContextBundle(target)
    expect(roundTrip.ok).toBe(true)
    expect(roundTrip.knowledge).toHaveLength(1)
    expect(roundTrip.knowledge[0]?.content).toContain('决定 A')
    expect(roundTrip.knowledge[0]?.contentHash).toBe(result.knowledge[0]?.contentHash)
    expect(roundTrip.knowledge[0]?.license).toBe('CC-BY-4.0')
    expect(roundTrip.knowledge[0]?.source).toEqual({
      kind: 'web',
      url: 'https://example.com/q4-planning'
    })
    expect(roundTrip.skills.map((item) => item.name)).toEqual(['meeting-summary'])
    expect(roundTrip.artifacts[0]?.relativePath).toBe('action-items.md')
    expect(roundTrip.instructions?.content).toContain('先给结论')

    // 停用指令后重新导出不再包含 AGENTS.md。
    setContextBundleInstructionEnabled(result.recordId!, false)
    const disabledPreview = previewContextBundleImportReexport(result.recordId!)
    expect(disabledPreview.ok).toBe(true)
    expect(disabledPreview.manifest?.instructions).toBeUndefined()

    // 本地资料快照被删除时，预览报告跳过而不是伪造内容。
    materialManager.delete(result.knowledge[0]!.materialId)
    const missing = previewContextBundleImportReexport(result.recordId!)
    expect(missing.ok).toBe(true)
    expect(missing.skipped.some((item) => item.includes('知识'))).toBe(true)
  })
})
