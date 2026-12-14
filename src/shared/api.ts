import type { AgentCapture, AgentStep, AgentStepResult, AskPayload, ChatSession, HistoryItem, Permissions, ScreenMap, SessionMeta, Settings, ShotResult, Stats, VoiceInfo } from './types'

export type AppEvent =
  | { type: 'expanded'; value: boolean }
  | { type: 'ui:mode'; mode: 'bubble' | 'panel' }
  | { type: 'ui:hidden' }
  | { type: 'call:toggle' }
  | { type: 'screen:look' }
  | { type: 'call:state'; active: boolean; phase: string }
  | { type: 'ask'; payload: { text: string; mode: Settings['mode']; appName?: string; source: 'selection'; via: string } }
  | { type: 'shot'; payload: ShotResult }
  | { type: 'chat:delta'; id: string; text: string }
  | { type: 'chat:done'; id: string; usage?: unknown; error?: string }
  | { type: 'voice:toggle' }
  | { type: 'speak:state'; speaking: boolean }
  | { type: 'toast'; text: string; kind?: 'info' | 'warn' | 'error'; timeout?: number }
  | { type: 'need-key' }
  | { type: 'settings:changed'; settings?: Settings }

export interface OverlaySource {
  image: string
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
}

export interface ZhiliaoApi {
  onEvent(cb: (event: AppEvent) => void): () => void
  chat(payload: AskPayload): Promise<{ ok: boolean; error?: string }>
  cancelChat(id: string): Promise<{ ok: boolean }>
  speak(text: string): Promise<{ ok: boolean }>
  stopSpeak(): Promise<{ ok: boolean }>
  submitAudio(buffer: ArrayBuffer): Promise<{ ok: boolean; text?: string; error?: string }>
  capture(): Promise<{ ok: boolean }>
  showPanel(): Promise<{ ok: boolean }>
  showBubble(): Promise<{ ok: boolean }>
  hideChat(): Promise<{ ok: boolean }>
  togglePanel(): Promise<{ ok: boolean }>
  voiceToggle(): Promise<{ ok: boolean }>
  callState(active: boolean, phase: string): Promise<{ ok: boolean }>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  setApiKey(key: string): Promise<{ ok: boolean; hasKey: boolean }>
  hasApiKey(): Promise<boolean>
  testKey(): Promise<{ ok: boolean; error?: string }>
  voices(): Promise<VoiceInfo[]>
  permissions(): Promise<Permissions>
  openPermission(pane: 'accessibility' | 'screen' | 'microphone'): Promise<void>
  requestMic(): Promise<boolean>
  stats(): Promise<Stats>
  history(): Promise<HistoryItem[]>
  clearHistory(): Promise<{ ok: boolean }>
  sessions(): Promise<SessionMeta[]>
  sessionGet(id: string): Promise<ChatSession | null>
  sessionSave(session: ChatSession): Promise<{ ok: boolean }>
  sessionDelete(id: string): Promise<{ ok: boolean }>
  sessionClear(): Promise<{ ok: boolean }>
  openSettings(): Promise<{ ok: boolean }>
  quit(): Promise<{ ok: boolean }>
  relaunch(): Promise<{ ok: boolean }>
  openExternal(url: string): Promise<{ ok: boolean }>
  copy(text: string): Promise<{ ok: boolean }>
  requestAccessibility(): Promise<boolean>
  diagnoseSelection(): Promise<{
    trusted: boolean
    via: 'ax' | 'cgevent' | 'applescript' | 'clipboard' | 'none'
    length: number
    preview: string
  }>
  petDragStart(x: number, y: number): void
  petDragMove(x: number, y: number): void
  petDragEnd(): void
  diagnoseScreen(): Promise<{ status: string; ok: boolean; size: string; method: string }>
  agentCapture(): Promise<AgentCapture | null>
  agentAutomation(): Promise<{ ok: boolean; error?: string }>
  jevReady(): Promise<boolean>
  jevJudge(
    goal: string,
    imageDataUrl: string
  ): Promise<{ ok: boolean; completed: number; state: string; confidence: number; error?: string }>
  jevTest(): Promise<{ ok: boolean; tokens?: number; error?: string }>
  setJevKey(key: string): Promise<{ ok: boolean; hasKey: boolean }>
  hasJevKey(): Promise<boolean>
  lookAtScreen(): Promise<{ ok: boolean }>
  ensureChat(): Promise<{ ok: boolean }>
  agentRun(
    token: string,
    steps: AgentStep[],
    map: ScreenMap
  ): Promise<{ ok: boolean; done: number; error?: string; results: AgentStepResult[] }>
  overlay: {
    ready(): Promise<OverlaySource | null>
    confirm(result: ShotResult): Promise<{ ok: boolean }>
    cancel(): Promise<{ ok: boolean }>
  }
}
