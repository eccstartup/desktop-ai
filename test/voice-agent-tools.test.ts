import { afterEach, describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import {
  createAgent,
  deleteAgent,
  resetAgentRegistry,
  updateAgent
} from '../src/main/agents/identity-registry'
import {
  REALTIME_AGENT_TOOL,
  REALTIME_END_CALL_TOOL,
  buildRealtimeInstructions,
  buildRealtimeSessionUpdate,
  buildRealtimeTools
} from '../src/main/voiceRealtime'
import { DEFAULT_VOICE_REALTIME } from '../src/shared/realtime'
import { getSettings, setSettings } from '../src/main/store'

const created: string[] = []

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

function finishToolCall(summary: string): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call_finish_${Math.random().toString(36).slice(2)}`,
                function: { name: 'finish', arguments: JSON.stringify({ summary }) }
              }
            ]
          }
        }
      ]
    }
  ])
}

afterEach(() => {
  for (const id of created.splice(0)) deleteAgent(id)
  resetAgentRegistry()
})

describe('realtime voice agent identity', () => {
  it('uses the calling identity, not the main identity, for instructions and the session update', () => {
    const id = `voice_agent_${Math.random().toString(36).slice(2, 8)}`
    expect(createAgent({ id, name: '小美', description: '读文档的搭档' }).ok).toBe(true)
    created.push(id)
    expect(
      updateAgent(id, { identity: { extraInstructions: '只帮我查文档。' } }).ok
    ).toBe(true)

    const instructions = buildRealtimeInstructions(id)
    expect(instructions).toContain('你是「小美」')
    expect(instructions).toContain('只帮我查文档。')
    expect(instructions).not.toContain('你是「知了」')
    expect(instructions).toContain(REALTIME_AGENT_TOOL)
    expect(instructions).toContain(REALTIME_END_CALL_TOOL)

    const update = buildRealtimeSessionUpdate(id, DEFAULT_VOICE_REALTIME)
    expect(update.instructions).toBe(instructions)
    const tools = update.tools as Array<{
      type: string
      function: { name: string; parameters: Record<string, unknown> }
    }>
    expect(tools).toHaveLength(2)
    expect(tools[0].type).toBe('function')
    expect(tools[0].function.name).toBe(REALTIME_AGENT_TOOL)
    expect(JSON.stringify(tools[0].function.parameters)).toContain('"task"')
    expect(tools[1].function.name).toBe(REALTIME_END_CALL_TOOL)
    expect(buildRealtimeTools()[0].function.name).toBe(REALTIME_AGENT_TOOL)
  })

  it('keeps the main identity working as before', () => {
    expect(buildRealtimeInstructions(undefined)).toContain('你是「知了」')
  })

  it('keeps end_call available even when the agent runtime is turned off', () => {
    const before = getSettings().agent
    setSettings({ agent: { ...before, enabled: false } })
    try {
      const tools = buildRealtimeTools()
      expect(tools.map((t) => t.function.name)).toEqual([REALTIME_END_CALL_TOOL])
      expect(buildRealtimeInstructions(undefined)).toContain(REALTIME_END_CALL_TOOL)
    } finally {
      setSettings({ agent: before })
    }
  })
})

describe('realtime voice agent task bridge', () => {
  it('runs a voice request through the normal chat runtime and returns its final summary', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    const bodies: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      return finishToolCall('已经帮你在桌面打开了日历。')
    }) as typeof fetch
    try {
      const startedIds: string[] = []
      const result = await agentRuntime.runVoiceTask('帮我打开日历', {
        observe: false,
        history: [{ role: 'user', text: '上一轮语音里说过的话' }],
        contextNote: '这是语音通话的上下文备注',
        onTaskId: (taskId) => startedIds.push(taskId),
        timeoutMs: 5_000
      })
      expect(result).toMatchObject({
        ok: true,
        status: 'done',
        summary: '已经帮你在桌面打开了日历。'
      })
      expect(result.taskId).toBeTruthy()
      expect(startedIds).toEqual([result.taskId])
      const prompt = bodies.join('\n')
      expect(prompt).toContain('上一轮语音里说过的话')
      expect(prompt).toContain('这是语音通话的上下文备注')
      expect(prompt).toContain('帮我打开日历')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('stops the runtime task when the call interrupts it', async () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let started = false
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      started = true
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        const abort = (): void =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (!signal) return
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
    }) as typeof fetch
    try {
      const controller = new AbortController()
      const running = agentRuntime.runVoiceTask('一直盯着屏幕', {
        observe: false,
        timeoutMs: 5_000,
        signal: controller.signal
      })
      for (let i = 0; i < 100 && !started; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(started).toBe(true)
      controller.abort()
      const result = await running
      expect(result.ok).toBe(false)
      expect(result.status).toBe('stopped')
      expect(result.error).toContain('打断')
      if (result.taskId) {
        expect(agentRuntime.getTask(result.taskId)?.status).toBe('stopped')
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
