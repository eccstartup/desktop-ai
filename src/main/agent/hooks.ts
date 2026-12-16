import type { ScreenMap } from '../../shared/types'

export interface ScreenSnapshot {
  token: string
  map: ScreenMap
  treeText: string
  app?: string
  title?: string
  dataUrl: string
  nodes: Array<{ id: number; role: string; title: string; value: string; actions: string[] }>
}

export interface RuntimeHooks {
  observe(opts: {
    maxNodes?: number
    withImage?: boolean
    region?: { x: number; y: number; width: number; height: number }
    scale?: number
  }): Promise<{
    ok: boolean
    content: string
    image?: string
    output?: string
    error?: string
  }>
  runAction(
    action: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; content: string; output?: string; error?: string; verified?: boolean }>
  updatePlan(steps: Array<Record<string, unknown>>, explanation?: string): void
  finish(summary: string, evidence?: string): void
  askUser(question: string, options?: string[], allowFreeText?: boolean): Promise<string>
  notify(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  getLatestScreen(): ScreenSnapshot | null
  /** 把本机图片或当前屏幕截图加入本次回复，由渠道发回给用户 */
  sendImage?(input: { path?: string; screen?: boolean }): Promise<{ ok: boolean; content: string; error?: string }>
  spawnSubagent?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  sendMessage?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  searchMemory(query: string, opts?: Record<string, unknown>): Promise<{ ok: boolean; content: string }>
  writeMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  forgetMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  loadSkill(name: string): Promise<{ ok: boolean; content: string; error?: string }>
  runSkillScript(skill: string, script: string, args?: string[]): Promise<{ ok: boolean; content: string; error?: string }>
  webSearch(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  webFetch(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  fsOp(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  mcpConfigure?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  listPeerAgents?(): Promise<{ ok: boolean; content: string; error?: string }>
  messagePeer?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  requestPeerWork?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  delegatePeer?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  observePeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  waitPeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  cancelPeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  sharePeerContext?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
}
