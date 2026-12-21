import type { CapabilitySuggestion } from './capabilities'

export type GreetingReason = 'startup' | 'new-info' | 'manual'

export type GreetingActionKind = 'inbox' | 'briefing' | 'chat' | 'scripts' | 'prefill'

export interface GreetingAction {
  id: string
  label: string
  kind: GreetingActionKind
  /** kind = prefill 时放入输入框的文字 */
  text?: string
  /** kind = briefing 时要打开的简报 id */
  briefingId?: string
}

export interface GreetingContent {
  id: string
  reason: GreetingReason
  /** 例如「下午好，我是知了」 */
  greeting: string
  title: string
  message?: string
  /** 可点击放进输入框的具体任务建议 */
  suggestions: CapabilitySuggestion[]
  actions: GreetingAction[]
  counts: {
    inbox: number
    briefings: number
    scripts: number
  }
  at: number
}
