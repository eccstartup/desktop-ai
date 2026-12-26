import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { readContextBundle } from '../vendor/zhiliao-core/src/capability/context-bundle'
import {
  commitContextBundleImport,
  exportContextSelectionBundle,
  forgetContextBundleImport,
  previewContextBundleImportArchive,
  previewContextBundleImportDirectory,
  previewContextSelectionExport
} from '../src/main/capability/context-bundles'
import {
  listCapabilityInstallations,
  setCapabilityInstallEnabled,
  uninstallCapability
} from '../src/main/capability/installations'
import { materialManager } from '../src/main/materials/manager'
import { skillManager } from '../src/main/skills/manager'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import type { ContextBundleExportSelection } from '../src/shared/capability'

const dirs: string[] = []
const materialIds: string[] = []
const skillNames: string[] = []
const installIds: string[] = []
const importIds: string[] = []

function tmp(prefix = 'zhiliao-context-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

function makeZipFromDir(sourceDir: string, zipPath: string): void {
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:ZHILIAO_ZIP_SRC, $env:ZHILIAO_ZIP_DST)'
      ],
      { env: { ...process.env, ZHILIAO_ZIP_SRC: sourceDir, ZHILIAO_ZIP_DST: zipPath } }
    )
    return
  }
  execFileSync('/usr/bin/zip', ['-q', '-r', zipPath, '.'], { cwd: sourceDir })
}

function makeSkill(name: string): string {
  const content = `---\nname: ${name}\ndescription: context bundle export test skill\nversion: 1\n---\n\n# 步骤\n\n输出一句确认。\n`
  const saved = skillManager.save(name, content)
  expect(saved.ok).toBe(true)
  skillNames.push(name)
  const skill = skillManager.listAll().find((item) => item.name === name)
  expect(skill?.dir).toBeTruthy()
  return skill!.dir!
}

afterEach(() => {
  for (const id of materialIds.splice(0)) materialManager.delete(id)
  for (const id of importIds.splice(0)) forgetContextBundleImport(id)
  for (const id of installIds.splice(0)) uninstallCapability(id, { purgeData: true })
  for (const record of listCapabilityInstallations()) {
    if (record.id.startsWith('agent-skill:ctx-bundle-')) uninstallCapability(record.id, { purgeData: true })
  }
  for (const name of skillNames.splice(0)) skillManager.delete(name)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Context Bundle v1 desktop wiring', () => {
  it('exports only selected whitelist items, rewrites links and round-trips knowledge to a new snapshot', () => {
    const workspace = tmp()
    const artifact = path.join(workspace, 'report.md')
    fs.writeFileSync(artifact, '# 报告\n\n内容不含秘密。\n', 'utf8')
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# 项目约定\n\n先给结论。\n', 'utf8')

    const materialTitle = unique('知识')
    const content = `# 会议结论\n\n详见 [报告](${artifact})。\n\n不要外泄的私有标记：PRIVATE-CONVERSATION-ONLY。\n`
    const imported = materialManager.importText({
      title: materialTitle,
      text: content,
      source: { kind: 'web', url: 'https://example.com/source' },
      tags: ['会议', '上下文']
    })
    expect(imported.ok).toBe(true)
    materialIds.push(imported.material!.id)
    const skillName = unique('ctx-bundle-skill').replace(/[^a-z0-9-]/g, '-')
    makeSkill(skillName)

    // 另一份未选择的资料不应进入包。
    const other = materialManager.importText({
      title: unique('未选择资料'),
      text: '# 私有\n\nUNSELECTED-PRIVATE-MARKER\n',
      source: { kind: 'text' }
    })
    materialIds.push(other.material!.id)

    const selection: ContextBundleExportSelection = {
      materialIds: [imported.material!.id],
      skillNames: [skillName],
      artifactPaths: [artifact],
      instructionsSource: 'agents-md',
      workspaceRoot: workspace
    }
    const preview = previewContextSelectionExport(selection)
    expect(preview.ok).toBe(true)
    expect(preview.error).toBeUndefined()
    expect(preview.sensitive).toEqual([])
    const paths = preview.files.map((file) => file.path)
    expect(paths).toContain(`knowledge/${imported.material!.id}/source.md`)
    expect(paths).toContain('artifacts/report.md')
    expect(paths).toContain('AGENTS.md')
    expect(paths.some((item) => item.startsWith(`skills/${skillName}/`))).toBe(true)
    expect(paths.some((item) => item.includes(other.material!.id))).toBe(false)
    expect(paths.some((item) => item.includes('evidence') || item.includes('artifacts/art'))).toBe(false)

    const manifest = preview.manifest!
    expect(manifest.knowledge).toHaveLength(1)
    const expected = materialManager.getSnapshotContent(imported.material!.id)!
    expect(expected.ok).toBe(true)
    // 链接被改写 → 清单哈希对应改写后的正文；来源仍保留。
    expect(manifest.knowledge[0]!.contentHash).not.toBe(expected.snapshot!.contentHash)
    expect(manifest.knowledge[0]!.source).toEqual({ kind: 'web', url: 'https://example.com/source' })
    expect(manifest.knowledge[0]!.tags).toEqual(['会议', '上下文'])
    expect(manifest.knowledge[0]!.snapshotAt).toBe(expected.snapshot!.createdAt)
    expect(preview.unresolvedLinks).toEqual([])

    const target = path.join(tmp(), 'meeting-context')
    const written = exportContextSelectionBundle(target, selection)
    expect(written.ok).toBe(true)
    expect(written.path).toBe(target)
    const sourceOnDisk = fs.readFileSync(
      path.join(target, 'knowledge', imported.material!.id, 'source.md'),
      'utf8'
    )
    expect(sourceOnDisk).toContain('../../artifacts/report.md')
    expect(sourceOnDisk).not.toContain(artifact)
    expect(sourceOnDisk).not.toContain('UNSELECTED-PRIVATE-MARKER')
    expect(fs.existsSync(path.join(target, 'context.json'))).toBe(true)
    const read = readContextBundle(target)
    expect(read.ok).toBe(true)
    expect(read.unsupported).toEqual([])

    // 导入：先隔离暂存并预览，确认后才写新快照。
    const staged = previewContextBundleImportDirectory(target)
    expect(staged.ok).toBe(true)
    expect(staged.token).toBeTruthy()
    expect(staged.preview?.knowledge[0]?.id).toBe(imported.material!.id)
    expect(staged.preview?.skills[0]?.conflict).toBe(true) // 同 Skill 还在本地，冲突跳过
    expect(staged.preview?.conflicts.join('')).toContain('已存在')

    const result = commitContextBundleImport({
      token: staged.token!,
      includeSkills: false
    })
    expect(result.ok).toBe(true)
    importIds.push(result.recordId!)
    expect(result.skills).toEqual([])
    expect(result.knowledge).toHaveLength(1)
    const mapping = result.knowledge[0]!
    expect(mapping.bundleId).toBe(imported.material!.id)
    expect(mapping.materialId).not.toBe(imported.material!.id)
    materialIds.push(mapping.materialId)
    expect(mapping.snapshotId).not.toBe(expected.snapshot!.id)

    const newMaterial = materialManager.get(mapping.materialId)!
    expect(newMaterial.title).toBe(materialTitle)
    expect(newMaterial.source).toEqual({ kind: 'web', url: 'https://example.com/source' })
    expect(newMaterial.tags).toEqual(['会议', '上下文'])
    expect(newMaterial.contentHash).toBe(manifest.knowledge[0]!.contentHash)
    const newSnap = materialManager.getSnapshotContent(mapping.materialId, mapping.snapshotId)!
    expect(newSnap.ok).toBe(true)
    expect(newSnap.snapshot!.contentHash).toBe(mapping.contentHash)
    expect(newSnap.snapshot!.createdAt).toBe(expected.snapshot!.createdAt)
    expect(newSnap.content).toBe(sourceOnDisk)

    // 本地新快照可以被引用，状态为 current。
    const status = materialManager.citationStatus({
      ref: 'M1',
      materialId: mapping.materialId,
      snapshotId: mapping.snapshotId,
      title: newMaterial.title,
      source: newMaterial.source,
      excerpt: '',
      checkedAt: Date.now()
    })
    expect(status.state).toBe('current')

    // 原资料仍在，导入不覆盖。
    expect(materialManager.get(imported.material!.id)?.contentHash).toBe(expected.snapshot!.contentHash)
    expect(result.instructions?.ok).toBe(true)
    expect(result.artifacts[0]?.localPath && fs.existsSync(result.artifacts[0].localPath)).toBe(true)
    expect(fs.readFileSync(result.artifacts[0]!.localPath!, 'utf8')).toContain('报告')
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: workspace,
      agentId: ''
    })
    const importedInstruction = catalog.get(`context:context-bundle:${result.recordId}`)
    expect(importedInstruction?.origin).toBe('context-bundle')
    expect(importedInstruction?.context?.kind).toBe('instructions')
    expect(importedInstruction?.context?.content).toContain('先给结论')
  })

  it('supports zip import and refuses traversing / symlink content before commit', () => {
    const workspace = tmp()
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# 约定\n\n用中文。\n', 'utf8')
    const material = materialManager.importText({
      title: unique('zip知识'),
      text: '# 知识\n\nZIP-CONTENT-MARKER\n',
      source: { kind: 'text' }
    })
    materialIds.push(material.material!.id)
    const target = path.join(tmp(), 'bundle')
    const written = exportContextSelectionBundle(target, {
      materialIds: [material.material!.id],
      instructionsSource: 'agents-md',
      workspaceRoot: workspace
    })
    expect(written.ok).toBe(true)
    const zipPath = path.join(tmp(), 'bundle.zip')
    makeZipFromDir(target, zipPath)

    const preview = previewContextBundleImportArchive(zipPath)
    expect(preview.ok, preview.error).toBe(true)
    expect(preview.preview?.knowledge).toHaveLength(1)
    expect(preview.preview?.instructions?.present).toBe(true)
    const result = commitContextBundleImport({ token: preview.token! })
    expect(result.ok).toBe(true)
    importIds.push(result.recordId!)
    materialIds.push(result.knowledge[0]!.materialId)
    expect(result.knowledge[0]!.materialId).not.toBe(material.material!.id)
    expect(result.instructions?.ok).toBe(true)

    // 符号链接包：预览直接拒绝，不进入提交。
    const linkDir = tmp()
    fs.writeFileSync(path.join(linkDir, 'context.json'), '{}')
    const linkTarget = path.join(linkDir, 'outside-target.txt')
    fs.writeFileSync(linkTarget, 'outside\n')
    fs.symlinkSync(linkTarget, path.join(linkDir, 'leak.md'))
    const bad = previewContextBundleImportDirectory(linkDir)
    expect(bad.ok).toBe(false)
    expect(bad.token).toBeUndefined()
  })

  it('previews and blocks suspected secrets by default; explicit confirmation allows export', () => {
    const secret = 'sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const material = materialManager.importText({
      title: unique('含密钥资料'),
      text: `# 调试\n\nOPENAI_API_KEY=${secret}\n`,
      source: { kind: 'text' }
    })
    materialIds.push(material.material!.id)
    const selection: ContextBundleExportSelection = { materialIds: [material.material!.id] }
    const preview = previewContextSelectionExport(selection)
    expect(preview.ok).toBe(true)
    expect(preview.sensitive.length).toBeGreaterThan(0)
    expect(JSON.stringify(preview.sensitive)).not.toContain(secret)
    const target = path.join(tmp(), 'blocked')
    const blocked = exportContextSelectionBundle(target, selection)
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain('敏感信息')
    expect(fs.existsSync(target)).toBe(false)
    const allowed = exportContextSelectionBundle(target, selection, { allowSensitive: true })
    expect(allowed.ok).toBe(true)
    expect(fs.existsSync(path.join(target, 'context.json'))).toBe(true)
  })

  it('imports bundle skills through installation lifecycle (disabled until enabled)', () => {
    const name = unique('ctx-bundle-skill').replace(/[^a-z0-9-]/g, '-')
    const dir = makeSkill(name)
    const material = materialManager.importText({
      title: unique('skill知识'),
      text: '# K\n\nskill bundle round trip\n',
      source: { kind: 'text' }
    })
    materialIds.push(material.material!.id)
    const target = path.join(tmp(), 'skill-bundle')
    expect(exportContextSelectionBundle(target, { skillNames: [name] }).ok).toBe(true)
    // 模拟包从另一台机器带来：删掉本地同名 Skill 后再导入。
    expect(skillManager.delete(name)).toEqual({ ok: true })
    skillNames.splice(skillNames.indexOf(name), 1)
    expect(fs.existsSync(dir)).toBe(false)

    const staged = previewContextBundleImportDirectory(target)
    expect(staged.ok).toBe(true)
    expect(staged.preview?.skills).toHaveLength(1)
    expect(staged.preview?.skills[0]?.conflict).toBe(false)
    const result = commitContextBundleImport({ token: staged.token! })
    expect(result.ok).toBe(true)
    importIds.push(result.recordId!)
    const installed = result.skills[0]
    expect(installed?.ok).toBe(true)
    const installationId = installed!.installationId!
    installIds.push(installationId)
    const record = listCapabilityInstallations().find((item) => item.id === installationId)!
    expect(record.enabled).toBe(false)
    expect(record.skills.map((item) => item.name)).toContain(name)
    expect(skillManager.get(name)).toBeNull()
    expect(setCapabilityInstallEnabled(installationId, true).ok).toBe(true)
    expect(skillManager.get(name)?.description).toContain('context bundle')
    expect(setCapabilityInstallEnabled(installationId, false).ok).toBe(true)
  })
})
