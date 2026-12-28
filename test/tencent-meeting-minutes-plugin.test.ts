import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installCapability,
  listCapabilityInstallations,
  previewCapabilityInstall,
  setCapabilityInstallAgents,
  setCapabilityInstallEnabled,
  uninstallCapability
} from '../src/main/capability/installations'
import { mcpManager } from '../src/main/mcp/manager'

const SOURCE = path.join(process.cwd(), 'plugins', 'tencent-meeting-minutes')
const PLUGIN_NAME = 'tencent-meeting-minutes'
const MCP_NAME = `${PLUGIN_NAME}.minutes`

afterEach(async () => {
  for (const record of listCapabilityInstallations()) {
    if (record.name === PLUGIN_NAME) uninstallCapability(record.id, { purgeData: true })
  }
  mcpManager.saveServers({})
  await mcpManager.stopAll()
})

describe('录音纪要第三方插件', () => {
  it('是一个可从目录安装的 Agent Plugin，而不是知了安装包的一部分', () => {
    const preview = previewCapabilityInstall(SOURCE)
    expect(preview.ok).toBe(true)
    expect(preview.kind).toBe('agent-plugin')
    expect(preview.name).toBe(PLUGIN_NAME)
    expect(preview.skills.some((skill) => skill.ok && skill.name === 'tencent-meeting-minutes')).toBe(true)
    expect(
      preview.mcpServers.some(
        (server) => server.name === MCP_NAME && server.server === 'minutes' && server.transport === 'stdio'
      )
    ).toBe(true)
    expect(preview.error).toBeUndefined()

    const builder = fs.readFileSync(path.join(process.cwd(), 'electron-builder.yml'), 'utf8')
    expect(builder).toContain('"!plugins/**/*"')
    const packageScript = fs.readFileSync(path.join(process.cwd(), 'scripts/package.mjs'), 'utf8')
    expect(packageScript).toContain('app.asar')
    expect(packageScript).toContain('assertNoBundledPlugins')
    expect(packageScript).toContain('plugins')
  })

  it('导入后默认停用，启用后 MCP 工具可用，停用后服务关闭，卸载清除安装副本', async () => {
    const installed = installCapability(SOURCE)
    expect(installed.ok).toBe(true)
    expect(installed.record?.enabled).toBe(false)
    expect(installed.record?.skills.map((skill) => skill.name)).toContain('tencent-meeting-minutes')
    expect(installed.record?.mcpServers).toEqual([MCP_NAME])
    const id = installed.record!.id

    const raw = mcpManager.rawServers()
    // 测试进程里让插件用随机端口，避免占住开发者正在用的固定端口。
    raw[MCP_NAME] = { ...raw[MCP_NAME], env: { ...(raw[MCP_NAME].env ?? {}), TMEET_PANEL_PORT: '0' } }
    mcpManager.saveServers(raw)

    await mcpManager.startAll()
    expect(setCapabilityInstallEnabled(id, true).ok).toBe(true)
    let ready = false
    for (let attempt = 0; attempt < 80; attempt++) {
      if (mcpManager.list().find((server) => server.name === MCP_NAME)?.status === 'ready') {
        ready = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(ready, JSON.stringify(mcpManager.list().find((server) => server.name === MCP_NAME))).toBe(true)
    const tools = mcpManager.list().find((server) => server.name === MCP_NAME)?.tools.map((tool) => tool.original) ?? []
    expect(tools).toContain('open_recording_panel')
    expect(tools).toContain('get_recording_status')
    expect(tools).toContain('open_meeting_panel')
    expect(tools).toContain('find_tencent_recordings')
    expect(tools).toContain('start_live_tencent_meeting')

    expect(setCapabilityInstallEnabled(id, false).ok).toBe(true)
    expect(listCapabilityInstallations().find((record) => record.id === id)?.enabled).toBe(false)
    expect(mcpManager.list().find((server) => server.name === MCP_NAME)?.status).toBe('disabled')

    expect(setCapabilityInstallAgents(id, null).ok).toBe(true)
    const removed = uninstallCapability(id, { purgeData: true })
    expect(removed.ok).toBe(true)
    expect(listCapabilityInstallations().some((record) => record.id === id)).toBe(false)
    expect(fs.existsSync(installed.record!.root)).toBe(false)
  })
})
