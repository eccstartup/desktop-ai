import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installCapabilityPluginForAgent,
  listCapabilityPluginsForAgent,
  previewCapabilityPluginForAgent
} from '../src/main/capability/plugin-actions'
import {
  listCapabilityInstallations,
  uninstallCapability
} from '../src/main/capability/installations'
import { installDesktopTools } from '../src/main/agent/desktop-pack'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { agentRuntime } from '../src/main/agent/runtime'
import { mcpManager } from '../src/main/mcp/manager'

const dirs: string[] = []

function tempPlugin(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-agent-install-'))
  dirs.push(root)
  const name = `agent-install-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  fs.writeFileSync(
    path.join(root, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name,
      version: '1.0.0',
      description: '一句话安装测试插件'
    })
  )
  const skillDir = path.join(root, 'skills', name)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: 测试由智能体安装一个只含说明的插件\n---\n\n# 测试\n\n只读说明。\n`
  )
  return root
}

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function toolCall(id: string, name: string, args: unknown): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
          }
        }
      ]
    }
  ])
}

afterEach(() => {
  for (const record of listCapabilityInstallations()) uninstallCapability(record.id, { purgeData: true })
  mcpManager.saveServers({})
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('agent-facing capability plugin install', () => {
  it('can preview locally, reject changed content, install disabled and point to settings', () => {
    const root = tempPlugin()
    const preview = previewCapabilityPluginForAgent(root)
    expect(preview.ok).toBe(true)
    expect(preview.name).toMatch(/^agent-install-/)
    expect(preview.content).toContain('Agent Plugin')
    expect(preview.content).toContain('安装不会启用插件')
    expect(preview.contentHash).toMatch(/^[a-f0-9]{64}$/)

    expect(previewCapabilityPluginForAgent('https://github.com/example/plugin').ok).toBe(false)
    const rejected = installCapabilityPluginForAgent({
      sourcePath: root,
      expectedHash: '0'.repeat(64)
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('发生了变化')

    fs.writeFileSync(path.join(root, 'README.md'), 'changed after preview')
    const stale = installCapabilityPluginForAgent({
      sourcePath: root,
      expectedHash: preview.contentHash!
    })
    expect(stale.ok).toBe(false)
    expect(stale.error).toContain('发生了变化')

    const changedPreview = previewCapabilityPluginForAgent(root)
    const installed = installCapabilityPluginForAgent({
      sourcePath: root,
      expectedHash: changedPreview.contentHash!
    })
    expect(installed.ok).toBe(true)
    expect(installed.content).toContain('enabled=false')
    expect(installed.content).toContain('设置 → 能力与连接 → 能力包 → 能力安装')
    const record = listCapabilityInstallations().find((item) => item.name === changedPreview.name)
    expect(record?.enabled).toBe(false)
    expect(listCapabilityPluginsForAgent().content).toContain(`${changedPreview.name} · v1.0.0 · 已停用`)
  })

  it('registers install tools only for the desktop chat and code sources', () => {
    const chat = new ToolRegistry()
    installDesktopTools(chat, {}, 'chat')
    expect(chat.has('preview_capability_plugin')).toBe(true)
    expect(chat.has('install_capability_plugin')).toBe(true)
    expect(chat.getSpec('install_capability_plugin')?.confirm).toBe('always')
    expect(chat.getSpec('install_capability_plugin')?.risk).toBe('write')

    const code = new ToolRegistry()
    installDesktopTools(code, {}, 'code')
    expect(code.has('preview_capability_plugin')).toBe(true)
    expect(code.has('install_capability_plugin')).toBe(true)
    expect(code.has('set_capability_plugin_enabled')).toBe(true)
    expect(code.has('uninstall_capability_plugin')).toBe(true)

    const watch = new ToolRegistry()
    installDesktopTools(watch, {}, 'watch')
    expect(watch.has('preview_capability_plugin')).toBe(false)
    expect(watch.has('install_capability_plugin')).toBe(false)
  })

  it('lets the agent preview and install from one user sentence, then leaves enablement to the user', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const root = tempPlugin()
    const preview = previewCapabilityPluginForAgent(root)
    expect(preview.ok).toBe(true)
    const hash = preview.contentHash!
    const pluginName = preview.name!
    const originalFetch = globalThis.fetch
    let modelCalls = 0
    let confirmationRequested = false
    let sawInstallGuidance = false
    const toolEnds: Array<{ name: string; ok: boolean; output?: string }> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      modelCalls++
      if (modelCalls === 1) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: unknown }> }
        sawInstallGuidance = body.messages?.some((message) =>
          JSON.stringify(message.content ?? '').includes('preview_capability_plugin')
        ) ?? false
        return toolCall('call_preview', 'preview_capability_plugin', { sourcePath: root })
      }
      if (modelCalls === 2) {
        return toolCall('call_install', 'install_capability_plugin', {
          sourcePath: root,
          expectedHash: hash
        })
      }
      return toolCall('call_finish', 'finish', {
        summary: '插件已安装，仍需用户在设置里启用。'
      })
    }) as typeof fetch
    const off = agentRuntime.onEvent((event) => {
      if (event['type'] === 'agent:tool-end') {
        toolEnds.push({
          name: String(event['name'] ?? ''),
          ok: Boolean(event['ok']),
          output: event['output'] ? String(event['output']) : undefined
        })
      }
      if (event['type'] === 'agent:confirm-request') {
        confirmationRequested = true
        const request = event['request'] as { callId: string }
        void agentRuntime.confirm(request.callId, true)
      }
    })
    try {
      const start = await agentRuntime.startTask(`安装我下载的 ${pluginName} 插件`, {
        source: 'chat',
        allowTools: ['preview_capability_plugin', 'install_capability_plugin', 'finish'],
        observe: false,
        noMemory: true,
        silentDone: true
      })
      expect(start.error).toBeUndefined()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('capability install timeout')), 8000)
        const offDone = agentRuntime.onEvent((event) => {
          if (event['type'] === 'agent:done' && event['taskId'] === start.taskId) {
            clearTimeout(timer)
            offDone()
            resolve()
          }
        })
      })
      expect(confirmationRequested).toBe(true)
      expect(sawInstallGuidance).toBe(true)
      expect(toolEnds.find((item) => item.name === 'preview_capability_plugin')?.ok).toBe(true)
      expect(toolEnds.find((item) => item.name === 'install_capability_plugin')?.ok).toBe(true)
      const record = listCapabilityInstallations().find((item) => item.name === pluginName)
      expect(record?.enabled).toBe(false)
      expect(record?.skills.map((skill) => skill.name)).toContain(pluginName)
    } finally {
      off()
      globalThis.fetch = originalFetch
    }
  }, 20000)
})
