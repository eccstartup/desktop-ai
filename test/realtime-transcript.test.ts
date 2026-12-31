import { expect, it } from 'vitest'
import { reduceTranscript, updateVoiceMessages } from '../src/renderer/src/hooks/useRealtimeTranscript'

const turn = { kind: 'turn' as const, id: '1', user: '第一问', assistant: '回答', interrupted: true }
const ids = { userId: 'q', assistantId: 'a' }

it('keeps a newer live caption during delayed completion and bounds the overlay', () => {
  let state = reduceTranscript({ turns: [], live: null }, { ...turn, kind: 'live', id: '7' })
  for (let i = 1; i <= 6; i++) state = reduceTranscript(state, { ...turn, id: String(i) })
  expect(state.live?.id).toBe('7')
  expect(state.turns.map((t) => t.id)).toEqual(['2', '3', '4', '5', '6'])
  expect(reduceTranscript(state, { kind: 'reset' })).toEqual({ turns: [], live: null })
})

it('merges duplicate finals and delayed corrections consistently in chat and captions', () => {
  let state = reduceTranscript({ turns: [], live: null }, turn)
  let list = updateVoiceMessages([], ids, turn, true)
  for (const event of [
    { ...turn, user: '', interrupted: false },
    { kind: 'turn-update' as const, id: '1', assistant: '补全回答' }
  ]) {
    state = reduceTranscript(state, event)
    list = updateVoiceMessages(list, ids, event, false)
  }
  expect(list.map((m) => m.text)).toEqual(['第一问', '补全回答'])
  expect(list[1].interrupted).toBe(true)
  expect(state.turns).toEqual([{ id: '1', user: '第一问', assistant: '补全回答', interrupted: true }])
})
