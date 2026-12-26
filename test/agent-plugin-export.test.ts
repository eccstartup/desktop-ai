import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAgentPlugin } from '../vendor/zhiliao-core/src/capability/agent-plugins'
import {
  exportAgentPluginSelection,
  listAgentPluginExportOptions,
  previewAgentPluginSelectionExport
} from '../src/main/capability/plugin-export'
import { installCapability, uninstallCapability } from '../src/main/capability/installations'
import { mcpManager } from '../src/main/mcp/manager'
import type { AgentPluginExportSelection } from '../src/shared/capability'

const FIXTURE = path.join(__dirname, 'fixtures', 'interoperable', 'agent-plugin-meeting-notes')
const dirs: string[] = []
const installIds: string[] = []
const extraMcpNames: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-plugin-export-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const id of installIds.splice(0)) uninstallCapability(id, { purgeData: true })
  if (extraMcpNames.length) {
    const servers = { ...mcpManager.rawServers() }
    for (const name of extraMcpNames.splice(0)) delete servers[name]
    mcpManager.saveServers(servers)
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Agent Plugins 1.1.0 export desktop wiring', () => {
  it('exports selected installed Skills and MCP as standard fields, restoring placeholders and dropping host data', () => {
    const installed = installCapability(FIXTURE)
    expect(installed.ok).toBe(true)
    expect(installed.record).toBeTruthy()
    installIds.push(installed.record!.id)
    const serverName = installed.record!.mcpServers[0]!
    expect(serverName).toContain('.notes')

    // 在宿主配置里放上私有字段与疑似凭证：它们不应进入标准包。
    const raw = mcpManager.rawServers()
    const server = raw[serverName]!
    const httpName = `export-http-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
    extraMcpNames.push(httpName)
    mcpManager.saveServers({
      ...raw,
      [serverName]: {
        ...server,
        enabled: true,
        exposure: 'deferred',
        timeoutMs: 12345,
        tools: { allow: ['only-this'], deny: ['secret-tool'], confirm: ['write'] },
        oauth: { clientId: 'host-client', clientSecret: 'host-secret' },
        headers: { Authorization: 'Bearer host-secret-token', 'X-Client': 'zhiliao' },
        env: { ...server.env, API_KEY: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456' }
      },
      [httpName]: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer host-secret-token', 'X-Client': 'zhiliao' },
        enabled: false,
        oauth: { clientId: 'host-client', clientSecret: 'host-secret' }
      }
    })

    const options = listAgentPluginExportOptions()
    expect(options.skills.find((item) => item.name === 'meeting-notes')?.exportable).toBe(true)
    expect(options.mcpServers.find((item) => item.name === serverName)?.exportable).toBe(true)
    expect(options.mcpServers.find((item) => item.name === httpName)?.exportable).toBe(true)

    const selection: AgentPluginExportSelection = {
      name: 'meeting-notes-export',
      version: '1.2.0',
      description: 'Portable meeting notes plugin',
      skillNames: ['meeting-notes'],
      mcpServerNames: [serverName, httpName]
    }
    const preview = previewAgentPluginSelectionExport(selection)
    expect(preview.ok).toBe(true, preview.error)
    expect(preview.manifest).toMatchObject({ name: 'meeting-notes-export', version: '1.2.0' })
    expect(preview.files.map((item) => item.path)).toContain('plugin.json')
    expect(preview.files.map((item) => item.path)).toContain('mcp.json')
    expect(preview.files.some((item) => item.path.startsWith('skills/meeting-notes/'))).toBe(true)
    expect(preview.files.some((item) => item.path === 'hooks.json')).toBe(false)
    expect(preview.files.some((item) => item.path === 'context.json')).toBe(false)

    const target = path.join(tmp(), 'exported-plugin')
    const written = exportAgentPluginSelection(target, selection)
    expect(written.ok, written.error).toBe(true)
    expect(written.path).toBe(target)

    const manifest = JSON.parse(fs.readFileSync(path.join(target, 'plugin.json'), 'utf8'))
    expect(manifest.$schema).toBe('https://agent-plugins.org/schemas/1.1.0/plugin.schema.json')
    expect(manifest.name).toBe('meeting-notes-export')

    const mcp = JSON.parse(fs.readFileSync(path.join(target, 'mcp.json'), 'utf8'))
    expect(mcp.$schema).toBe('https://agent-plugins.org/schemas/1.1.0/mcp.schema.json')
    const ported = mcp.mcpServers[serverName]
    expect(ported.type).toBe('stdio')
    expect(ported.command).toBe('node')
    expect(ported.args).toEqual(['${PLUGIN_ROOT}/server.mjs'])
    expect(ported.env.NOTES_DATA).toBe('${PLUGIN_DATA}')
    expect(ported.env.API_KEY).toBeUndefined()
    expect(ported.enabled).toBeUndefined()
    expect(ported.tools).toBeUndefined()
    expect(ported.exposure).toBeUndefined()
    expect(ported.timeoutMs).toBeUndefined()
    expect(ported.oauth).toBeUndefined()
    expect(ported.headers).toBeUndefined()
    const portedHttp = mcp.mcpServers[httpName]
    expect(portedHttp).toMatchObject({
      type: 'streamable-http',
      url: 'https://example.com/mcp',
      headers: { 'X-Client': 'zhiliao' }
    })
    expect(portedHttp.headers.Authorization).toBeUndefined()
    expect(portedHttp.enabled).toBeUndefined()
    expect(portedHttp.oauth).toBeUndefined()

    const text = fs.readFileSync(path.join(target, 'mcp.json'), 'utf8')
    expect(text).not.toContain('sk-proj-')
    expect(text).not.toContain('host-secret')
    expect(text).not.toContain('only-this')
    expect(written.warnings.join('；')).toContain('API_KEY')
    expect(written.warnings.join('；')).toContain('Authorization')

    const read = readAgentPlugin(target)
    expect(read.accepted, read.issues.map((item) => item.message).join('; ')).toBe(true)
    expect(read.skills.map((item) => item.directoryName)).toEqual(['meeting-notes'])
    expect(read.mcpServers.map((item) => item.name).sort()).toEqual([httpName, serverName].sort())
    expect(read.hooks.present).toBe(false)
  })

  it('reports unknown selections and invalid package names instead of silently exporting partial input', () => {
    const preview = previewAgentPluginSelectionExport({
      name: 'Bad Name',
      skillNames: ['does-not-exist'],
      mcpServerNames: ['does-not-exist']
    })
    expect(preview.ok).toBe(false)
    expect(preview.error).toBeTruthy()
    expect(preview.skipped.join('；')).toContain('does-not-exist')
  })
})
