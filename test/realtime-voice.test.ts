import { describe, expect, it } from 'vitest'
import { resolveConnection } from 'routerplus'
import { RealtimeTurnTracker } from '../src/shared/realtimeTurns'
import { canCreateRealtimeResponse } from '../src/shared/realtime'

describe('Qwen realtime endpoint comes from routerplus catalog', () => {
  it('resolves a Qwen-Audio-Realtime WebSocket connection from the catalog', () => {
    const connection = resolveConnection({
      provider: 'qianwen',
      apiKey: 'sk-test',
      endpoint: 'realtime_beijing',
      model: 'qwen-audio-3.1-realtime-flash'
    })
    expect(connection.family).toBe('realtime')
    expect(connection.transport).toBe('websocket')
    expect(connection.apiStyle).toBe('qwen_realtime')
    expect(connection.url).toBe(
      'wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/realtime?model=qwen-audio-3.1-realtime-flash'
    )
    expect(connection.headers.Authorization).toBe('Bearer sk-test')
    expect(connection.exampleModels).toContain('qwen-audio-3.1-realtime-flash')
  })

  it('resolves the Singapore endpoint and keeps chat endpoints out', () => {
    const singapore = resolveConnection({
      provider: 'qianwen',
      apiKey: 'sk-test',
      endpoint: 'realtime_singapore',
      model: 'qwen-audio-3.1-realtime-plus'
    })
    expect(singapore.url).toBe(
      'wss://ap-southeast-1.maas.qianwenaiapi.com/api-ws/v1/realtime?model=qwen-audio-3.1-realtime-plus'
    )

    const chat = resolveConnection({
      provider: 'qianwen',
      apiKey: 'sk-test',
      endpoint: 'chat_beijing',
      model: 'qwen3.8-flash'
    })
    expect(chat.family).toBe('chat')
    expect(chat.apiStyle).toBe('openai_chat_completions')
    expect(chat.url).toBe(
      'https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions'
    )

    const anthropic = resolveConnection({
      provider: 'qianwen',
      apiKey: 'sk-test',
      endpoint: 'anthropic_beijing',
      model: 'qwen3.8-flash'
    })
    expect(anthropic.apiStyle).toBe('anthropic_messages')
    expect(anthropic.url).toBe(
      'https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic/v1/messages'
    )
    expect(anthropic.headers['anthropic-version']).toBe('2023-06-01')
  })
})

describe('realtime turn tracker', () => {
  const event = (value: Record<string, unknown>): Record<string, unknown> => value

  it('assembles a completed user/assistant turn', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'u1',
        text: '你好',
        stash: '世界'
      })
    )
    const live = tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '你好世界'
      })
    )
    expect(live).toContainEqual({
      kind: 'live',
      id: 'u1',
      user: '你好世界',
      assistant: ''
    })
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    tracker.push(
      event({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: '你好，' })
    )
    const done = tracker.push(
      event({
        type: 'response.done',
        response: { id: 'r1', status: 'completed' }
      })
    )
    expect(done).toContainEqual({
      kind: 'turn',
      id: 'u1',
      user: '你好世界',
      assistant: '你好，',
      interrupted: undefined,
      error: undefined
    })
  })

  it('lets a new speech start a turn and closes the cancelled response as interrupted', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '第一个问题'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    tracker.push(
      event({
        type: 'response.audio_transcript.delta',
        response_id: 'r1',
        delta: '正在回答'
      })
    )
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u2' }))
    const cancelled = tracker.push(
      event({
        type: 'response.done',
        response: { id: 'r1', status: 'cancelled' }
      })
    )
    expect(cancelled).toContainEqual({
      kind: 'turn',
      id: 'u1',
      user: '第一个问题',
      assistant: '正在回答',
      interrupted: true,
      error: undefined
    })

    const live = tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u2',
        transcript: '换个问题'
      })
    )
    expect(live).toContainEqual({
      kind: 'live',
      id: 'u2',
      user: '换个问题',
      assistant: ''
    })
    tracker.push(event({ type: 'response.created', response: { id: 'r2' } }))
    tracker.push(
      event({ type: 'response.audio_transcript.delta', response_id: 'r2', delta: '好的' })
    )
    const second = tracker.push(
      event({
        type: 'response.done',
        response: { id: 'r2', status: 'completed' }
      })
    )
    expect(second).toContainEqual({
      kind: 'turn',
      id: 'u2',
      user: '换个问题',
      assistant: '好的',
      interrupted: undefined,
      error: undefined
    })
  })

  it('drops an invalid smart_turn round (嗯/啊/噪音)', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'uhm' }))
    const dropped = tracker.push(
      event({
        type: 'input_audio_buffer.speech_stopped',
        item_id: 'uhm',
        reason: 'turn_invalid'
      })
    )
    expect(dropped).toEqual([{ kind: 'drop', id: 'uhm' }])
    // 之后迟到的转写也不应该再冒出来
    expect(
      tracker.push(
        event({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'uhm',
          transcript: '嗯'
        })
      )
    ).toEqual([])
  })

  it('sends a turn-update when the final transcript arrives after response.done', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'u1',
        text: '可能',
        stash: '会'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    const turn = tracker.push(
      event({
        type: 'response.done',
        response: { id: 'r1', status: 'completed' }
      })
    )
    expect(turn[0]).toMatchObject({ kind: 'turn', user: '可能会' })
    const update = tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '可能会晚一点'
      })
    )
    expect(update).toContainEqual({
      kind: 'turn-update',
      id: 'u1',
      user: '可能会晚一点',
      assistant: ''
    })
  })

  it('flushes a still-streaming turn as interrupted when the call ends', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '讲一下'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    tracker.push(
      event({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: '正在' })
    )
    expect(tracker.finish()).toContainEqual({
      kind: 'turn',
      id: 'u1',
      user: '讲一下',
      assistant: '正在',
      interrupted: true,
      error: undefined
    })
  })

  it('keeps a function-call turn open and merges the tool follow-up reply into it', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '帮我打开日历'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    tracker.push(
      event({
        type: 'response.output_item.added',
        response_id: 'r1',
        item: { type: 'function_call', call_id: 'c1', name: 'run_agent_task' }
      })
    )
    tracker.push(
      event({
        type: 'response.function_call_arguments.done',
        response_id: 'r1',
        call_id: 'c1',
        name: 'run_agent_task',
        arguments: '{"task":"打开日历"}'
      })
    )
    const afterCall = tracker.push(
      event({
        type: 'response.done',
        response: {
          id: 'r1',
          status: 'completed',
          output: [{ type: 'function_call', call_id: 'c1', name: 'run_agent_task' }]
        }
      })
    )
    expect(afterCall.some((e) => e.kind === 'turn')).toBe(false)

    tracker.push(event({ type: 'response.created', response: { id: 'r2' } }))
    tracker.push(
      event({
        type: 'response.audio_transcript.delta',
        response_id: 'r2',
        delta: '已经帮你打开了。'
      })
    )
    const final = tracker.push(
      event({ type: 'response.done', response: { id: 'r2', status: 'completed' } })
    )
    expect(final).toContainEqual({
      kind: 'turn',
      id: 'u1',
      user: '帮我打开日历',
      assistant: '已经帮你打开了。',
      interrupted: undefined,
      error: undefined
    })
    expect(final.filter((e) => e.kind === 'turn')).toHaveLength(1)
  })

  it('closes a tool-waiting turn before a new spoken request starts a new turn', () => {
    const tracker = new RealtimeTurnTracker()
    tracker.push(event({ type: 'input_audio_buffer.speech_started', item_id: 'u1' }))
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: '帮我打开日历'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r1' } }))
    tracker.push(
      event({
        type: 'response.function_call_arguments.done',
        response_id: 'r1',
        call_id: 'c1',
        name: 'run_agent_task',
        arguments: '{}'
      })
    )
    tracker.push(
      event({
        type: 'response.done',
        response: { id: 'r1', status: 'completed', output: [{ type: 'function_call' }] }
      })
    )

    const interrupted = tracker.push(
      event({ type: 'input_audio_buffer.speech_started', item_id: 'u2' })
    )
    expect(interrupted).toContainEqual({
      kind: 'turn',
      id: 'u1',
      user: '帮我打开日历',
      assistant: '',
      interrupted: true,
      error: undefined
    })
    tracker.push(
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u2',
        transcript: '算了，先不用了'
      })
    )
    tracker.push(event({ type: 'response.created', response: { id: 'r2' } }))
    tracker.push(
      event({ type: 'response.audio_transcript.delta', response_id: 'r2', delta: '好的。' })
    )
    const second = tracker.push(
      event({ type: 'response.done', response: { id: 'r2', status: 'completed' } })
    )
    expect(second).toContainEqual({
      kind: 'turn',
      id: 'u2',
      user: '算了，先不用了',
      assistant: '好的。',
      interrupted: undefined,
      error: undefined
    })
  })
})

describe('realtime response creation gate', () => {
  it('waits instead of creating a response while the user is speaking', () => {
    const state = {
      ready: true,
      closed: false,
      speechActive: false,
      responseActive: false,
      responseRequested: true,
      responseRequestInFlight: false,
      hangupNotified: false
    }
    expect(canCreateRealtimeResponse(state)).toBe(true)
    expect(canCreateRealtimeResponse({ ...state, speechActive: true })).toBe(false)
    expect(canCreateRealtimeResponse({ ...state, responseActive: true })).toBe(false)
    expect(canCreateRealtimeResponse({ ...state, responseRequestInFlight: true })).toBe(false)
    expect(canCreateRealtimeResponse({ ...state, responseRequested: false })).toBe(false)
    expect(canCreateRealtimeResponse({ ...state, hangupNotified: true })).toBe(false)

    // 用户说完后，服务端 VAD 的自动 response 会接住工具结果；这时才允许补发 create。
    expect(canCreateRealtimeResponse({ ...state, speechActive: false })).toBe(true)
  })
})
