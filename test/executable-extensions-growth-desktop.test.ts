import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import {
  activateDesktopExtension,
  closeDesktopExtensions,
  desktopExtensionSummaries,
  uninstallDesktopExtension
} from '../src/main/extensions/service'
import {
  growDesktopExtension,
  listDesktopExtensionGrowth,
  reconcileDesktopGrowth
} from '../src/main/extensions/growth'
import { desktopSelfStore, ensureDesktopSelfState } from '../src/main/self/desktop-self'
import { EvolutionManager } from '../vendor/zhiliao-core/src/self/index'
import type { ExtensionAuthor } from '../vendor/zhiliao-core/src/runtime/index'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-growth-desktop-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

const agentId = getMainAgent().id

function manifestFor(id: string, options: { network?: boolean } = {}): Record<string, unknown> {
  const scopes = options.network
    ? [{ kind: 'network', scope: 'api.example.com', access: 'connect', required: true }]
    : []
  const contract = {
    contractVersion: 1,
    adapterInterfaceVersion: 1,
    kind: 'tool',
    identity: {
      id: `${id}:tool:hello`,
      namespace: id,
      name: 'hello',
      description: '桌面自生长测试',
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
    permissions: { scopes, credentials: [] },
    readiness: { declared: true, installed: false, available: false, authorized: false, verified: false },
    health: { state: 'ready' },
    invocation: { timeoutMs: 5000, cancelable: true, concurrency: 1, progress: false, partialResults: false },
    audit: { logArguments: false, redactFields: [], trace: true },
    tool: { name: 'hello', risk: options.network ? 'network' : 'safe', source: 'custom' }
  }
  return {
    formatVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    description: '桌面自生长测试扩展',
    runtime: { kind: 'node', entry: 'main.mjs' },
    permissions: { scopes, credentials: [] },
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
}

function authorFor(id: string, options: { network?: boolean } = {}): ExtensionAuthor {
  return async () => ({
    summary: '生成一个问候扩展',
    files: [
      { path: 'manifest.json', content: JSON.stringify(manifestFor(id, options), null, 2) },
      {
        path: 'main.mjs',
        content:
          "export async function createExtension() { return { tools: { hello: async (args) => ({ ok: true, content: '生长问候 ' + (args.name ?? '') }) } } }\n"
      }
    ]
  })
}

function makeEvolution(title: string) {
  ensureDesktopSelfState(agentId)
  const manager = new EvolutionManager({ store: desktopSelfStore(agentId) })
  const evolution = manager.createEvolution({
    title,
    rung: 4,
    evidence: [{ summary: '当前没有完成这类工作所需的工具' }],
    expectedEffect: '获得可调用的新工具',
    acceptanceCriteria: ['工具在隔离验证后安装并启用']
  })
  return { manager, evolution }
}

describe('desktop executable extension self-growth', () => {
  afterAll(async () => {
    await closeDesktopExtensions()
    fs.rmSync(testData, { recursive: true, force: true })
  })

  it('grows, verifies and activates an extension within desktop preauthorization', async () => {
    const id = 'ext:desktop-growth-auto'
    const { manager, evolution } = makeEvolution('自动获得问候工具')
    const result = await growDesktopExtension(agentId, {
      evolutionId: evolution.id,
      source: 'auto',
      author: authorFor(id)
    })
    expect(result.ok).toBe(true)
    expect(result.status).toBe('activated')
    expect(result.extensionId).toBe(id)
    expect(desktopExtensionSummaries(agentId).some((item) => item.id === id && item.status === 'active')).toBe(true)
    expect(manager.get(evolution.id)?.status).toBe('succeeded')
    const snapshot = listDesktopExtensionGrowth(agentId)
    expect(snapshot.records[0]).toMatchObject({
      extensionId: id,
      evolutionId: evolution.id,
      status: 'activated',
      source: 'auto'
    })
    expect(snapshot.records[0]?.checks.some((check) => check.ok)).toBe(true)
    await uninstallDesktopExtension(agentId, id)
  })

  it('creates a rung-4 evolution from a user described goal and grows it', async () => {
    const id = 'ext:desktop-growth-goal'
    const result = await growDesktopExtension(agentId, {
      goal: `把工作区里的 CSV 汇总成 JSON（${id}）`,
      source: 'manual',
      author: authorFor(id)
    })
    expect(result.ok).toBe(true)
    expect(result.extensionId).toBe(id)
    const store = desktopSelfStore(agentId)
    const read = store.read()
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const created = read.state.evolutions.find((item) => item.id === result.evolutionId)
    expect(created?.rung).toBe(4)
    expect(created?.status).toBe('succeeded')
    expect(created?.source).toBe('user-request')
    await uninstallDesktopExtension(agentId, id)
  })

  it('stops on missing permissions and settles the evolution only after the user approves', async () => {
    const id = 'ext:desktop-growth-network'
    const { manager, evolution } = makeEvolution('获取联网工具')
    const result = await growDesktopExtension(agentId, {
      evolutionId: evolution.id,
      source: 'auto',
      author: authorFor(id, { network: true })
    })
    expect(result.ok).toBe(false)
    expect(result.status).toBe('needs-approval')
    expect(result.missing?.[0]?.kind).toBe('network')
    expect(desktopExtensionSummaries(agentId).find((item) => item.id === id)?.status).toBe('installed')
    const pending = manager.get(evolution.id)
    expect(pending?.status).toBe('accepted')
    expect(pending?.pendingApproval?.extensionId).toBe(id)
    expect(listDesktopExtensionGrowth(agentId).candidates.some((item) => item.id === evolution.id)).toBe(true)
    // 尚未批准时不会误记成功。
    expect(await reconcileDesktopGrowth(agentId, id)).toEqual([])
    expect(manager.get(evolution.id)?.status).toBe('accepted')
    const approved = await activateDesktopExtension(agentId, id, { approve: true })
    expect(approved.ok).toBe(true)
    expect(await reconcileDesktopGrowth(agentId, id)).toContain(evolution.id)
    expect(manager.get(evolution.id)?.status).toBe('succeeded')
    expect(listDesktopExtensionGrowth(agentId).records[0]?.status).toBe('activated')
    await uninstallDesktopExtension(agentId, id)
  })
})
