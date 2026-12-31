import { useCallback, useReducer, useRef, type Dispatch, type SetStateAction } from 'react'
import type { RealtimeVoiceEvent } from '../../../shared/realtime'
import type { Msg } from '../lib/chatMessages'

type TranscriptEvent = Extract<RealtimeVoiceEvent, { kind: 'live' | 'turn' | 'turn-update' | 'drop' }>
type Turn = { id: string; user: string; assistant: string; interrupted?: boolean }
type Transcript = { live: Turn | null; turns: Turn[] }
type MessageIds = { userId: string; assistantId: string }
type Action = TranscriptEvent | { kind: 'reset' } | { kind: 'clear-live' }

const empty: Transcript = { live: null, turns: [] }

export function reduceTranscript(state: Transcript, event: Action): Transcript {
  switch (event.kind) {
    case 'reset': return empty
    case 'clear-live': return { ...state, live: null }
    case 'live': return { ...state, live: event }
    case 'drop': return state.live?.id === event.id ? { ...state, live: null } : state
    case 'turn-update': {
      const update = (t: Turn): Turn => t.id === event.id
        ? { ...t, user: event.user ?? t.user, assistant: event.assistant ?? t.assistant }
        : t
      return { live: state.live && update(state.live), turns: state.turns.map(update) }
    }
    case 'turn': {
      const live = state.live?.id === event.id ? null : state.live
      if (!event.user.trim() && !event.assistant.trim() && !event.error) return { ...state, live }
      const index = state.turns.findIndex((t) => t.id === event.id)
      if (index < 0) return { live, turns: [...state.turns.slice(-4), event] }
      const turns = state.turns.slice()
      const old = turns[index]
      turns[index] = {
        id: event.id,
        user: event.user || old.user,
        assistant: event.assistant || old.assistant,
        interrupted: event.interrupted || old.interrupted
      }
      return { live, turns }
    }
  }
}

export function updateVoiceMessages(
  list: Msg[], ids: MessageIds, event: Extract<TranscriptEvent, { kind: 'turn' | 'turn-update' }>,
  append: boolean
): Msg[] {
  if (append && event.kind === 'turn') {
    return [
      ...list,
      { id: ids.userId, role: 'user', text: event.user, fromVoice: true },
      { id: ids.assistantId, role: 'assistant', text: event.assistant,
        interrupted: event.interrupted, error: event.error }
    ]
  }
  return list.map((m) => {
    if (m.id === ids.userId) {
      const text = event.kind === 'turn' ? event.user || m.text : event.user ?? m.text
      return { ...m, text, fromVoice: true }
    }
    if (m.id !== ids.assistantId) return m
    if (event.kind === 'turn-update') return { ...m, text: event.assistant ?? m.text }
    return { ...m, text: event.assistant || m.text,
      interrupted: event.interrupted || m.interrupted, error: event.error ?? m.error }
  })
}

export function useRealtimeTranscript(setTurns: Dispatch<SetStateAction<Msg[]>>) {
  const [state, dispatch] = useReducer(reduceTranscript, empty)
  const messages = useRef(new Map<string, MessageIds>())
  const onTranscript = useCallback((event: Action) => {
    dispatch(event)
    if (event.kind === 'reset') messages.current.clear()
    if (event.kind !== 'turn' && event.kind !== 'turn-update') return
    const existing = messages.current.get(event.id)
    if (event.kind === 'turn-update' && !existing) return
    if (event.kind === 'turn' && !event.user.trim() && !event.assistant.trim() && !event.error) return
    const ids = existing ?? { userId: `${crypto.randomUUID()}-q`, assistantId: crypto.randomUUID() }
    if (!existing) messages.current.set(event.id, ids)
    setTurns((list) => updateVoiceMessages(list, ids, event, !existing))
  }, [setTurns])
  return { realtimeLive: state.live, realtimeTurns: state.turns, onTranscript }
}
