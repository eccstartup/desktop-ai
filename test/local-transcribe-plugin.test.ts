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

const SOURCE = path.join(process.cwd(), 'plugins', 'local-transcribe')
const PLUGIN_NAME = 'local-transcribe'
const MCP_NAME = `${PLUGIN_NAME}.transcribe`

afterEach(async () => {
  for (const record of listCapabilityInstallations()) {
    if (record.name === PLUGIN_NAME) uninstallCapability(record.id, { purgeData: true })
  }
  mcpManager.saveServers({})
  await mcpManager.stopAll()
})

describe('本机转写第三方插件', () => {
  it('是一个可从目录安装的 Agent Plugin，而不是知了安装包的一部分', () => {
    const preview = previewCapabilityInstall(SOURCE)
    expect(preview.ok).toBe(true)
    expect(preview.kind).toBe('agent-plugin')
    expect(preview.name).toBe(PLUGIN_NAME)
    expect(preview.skills.some((skill) => skill.ok && skill.name === 'local-transcribe')).toBe(true)
    expect(
      preview.mcpServers.some(
        (server) => server.name === MCP_NAME && server.server === 'transcribe' && server.transport === 'stdio'
      )
    ).toBe(true)
    expect(preview.error).toBeUndefined()
    // 原生助手（约 1 MB）随包分发，模型不随包分发，总大小应低于 50 MiB 上限。
    expect(preview.warnings ?? []).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/50 MiB|超过.*大小|too large/i)])
    )

    const builder = fs.readFileSync(path.join(process.cwd(), 'electron-builder.yml'), 'utf8')
    expect(builder).toContain('"!plugins/**/*"')
    const packageScript = fs.readFileSync(path.join(process.cwd(), 'scripts/package.sh'), 'utf8')
    expect(packageScript).toContain('app.asar')
    expect(packageScript).toContain('^/plugins/')
    expect(fs.existsSync(path.join(SOURCE, 'bin', 'tinyasr-helper'))).toBe(true)
  })

  it('导入后默认停用，启用后 MCP 工具可用，停用后服务关闭，卸载清除安装副本', async () => {
    const installed = installCapability(SOURCE)
    expect(installed.ok).toBe(true)
    expect(installed.record?.enabled).toBe(false)
    expect(installed.record?.skills.map((skill) => skill.name)).toContain('local-transcribe')
    expect(installed.record?.mcpServers).toEqual([MCP_NAME])
    const id = installed.record!.id

    await mcpManager.startAll()
    expect(setCapabilityInstallEnabled(id, true).ok).toBe(true)
    let ready = false
    for (let attempt = 0; attempt < 100; attempt++) {
      if (mcpManager.list().find((server) => server.name === MCP_NAME)?.status === 'ready') {
        ready = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(ready, JSON.stringify(mcpManager.list().find((server) => server.name === MCP_NAME))).toBe(true)
    const tools =
      mcpManager.list().find((server) => server.name === MCP_NAME)?.tools.map((tool) => tool.original) ?? []
    expect(tools).toContain('get_transcription_status')
    expect(tools).toContain('start_transcription')
    expect(tools).toContain('get_transcription_job')
    expect(tools).toContain('list_transcriptions')
    expect(tools).toContain('get_transcript')
    expect(tools).toContain('get_minutes')
    expect(tools).toContain('save_minutes')
    expect(tools).toContain('export_transcript')

    // 安装后的原生助手仍然可执行：通过宿主 MCP 客户端读取插件状态。
    await mcpManager.availableTools()
    const statusTool = mcpManager
      .list()
      .find((server) => server.name === MCP_NAME)
      ?.tools.find((tool) => tool.original === 'get_transcription_status')
    expect(statusTool).toBeDefined()
    const statusResult = await mcpManager.callTool(statusTool!.mapped, {})
    expect(statusResult.ok, statusResult.error).toBe(true)
    const status = JSON.parse(statusResult.content)
    expect(status.plugin.name).toBe('local-transcribe')
    expect(status.helper.ready, status.helper.error).toBe(true)
    expect(status.helper.api).toBe(10)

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
