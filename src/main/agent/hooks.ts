import type { ScreenMap } from '../../shared/types'
import type { SkillDraft, TaskVerification, VerificationCheckInput } from '../../shared/agent'

export interface ScreenSnapshot {
  token: string
  map: ScreenMap
  treeText: string
  app?: string
  title?: string
  dataUrl: string
  nodes: Array<{ id: number; role: string; title: string; value: string; actions: string[] }>
  evidenceId?: string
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
  /** 旧版快速桌面执行器：按目标运行抓屏 → actions → 执行 → JEV / 无障碍指纹判断 */
  legacyDesktop?(input: {
    goal: string
    maxRounds?: number
    maxSteps?: number
  }): Promise<{ ok: boolean; content: string; error?: string }>
  updatePlan(steps: Array<Record<string, unknown>>, explanation?: string): void
  finish(
    summary: string,
    evidence?: string,
    checks?: VerificationCheckInput[],
    rebuttal?: string
  ): Promise<{ ok: boolean; content: string; verification?: TaskVerification; error?: string }>
  /** 形成或更新当前任务的交付契约；模型不能借此扩大权限或预算。 */
  updateTaskBrief?(
    input: Record<string, unknown>
  ): { ok: boolean; content: string; error?: string }
  /** 请求用户确认有限的任务范围授权；批准后也只覆盖该范围。 */
  requestTaskGrant?(
    input: Record<string, unknown>
  ): Promise<{ ok: boolean; content: string; error?: string }>
  /** 模型在对话里提出结构化代码任务请求：宿主确认目录与就绪后打开代码工作台。 */
  requestCodeWorkspace?(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  recordDecision?(input: Record<string, unknown>): { ok: boolean; content: string; error?: string }
  recordAttempt?(input: Record<string, unknown>): { ok: boolean; content: string; error?: string }
  askUser(question: string, options?: string[], allowFreeText?: boolean): Promise<string>
  /** 在桌面角落弹出一条这个身份的说话气泡；用户点击后展开完整对话 */
  showSpeechBubble?(input: { text: string }): Promise<{ ok: boolean; content: string; error?: string }>
  /** 在屏幕中央用大字显示一条屏幕文字回答；传空 text 可清除 */
  showScreenText?(input: {
    text: string
    durationMs?: number
  }): Promise<{ ok: boolean; content: string; error?: string }>
  notify(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  /** 写入用户自己的收件箱 */
  inboxSend?(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  getLatestScreen(): ScreenSnapshot | null
  /** 把本机图片或当前屏幕截图加入本次回复，由渠道发回给用户 */
  sendImage?(input: { path?: string; screen?: boolean }): Promise<{ ok: boolean; content: string; error?: string }>
  spawnSubagent?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  sendMessage?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  searchMemory(query: string, opts?: Record<string, unknown>): Promise<{ ok: boolean; content: string }>
  readMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  writeMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  shareMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  unshareMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  forgetMemory(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  loadSkill(name: string): Promise<{ ok: boolean; content: string; error?: string }>
  saveSkill?(draft: SkillDraft): { ok: boolean; content: string; error?: string }
  runSkillScript(skill: string, script: string, args?: string[]): Promise<{ ok: boolean; content: string; error?: string }>
  startScript?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  listScripts?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  stopScript?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  readSkillFile?(
    skill: string,
    file: string
  ): Promise<{ ok: boolean; content: string; error?: string }>
  recallObservation?(
    evidenceId: string,
    region?: { x: number; y: number; width: number; height: number },
    scale?: number
  ): Promise<{ ok: boolean; content: string; image?: string; error?: string }>
  readArtifact?(
    artifactId: string,
    offset?: number,
    maxChars?: number
  ): Promise<{ ok: boolean; content: string; error?: string }>
  listMaterials?(query?: string): Promise<{ ok: boolean; content: string; error?: string }>
  searchMaterials?(
    query: string,
    limit?: number
  ): Promise<{ ok: boolean; content: string; error?: string }>
  readMaterial?(
    materialIdOrRef: string,
    chunkId?: string,
    maxChars?: number,
    offset?: number
  ): Promise<{ ok: boolean; content: string; error?: string }>
  webSearch(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  webFetch(input: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  fsOp(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string; meta?: Record<string, unknown> }>
  mcpConfigure?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  previewCapabilityPlugin?(sourcePath: string): Promise<{ ok: boolean; content: string; error?: string; contentHash?: string; name?: string }>
  installCapabilityPlugin?(input: {
    sourcePath: string
    expectedHash: string
  }): Promise<{ ok: boolean; content: string; error?: string; name?: string }>
  listCapabilityPlugins?(): Promise<{ ok: boolean; content: string; error?: string }>
  setCapabilityPluginEnabled?(input: {
    nameOrId: string
    enabled: boolean
  }): Promise<{ ok: boolean; content: string; error?: string }>
  uninstallCapabilityPlugin?(input: {
    nameOrId: string
    purgeData?: boolean
  }): Promise<{ ok: boolean; content: string; error?: string }>
  listPeerAgents?(): Promise<{ ok: boolean; content: string; error?: string }>
  messagePeer?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  requestPeerWork?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  delegatePeer?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  observePeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  waitPeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  cancelPeerTask?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  sharePeerContext?(args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  /** 协作任务工具统一走这里；具体工具名与参数由 mission-tools 转发。 */
  missionTool?(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; content: string; error?: string }>
}
