import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installCapability,
  listCapabilityInstallations,
  previewCapabilityInstall,
  setCapabilityInstallAgents,
  setCapabilityInstallEnabled,
  uninstallCapability,
  upgradeCapability
} from '../src/main/capability/installations'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { mcpManager } from '../src/main/mcp/manager'
import { skillManager } from '../src/main/skills/manager'
import { ToolRegistry } from '../src/main/agent/tools/registry'

const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json'
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json'

const dirs: string[] = []
const userSkills: string[] = []

function tmp(prefix = 'zhiliao-install-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function skillMd(name: string, description: string, body = `# ${name}\n\nDo the thing.`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
}

interface PluginOptions {
  name: string
  version?: string
  skills?: Record<string, string>
  rawSkills?: Record<string, string>
  mcpServers?: Record<string, unknown>
  hooks?: string
}

function makePlugin(options: PluginOptions): string {
  const root = tmp(`zhiliao-${options.name}-src-`)
  fs.writeFileSync(
    path.join(root, 'plugin.json'),
    JSON.stringify({
      $schema: PLUGIN_SCHEMA,
      name: options.name,
      ...(options.version ? { version: options.version } : {}),
      description: 'test plugin'
    })
  )
  for (const [name, body] of Object.entries(options.skills ?? {})) {
    const dir = path.join(root, 'skills', name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMd(name, `${name} description`, body))
  }
  for (const [name, raw] of Object.entries(options.rawSkills ?? {})) {
    const dir = path.join(root, 'skills', name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), raw)
  }
  if (options.mcpServers) {
    fs.writeFileSync(
      path.join(root, 'mcp.json'),
      JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: options.mcpServers })
    )
  }
  if (options.hooks) fs.writeFileSync(path.join(root, 'hooks.json'), options.hooks)
  return root
}

function makeSkill(name: string, description = 'standalone skill'): string {
  const parent = tmp('zhiliao-skill-src-')
  const dir = path.join(parent, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMd(name, description))
  return dir
}

function stdioMcp(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'stdio',
    command: './bin/server',
    args: ['--data', '${PLUGIN_DATA}', '--root', '${PLUGIN_ROOT}'],
    env: { DATA_DIR: '${PLUGIN_DATA}' },
    cwd: './work',
    ...extra
  }
}

function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

afterEach(() => {
  for (const record of listCapabilityInstallations()) uninstallCapability(record.id, { purgeData: true })
  for (const name of userSkills.splice(0)) skillManager.delete(name)
  mcpManager.saveServers({})
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Agent Plugins / Agent Skills installation', () => {
  it('previews a plugin without writing files or executing hooks', () => {
    const name = unique('prev')
    const root = makePlugin({
      name,
      version: '1.2.3',
      skills: { good: 'use good' },
      rawSkills: { bad: 'not a skill' },
      mcpServers: {
        local: stdioMcp(),
        remote: { type: 'streamable-http', url: 'https://example.com/mcp' },
        legacy: { type: 'sse', url: 'https://example.com/sse' }
      },
      hooks: JSON.stringify({ postToolUse: [{ command: 'touch /tmp/should-not-run' }] })
    })
    const marker = '/tmp/should-not-run'
    fs.rmSync(marker, { force: true })

    const preview = previewCapabilityInstall(root)
    expect(preview.ok).toBe(true)
    expect(preview.kind).toBe('agent-plugin')
    expect(preview.name).toBe(name)
    expect(preview.version).toBe('1.2.3')
    expect(preview.hooksPresent).toBe(true)
    expect(preview.unsupported).toContain('hooks')
    expect(preview.unsupported).toContain(`mcp:${name}.legacy`)
    expect(preview.skills.find((s) => s.name === 'good')?.ok).toBe(true)
    expect(preview.skills.find((s) => s.name === 'bad')?.ok).toBe(false)
    expect(preview.mcpServers.find((s) => s.name === `${name}.local`)?.transport).toBe('stdio')
    expect(preview.mcpServers.find((s) => s.name === `${name}.remote`)?.transport).toBe('http')
    expect(preview.mcpServers.find((s) => s.name === `${name}.legacy`)?.transport).toBe('unsupported')
    expect(preview.requirements).toContain('skill:good')
    expect(preview.requirements).toContain(`mcp:${name}.local`)
    expect(preview.requirements).toContain('process:./bin/server')
    expect(preview.requirements).toContain('network:example.com')
    expect(preview.conflicts).toEqual([])
    expect(preview.alreadyInstalled).toBeUndefined()

    // 预览不应创建安装目录或 mcp.json 条目，也没有执行 hooks。
    expect(listCapabilityInstallations()).toEqual([])
    expect(Object.keys(mcpManager.rawServers())).toEqual([])
    expect(fs.existsSync(marker)).toBe(false)
  })

  it('installs a plugin disabled, then lets enable/disable control skills and MCP', () => {
    const name = unique('inst')
    const root = makePlugin({
      name,
      version: '1.0.0',
      skills: { good: 'plugin skill body' },
      rawSkills: { bad: 'not a skill' },
      mcpServers: {
        local: stdioMcp(),
        remote: { type: 'streamable-http', url: 'https://example.com/mcp' }
      },
      hooks: '{}'
    })
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(root, 'bin', 'server'), '#!/bin/sh\nexit 0\n')

    const installed = installCapability(root)
    expect(installed.ok).toBe(true)
    const record = installed.record!
    expect(record.id).toBe(`agent-plugin:${name}`)
    expect(record.enabled).toBe(false)
    expect(record.health).toBe('disabled')
    expect(record.skills.map((s) => s.name)).toEqual(['good'])
    expect(record.mcpServers.sort()).toEqual([`${name}.local`, `${name}.remote`])
    expect(record.hooksPresent).toBe(true)
    expect(record.unsupported).toContain('hooks')
    expect(installed.skipped?.some((item) => item.includes('bad'))).toBe(true)
    expect(installed.skipped?.some((item) => item.includes('legacy'))).toBe(false)

    // 默认停用：Skill 不可加载，MCP 条目存在但 enabled=false。
    expect(skillManager.get('good')).toBeNull()
    expect(skillManager.listAll().some((s) => s.name === 'good')).toBe(true)
    const servers = mcpManager.rawServers()
    expect(servers[`${name}.local`]?.enabled).toBe(false)
    expect(servers[`${name}.local`]?.command).toBe(path.join(record.root, 'bin', 'server'))
    expect(servers[`${name}.local`]?.cwd).toBe(path.join(record.root, 'work'))
    expect(servers[`${name}.local`]?.args).toContain(`--data`)
    expect(servers[`${name}.local`]?.args).toContain(path.join(record.dataDir))
    expect(servers[`${name}.local`]?.args).toContain(path.join(record.root))
    expect(servers[`${name}.remote`]?.type).toBe('http')

    // 目录里能看到它，并带来源与停用原因。
    const disabledCatalog = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: tmp('zhiliao-ws-')
    }).catalog
    const disabledSkill = disabledCatalog
      .list()
      .find((d) => d.kind === 'skill' && d.provides.includes('good'))
    expect(disabledSkill?.packageId).toBe(record.id)
    expect(disabledSkill?.origin).toBe('agent-plugin')
    expect(disabledSkill?.enabled).toBe(false)
    expect(disabledSkill?.disabledReason).toContain('停用')

    // 再次安装同名包被拒绝，不覆盖。
    expect(installCapability(root).ok).toBe(false)

    expect(setCapabilityInstallEnabled(record.id, true).ok).toBe(true)
    expect(skillManager.get('good')?.body).toContain('plugin skill body')
    expect(mcpManager.rawServers()[`${name}.local`]?.enabled).toBe(true)
    const enabled = listCapabilityInstallations().find((item) => item.id === record.id)!
    expect(enabled.enabled).toBe(true)
    expect(enabled.grantedPermissions).toContain('skill:good')

    const enabledCatalog = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: tmp('zhiliao-ws-')
    }).catalog
    const enabledSkill = enabledCatalog
      .list()
      .find((d) => d.kind === 'skill' && d.provides.includes('good'))
    expect(enabledSkill?.enabled).toBe(true)
    expect(enabledSkill?.health).toBe('ready')

    // 非法参数（缺参 / 非数组）不能把“仅某几个身份可用”悄悄清空成所有身份。
    expect(setCapabilityInstallAgents(record.id, ['someone']).ok).toBe(true)
    expect(
      setCapabilityInstallAgents(record.id, undefined as unknown as string[]).ok
    ).toBe(false)
    expect(listCapabilityInstallations().find((item) => item.id === record.id)?.enabledAgentIds).toEqual([
      'someone'
    ])
    expect(setCapabilityInstallAgents(record.id, null).ok).toBe(true)

    expect(setCapabilityInstallEnabled(record.id, false).ok).toBe(true)
    expect(skillManager.get('good')).toBeNull()
    expect(mcpManager.rawServers()[`${name}.local`]?.enabled).toBe(false)

    // 卸载移除安装副本与 mcp.json 条目，默认保留 PLUGIN_DATA。
    fs.mkdirSync(record.dataDir, { recursive: true })
    fs.writeFileSync(path.join(record.dataDir, 'state.txt'), 'keep me')
    expect(uninstallCapability(record.id).ok).toBe(true)
    expect(listCapabilityInstallations().find((item) => item.id === record.id)).toBeUndefined()
    expect(fs.existsSync(record.root)).toBe(false)
    expect(fs.existsSync(path.join(record.dataDir, 'state.txt'))).toBe(true)
    expect(mcpManager.rawServers()[`${name}.local`]).toBeUndefined()
  })

  it('installs a standalone Agent Skill and can purge its data directory', () => {
    const name = unique('solo')
    const dir = makeSkill(name)
    const preview = previewCapabilityInstall(dir)
    expect(preview.ok).toBe(true)
    expect(preview.kind).toBe('agent-skill')
    expect(preview.name).toBe(name)
    expect(preview.requirements).toEqual([`skill:${name}`])

    const installed = installCapability(dir)
    expect(installed.ok).toBe(true)
    const record = installed.record!
    expect(record.enabled).toBe(false)
    expect(skillManager.get(name)).toBeNull()
    expect(setCapabilityInstallEnabled(record.id, true).ok).toBe(true)
    const skill = skillManager.get(name)
    expect(skill?.description).toBe('standalone skill')
    expect(skill?.dir).toBe(record.skills[0]?.dir)

    const catalog = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: tmp('zhiliao-ws-')
    }).catalog
    const descriptor = catalog.list().find((d) => d.kind === 'skill' && d.provides.includes(name))
    expect(descriptor?.origin).toBe('agent-skill')
    expect(descriptor?.packageId).toBe(record.id)

    fs.mkdirSync(record.dataDir, { recursive: true })
    fs.writeFileSync(path.join(record.dataDir, 'state.txt'), 'x')
    expect(uninstallCapability(record.id, { purgeData: true }).ok).toBe(true)
    expect(fs.existsSync(record.dataDir)).toBe(false)
    expect(skillManager.listAll().some((s) => s.name === name)).toBe(false)
  })

  it('skips conflicting skill components but keeps the rest', () => {
    const conflictSkill = unique('taken')
    const pluginName = unique('conf')
    const created = skillManager.create({
      name: conflictSkill,
      description: 'existing user skill',
      body: 'mine'
    })
    expect(created.ok).toBe(true)
    userSkills.push(conflictSkill)

    const root = makePlugin({
      name: pluginName,
      skills: { [conflictSkill]: 'plugin version' },
      mcpServers: { remote: { type: 'streamable-http', url: 'https://example.com/mcp' } }
    })
    const preview = previewCapabilityInstall(root)
    expect(preview.ok).toBe(true)
    expect(preview.conflicts.some((item) => item.includes(conflictSkill))).toBe(true)

    const installed = installCapability(root)
    expect(installed.ok).toBe(true)
    expect(installed.record?.skills).toEqual([])
    expect(installed.record?.mcpServers).toEqual([`${pluginName}.remote`])
    expect(installed.skipped?.some((item) => item.includes(conflictSkill))).toBe(true)
    expect(skillManager.get(conflictSkill)?.body).toContain('mine')
  })

  it('rejects invalid manifests, symlinks and escaping names without partial installs', () => {
    const badRoot = tmp('zhiliao-bad-plugin-')
    fs.writeFileSync(path.join(badRoot, 'plugin.json'), '{}')
    fs.writeFileSync(path.join(badRoot, 'SKILL.md'), skillMd('x', 'x'))
    const bad = previewCapabilityInstall(badRoot)
    expect(bad.ok).toBe(false)
    expect(installCapability(badRoot).ok).toBe(false)

    const name = unique('link')
    const root = makePlugin({ name, skills: { good: 'x' } })
    fs.symlinkSync(path.join(root, 'plugin.json'), path.join(root, 'escape'))
    const linked = previewCapabilityInstall(root)
    expect(linked.ok).toBe(false)
    expect(linked.error).toContain('符号链接')
    expect(installCapability(root).ok).toBe(false)
    expect(listCapabilityInstallations()).toEqual([])
  })

  it('upgrades in place, keeps plugin data and enabled state, and rejects mismatches', () => {
    const name = unique('upg')
    const first = makePlugin({
      name,
      version: '1.0.0',
      skills: { good: 'version one' },
      mcpServers: { remote: { type: 'streamable-http', url: 'https://example.com/v1' } }
    })
    const installed = installCapability(first)
    expect(installed.ok).toBe(true)
    const id = installed.record!.id
    expect(setCapabilityInstallEnabled(id, true).ok).toBe(true)
    fs.mkdirSync(installed.record!.dataDir, { recursive: true })
    fs.writeFileSync(path.join(installed.record!.dataDir, 'state.txt'), 'keep across upgrade')
    mcpManager.setTools(`${name}.remote`, { allow: ['kept-tool'] })

    const second = makePlugin({
      name,
      version: '2.0.0',
      skills: { good: 'version two' },
      mcpServers: { remote: { type: 'streamable-http', url: 'https://example.com/v2' } }
    })
    const upgraded = upgradeCapability(id, second)
    expect(upgraded.ok).toBe(true)
    const record = upgraded.record!
    expect(record.version).toBe('2.0.0')
    expect(record.enabled).toBe(true)
    expect(record.installedAt).toBe(installed.record!.installedAt)
    expect(fs.readFileSync(path.join(record.dataDir, 'state.txt'), 'utf8')).toBe('keep across upgrade')
    expect(skillManager.get('good')?.body).toContain('version two')
    expect(mcpManager.rawServers()[`${name}.remote`]?.url).toBe('https://example.com/v2')
    expect(mcpManager.rawServers()[`${name}.remote`]?.tools?.allow).toEqual(['kept-tool'])

    const mismatched = makePlugin({ name: unique('other'), version: '1.0.0' })
    expect(upgradeCapability(id, mismatched).ok).toBe(false)
    expect(listCapabilityInstallations().find((item) => item.id === id)?.version).toBe('2.0.0')
  })

  it('disabling one plugin keeps another plugin MCP server connected and callable', async () => {
    const a = unique('iso-a')
    const b = unique('iso-b')
    const script = path.join(process.cwd(), 'scripts/dev/mock-mcp.cjs')
    const plugin = (name: string): string =>
      makePlugin({
        name,
        mcpServers: { mock: { type: 'stdio', command: 'node', args: [script] } }
      })
    const ia = installCapability(plugin(a))
    const ib = installCapability(plugin(b))
    expect(ia.ok).toBe(true)
    expect(ib.ok).toBe(true)
    expect(setCapabilityInstallEnabled(ia.record!.id, true).ok).toBe(true)
    expect(setCapabilityInstallEnabled(ib.record!.id, true).ok).toBe(true)

    const waitReady = async (name: string): Promise<boolean> => {
      const started = Date.now()
      while (Date.now() - started < 5000) {
        if (mcpManager.list().find((item) => item.name === name)?.status === 'ready') return true
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return false
    }
    expect(await waitReady(`${a}.mock`)).toBe(true)
    expect(await waitReady(`${b}.mock`)).toBe(true)
    const tools = await mcpManager.availableTools()
    const echoA = tools.find((tool) => tool.server === `${a}.mock` && tool.original === 'echo')
    const echoB = tools.find((tool) => tool.server === `${b}.mock` && tool.original === 'echo')
    expect(echoA).toBeDefined()
    expect(echoB).toBeDefined()

    // 停用 A 不能把 B 的 MCP 连接和工具表一起清掉（以前 reload 会清空全部）。
    expect(setCapabilityInstallEnabled(ia.record!.id, false).ok).toBe(true)
    expect(mcpManager.list().find((item) => item.name === `${b}.mock`)?.status).toBe('ready')
    const result = await mcpManager.callTool(echoB!.spec.name, { text: 'still connected' })
    expect(result.ok).toBe(true)
    expect(result.content).toContain('echo: still connected')
    await expect(mcpManager.callTool(echoA!.spec.name, { text: 'disabled' })).resolves.toMatchObject({
      ok: false
    })
  }, 15000)
})
