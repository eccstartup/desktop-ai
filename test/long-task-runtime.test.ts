import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { appendTaskEvent, readTaskEvents } from '../src/main/agent/tasklog'
import { writeDataJson } from '../src/main/store'
import { resetAgentRegistry, resolveAgentEnvironment, updateAgent } from '../src/main/agents/identity-registry'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import type { AgentTask, TaskBrief } from '../src/shared/agent'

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

function textReply(text: string): Response {
  return sse([{ choices: [{ delta: { content: text } }] }])
}

function finish(args: Record<string, unknown>): Response {
  return toolCall(`call_finish_${Math.random()}`, 'finish', args)
}

function taskBase(taskId: string): AgentTask {
  return {
    id: taskId,
    sessionId: '',
    goal: '恢复任务',
    plan: [],
    status: 'running',
    budget: {
      maxRounds: 8,
      maxToolCalls: 20,
      maxWallMs: 0,
      maxConsecutiveFailures: 3,
      maxCostUsd: 0,
      maxWebSearches: 10
    },
    usage: {
      rounds: 0,
      toolCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      webSearches: 0,
      webFetches: 0
    },
    observations: [],
    artifacts: [],
    agentId: MAIN_AGENT_ID,
    originDesktopKey: 'system',
    source: 'watch',
    observe: false,
    allowTools: ['finish'],
    silentDone: true,
    noMemory: true,
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000
  }
}

async function withWorkspace<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-long-task-'))
  const old = resolveAgentEnvironment(MAIN_AGENT_ID).workspaceRoot
  updateAgent(MAIN_AGENT_ID, { environment: { workspaceRoot: root } })
  try {
    return await fn(root)
  } finally {
    updateAgent(MAIN_AGENT_ID, { environment: { workspaceRoot: old } })
    resetAgentRegistry()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function waitDone(taskId: string, timeout = 8000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('done timeout')), timeout)
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:done' && evt['taskId'] === taskId) {
        clearTimeout(timer)
        off()
        resolve(evt)
      }
    })
  })
}

describe('任务契约与宿主验收', () => {
  it('必需交付物存在且非空时通过验收，并把交付与检查写进完成报告', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-contract-pass-'))
    const file = path.join(root, 'report.md')
    fs.writeFileSync(file, '# 报告\n\n内容完整。\n')
    const original = globalThis.fetch
    globalThis.fetch = (async () => finish({ summary: '报告已写' })) as typeof fetch
    try {
      const brief: Partial<TaskBrief> = {
        title: '写报告',
        kind: 'document',
        deliverables: [{ id: 'report', name: '报告', path: file, format: 'markdown', required: true }],
        constraints: ['只写这一份']
      }
      const start = await agentRuntime.startTask('生成报告并交付', {
        source: 'watch',
        allowTools: ['finish'],
        observe: false,
        silentDone: true,
        noMemory: true,
        taskBrief: brief
      })
      expect(start.error).toBeUndefined()
      const done = await waitDone(start.taskId)
      expect(done['status']).toBe('done')
      expect((done['verification'] as { status: string }).status).toBe('verified')
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.brief?.deliverables[0]?.path).toBe(file)
      expect(stored?.completionReport?.delivered[0]?.exists).toBe(true)
      expect(stored?.completionReport?.verified.join('\n')).toContain('报告')
      expect(stored?.completionReport?.missing).toEqual([])
      expect(stored?.acceptanceResults?.[0]?.status ?? 'passed').toBe('passed')
    } finally {
      globalThis.fetch = original
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('必需交付物缺失时 finish 失败，任务不能显示为已验证完成', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const missing = path.join(os.tmpdir(), `zhiliao-contract-missing-${Date.now()}.md`)
    const original = globalThis.fetch
    globalThis.fetch = (async () => finish({ summary: '已经完成' })) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    try {
      const failed = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('finish failure timeout')), 6000)
        off = agentRuntime.onEvent((evt) => {
          if (
            taskId &&
            evt['taskId'] === taskId &&
            evt['type'] === 'agent:tool-end' &&
            evt['name'] === 'finish' &&
            evt['ok'] === false
          ) {
            clearTimeout(timer)
            resolve()
          }
        })
      })
      const start = await agentRuntime.startTask(
        '生成必需报告',
        {
          source: 'watch',
          allowTools: ['finish'],
          observe: false,
          silentDone: true,
          noMemory: true,
          taskBrief: {
            title: '必需报告',
            kind: 'document',
            deliverables: [{ id: 'report', name: '报告', path: missing, required: true }]
          }
        },
        undefined,
        (id) => {
          taskId = id
        }
      )
      expect(start.error).toBeUndefined()
      await failed
      const running = await agentRuntime.getTask(taskId)
      expect(running?.status).not.toBe('done')
      expect(running?.verification?.status).toBe('failed')
      expect(running?.completionReport).toBeUndefined()
      const done = waitDone(taskId)
      await agentRuntime.stopTask(taskId)
      const stopped = await done
      expect(stopped['status']).toBe('stopped')
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.verification?.status).toBe('failed')
      expect(stored?.completionReport?.missing.join('\n')).toContain('报告')
      expect(stored?.completionReport?.status).not.toBe('complete')
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('契约里的命令验收由宿主在权限下运行并记录退出码', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    globalThis.fetch = (async () => finish({ summary: '命令验收通过' })) as typeof fetch
    try {
      await withWorkspace(async (root) => {
        const start = await agentRuntime.startTask('运行验收命令', {
          source: 'watch',
          allowTools: ['shell', 'finish'],
          observe: false,
          silentDone: true,
          noMemory: true,
          taskGrant: {
            writeRoots: [root],
            allowExec: true,
            allowedCommands: ['node -e "process.exit(0)"']
          },
          taskBrief: {
            title: '命令验收',
            kind: 'code',
            acceptance: [
              {
                id: 'exit',
                description: 'node 退出 0',
                kind: 'command',
                required: true,
                check: { type: 'command', text: "node -e \"process.exit(0)\"", timeoutMs: 10000 }
              }
            ]
          }
        })
        expect(start.error).toBeUndefined()
        const done = await waitDone(start.taskId)
        expect(done['status']).toBe('done')
        expect((done['verification'] as { status: string }).status).toBe('verified')
        const stored = await agentRuntime.getTask(start.taskId)
        expect(stored?.acceptanceResults?.[0]?.status).toBe('passed')
        expect(stored?.acceptanceResults?.[0]?.check?.exitCode).toBe(0)
      })
    } finally {
      globalThis.fetch = original
    }
  })

  it('模型更新契约只能追加，不能删除用户必需项；决定与尝试保留在任务里', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-contract-update-'))
    const file = path.join(root, 'report.md')
    fs.writeFileSync(file, '# 报告\n')
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('brief1', 'update_task_brief', {
          title: '更新后的标题',
          deliverables: [{ id: 'extra', name: '可选附件', path: path.join(root, 'extra.md'), required: false }],
          acceptance: [],
          constraints: ['增加一项约束']
        })
      }
      if (call === 2) {
        return toolCall('decision1', 'record_decision', {
          choice: '先写 Markdown',
          reason: '可读且可机检',
          alternatives: ['直接生成二进制文稿'],
          evidenceIds: ['brief1']
        })
      }
      if (call === 3) {
        return toolCall('attempt1', 'record_attempt', {
          what: '检查旧模板',
          outcome: 'failed',
          detail: '旧模板缺少必需章节'
        })
      }
      return finish({ summary: '按契约完成' })
    }) as typeof fetch
    try {
      const start = await agentRuntime.startTask('生成并交付报告', {
        source: 'watch',
        allowTools: ['update_task_brief', 'record_decision', 'record_attempt', 'finish'],
        observe: false,
        silentDone: true,
        noMemory: true,
        taskBrief: {
          title: '用户要求的报告',
          kind: 'document',
          deliverables: [{ id: 'report', name: '报告', path: file, required: true }],
          constraints: ['不能删除用户内容']
        }
      })
      expect(start.error).toBeUndefined()
      const done = await waitDone(start.taskId)
      expect(done['status']).toBe('done')
      const stored = await agentRuntime.getTask(start.taskId)
      expect(stored?.brief?.version).toBe(2)
      expect(stored?.brief?.source).toBe('user')
      expect(stored?.brief?.deliverables.map((d) => d.id)).toEqual(['report', 'extra'])
      expect(stored?.brief?.constraints).toEqual(
        expect.arrayContaining(['不能删除用户内容', '增加一项约束'])
      )
      expect(stored?.decisions?.[0]?.alternatives).toEqual(['直接生成二进制文稿'])
      expect(stored?.attempts?.[0]?.outcome).toBe('failed')
      expect(stored?.contextManifests?.[0]?.includesTaskFrame).toBe(true)
      expect(stored?.contextManifests?.length ?? 0).toBeGreaterThan(0)
    } finally {
      globalThis.fetch = original
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('打开代码类 Skill 时注入宿主预检，并记录实际选中的 Skill', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    const bodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      call++
      bodies.push(String(init?.body ?? ''))
      if (call === 1) return toolCall('skill1', 'load_skill', { name: 'code-change' })
      return finish({ summary: '已按代码修改方法处理' })
    }) as typeof fetch
    try {
      await withWorkspace(async (root) => {
        fs.writeFileSync(
          path.join(root, 'package.json'),
          JSON.stringify({ scripts: { test: 'node test.js' } })
        )
        const start = await agentRuntime.startTask('修复代码缺陷并运行测试', {
          source: 'watch',
          allowTools: ['load_skill', 'finish'],
          observe: false,
          silentDone: true,
          noMemory: true,
          taskBrief: { title: '代码修复', kind: 'code' }
        })
        expect(start.error).toBeUndefined()
        const done = await waitDone(start.taskId)
        expect(done['status']).toBe('done')
        const stored = await agentRuntime.getTask(start.taskId)
        expect(stored?.preflight?.testCommands.some((c) => c.command === 'npm run test')).toBe(true)
        expect(readTaskEvents(start.taskId).some((e) => e.type === 'skill_loaded' && e['skill'] === 'code-change')).toBe(true)
        expect(bodies.join('\n')).toContain('宿主预检事实')
      })
    } finally {
      globalThis.fetch = original
    }
  })
})

describe('等待与审批的长任务语义', () => {
  it('提问一小时仍保持等待，不自动选答案也不失败', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) return toolCall('ask1', 'ask_user', { question: '选 A 还是 B？', options: ['A', 'B'] })
      return finish({ summary: '已回答并完成' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    let doneSeen = false
    try {
      const asked = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ask timeout')), 6000)
        off = agentRuntime.onEvent((evt) => {
          if (taskId && evt['taskId'] === taskId && evt['type'] === 'agent:ask') {
            clearTimeout(timer)
            resolve(evt)
          }
          if (taskId && evt['taskId'] === taskId && evt['type'] === 'agent:done') doneSeen = true
        })
      })
      const start = await agentRuntime.startTask(
        '需要用户决定的任务',
        {
          source: 'watch',
          allowTools: ['ask_user', 'finish'],
          observe: false,
          silentDone: true,
          noMemory: true
        },
        undefined,
        (id) => {
          taskId = id
        }
      )
      expect(start.error).toBeUndefined()
      const evt = await asked
      const question = (evt['request'] as { questionId: string; question: string }).question
      expect(question).toContain('选 A')
      const done = waitDone(taskId)
      vi.useFakeTimers()
      try {
        await vi.advanceTimersByTimeAsync(60 * 60_000)
        expect(doneSeen).toBe(false)
      } finally {
        vi.useRealTimers()
      }
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.status).toBe('waiting')
      expect(stored?.waitingReason).toBe('answer')
      expect(stored?.pendingInteractions?.some((item) => item.kind === 'ask')).toBe(true)
      const pending = agentRuntime.listPendingInteractions(MAIN_AGENT_ID)
      expect(pending.asks.some((item) => item.questionId === (evt['request'] as { questionId: string }).questionId)).toBe(true)
      const answered = await agentRuntime.answer((evt['request'] as { questionId: string }).questionId, 'A', MAIN_AGENT_ID)
      expect(answered.ok).toBe(true)
      const result = await done
      expect(result['status']).toBe('done')
      expect(call).toBeGreaterThanOrEqual(2)
    } finally {
      off()
      globalThis.fetch = original
      vi.useRealTimers()
    }
  })

  it('批准后文件被用户改动，旧同意失效并重新请求，绝不执行另一个内容', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('write1', 'fs_write', { path: 'note.txt', content: 'new-content' })
      }
      return finish({ summary: '没有执行被改变的写入' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    let confirms = 0
    try {
      await withWorkspace(async (root) => {
        const target = path.join(root, 'note.txt')
        fs.writeFileSync(target, 'old-content')
        const done = new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('approval test timeout')), 8000)
          off = agentRuntime.onEvent((evt) => {
            if (taskId && evt['taskId'] !== taskId) return
            if (evt['type'] === 'agent:done') {
              clearTimeout(timer)
              resolve(evt)
            } else if (evt['type'] === 'agent:confirm-request') {
              confirms += 1
              const request = evt['request'] as { callId: string; taskId: string }
              if (confirms === 1) {
                fs.writeFileSync(target, 'changed-by-user')
                void agentRuntime.confirm(request.callId, true, request.taskId, MAIN_AGENT_ID)
              } else {
                void agentRuntime.confirm(request.callId, false, request.taskId, MAIN_AGENT_ID)
              }
            }
          })
        })
        const start = await agentRuntime.startTask(
          '写一个文件',
          {
            source: 'watch',
            allowTools: ['fs_write', 'finish'],
            observe: false,
            silentDone: true,
            noMemory: true,
            requireConfirm: true
          },
          undefined,
          (id) => {
            taskId = id
          }
        )
        expect(start.error).toBeUndefined()
        const result = await done
        expect(result['status']).toBe('done')
        expect(confirms).toBe(2)
        expect(fs.readFileSync(target, 'utf8')).toBe('changed-by-user')
        expect(call).toBeGreaterThanOrEqual(2)
      })
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('用户确认一次有限范围后，范围内的写入不再逐次打断，任务结束授权失效', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('grant1', 'request_task_grant', {
          writeRoots: ['.'],
          allowExec: false,
          reason: '需要连续写交付文件'
        })
      }
      if (call === 2) {
        return toolCall('write1', 'fs_write', { path: 'out.md', content: '# 交付\n\n内容\n' })
      }
      return finish({ summary: '交付完成' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    let confirmations = 0
    let grantPurpose = ''
    try {
      await withWorkspace(async (root) => {
        const done = new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('grant test timeout')), 9000)
          off = agentRuntime.onEvent((evt) => {
            if (taskId && evt['taskId'] !== taskId) return
            if (evt['type'] === 'agent:done') {
              clearTimeout(timer)
              resolve(evt)
            } else if (evt['type'] === 'agent:confirm-request') {
              confirmations += 1
              const request = evt['request'] as { callId: string; taskId: string; purpose?: string }
              grantPurpose = request.purpose ?? ''
              void agentRuntime.confirm(request.callId, true, request.taskId, MAIN_AGENT_ID)
            }
          })
        })
        const start = await agentRuntime.startTask(
          '写一份交付文件',
          {
            source: 'watch',
            allowTools: ['request_task_grant', 'fs_write', 'finish'],
            observe: false,
            silentDone: true,
            noMemory: true,
            taskBrief: {
              title: '交付文件',
              kind: 'document',
              deliverables: [{ id: 'out', name: '交付文件', path: 'out.md', required: true }]
            }
          },
          undefined,
          (id) => {
            taskId = id
          }
        )
        expect(start.error).toBeUndefined()
        const result = await done
        expect(result['status']).toBe('done')
        expect(confirmations).toBe(1)
        expect(grantPurpose).toBe('task_grant')
        const stored = await agentRuntime.getTask(taskId)
        expect(stored?.brief?.writeScope).toContain(fs.realpathSync(root))
        expect(stored?.grant).toBeUndefined()
        expect(stored?.grantHistory?.at(-1)?.revokeReason).toBe('task-ended')
        expect(result['artifacts']).toContain('out.md')
        expect(call).toBe(3)
      })
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('普通写入不会因为建立了任务契约而逐次请求确认', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('write1', 'fs_write', { path: 'out.md', content: '# 普通步骤\n' })
      }
      return finish({ summary: '交付完成' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    let confirmations = 0
    try {
      await withWorkspace(async (root) => {
        const done = new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('ordinary step test timeout')), 8000)
          off = agentRuntime.onEvent((evt) => {
            if (taskId && evt['taskId'] !== taskId) return
            if (evt['type'] === 'agent:done') {
              clearTimeout(timer)
              resolve(evt)
            } else if (evt['type'] === 'agent:confirm-request') {
              confirmations += 1
              const request = evt['request'] as { callId: string; taskId: string }
              void agentRuntime.confirm(request.callId, true, request.taskId, MAIN_AGENT_ID)
            }
          })
        })
        const start = await agentRuntime.startTask(
          '写一份普通交付文件',
          {
            source: 'chat',
            allowTools: ['fs_write', 'finish'],
            observe: false,
            silentDone: true,
            noMemory: true,
            taskBrief: { title: '普通交付', kind: 'document' }
          },
          undefined,
          (id) => {
            taskId = id
          }
        )
        expect(start.error).toBeUndefined()
        const result = await done
        expect(result['status']).toBe('done')
        expect(confirmations).toBe(0)
        expect(fs.readFileSync(path.join(root, 'out.md'), 'utf8')).toContain('普通步骤')
        expect(call).toBe(2)
      })
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('用户明确限定的范围仍是边界，范围外写入继续请求确认', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    let call = 0
    globalThis.fetch = (async () => {
      call++
      if (call === 1) {
        return toolCall('write1', 'fs_write', { path: 'outside.md', content: '需要单独确认' })
      }
      return finish({ summary: '已获确认并完成' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    let confirmations = 0
    try {
      await withWorkspace(async (root) => {
        const allowed = path.join(root, 'allowed')
        fs.mkdirSync(allowed)
        const done = new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('grant boundary test timeout')), 8000)
          off = agentRuntime.onEvent((evt) => {
            if (taskId && evt['taskId'] !== taskId) return
            if (evt['type'] === 'agent:done') {
              clearTimeout(timer)
              resolve(evt)
            } else if (evt['type'] === 'agent:confirm-request') {
              confirmations += 1
              const request = evt['request'] as { callId: string; taskId: string }
              void agentRuntime.confirm(request.callId, true, request.taskId, MAIN_AGENT_ID)
            }
          })
        })
        const start = await agentRuntime.startTask(
          '只允许修改 allowed 目录',
          {
            source: 'chat',
            allowTools: ['fs_write', 'finish'],
            observe: false,
            silentDone: true,
            noMemory: true,
            taskGrant: { writeRoots: [allowed] }
          },
          undefined,
          (id) => {
            taskId = id
          }
        )
        expect(start.error).toBeUndefined()
        const result = await done
        expect(result['status']).toBe('done')
        expect(confirmations).toBe(1)
        expect(fs.readFileSync(path.join(root, 'outside.md'), 'utf8')).toBe('需要单独确认')
        expect(call).toBe(2)
      })
    } finally {
      off()
      globalThis.fetch = original
    }
  })
})

describe('独立只读复核与重启恢复', () => {
  it('第二读者看不到执行者思路；阻止问题需答辩后由用户决定，分歧不隐藏', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    const sentinel = 'SECRET_EXECUTOR_THOUGHT_7f19'
    let reviewCalls = 0
    const reviewerBodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: unknown }>
      }
      const system = String(body.messages?.[0]?.content ?? '')
      if (system.startsWith('# 独立只读复核')) {
        reviewCalls += 1
        reviewerBodies.push(JSON.stringify(body))
        return textReply(
          JSON.stringify({
            findings: [
              {
                severity: 'blocking',
                claim: '结论没有给出可核对来源',
                evidence: '交付物和读取清单中都没有来源'
              }
            ]
          })
        )
      }
      const raw = JSON.stringify(body)
      if (reviewCalls === 0) return finish({ summary: '结论已完成' })
      if (reviewCalls === 1) {
        return finish({ summary: '结论已完成（带答辩）', rebuttal: '来源在任务上下文里，我已核对。' })
      }
      return finish({ summary: '结论已完成' })
    }) as typeof fetch
    let off = (): void => undefined
    let taskId = ''
    try {
      const done = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('review test timeout')), 9000)
        off = agentRuntime.onEvent((evt) => {
          if (taskId && evt['taskId'] !== taskId) return
          if (evt['type'] === 'agent:done') {
            clearTimeout(timer)
            resolve(evt)
          } else if (evt['type'] === 'agent:ask') {
            const request = evt['request'] as { questionId: string }
            void agentRuntime.answer(request.questionId, '接受并保留分歧', MAIN_AGENT_ID)
          }
        })
      })
      const start = await agentRuntime.startTask(
        '形成研究结论',
        {
          source: 'watch',
          allowTools: ['finish'],
          observe: false,
          silentDone: true,
          noMemory: true,
          contextNote: sentinel,
          taskBrief: {
            title: '研究结论',
            kind: 'research',
            assumptions: ['没有可机检的客观答案'],
            reviewRequired: true
          }
        },
        undefined,
        (id) => {
          taskId = id
        }
      )
      expect(start.error).toBeUndefined()
      const result = await done
      expect(result['status']).toBe('done')
      expect(reviewCalls).toBe(2)
      expect(reviewerBodies.every((body) => !body.includes(sentinel))).toBe(true)
      expect(reviewerBodies.join('\n')).toContain('研究结论')
      const stored = await agentRuntime.getTask(taskId)
      expect(stored?.reviews?.length).toBe(2)
      expect(stored?.reviews?.at(-1)?.acceptedByUser).toBe(true)
      expect(stored?.completionReport?.unresolved.join('\n')).toContain('结论没有给出可核对来源')
    } finally {
      off()
      globalThis.fetch = original
    }
  })

  it('重启后自动继续安全任务，未知副作用保持待处理且不调用模型', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const original = globalThis.fetch
    const fetched: string[] = []
    globalThis.fetch = (async () => {
      fetched.push('call')
      return finish({ summary: '自动恢复完成' })
    }) as typeof fetch
    const safeId = `task_auto_safe_${Date.now()}`
    const unknownId = `task_auto_unknown_${Date.now()}`
    const safe = taskBase(safeId)
    const unknown = taskBase(unknownId)
    writeDataJson(`tasks/${safeId}.json`, safe)
    writeDataJson(`tasks/${unknownId}.json`, unknown)
    appendTaskEvent(unknownId, 'tool_intent', {
      callId: 'lost_send',
      tool: 'send_message',
      risk: 'network',
      args: { text: '不要在恢复时重发' }
    })
    try {
      const done = waitDone(safeId)
      const resumed = await agentRuntime.autoResumeInterruptedTasks()
      expect(resumed).toContain(safeId)
      const result = await done
      expect(result['status']).toBe('done')
      const unknownTask = await agentRuntime.getTask(unknownId)
      expect(unknownTask?.status).toBe('paused')
      expect(unknownTask?.recovery?.action).toBe('unknown_effect')
      expect(unknownTask?.recovery?.autoResume).toBe(false)
      expect(fetched.length).toBeGreaterThanOrEqual(1)
    } finally {
      globalThis.fetch = original
    }
  })
})
