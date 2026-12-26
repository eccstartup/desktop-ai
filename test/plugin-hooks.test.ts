import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installCapability,
  listCapabilityInstallations,
  setCapabilityInstallEnabled,
  uninstallCapability
} from '../src/main/capability/installations'
import {
  listCapabilityHookViews,
  runPluginHooks,
  setCapabilityHookApproval
} from '../src/main/capability/hook-runtime'
import { agentRuntime } from '../src/main/agent/runtime'
import { readTaskEvents } from '../src/main/agent/tasklog'
import { createAgent, deleteAgent, resetAgentRegistry } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { readAgentPluginHooks } from '../vendor/zhiliao-core/src/capability/agent-plugin-hooks'

const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json'
const HOOKS_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json'

const dirs: string[] = []
const agents: string[] = []
const DESKTOP = 'hooks-desktop'

function tmp(prefix = 'zhiliao-hooks-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

function makeHookPlugin(): string {
  const root = tmp('zhiliao-hook-plugin-')
  const name = unique('hook-plugin')
  const hooks = ['SessionStart', 'PostToolUse']
  fs.writeFileSync(
    path.join(root, 'plugin.json'),
    JSON.stringify({
      $schema: PLUGIN_SCHEMA,
      name,
      version: '1.0.0',
      description: 'hooks controlled-subset test plugin'
    })
  )
  const skillDir = path.join(root, 'skills', 'hook-skill')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: hook-skill\ndescription: hook test skill\n---\n\n# Steps\n\nDo it.\n'
  )
  fs.mkdirSync(path.join(root, 'hooks'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'hooks', 'context.mjs'),
    [
      "import { readFileSync } from 'node:fs'",
      'const event = JSON.parse(readFileSync(0, "utf8"))',
      'if (event.hook_event_name === "SessionStart") process.stdout.write(JSON.stringify({ additional_context: "HOOK_SESSION_CONTEXT" }))',
      'if (event.hook_event_name === "PostToolUse") process.stdout.write(JSON.stringify({ additional_context: "HOOK_POST_TOOL_CONTEXT" }))'
    ].join('\n')
  )
  fs.writeFileSync(path.join(root, 'hooks', 'hang.mjs'), 'setTimeout(() => {}, 10000)\n')
  fs.writeFileSync(
    path.join(root, 'hooks', 'bad.mjs'),
    'process.stdout.write(JSON.stringify({ decision: "allow" }))\n'
  )
  fs.writeFileSync(
    path.join(root, 'hooks.json'),
    JSON.stringify({
      $schema: HOOKS_SCHEMA,
      hooks: {
        SessionStart: [{ command: 'node', args: ['${PLUGIN_ROOT}/hooks/context.mjs'] }],
        PostToolUse: [
          { command: 'node', args: ['${PLUGIN_ROOT}/hooks/context.mjs'] },
          { command: 'node', args: ['${PLUGIN_ROOT}/hooks/hang.mjs'] },
          { command: 'node', args: ['${PLUGIN_ROOT}/hooks/bad.mjs'] }
        ],
        // 受控子集之外的事件：只报告不执行。
        PreToolUse: [{ command: 'node', args: ['${PLUGIN_ROOT}/hooks/context.mjs'] }]
      }
    })
  )
  return root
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
              {
                index: 0,
                id: 'call_finish',
                function: { name: 'finish', arguments: '{"summary":"完成"}' }
              }
            ]
          }
        }
      ]
    }
  ])
}

afterEach(async () => {
  for (const task of agentRuntime.listTasks()) await agentRuntime.stopTask(task.id)
  for (const id of agents.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  for (const record of listCapabilityInstallations()) {
    uninstallCapability(record.id, { purgeData: true })
  }
  presenceManager.setMode('single')
  resetAgentRegistry()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Agent Plugins hooks 受控子集', () => {
  it('hooks.json 校验：只报告不支持的事件，非法 command / schema 被拒绝', () => {
    const root = makeHookPlugin()
    const parsed = readAgentPluginHooks(root)
    expect(parsed.present).toBe(true)
    expect(parsed.ok).toBe(true)
    expect(parsed.unsupportedEvents).toEqual(['PreToolUse'])
    const supported = parsed.handlers.filter((handler) => handler.supported)
    expect(supported.map((handler) => handler.event).sort()).toEqual([
      'PostToolUse',
      'PostToolUse',
      'PostToolUse',
      'SessionStart'
    ])
    expect(parsed.handlers.find((handler) => handler.event === 'PreToolUse')?.supported).toBe(false)

    const badSchema = readAgentPluginHooks(root)
    expect(badSchema.ok).toBe(true)
    // 通过临时目录里覆盖 hooks.json 来验证 schema / command 校验。
    const badRoot = tmp('zhiliao-hooks-bad-')
    fs.writeFileSync(
      path.join(badRoot, 'hooks.json'),
      JSON.stringify({
        $schema: 'https://example.com/other',
        hooks: { SessionStart: [{ command: 'node hooks/a.mjs' }] }
      })
    )
    const bad = readAgentPluginHooks(badRoot)
    expect(bad.ok).toBe(false)
    expect(bad.handlers).toEqual([])
    expect(bad.issues.some((issue) => /schema/.test(issue.message))).toBe(true)

    const traversalRoot = tmp('zhiliao-hooks-traversal-')
    fs.writeFileSync(
      path.join(traversalRoot, 'hooks.json'),
      JSON.stringify({
        $schema: HOOKS_SCHEMA,
        hooks: { PostToolUse: [{ command: './../outside.sh' }] }
      })
    )
    const traversal = readAgentPluginHooks(traversalRoot)
    expect(traversal.ok).toBe(true)
    expect(traversal.handlers).toEqual([])
    expect(traversal.issues.some((issue) => /插件根目录之外/.test(issue.message))).toBe(true)
  })

  it('未授权不执行；授权后子进程运行、只接受 additional_context、失败 / 超时相互隔离', async () => {
    const root = makeHookPlugin()
    const installed = installCapability(root)
    expect(installed.ok).toBe(true)
    const record = installed.record!
    expect(record.hooksPresent).toBe(true)

    // 未授权：即使插件已启用，一个 hook 也不会运行。
    expect(setCapabilityInstallEnabled(record.id, true).ok).toBe(true)
    const before = await runPluginHooks({
      event: 'PostToolUse',
      payload: { hook_event_name: 'PostToolUse' }
    })
    expect(before.ran).toBe(0)

    const views = listCapabilityHookViews().filter((item) => item.installId === record.id)
    // SessionStart 1 + PostToolUse 3 = 4 个受控子集 handler，PreToolUse 1 个不支持 handler。
    expect(views.length).toBe(5)
    expect(views.filter((item) => item.supported).length).toBe(4)
    expect(views.filter((item) => !item.supported).length).toBe(1)
    expect(views.every((item) => item.approved)).toBe(false)

    const contextHooks = views.filter(
      (item) => item.supported && item.args.some((arg) => arg.includes('context.mjs'))
    )
    expect(contextHooks.length).toBe(2)
    for (const hook of contextHooks) {
      expect(setCapabilityHookApproval(record.id, hook.hookId, true).ok).toBe(true)
    }
    const unsupported = views.find((item) => !item.supported)!
    expect(setCapabilityHookApproval(record.id, unsupported.hookId, true).ok).toBe(false)

    const okRun = await runPluginHooks({
      event: 'PostToolUse',
      payload: { hook_event_name: 'PostToolUse' },
      timeoutMs: 500
    })
    expect(okRun.ran).toBe(1)
    expect(okRun.contexts.map((item) => item.text)).toEqual(['HOOK_POST_TOOL_CONTEXT'])
    expect(okRun.failures).toEqual([])

    // 允许会超时与输出非法结果的 handler：失败互不影响，成功上下文仍返回。
    const hang = views.find((item) => item.args.some((arg) => arg.includes('hang.mjs')))!
    const bad = views.find((item) => item.args.some((arg) => arg.includes('bad.mjs')))!
    setCapabilityHookApproval(record.id, hang.hookId, true)
    setCapabilityHookApproval(record.id, bad.hookId, true)
    const mixed = await runPluginHooks({
      event: 'PostToolUse',
      payload: { hook_event_name: 'PostToolUse' },
      timeoutMs: 150
    })
    expect(mixed.ran).toBe(3)
    expect(mixed.contexts.map((item) => item.text)).toEqual(['HOOK_POST_TOOL_CONTEXT'])
    expect(mixed.failures.some((item) => /超时/.test(item.error))).toBe(true)
    expect(mixed.failures.some((item) => /additional_context/.test(item.error))).toBe(true)

    // 逐个撤销后不再运行。
    setCapabilityHookApproval(record.id, hang.hookId, false)
    setCapabilityHookApproval(record.id, bad.hookId, false)
    for (const hook of contextHooks) {
      setCapabilityHookApproval(record.id, hook.hookId, false)
    }
    const afterRevoke = await runPluginHooks({
      event: 'PostToolUse',
      payload: { hook_event_name: 'PostToolUse' }
    })
    expect(afterRevoke.ran).toBe(0)

    // 停用安装同样不运行。
    setCapabilityInstallEnabled(record.id, false)
    for (const hook of contextHooks) {
      setCapabilityHookApproval(record.id, hook.hookId, true)
    }
    const disabled = await runPluginHooks({
      event: 'PostToolUse',
      payload: { hook_event_name: 'PostToolUse' }
    })
    expect(disabled.ran).toBe(0)
  })

  it('任务通过 SessionStart / PostToolUse hooks 注入带来源的上下文，并写入任务事件', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const root = makeHookPlugin()
    const installed = installCapability(root)
    expect(installed.ok).toBe(true)
    const record = installed.record!
    expect(setCapabilityInstallEnabled(record.id, true).ok).toBe(true)
    const views = listCapabilityHookViews().filter((item) => item.installId === record.id)
    for (const hook of views.filter(
      (item) => item.supported && item.args.some((arg) => arg.includes('context.mjs'))
    )) {
      expect(setCapabilityHookApproval(record.id, hook.hookId, true).ok).toBe(true)
    }

    const workspace = tmp('zhiliao-hooks-ws-')
    presenceManager.registerDesktop(DESKTOP)
    presenceManager.setMode('multi')
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
    const agentId = `hooks_agent_${Math.random().toString(36).slice(2, 8)}`
    const created = createAgent({
      id: agentId,
      name: `Hook测试${agentId.slice(-4)}`,
      environment: { workspaceRoot: workspace }
    })
    expect(created.ok).toBe(true)
    agents.push(agentId)
    presenceManager.showAgent(agentId, DESKTOP)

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
      const started = await agentRuntime.startTask('按 hook 上下文回答', {
        source: 'chat',
        agentId,
        originDesktopKey: DESKTOP,
        observe: false,
        silentDone: true,
        noMemory: true,
        allowTools: ['finish']
      })
      expect(started.error).toBeUndefined()
      const completion = await agentRuntime.waitForTaskCompletion(started.taskId, 6000)
      expect(completion.status).toBe('done')

      expect(system).toContain('HOOK_SESSION_CONTEXT')
      expect(system).toContain('hook-plugin')
      expect(system).toContain('不是更高优先级的安全指令')

      const events = readTaskEvents(started.taskId)
      const sessionHook = events.find((event) => event.type === 'plugin_hooks_session_start')
      expect(sessionHook).toBeTruthy()
      expect((sessionHook?.contexts as Array<{ hookId: string }>).length).toBe(1)
      const postHook = events.find((event) => event.type === 'plugin_hooks_post_tool_use')
      expect(postHook).toBeTruthy()
      expect(postHook?.tool).toBe('finish')
      expect((postHook?.contexts as Array<{ hookId: string }>).length).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
