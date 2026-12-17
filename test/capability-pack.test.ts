import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { exportCapabilityPack, importCapabilityPack } from '../src/main/packages/manager'
import { skillManager } from '../src/main/skills/manager'
import { mcpManager } from '../src/main/mcp/manager'

describe('capability packs', () => {
  it('exports skills + MCP configs without literal secrets and imports safely', () => {
    const name = `pack-${Date.now()}`
    const root = path.join(os.tmpdir(), name)
    fs.mkdirSync(path.join(root, 'references'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'SKILL.md'),
      `---\nname: ${name}\ndescription: package test\n---\n# Test\n`,
      'utf8'
    )
    fs.writeFileSync(path.join(root, 'references', 'note.md'), 'pack reference', 'utf8')
    expect(skillManager.importFolder(root).ok).toBe(true)
    mcpManager.saveServers({
      packserver: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: {
          Authorization: 'Bearer sk-should-not-leak',
          'X-Trace': '${secret:trace_token}'
        },
        env: { API_KEY: 'literal-secret', NORMAL: 'ok' },
        enabled: true
      }
    })
    const exported = exportCapabilityPack()
    expect(exported.ok).toBe(true)
    const pack = exported.pack!
    expect(pack.skills.some((s) => s.name === name)).toBe(true)
    const server = pack.mcpServers['packserver']
    expect(server.headers?.['Authorization']).toBeUndefined()
    expect(server.headers?.['X-Trace']).toBe('${secret:trace_token}')
    expect(server.env?.['API_KEY']).toBeUndefined()
    expect(server.env?.['NORMAL']).toBe('ok')

    skillManager.delete(name)
    mcpManager.saveServers({})
    const imported = importCapabilityPack(pack)
    expect(imported.ok).toBe(true)
    expect(imported.importedSkills).toContain(name)
    expect(imported.importedServers).toContain('packserver')
    expect(skillManager.get(name)?.resources).toContain('references/note.md')
    expect(mcpManager.rawServers()['packserver']?.enabled).toBe(false)

    skillManager.delete(name)
    mcpManager.saveServers({})
    fs.rmSync(root, { recursive: true, force: true })
  })
})
