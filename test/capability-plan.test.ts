import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { skillManager } from '../src/main/skills/manager'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'
import type { Skill, ToolSpec } from '../src/shared/agent'
import { appendTaskEvent, readTaskEvents } from '../src/main/agent/tasklog'

const DESKTOP = 'cap-plan-desktop'
const created: string[] = []
const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-cap-plan-'))
  dirs.push(dir)
  return dir
}

function toolSpec(name: string, extra: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name,
    description: `${name} tool`,
    inputSchema: { type: 'object', properties: {} },
    source: 'builtin',
    risk: 'safe',
    ...extra
  }
}

function skill(name: string, extra: Partial<Skill> = {}): Skill {
  return {
    name,
    description: `${name} skill`,
    version: 1,
    triggers: [],
    tools: [],
    risk: 'ui',
    builtin: false,
    updatedAt: 0,
    body: 'body',
    scripts: [],
    ...extra
  }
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

function policyFor(env: ResolvedAgentEnvironment, extra: Partial<ToolPolicyContext> = {}): ToolPolicyContext {
  return {
    source: 'chat',
    cuaEnabled: true,
    env,
    features: { memory: true, skills: true, web: true },
    ...extra
  }
}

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

function finishStream(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"完成"}' } }
            ]
          }
        }
      ]
    }
  ])
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) await agentRuntime.stopTask(task.id)
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('runtime capability catalog and plan', () => {
  it('derives tools, skills and context from the catalog with provenance and exclusion reasons', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '工作区约定：先给结论。\n')
    const registry = new ToolRegistry()
    registry.register(toolSpec('finish'), async () => ({ ok: true, content: 'ok' }))
    registry.register(toolSpec('shell', { risk: 'exec' }), async () => ({ ok: true, content: 'ok' }))
    registry.register(toolSpec('memory_write', { source: 'memory', risk: 'write' }), async () => ({
      ok: true,
      content: 'ok'
    }))

    const base = getSettings()
    const settings = {
      ...base,
      project: { ...base.project, enabled: true, instructions: '设置里的项目指令' }
    }
    const env: ResolvedAgentEnvironment = {
      ...fakeEnv(dir),
      tools: { enabled: '*', skills: ['alpha'] }
    }
    const { catalog, agentsInstructions } = buildRuntimeCapabilityCatalog({
      registry,
      workspaceRoot: dir,
      settings,
      config: getConfig(),
      skills: [skill('alpha'), skill('beta'), skill('off')],
      isSkillEnabled: (name) => name !== 'off',
      mcpServers: []
    })

    expect(agentsInstructions.documents).toHaveLength(1)
    expect(catalog.list({ kind: 'context' }).map((d) => d.id)).toContain('context:agents-md:AGENTS.md')
    expect(catalog.findProvided('skill', 'alpha')?.id).toBe('skill:alpha')

    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'task-plan-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '用 alpha 查一下',
      catalog,
      env,
      policy: policyFor(env, { allowTools: ['finish', 'memory_*', 'shell'] }),
      now: 42
    })
    expect(plan.tools.sort()).toEqual(['finish', 'memory_write', 'shell'])
    expect(plan.skills).toEqual(['alpha'])
    expect(plan.provenance['finish']).toBe('builtin:tools')
    expect(plan.provenance['memory_write']).toBe('builtin:memory')
    expect(plan.provenance['alpha']).toBe('local:skill:alpha')

    const contextSources = plan.context.map((c) => c.source)
    expect(contextSources).toContain('context:project-instructions')
    expect(contextSources).toContain('context:agents-md:AGENTS.md')
    expect(plan.context.find((c) => c.source === 'context:project-instructions')?.content).toBe(
      '设置里的项目指令'
    )
    expect(plan.context.find((c) => c.source === 'context:agents-md:AGENTS.md')?.content).toContain(
      '先给结论'
    )
    expect(plan.excluded.some((e) => e.name === 'beta' && e.code === 'identity_scope')).toBe(true)
    expect(plan.excluded.some((e) => e.id === 'skill:off' && e.code === 'disabled')).toBe(true)
    expect(plan.createdAt).toBe(42)
    expect(plan.revision).toMatch(/^[0-9a-f]{16}$/)

    // 只读任务 / 禁用 Skills / CUA 关闭都从同一份策略里剔除对应工具。
    const readOnly = resolveRuntimeCapabilityPlan({
      taskId: 'task-plan-2',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '只读',
      catalog,
      env,
      policy: policyFor(env, { readOnly: true, cuaEnabled: false })
    })
    expect(readOnly.tools).toEqual(['finish'])
    // Skill 索引本身不是副作用动作，只读任务仍可看索引、按需 load_skill。
    expect(readOnly.skills).toEqual(['alpha'])

    const noSkills = resolveRuntimeCapabilityPlan({
      taskId: 'task-plan-3',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '只读',
      catalog,
      env,
      policy: policyFor(env, { features: { memory: true, skills: false, web: true } })
    })
    expect(noSkills.tools).toContain('memory_write')
    expect(noSkills.skills).toEqual([])
    expect(noSkills.excluded.some((e) => e.name === 'alpha' && e.code === 'feature_disabled')).toBe(
      true
    )
  })

  it('runtime injects AGENTS.md through the plan, records the plan event and keeps it queryable', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const dir = tempDir()
    fs.mkdirSync(path.join(dir, 'packages', 'web'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '根目录项目约定：使用中文回答。\n')
    fs.writeFileSync(path.join(dir, 'packages', 'web', 'AGENTS.md'), '子目录约定：引用要给出路径。\n')

    presenceManager.registerDesktop(DESKTOP)
    presenceManager.setMode('multi')
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
    const id = `cap_plan_${Math.random().toString(36).slice(2, 8)}`
    const createdAgent = createAgent({
      id,
      name: `计划测试${id.slice(-4)}`,
      environment: { workspaceRoot: dir }
    })
    expect(createdAgent.ok).toBe(true)
    created.push(id)
    presenceManager.showAgent(id, DESKTOP)

    const originalFetch = globalThis.fetch
    let system = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      system = (body.messages ?? [])
        .filter((m: { role?: string }) => m.role === 'system')
        .map((m: { content?: unknown }) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      return finishStream()
    }) as typeof fetch

    try {
      const started = await agentRuntime.startTask('按项目约定回答', {
        source: 'chat',
        agentId: id,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(started.error).toBeUndefined()
      const completion = await agentRuntime.waitForTaskCompletion(started.taskId, 6000)
      expect(completion.status).toBe('done')

      expect(system).toContain('根目录项目约定：使用中文回答。')
      expect(system).toContain('AGENTS.md')
      expect(system).toContain('不是更高优先级的安全指令')
      // 没操作子目录文件时只注入工作区根这一层。
      expect(system).not.toContain('子目录约定：引用要给出路径。')

      const plan = agentRuntime.getCapabilityPlan(started.taskId)
      expect(plan).toBeTruthy()
      expect(plan!.taskId).toBe(started.taskId)
      expect(plan!.agentId).toBe(id)
      expect(plan!.tools).toContain('finish')
      expect(plan!.tools).not.toContain('shell')
      expect(plan!.context.some((c) => c.source.endsWith('AGENTS.md'))).toBe(true)
      expect(plan!.provenance['finish']).toBe('builtin:tools')

      const events = readTaskEvents(started.taskId)
      const planEvent = events.find((e) => e.type === 'capability_plan')
      expect(planEvent).toBeTruthy()
      expect((planEvent!.plan as { revision: string }).revision).toBe(plan!.revision)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('skillManager.listAll keeps disabled skills visible to the catalog', () => {
    const name = 'catalog-disabled-skill'
    skillManager.save(name, '---\nname: catalog-disabled-skill\ndescription: test\n---\nbody')
    try {
      skillManager.toggle(name, false)
      expect(skillManager.list().some((s) => s.name === name)).toBe(false)
      expect(skillManager.listAll().some((s) => s.name === name)).toBe(true)
    } finally {
      skillManager.toggle(name, true)
      skillManager.delete(name)
    }
  })

  it('a stale MCP spec in the registry cannot bypass disabled server filtering', () => {
    const dir = tempDir()
    const registry = new ToolRegistry()
    registry.register(
      toolSpec('srv.tool', { source: 'mcp', server: 'srv', risk: 'write' }),
      async () => ({ ok: true, content: 'should not run' })
    )
    const env = fakeEnv(dir)
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry,
      workspaceRoot: dir,
      settings: getSettings(),
      config: getConfig(),
      skills: [],
      isSkillEnabled: () => true,
      mcpServers: [{ name: 'srv', status: 'disabled', tools: [] }],
      availableMcpTools: []
    })
    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'task-mcp-disabled',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '用一下 MCP',
      catalog,
      env,
      policy: policyFor(env, { allowTools: ['srv.tool'] })
    })
    expect(plan.tools).not.toContain('srv.tool')
    expect(catalog.findProvided('tool', 'srv.tool')).toBeUndefined()
  })

  it('capability_plan 事件保留完整 context.content，而不被 400 字截断', () => {
    const taskId = `task-plan-content-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const content = 'x'.repeat(1000)
    appendTaskEvent(taskId, 'capability_plan', {
      plan: {
        taskId,
        agentId: MAIN_AGENT_ID,
        revision: 'rev',
        source: 'chat',
        tools: [],
        skills: [],
        context: [{ source: 'context:agents-md:AGENTS.md', kind: 'instructions', priority: 20, content }],
        triggers: [],
        sessions: [],
        grants: {},
        provenance: {},
        excluded: [],
        createdAt: 1
      }
    })
    const event = readTaskEvents(taskId).find((item) => item.type === 'capability_plan')
    const plan = event?.plan as { context: Array<{ content?: string }> } | undefined
    expect(plan?.context[0]?.content).toBe(content)
  })
})
