import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../vendor/zhiliao-core/src/registry'
import { installDesktopTools } from '../src/main/agent/desktop-pack'
import {
  EXTENSION_TOOL_NAMES,
  registerExtensionTools
} from '../src/main/agent/tools/extension-tools'
import { KERNEL_TOOL_NAMES } from '../src/main/agent/tools/kernel-tools'
import {
  closeDesktopExtensions,
  desktopExtensionSummaries
} from '../src/main/extensions/service'
import { getMainAgent } from '../src/main/agents/identity-registry'
import {
  installCapabilityPluginForAgent,
  previewCapabilityPluginForAgent,
  setCapabilityPluginEnabledForAgent,
  uninstallCapabilityPluginForAgent
} from '../src/main/capability/plugin-actions'
import {
  listCapabilityInstallations,
  uninstallCapability
} from '../src/main/capability/installations'
import { mcpManager } from '../src/main/mcp/manager'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-self-management-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

const dirs: string[] = []

function makeExtensionSource(root: string): string {
  const id = 'ext:self-management-hello'
  const contract = {
    contractVersion: 1,
    adapterInterfaceVersion: 1,
    kind: 'tool',
    identity: {
      id: `${id}:tool:hello`,
      namespace: id,
      name: 'hello',
      description: '对话管理测试',
      provider: 'test',
      packageId: id,
      origin: 'generated',
      version: '1.0.0'
    },
    provides: ['hello'],
    semantics: {
      mode: 'observe',
      readOnly: true,
      mutates: [],
      externalSideEffect: false,
      previewable: false,
      reversible: 'yes',
      safeToRetry: true,
      input: 'name',
      output: 'text',
      effectTracking: 'none'
    },
    permissions: { scopes: [], credentials: [] },
    readiness: { declared: true, installed: false, available: false, authorized: false, verified: false },
    health: { state: 'ready' },
    invocation: { timeoutMs: 5000, cancelable: true, concurrency: 1, progress: false, partialResults: false },
    audit: { logArguments: false, redactFields: [], trace: true },
    tool: { name: 'hello', risk: 'safe', source: 'custom' }
  }
  const manifest = {
    formatVersion: 1,
    id,
    name: 'self-management-hello',
    version: '1.0.0',
    description: '对话管理测试扩展',
    runtime: { kind: 'node', entry: 'main.mjs' },
    permissions: { scopes: [], credentials: [] },
    tools: [
      {
        contract,
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          additionalProperties: false
        }
      }
    ],
    checks: [{ name: 'greets', tool: 'hello', args: { name: 'world' } }]
  }
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(
    path.join(root, 'main.mjs'),
    "export async function createExtension() { return { tools: { hello: async (args) => ({ ok: true, content: '问候 ' + (args.name ?? '') }) } } }\n"
  )
  return root
}

function makeCapabilityPlugin(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-agent-manage-'))
  dirs.push(root)
  const name = `agent-manage-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  fs.writeFileSync(
    path.join(root, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name,
      version: '1.0.0',
      description: '对话管理测试插件'
    })
  )
  const skillDir = path.join(root, 'skills', name)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: 对话管理测试技能\n---\n\n# 测试\n\n只读说明。\n`
  )
  return root
}

function context(agentId: string) {
  return {
    taskId: 'task-self-management',
    goal: '管理自己的插件',
    signal: new AbortController().signal,
    source: 'chat',
    agentId,
    workspaceRoot: testData,
    hooks: {}
  }
}

afterEach(() => {
  for (const record of listCapabilityInstallations()) uninstallCapability(record.id, { purgeData: true })
  mcpManager.saveServers({})
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

afterAll(async () => {
  await closeDesktopExtensions()
  fs.rmSync(testData, { recursive: true, force: true })
})

describe('self-management tools in chat', () => {
  it('registers restart / kernel / extension management only for desktop chat and code', () => {
    const chat = new ToolRegistry()
    installDesktopTools(chat, {}, 'chat')
    const code = new ToolRegistry()
    installDesktopTools(code, {}, 'code')
    const im = new ToolRegistry()
    installDesktopTools(im, {}, 'im')
    const automation = new ToolRegistry()
    installDesktopTools(automation, {}, 'automation')

    for (const name of [...KERNEL_TOOL_NAMES, ...EXTENSION_TOOL_NAMES]) {
      expect(chat.has(name)).toBe(true)
      expect(code.has(name)).toBe(true)
      expect(im.has(name)).toBe(false)
      expect(automation.has(name)).toBe(false)
    }
    expect(chat.has('set_capability_plugin_enabled')).toBe(true)
    expect(code.has('set_capability_plugin_enabled')).toBe(true)
    expect(chat.has('uninstall_capability_plugin')).toBe(true)
    expect(code.has('uninstall_capability_plugin')).toBe(true)
    expect(chat.getSpec('uninstall_capability_plugin')?.confirm).toBe('always')
    expect(chat.getSpec('set_capability_plugin_enabled')?.confirm).toBe('always')
    expect(im.has('uninstall_capability_plugin')).toBe(false)
    expect(automation.has('preview_capability_plugin')).toBe(false)

    expect(chat.getSpec('list_extensions')?.risk).toBe('safe')
    expect(chat.getSpec('preview_extension')?.risk).toBe('safe')
    expect(chat.getSpec('install_extension')?.confirm).toBe('always')
    expect(chat.getSpec('install_extension')?.risk).toBe('exec')
    expect(chat.getSpec('enable_extension')?.confirm).toBe('always')
    expect(chat.getSpec('disable_extension')?.risk).toBe('write')
    expect(chat.getSpec('uninstall_extension')?.confirm).toBe('always')
    expect(chat.getSpec('grow_extension')?.confirm).toBe('always')
    expect(chat.getSpec('grow_extension')?.timeoutMs).toBeGreaterThanOrEqual(300_000)
  })

  it('lets the agent preview, install, list, disable and uninstall an executable extension', async () => {
    const agentId = getMainAgent().id
    const source = makeExtensionSource(path.join(testData, 'extension-source'))
    const registry = new ToolRegistry()
    registerExtensionTools(registry)
    const ctx = context(agentId)

    const preview = await registry.execute('preview_extension', { sourcePath: source }, ctx, 'c1')
    expect(preview.ok).toBe(true)
    expect(preview.content).toContain('self-management-hello')

    const installed = await registry.execute('install_extension', { sourcePath: source }, ctx, 'c2')
    expect(installed.ok, installed.error).toBe(true)
    expect(installed.content).toContain('ext:self-management-hello')
    expect(installed.content).toContain('已在预授权范围内启用')

    const listed = await registry.execute('list_extensions', {}, ctx, 'c3')
    expect(listed.ok).toBe(true)
    expect(listed.content).toContain('ext:self-management-hello')
    expect(listed.content).toContain('"status": "active"')

    const disabled = await registry.execute(
      'disable_extension',
      { extensionId: 'ext:self-management-hello' },
      ctx,
      'c4'
    )
    expect(disabled.ok).toBe(true)
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === 'ext:self-management-hello')?.enabled
    ).toBe(false)

    const uninstalled = await registry.execute(
      'uninstall_extension',
      { extensionId: 'ext:self-management-hello' },
      ctx,
      'c5'
    )
    expect(uninstalled.ok, uninstalled.error).toBe(true)
    expect(uninstalled.content).toContain('"keptData": true')
    expect(desktopExtensionSummaries(agentId).some((item) => item.id === 'ext:self-management-hello')).toBe(false)
  }, 30000)

  it('enables, disables and uninstalls a capability plugin by name or id', () => {
    const root = makeCapabilityPlugin()
    const preview = previewCapabilityPluginForAgent(root)
    expect(preview.ok).toBe(true)
    const installed = installCapabilityPluginForAgent({
      sourcePath: root,
      expectedHash: preview.contentHash!
    })
    expect(installed.ok).toBe(true)
    const name = preview.name!

    expect(setCapabilityPluginEnabledForAgent({ nameOrId: name, enabled: true }).ok).toBe(true)
    expect(listCapabilityInstallations().find((item) => item.name === name)?.enabled).toBe(true)

    expect(setCapabilityPluginEnabledForAgent({ nameOrId: name, enabled: false }).ok).toBe(true)
    expect(listCapabilityInstallations().find((item) => item.name === name)?.enabled).toBe(false)

    expect(uninstallCapabilityPluginForAgent({ nameOrId: name }).ok).toBe(true)
    expect(listCapabilityInstallations().some((item) => item.name === name)).toBe(false)

    const missing = uninstallCapabilityPluginForAgent({ nameOrId: name })
    expect(missing.ok).toBe(false)
    expect(missing.error).toBeTruthy()
  })
})
