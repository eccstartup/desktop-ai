import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { getMainAgent } from '../src/main/agents/identity-registry'
import {
  closeDesktopExtensions,
  desktopExtensionDescriptors,
  desktopExtensionSummaries,
  disableDesktopExtension,
  activateDesktopExtension,
  attachDesktopExtensions,
  installDesktopExtension,
  reinstallDesktopExtension,
  setDesktopExtensionToolEnabled,
  setDesktopExtensionUpdatePolicy,
  uninstallDesktopExtension
} from '../src/main/extensions/service'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { resolveAgentEnvironment } from '../src/main/agents/identity-registry'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-extensions-desktop-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function toolCall(name: string, args: unknown, id = `call_${name}`): Response {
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

function makeExtensionSource(root: string): string {
  const id = 'ext:desktop-hello'
  const contract = {
    contractVersion: 1,
    adapterInterfaceVersion: 1,
    kind: 'tool',
    identity: {
      id: `${id}:tool:hello`,
      namespace: id,
      name: 'hello',
      description: '桌面问候测试',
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
    name: 'desktop-hello',
    version: '1.0.0',
    description: '桌面扩展测试',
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
    "export async function createExtension() { return { tools: { hello: async (args) => ({ ok: true, content: '桌面问候 ' + (args.name ?? '') }) } } }\n"
  )
  return root
}

const originalFetch = globalThis.fetch

describe('desktop executable extensions', () => {
  afterAll(async () => {
    globalThis.fetch = originalFetch
    await closeDesktopExtensions()
    fs.rmSync(testData, { recursive: true, force: true })
  })

  it('loads an installed extension as a normal tool, exposes it to the self model, and disables it cleanly', async () => {
    const agentId = getMainAgent().id
    const source = makeExtensionSource(path.join(testData, 'extension-source'))
    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok).toBe(true)
    if (!installed.ok) return
    expect(installed.activated).toBe(true)
    expect(desktopExtensionSummaries(agentId).some((item) => item.id === 'ext:desktop-hello' && item.status === 'active')).toBe(true)

    // 扩展真实状态进入能力目录（与统一手脚契约一致），而不是只出现在日志里。
    const env = resolveAgentEnvironment(agentId)
    const catalog = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: env.workspaceRoot,
      agentId
    })
    const descriptor = catalog.catalog.list().find((item) => item.id === 'ext:desktop-hello:tool:hello')
    expect(descriptor).toBeDefined()
    expect(descriptor?.enabled).toBe(true)
    expect(descriptor?.health).toBe('ready')
    expect(descriptor?.version).toBe('1.0.0')
    expect(descriptor?.tool?.name).toBe('hello')

    const bodies: Array<{
      tools?: Array<{ function?: { name?: string } }>
      messages?: Array<{ role?: string; content?: unknown }>
    }> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as (typeof bodies)[number]
      bodies.push(body)
      const hasToolResult = (body.messages ?? []).some((message) => message.role === 'tool')
      if (!hasToolResult) return toolCall('hello', { name: '桌面' }, 'call_hello')
      return toolCall('finish', { summary: '问候完成' }, 'call_finish')
    }) as typeof fetch
    const start = await agentRuntime.startTask('使用扩展向桌面问好', {
      source: 'chat',
      observe: false,
      silentDone: true,
      noMemory: true,
      allowTools: ['hello', 'finish']
    })
    expect(start.error).toBeUndefined()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
      const off = agentRuntime.onEvent((evt) => {
        if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })
    const first = bodies[0]
    expect((first?.tools ?? []).map((tool) => tool.function?.name)).toContain('hello')
    const toolMessage = bodies
      .flatMap((body) => body.messages ?? [])
      .find((message) => message.role === 'tool' && String(message.content ?? '').includes('桌面问候 桌面'))
    expect(toolMessage).toBeDefined()

    // 停用后不再作为能力提供，但目录 / 自我模型仍能看到它处于停用状态。
    const disabled = await disableDesktopExtension(agentId, 'ext:desktop-hello')
    expect(disabled.ok).toBe(true)
    const after = desktopExtensionDescriptors(agentId).find((item) => item.id === 'ext:desktop-hello:tool:hello')
    expect(after?.enabled).toBe(false)
    expect(after?.health).toBe('disabled')
    const removed = await uninstallDesktopExtension(agentId, 'ext:desktop-hello')
    expect(removed.ok).toBe(true)
    expect(desktopExtensionSummaries(agentId).some((item) => item.id === 'ext:desktop-hello')).toBe(false)
  })

  it('requires explicit approval when an extension asks for permissions outside the desktop policy', async () => {
    const agentId = getMainAgent().id
    const source = path.join(testData, 'network-source')
    const id = 'ext:desktop-network'
    const contract = {
      contractVersion: 1,
      adapterInterfaceVersion: 1,
      kind: 'tool',
      identity: {
        id: `${id}:tool:fetch`,
        namespace: id,
        name: 'fetch',
        description: '网络测试',
        provider: 'test',
        packageId: id,
        origin: 'generated',
        version: '1.0.0'
      },
      provides: ['fetch'],
      semantics: {
        mode: 'act',
        readOnly: false,
        mutates: ['external-service'],
        externalSideEffect: true,
        previewable: false,
        reversible: 'unknown',
        safeToRetry: false,
        input: 'url',
        output: 'text',
        effectTracking: 'none'
      },
      permissions: {
        scopes: [{ kind: 'network', scope: 'api.example.com', access: 'connect', required: true }],
        credentials: []
      },
      readiness: { declared: true, installed: false, available: false, authorized: false, verified: false },
      health: { state: 'ready' },
      invocation: { timeoutMs: 5000, cancelable: true, concurrency: 1, progress: false, partialResults: false },
      audit: { logArguments: false, redactFields: [], trace: true },
      tool: { name: 'fetch', risk: 'network', source: 'custom' }
    }
    const manifest = {
      formatVersion: 1,
      id,
      name: 'desktop-network',
      version: '1.0.0',
      description: '需要联网的扩展',
      runtime: { kind: 'node', entry: 'main.mjs' },
      permissions: {
        scopes: [{ kind: 'network', scope: 'api.example.com', access: 'connect', required: true }],
        credentials: []
      },
      tools: [{ contract, inputSchema: { type: 'object', properties: { url: { type: 'string' } } } }]
    }
    fs.mkdirSync(source, { recursive: true })
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest, null, 2))
    fs.writeFileSync(
      path.join(source, 'main.mjs'),
      "export async function createExtension() { return { tools: { fetch: async () => ({ ok: true, content: 'network' }) } } }\n"
    )
    // 桌面默认不自动启用任何可执行扩展；安装后保持停用，等待用户决定。
    const installed = await installDesktopExtension(agentId, source)
    expect(installed.ok).toBe(true)
    if (!installed.ok) return
    expect(installed.activated).toBe(false)
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === id)
    expect(summary?.status).toBe('installed')
    expect(summary?.missingPermissions[0]?.kind).toBe('network')
    // 启用时才发现权限超出预授权范围；不自动授予，停下来告诉用户。
    const activation = await activateDesktopExtension(agentId, id, { approve: false })
    expect(activation.ok).toBe(false)
    if (!activation.ok) {
      expect(activation.code).toBe('needs_approval')
      expect(activation.missing?.[0]?.kind).toBe('network')
    }
    await uninstallDesktopExtension(agentId, id)
  })
  it('toggles one extension tool off and on without changing permissions or the activation boundary', async () => {
    const agentId = getMainAgent().id
    const source = makeExtensionSource(path.join(testData, 'toggle-source'))
    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok).toBe(true)
    if (!installed.ok) return
    expect(installed.activated).toBe(true)
    expect(installed.id).toBe('ext:desktop-hello')
    const before = new ToolRegistry()
    await attachDesktopExtensions(agentId, before)
    expect(before.has('hello')).toBe(true)

    const off = await setDesktopExtensionToolEnabled(agentId, 'ext:desktop-hello', 'hello', false)
    expect(off.ok).toBe(true)
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === 'ext:desktop-hello')
    expect(summary?.disabledTools).toContain('hello')
    expect(summary?.enabled).toBe(true)
    expect(summary?.status).toBe('active')
    const during = new ToolRegistry()
    await attachDesktopExtensions(agentId, during)
    expect(during.has('hello')).toBe(false)
    // 工具停用不改变扩展本身的权限列表与授权记录。
    expect(summary?.requires.length).toBe(0)

    const on = await setDesktopExtensionToolEnabled(agentId, 'ext:desktop-hello', 'hello', true)
    expect(on.ok).toBe(true)
    const after = new ToolRegistry()
    await attachDesktopExtensions(agentId, after)
    expect(after.has('hello')).toBe(true)
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === 'ext:desktop-hello')?.disabledTools
    ).toEqual([])
    await uninstallDesktopExtension(agentId, 'ext:desktop-hello')
  })

  it('reinstalls from the recorded local source and exposes local-source update policy', async () => {
    const agentId = getMainAgent().id
    const source = makeExtensionSource(path.join(testData, 'reinstall-source'))
    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok).toBe(true)
    if (!installed.ok) return
    expect(installed.activated).toBe(true)
    const id = 'ext:desktop-hello'
    // 默认手动策略：来源目录出现新版本也不提示。
    const manifestFile = path.join(source, 'manifest.json')
    const nextManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { version: string }
    nextManifest.version = '1.1.0'
    fs.writeFileSync(manifestFile, JSON.stringify(nextManifest, null, 2))
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === id)?.updateAvailable
    ).toBeUndefined()
    const policy = await setDesktopExtensionUpdatePolicy(agentId, id, 'local-source')
    expect(policy.ok).toBe(true)
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === id)
    expect(summary?.updatePolicy).toBe('local-source')
    expect(summary?.updateAvailable?.version).toBe('1.1.0')
    const reinstalled = await reinstallDesktopExtension(agentId, id)
    expect(reinstalled.ok, reinstalled.reason).toBe(true)
    expect(reinstalled.version).toBe('1.1.0')
    const after = desktopExtensionSummaries(agentId).find((item) => item.id === id)
    expect(after?.activeVersion).toBe('1.1.0')
    expect(after?.updateAvailable).toBeUndefined()
    await uninstallDesktopExtension(agentId, id)
  })

  it('exposes a bounded installed extension icon to the settings list', async () => {
    const agentId = getMainAgent().id
    const source = makeExtensionSource(path.join(testData, 'icon-source'))
    const manifestFile = path.join(source, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>
    manifest.icon = 'icon.png'
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
    // 1x1 transparent PNG
    fs.writeFileSync(
      path.join(source, 'icon.png'),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    )
    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok).toBe(true)
    if (!installed.ok) return
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === 'ext:desktop-hello')
    expect(summary?.icon?.startsWith('data:image/png;base64,')).toBe(true)
    expect((summary?.icon?.length ?? 0)).toBeLessThan(87 * 1024)
    await uninstallDesktopExtension(agentId, 'ext:desktop-hello')
  })

})
