import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { readTaskEvents } from '../src/main/agent/tasklog'
import {
  installCapability,
  refreshCapabilityInstallHealth,
  setCapabilityInstallAgents,
  setCapabilityInstallEnabled,
  uninstallCapability
} from '../src/main/capability/installations'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import { installRecordBackupDir } from '../src/main/capability/records'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'
import { skillManager } from '../src/main/skills/manager'

const DESKTOP = 'cap-revoke-desktop'
const dirs: string[] = []
const createdAgents: string[] = []
const installIds: string[] = []

function tmp(prefix = 'zhiliao-revoke-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`.replace(
    /[^a-z0-9-]/g,
    '-'
  )
}

function reply(delta: Record<string, unknown>): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' }
  })
}

function finishReply(): Response {
  return reply({
    tool_calls: [{ index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"完成"}' } }]
  })
}

function makeStandaloneSkill(name: string): string {
  const parent = tmp('zhiliao-skill-src-')
  const dir = path.join(parent, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: revocation test skill\n---\n\n# 步骤\n\n输出确认。\n`
  )
  return dir
}

async function setupAgent(): Promise<{ agentId: string; workspace: string }> {
  const workspace = tmp()
  presenceManager.registerDesktop(DESKTOP)
  presenceManager.setMode('multi')
  presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
  presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
  const id = `revoke_${Math.random().toString(36).slice(2, 8)}`
  const created = createAgent({ id, name: `撤销测试${id.slice(-4)}`, environment: { workspaceRoot: workspace } })
  expect(created.ok).toBe(true)
  createdAgents.push(id)
  presenceManager.showAgent(id, DESKTOP)
  return { agentId: id, workspace }
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) {
    if (task.status === 'running' || task.status === 'paused' || task.status === 'queued') {
      await agentRuntime.stopTask(task.id)
    }
  }
  for (const id of installIds.splice(0)) uninstallCapability(id, { purgeData: true })
  for (const id of createdAgents.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  resetAgentRegistry()
})

describe('live capability revocation and installation lifecycle', () => {
  it('revokes a disabled plugin skill from a running task and records an auditable event', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const { agentId } = await setupAgent()
    const skillName = unique('revoke-skill')
    const installed = installCapability(makeStandaloneSkill(skillName))
    expect(installed.ok).toBe(true)
    const id = installed.record!.id
    installIds.push(id)
    expect(setCapabilityInstallEnabled(id, true).ok).toBe(true)

    let releaseFetch: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })
    let enteredFetch: () => void = () => undefined
    const fetchEntered = new Promise<void>((resolve) => {
      enteredFetch = resolve
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      enteredFetch()
      await gate
      return finishReply()
    }) as typeof fetch
    let taskId = ''
    try {
      const started = await agentRuntime.startTask('按 Skill 做一件事', {
        source: 'chat',
        agentId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish', 'load_skill']
      })
      expect(started.error).toBeUndefined()
      taskId = started.taskId
      await fetchEntered
      const before = agentRuntime.getCapabilityPlan(taskId)!
      expect(before.skills).toContain(skillName)

      expect(setCapabilityInstallEnabled(id, false).ok).toBe(true)
      agentRuntime.notifyCapabilityChanged('plugin-disabled')
      const after = agentRuntime.getCapabilityPlan(taskId)!
      expect(after.skills).not.toContain(skillName)
      expect(after.revision).not.toBe(before.revision)
      expect(after.excluded.some((item) => item.name === skillName && item.code === 'disabled')).toBe(true)

      const events = readTaskEvents(taskId)
      const revoked = events.find((event) => event.type === 'capability_revoked')
      expect(revoked).toBeTruthy()
      expect(revoked?.['removedSkills']).toContain(skillName)
      expect(revoked?.['reason']).toBe('plugin-disabled')
      expect(revoked?.['revisionBefore']).toBe(before.revision)
      expect(revoked?.['revisionAfter']).toBe(after.revision)
      const lastPlan = [...events].reverse().find((event) => event.type === 'capability_plan')
      expect(lastPlan?.['reason']).toBe('revoked:plugin-disabled')

      releaseFetch()
      const completion = await agentRuntime.waitForTaskCompletion(taskId, 6000)
      expect(completion.status).toBe('done')
    } finally {
      releaseFetch()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
    }
  })

  it('does not expand a running task when a new capability is enabled', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const { agentId } = await setupAgent()
    const skillName = unique('late-skill')
    const dir = makeStandaloneSkill(skillName)
    // 先用未安装状态启动任务并卡在模型请求上。
    let releaseFetch: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })
    let enteredFetch: () => void = () => undefined
    const fetchEntered = new Promise<void>((resolve) => {
      enteredFetch = resolve
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      enteredFetch()
      await gate
      return finishReply()
    }) as typeof fetch
    let taskId = ''
    try {
      const started = await agentRuntime.startTask('先等一会', {
        source: 'chat',
        agentId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(started.error).toBeUndefined()
      taskId = started.taskId
      await fetchEntered
      const before = agentRuntime.getCapabilityPlan(taskId)!
      expect(before.skills).not.toContain(skillName)

      const installed = installCapability(dir)
      expect(installed.ok).toBe(true)
      installIds.push(installed.record!.id)
      expect(setCapabilityInstallEnabled(installed.record!.id, true).ok).toBe(true)
      agentRuntime.notifyCapabilityChanged('plugin-enabled')
      const after = agentRuntime.getCapabilityPlan(taskId)!
      expect(after.skills).not.toContain(skillName)
      expect(after.revision).toBe(before.revision)
      expect(readTaskEvents(taskId).some((event) => event.type === 'capability_revoked')).toBe(false)

      // 任务内任何显式 refresh（save_skill / mcp_config 等）也必须继承冻结集，
      // 不能把刚刚被挡在计划外的新 Skill 顺带放进来。
      const internals = agentRuntime as unknown as {
        live: Map<string, unknown>
        refreshCapabilityPlan: (state: unknown, reason: string) => void
      }
      internals.refreshCapabilityPlan(internals.live.get(taskId), 'skill')
      const refreshed = agentRuntime.getCapabilityPlan(taskId)!
      expect(refreshed.skills).not.toContain(skillName)

      releaseFetch()
      const completion = await agentRuntime.waitForTaskCompletion(taskId, 6000)
      expect(completion.status).toBe('done')
    } finally {
      releaseFetch()
      globalThis.fetch = originalFetch
      if (taskId) await agentRuntime.stopTask(taskId).catch(() => undefined)
    }
  })

  it('narrows a plan by identity scope and keeps installation records backed up and diagnosable', async () => {
    await setupAgent()
    const skillName = unique('scope-skill')
    const installed = installCapability(makeStandaloneSkill(skillName))
    expect(installed.ok).toBe(true)
    const id = installed.record!.id
    installIds.push(id)
    expect(setCapabilityInstallEnabled(id, true).ok).toBe(true)
    expect(installRecordBackupDir()).toBeTruthy()
    expect(fs.existsSync(installRecordBackupDir())).toBe(true)
    expect(fs.readdirSync(installRecordBackupDir()).length).toBeGreaterThan(0)

    // 用纯 Resolver 验证安装范围过滤：只在安装包启用范围内才进入计划。
    const registry = new ToolRegistry()
    registry.register(
      { name: 'finish', description: 'finish', inputSchema: { type: 'object' }, source: 'builtin', risk: 'safe' },
      async () => ({ ok: true, content: 'ok' })
    )
    const settings = getSettings()
    const env: ResolvedAgentEnvironment = {
      agentId: MAIN_AGENT_ID,
      agentName: '测试',
      agentKind: 'main',
      workspaceRoot: tmp(),
      tools: { enabled: '*' },
      permissionProfile: { id: 'default', name: '默认', description: '' },
      allowOutsideWorkspace: false
    }
    const policy: ToolPolicyContext = {
      source: 'chat',
      cuaEnabled: true,
      env,
      features: { memory: true, skills: true, web: true }
    }
    const catalog = buildRuntimeCapabilityCatalog({
      registry,
      workspaceRoot: env.workspaceRoot,
      settings,
      config: getConfig(),
      skills: skillManager.listAll(),
      isSkillEnabled: () => true,
      mcpServers: []
    }).catalog
    const scoped = resolveRuntimeCapabilityPlan({
      taskId: 'scope-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '用 skill',
      catalog,
      env,
      policy,
      installScopes: { [id]: ['someone-else'] }
    })
    expect(scoped.skills).not.toContain(skillName)
    expect(scoped.excluded.some((item) => item.name === skillName && item.code === 'identity_scope')).toBe(true)

    expect(setCapabilityInstallAgents(id, ['someone-else']).ok).toBe(true)
    const records = refreshCapabilityInstallHealth()
    const record = records.find((item) => item.id === id)!
    expect(record.enabledAgentIds).toEqual(['someone-else'])
    expect(record.health).toBe('ready')
    // 删掉 Skill 文件后，健康诊断应发现并报告，而不是整个应用启动失败。
    fs.rmSync(path.join(record.root, 'SKILL.md'), { force: true })
    const after = refreshCapabilityInstallHealth().find((item) => item.id === id)!
    expect(after.health).toBe('error')
    expect(after.healthIssues?.join('；')).toContain('SKILL.md')
  })
})
