import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { skillManager } from '../src/main/skills/manager'
import { SAVE_SKILL_TOOL, type AgentStartOptions, type ConfirmRequest } from '../src/shared/agent'

function reply(delta: Record<string, unknown>): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' }
  })
}

describe('creating a Skill in chat', () => {
  const name = 'chat-test-skill'
  const draft = {
    name,
    description: '把会议记录整理成可复用的纪要',
    body: `# 步骤\n${'- 核对议题、负责人和截止日期。\n'.repeat(48)}\n# 验收\n把待办单列。`
  }
  const allowTools = [SAVE_SKILL_TOOL]

  beforeEach(() => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'sk-mock-key')
  })

  afterEach(() => {
    skillManager.delete(name)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  function proposeDraft() {
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => reply({
        tool_calls: [{ index: 0, id: 'draft-call', function: {
          name: SAVE_SKILL_TOOL, arguments: JSON.stringify(draft)
        } }]
      }))
      .mockImplementation(async () => reply({ content: '已处理草稿。' }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it.each([true, false])('shows the full draft and writes only after confirmation (%s)', async (allow) => {
    const fetchMock = proposeDraft()
    const prompt = Promise.withResolvers<ConfirmRequest>()
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] === 'agent:confirm-request') {
        const request = evt['request'] as ConfirmRequest
        if (request.tool === SAVE_SKILL_TOOL) prompt.resolve(request)
      }
    })
    let taskId = ''
    try {
      const started = await agentRuntime.startTask('帮我创建一个整理会议纪要的技能', {
        source: 'chat', observe: false, allowTools
      })
      taskId = started.taskId
      expect(taskId).toBeTruthy()
      const done = agentRuntime.waitForTaskCompletion(taskId, 5000)
      const request = await Promise.race([prompt.promise, done.then(() => null)])
      expect(request?.args).toEqual({ ...draft, body: draft.body.trim() })
      expect(skillManager.readRaw(name)).toBeNull()
      expect((await agentRuntime.confirm(request!.callId, allow, taskId)).ok).toBe(true)
      expect((await done).status).toBe('done')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      if (allow) {
        expect(skillManager.get(name)?.body).toBe(draft.body.trim())
      } else {
        expect(skillManager.readRaw(name)).toBeNull()
      }
    } finally {
      off()
      if (taskId && agentRuntime.getTask(taskId)?.status === 'running') {
        await agentRuntime.stopTask(taskId)
      }
    }
  })

  it('uses the last completed task from the same chat and protects an existing Skill', async () => {
    vi.stubGlobal('fetch', async () => reply({ content: '已经逐项核对纪要的负责人。' }))
    const opts: AgentStartOptions = { source: 'chat', sessionId: 'chat-skill-test', observe: false, allowTools }
    const previous = await agentRuntime.startTask('按议题整理这次纪要', opts)
    expect((await agentRuntime.waitForTaskCompletion(previous.taskId, 5000)).status).toBe('done')
    expect(skillManager.create({ ...draft, body: '既有技能正文' }).ok).toBe(true)
    const fetchMock = proposeDraft()
    const next = await agentRuntime.startTask('把刚才的流程保存成技能', opts)
    expect((await agentRuntime.waitForTaskCompletion(next.taskId, 5000)).status).toBe('done')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('已经逐项核对纪要的负责人')
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toContain('已存在，请使用其他名称')
    expect(skillManager.get(name)?.body).toBe('既有技能正文')
  })

  it.each([{ source: 'im' }, { source: 'chat', readOnly: true }] as const)(
    'rejects save attempts outside a writable desktop chat (%j)',
    async (opts) => {
      proposeDraft()
      const started = await agentRuntime.startTask('帮我创建一个技能', { ...opts, observe: false, allowTools })
      expect((await agentRuntime.waitForTaskCompletion(started.taskId, 5000)).status).toBe('done')
      expect(skillManager.readRaw(name)).toBeNull()
    }
  )
})
