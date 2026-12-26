import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'
import type { Automation, Watch } from '../src/shared/agent'

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-cap-trigger-'))
  dirs.push(dir)
  return dir
}

function fakeEnv(workspaceRoot: string): ResolvedAgentEnvironment {
  return {
    agentId: MAIN_AGENT_ID,
    agentName: '测试',
    agentKind: 'main',
    workspaceRoot,
    tools: { enabled: '*' },
    permissionProfile: { id: 'default', name: '默认', description: '' },
    allowOutsideWorkspace: false
  }
}

function watch(extra: Partial<Watch> = {}): Watch {
  return {
    id: 'watch-prices',
    name: '价格提醒',
    enabled: true,
    goal: '关注商品价格变化并提醒',
    trigger: { type: 'schedule', cron: '0 9 * * *' },
    allowTools: [],
    notify: 'always',
    firstRun: 'silent-baseline',
    ...extra
  }
}

function automation(extra: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-digest',
    name: '每日简报',
    enabled: true,
    trigger: { type: 'schedule', cron: '0 8 * * *' },
    goal: '整理今天的待办',
    allowTools: [],
    confirmPolicy: 'block',
    budget: {},
    notify: 'always',
    ...extra
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('trigger capability provider', () => {
  it('把 Watch 和自动化翻译成只读 trigger 描述符，并进入 TaskCapabilityPlan.triggers', () => {
    const dir = tempDir()
    const env = fakeEnv(dir)
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: getSettings(),
      config: getConfig(),
      skills: [],
      mcpServers: [],
      watches: [watch(), watch({ id: 'watch-off', name: '停用的关注', enabled: false })],
      automations: [automation(), automation({ id: 'auto-off', name: '停用的自动化', enabled: false })]
    })

    const descriptor = catalog.findProvided('trigger', 'watch:watch-prices')
    expect(descriptor?.kind).toBe('trigger')
    expect(descriptor?.origin).toBe('local')
    expect(descriptor?.source).toContain('Watch')
    expect(descriptor?.keywords).toContain('schedule · 0 9 * * *')
    expect(catalog.findProvided('trigger', 'automation:auto-digest')?.title).toBe('每日简报')

    const policy: ToolPolicyContext = {
      source: 'chat',
      cuaEnabled: true,
      env,
      features: { memory: true, skills: true, web: true }
    }
    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'trigger-plan-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '整理待办',
      catalog,
      env,
      policy,
      now: 1
    })
    expect(plan.triggers).toEqual(['automation:auto-digest', 'watch:watch-prices'])
    expect(plan.grants['trigger:watch:watch-prices']).toEqual(['trigger:list'])
    expect(plan.excluded.find((item) => item.id === 'trigger:watch:watch-off')).toMatchObject({
      kind: 'trigger',
      code: 'disabled'
    })
    expect(plan.excluded.find((item) => item.id === 'trigger:automation:auto-off')?.code).toBe(
      'disabled'
    )
  })

  it('全局暂停关注任务时，启用的 Watch 也被标记为停用并给出原因', () => {
    const dir = tempDir()
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: getSettings(),
      config: getConfig(),
      skills: [],
      mcpServers: [],
      watches: [watch()],
      automations: [],
      watchesPausedAll: true
    })
    const descriptor = catalog.findProvided('trigger', 'watch:watch-prices')
    expect(descriptor?.enabled).toBe(false)
    expect(descriptor?.health).toBe('disabled')
    expect(descriptor?.disabledReason).toContain('所有关注任务已暂停')
  })

  it('自动暂停的 Watch 保留条目并给出健康原因；单个坏数据不影响其他触发器', () => {
    const dir = tempDir()
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: getSettings(),
      config: getConfig(),
      skills: [],
      mcpServers: [],
      watches: [
        watch({
          id: 'watch-auto-paused',
          health: {
            consecutiveFailures: 3,
            autoPausedAt: Date.now(),
            autoPauseReason: '连续失败已自动暂停'
          }
        }),
        { id: '', name: 'bad', enabled: true } as unknown as Watch
      ],
      automations: []
    })
    const descriptor = catalog.findProvided('trigger', 'watch:watch-auto-paused')
    expect(descriptor?.health).toBe('disabled')
    expect(descriptor?.healthReason).toContain('连续失败')
    expect(catalog.list({ kind: 'trigger' })).toHaveLength(1)
  })
})
