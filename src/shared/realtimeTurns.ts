import type { RealtimeVoiceEvent } from './realtime'

type TurnStatus = 'pending' | 'streaming' | 'completed' | 'cancelled' | 'failed' | 'invalid'

interface TurnState {
  id: string
  user: string
  userFinal: boolean
  assistant: string
  assistantFinal: boolean
  responseId: string | null
  status: TurnStatus
  interrupted: boolean
  emitted: boolean
  error?: string
  invalid: boolean
  /** 这一轮回复包含 function_call，后面还会有带工具结果的 reply 接回同一轮 */
  toolPending: boolean
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function outputText(output: unknown): string {
  if (!Array.isArray(output)) return ''
  let text = ''
  for (const item of output) {
    const rec = asRecord(item)
    if (!rec) continue
    const content = rec['content']
    if (!Array.isArray(content)) continue
    for (const part of content) {
      const p = asRecord(part)
      if (!p) continue
      const piece = str(p['transcript']) || str(p['text'])
      if (piece) text += piece
    }
  }
  return text
}

/**
 * 把 Qwen-Audio-Realtime 的服务端事件归并成「用户说了什么 / 助手回了什么」的轮次。
 *
 * 主要依据事件里的 item_id / response_id：
 * - speech_started 的 item_id 预创建用户消息；
 * - 输入转写事件按 item_id 更新用户文本；
 * - response.created 关联到下一条还没有回复的用户消息；
 * - 助手字幕按 response_id 更新；
 * - response.done 结算一轮，被打断的标 interrupted；
 * - 转写可能晚于 response.done 到达，之后再发 turn-update。
 */
export class RealtimeTurnTracker {
  private turns = new Map<string, TurnState>()
  private order: TurnState[] = []
  private byResponse = new Map<string, string>()
  private ignored = new Set<string>()
  private seq = 0

  push(raw: Record<string, unknown>): RealtimeVoiceEvent[] {
    const type = str(raw['type'])
    const out: RealtimeVoiceEvent[] = []
    switch (type) {
      case 'input_audio_buffer.speech_started': {
        const id = str(raw['item_id']) || this.syntheticId('user')
        if (this.ignored.has(id)) break
        // 上一轮已结束、正等工具结果的轮次被这次开口打断：先结算成 interrupted，
        // 否则新开口的 response.created 会被错接到上一轮。
        for (const turn of this.order) {
          if (turn.id === id || turn.emitted || turn.invalid || !turn.toolPending) continue
          if (turn.status === 'completed') {
            turn.toolPending = false
            turn.status = 'cancelled'
            turn.interrupted = true
            out.push(this.emit(turn))
          } else {
            turn.toolPending = false
          }
        }
        const turn = this.ensure(id)
        // 新的语音开始：清空当前 live 显示，避免还挂着上一轮残句
        out.push({ kind: 'live', id: turn.id, user: turn.user, assistant: turn.assistant })
        break
      }
      case 'input_audio_buffer.speech_stopped': {
        const id = str(raw['item_id'])
        if (id && raw['reason'] === 'turn_invalid') {
          this.ignored.add(id)
          const turn = this.turns.get(id)
          if (turn) this.remove(turn)
          out.push({ kind: 'drop', id })
        }
        break
      }
      case 'conversation.item.input_audio_transcription.delta': {
        const id = str(raw['item_id'])
        const turn = this.turnForItem(id)
        if (!turn) break
        turn.user = `${str(raw['text'])}${str(raw['stash'])}`
        out.push(...this.update(turn))
        break
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const id = str(raw['item_id'])
        const turn = this.turnForItem(id)
        if (!turn) break
        turn.user = str(raw['transcript'])
        turn.userFinal = true
        out.push(...this.update(turn))
        break
      }
      case 'response.created': {
        const response = asRecord(raw['response'])
        const responseId = str(response?.['id'])
        const turn =
          this.turnWaitingForTool() ??
          this.turnForResponseCreation() ??
          this.ensure(responseId || this.syntheticId('resp'))
        if (responseId) {
          turn.responseId = responseId
          this.byResponse.set(responseId, turn.id)
        }
        turn.toolPending = false
        turn.status = 'streaming'
        out.push({ kind: 'live', id: turn.id, user: turn.user, assistant: turn.assistant })
        break
      }
      case 'response.output_item.added':
      case 'response.function_call_arguments.done': {
        const item = asRecord(raw['item'])
        const isFunctionCall =
          type === 'response.function_call_arguments.done' ||
          (item !== null && item['type'] === 'function_call')
        if (!isFunctionCall) break
        const turn = this.findTurnForResponseId(str(raw['response_id']))
        if (turn) turn.toolPending = true
        break
      }
      case 'response.audio_transcript.delta':
      case 'response.text.delta': {
        const turn = this.turnForResponse(str(raw['response_id']))
        if (!turn) break
        turn.assistant += str(raw['delta'])
        out.push(...this.update(turn))
        break
      }
      case 'response.audio_transcript.done':
      case 'response.text.done': {
        const turn = this.turnForResponse(str(raw['response_id']))
        if (!turn) break
        const transcript = str(raw['transcript']) || str(raw['text'])
        if (transcript) turn.assistant = transcript
        turn.assistantFinal = true
        out.push(...this.update(turn))
        break
      }
      case 'response.done': {
        const response = asRecord(raw['response'])
        const responseId = str(response?.['id'])
        const turn = this.turnForResponse(responseId)
        if (!turn) break
        const status = str(response?.['status'])
        if (status === 'cancelled') {
          turn.status = 'cancelled'
          turn.interrupted = true
        } else if (status === 'failed') {
          turn.status = 'failed'
          const detail = asRecord(response?.['status_details'])
          turn.error = str(detail?.['message']) || '回答失败'
        } else {
          turn.status = 'completed'
        }
        if (status !== 'completed') turn.toolPending = false
        if (!turn.assistant) {
          const fromOutput = outputText(response?.['output'])
          if (fromOutput) turn.assistant = fromOutput
        }
        // 模型这一轮只是在调用工具：先不结算，等工具结果的后续 reply 接回同一轮
        if (turn.toolPending && status === 'completed') break
        if (turn.user.trim() || turn.userFinal || turn.assistant.trim() || turn.status === 'failed') {
          out.push(this.emit(turn))
        }
        break
      }
      default:
        break
    }
    return out
  }

  /** 通话结束：把还没结算的轮次尽量收尾（标成被打断） */
  finish(): RealtimeVoiceEvent[] {
    const out: RealtimeVoiceEvent[] = []
    for (const turn of this.order) {
      if (turn.emitted || turn.invalid) continue
      if (!turn.user.trim() && !turn.assistant.trim()) continue
      if (turn.status === 'pending' || turn.status === 'streaming') turn.interrupted = true
      out.push(this.emit(turn))
    }
    return out
  }

  private syntheticId(prefix: string): string {
    this.seq += 1
    return `${prefix}:${this.seq}`
  }

  private ensure(id: string): TurnState {
    let turn = this.turns.get(id)
    if (!turn) {
      turn = {
        id,
        user: '',
        userFinal: false,
        assistant: '',
        assistantFinal: false,
        responseId: null,
        status: 'pending',
        interrupted: false,
        emitted: false,
        invalid: false,
        toolPending: false
      }
      this.turns.set(id, turn)
      this.order.push(turn)
    }
    return turn
  }

  private turnForItem(id: string): TurnState | null {
    if (!id || this.ignored.has(id)) return null
    const turn = this.ensure(id)
    return turn
  }

  private turnForResponse(responseId: string): TurnState | null {
    if (!responseId) return null
    const id = this.byResponse.get(responseId)
    if (id) return this.turns.get(id) ?? null
    // 有些响应没有对应语音轮（手动 response.create / 工具回调），也建一条
    const turn = this.ensure(responseId)
    this.byResponse.set(responseId, turn.id)
    return turn
  }

  private turnForResponseCreation(): TurnState | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const turn = this.order[i]
      if (!turn.emitted && !turn.invalid && !turn.responseId && turn.status === 'pending') {
        return turn
      }
    }
    return null
  }

  private turnWaitingForTool(): TurnState | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const turn = this.order[i]
      if (!turn.emitted && !turn.invalid && turn.toolPending) return turn
    }
    return null
  }

  private findTurnForResponseId(responseId: string): TurnState | null {
    if (!responseId) return null
    const id = this.byResponse.get(responseId)
    return id ? this.turns.get(id) ?? null : null
  }

  private update(turn: TurnState): RealtimeVoiceEvent[] {
    if (turn.emitted) {
      return [
        { kind: 'turn-update', id: turn.id, user: turn.user, assistant: turn.assistant }
      ]
    }
    if (turn.status === 'completed' || turn.status === 'cancelled' || turn.status === 'failed') {
      if (turn.status === 'completed' && turn.toolPending) {
        return [{ kind: 'live', id: turn.id, user: turn.user, assistant: turn.assistant }]
      }
      if (turn.user.trim() || turn.userFinal || turn.assistant.trim()) return [this.emit(turn)]
      return []
    }
    return [{ kind: 'live', id: turn.id, user: turn.user, assistant: turn.assistant }]
  }

  private emit(turn: TurnState): RealtimeVoiceEvent {
    turn.emitted = true
    return {
      kind: 'turn',
      id: turn.id,
      user: turn.user,
      assistant: turn.assistant,
      interrupted: turn.interrupted || undefined,
      error: turn.error
    }
  }

  private remove(turn: TurnState): void {
    this.turns.delete(turn.id)
    this.order = this.order.filter((t) => t !== turn)
    if (turn.responseId) this.byResponse.delete(turn.responseId)
  }
}
