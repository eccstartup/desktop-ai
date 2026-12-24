import { afterEach, describe, expect, it, vi } from 'vitest'
import { clipboard } from 'electron'
import { AutomationManager } from '../src/main/automation/manager'
import { MAX_TIMER_MS } from '../src/main/automation/cron'
import { agentRuntime } from '../src/main/agent/runtime'
import { getSettings, readDataJson, setSettings, writeDataJson } from '../src/main/store'
import type { Automation } from '../src/shared/agent'

describe('automation scheduling', () => {
  const manager = new AutomationManager()
  const previous = readDataJson<Automation[]>('automations.json', [])

  afterEach(() => {
    manager.stop()
    writeDataJson('automations.json', previous)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function prepare() {
    writeDataJson('automations.json', [])
    vi.useFakeTimers()
    vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: 'task_test' })
    vi.spyOn(agentRuntime, 'waitForTaskCompletion').mockResolvedValue({ status: 'done', summary: '完成' })
  }

  function interval(id: string, everyMs: number) {
    return {
      id,
      name: id,
      goal: id,
      trigger: { type: 'interval' as const, everyMs },
      notify: 'off' as const
    }
  }

  it('keeps each interval deadline when another automation runs or is edited', async () => {
    prepare()
    manager.upsert(interval('short', 1000))
    manager.upsert(interval('long', 3000))
    manager.start()
    await vi.advanceTimersByTimeAsync(2000)
    manager.upsert({ ...interval('long', 3000), name: 'renamed' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(vi.mocked(agentRuntime.startTask).mock.calls.map(([goal]) => goal)).toEqual(['short', 'short', 'long', 'short'])
    manager.stop()
    await vi.advanceTimersByTimeAsync(3000)
    expect(agentRuntime.startTask).toHaveBeenCalledTimes(4)
  })

  it('keeps the original deadline across timer segments and persists dry-run', async () => {
    prepare()
    const automation = interval('long', MAX_TIMER_MS + 2000)
    manager.upsert({ ...automation, dryRun: true })
    manager.upsert(automation)
    expect(manager.list()[0].dryRun).toBe(true)
    manager.start()
    await vi.advanceTimersByTimeAsync(MAX_TIMER_MS + 1999)
    expect(agentRuntime.startTask).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(agentRuntime.startTask).toHaveBeenCalledWith(
      'long',
      expect.objectContaining({ allowTools: [], readOnly: true, noMemory: true, suppressNotify: true })
    )
    expect(manager.list()[0].lastRun?.status).toBe('done (dry-run)')
  })
})

describe('automation confirmation policy', () => {
  it.each([
    { policy: 'block', approval: null, writes: false },
    { policy: 'notify', approval: true, writes: true },
    { policy: 'notify', approval: false, writes: false },
    { policy: 'preapproved', approval: null, writes: true }
  ] as const)('enforces $policy on an allowlisted tool (approval: $approval)', async ({ policy, approval, writes }) => {
    const manager = new AutomationManager()
    const previous = manager.list()
    const originalAgentSettings = getSettings().agent
    const write = vi.spyOn(clipboard, 'writeText')
    const requests: Array<{ tools?: Array<{ function: { name: string } }> }> = []
    vi.stubEnv('DEEPSEEK_API_KEY', 'sk-mock-key')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      const delta = requests.length === 1
        ? { tool_calls: [{ index: 0, id: 'call_write', function: {
          name: 'clipboard_write',
          arguments: JSON.stringify({ text: '确认策略测试' })
        } }] }
        : { content: '完成' }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    })
    let confirmations = 0
    let writesBeforeConfirmation = 0
    const off = agentRuntime.onEvent((evt) => {
      if (evt['type'] !== 'agent:confirm-request') return
      confirmations++
      writesBeforeConfirmation = write.mock.calls.length
      const request = evt['request'] as { taskId: string; callId: string }
      void agentRuntime.confirm(request.callId, approval === true, request.taskId)
    })
    try {
      setSettings({ agent: { ...originalAgentSettings, confirmMode: false } })
      expect(manager.upsert({
        id: 'policy-test',
        name: '确认策略测试',
        goal: '在允许时写入剪贴板',
        trigger: { type: 'manual' },
        allowTools: ['clipboard_write', 'get_context'],
        confirmPolicy: policy,
        notify: 'off'
      }).ok).toBe(true)
      const outcome = await manager.runNow('policy-test')
      expect(outcome.ok).toBe(true)
      expect(agentRuntime.getTask(outcome.taskId!)?.automationConfirmPolicy).toBe(policy)
      expect(confirmations).toBe(approval === null ? 0 : 1)
      expect(writesBeforeConfirmation).toBe(0)
      expect(write).toHaveBeenCalledTimes(writes ? 1 : 0)
      const tools = requests[0]?.tools?.map((tool) => tool.function.name)
      expect(tools?.includes('clipboard_write')).toBe(policy !== 'block')
      expect(tools).toContain('get_context')
    } finally {
      off()
      manager.stop()
      writeDataJson('automations.json', previous)
      setSettings({ agent: originalAgentSettings })
      write.mockRestore()
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
