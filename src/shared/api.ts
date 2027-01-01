import type { AgentCapture, AgentStep, AgentStepResult, AskPayload, ChatResizeEdge, ChatSession, HistoryItem, Permissions, ScreenMap, SessionMeta, SessionPatch, Settings, ShotResult, Stats, VoiceInfo } from './types'
import type { AgentStartOptions, AgentStartResult, AgentTask, AppNotification, AskRequest, Automation, ChannelConfig, CommitmentCandidate, ConfirmRequest, DailyBriefing, EvidenceSummary, MaterialCitation, MaterialCitationDetail, MaterialMeta, MaterialSearchHit, MemoryCandidate, MemoryKind, MemoryRecord, MemoryScope, MemorySearchOpts, MemoryShare, MemoryVersion, PlanStep, PreferenceRule, ProactiveGoal, ProactiveMetrics, ProactivePolicyRule, ReviewCandidate, SkillCandidate, SkillMeta, StageAnchor, TaskBrief, TaskCompletionReport, TaskVerification, Watch } from './agent'
import type { ConfigInfo, ConfigSaveResult, ProviderKeyStatus, ProbeModelsInput, ProbeModelsResult } from './config'
import type { SettingsTarget } from './settings-registry'
import type { SupervisorStatusView, UpdateCheckResult, UpdateDownloadResult, UpdateProgressEvent } from './update'
import type { KernelActionView, KernelBuildView, KernelStatusView } from './kernel'
import type { ManagedScript } from './scripts'
import type { ExternalOperation, OperationWakeReason } from './operations'
import type { CapabilitySuggestion } from './capabilities'
import type {
  AgentPluginExportOptions,
  AgentPluginExportPreviewView,
  AgentPluginExportResponse,
  AgentPluginExportSelection,
  CapabilityInstallHookView,
  CapabilityInstallPreview,
  CapabilityInstallRecord,
  CapabilityInstallResult,
  ContextBundleExportResponse,
  ContextBundleExportSelection,
  ContextBundleExportPreviewView,
  ContextBundleImportOptions,
  ContextBundleImportPreviewResponse,
  ContextBundleImportRecord,
  ContextBundleImportResult
} from './capability'
import type { MeetingSessionView, MeetingTranscriptLine } from './meeting'
import type { GreetingAction, GreetingContent } from './nudge'
import type { RealtimeConnectionPatch, RealtimeVoiceEvent, RealtimeVoiceInfo } from './realtime'
import type { SpeechBubbleContent } from './speech'
import type { ScreenTextContent } from './screenText'
import type { ComposerFileCandidate, ComposerReference, ComposerTargets } from './composer'
import type {
  DocumentProviderInfo,
  DocumentPdfPayload,
  DocumentReadOptions,
  DocumentReadResult
} from './documents'
import type {
  MissionActionResult,
  MissionArtifact,
  MissionCreateInput,
  MissionOpenTarget,
  MissionRetryInput,
  MissionSnapshot,
  MissionSubtaskInput,
  MissionSubtaskUpdateInput,
  MissionUpdateInput,
  MissionView
} from './mission'
import type {
  AgentEnvironmentUpdate,
  AgentIdentity,
  AgentUpdate,
  AgentUsageMode,
  AgentWorkContent,
  CreateAgentInput,
  HideAgentResult,
  MessengerGroupInput,
  MessengerGroupUpdate,
  MessengerOpenTarget,
  MessengerSnapshot,
  ModeSwitchResult,
  PeerThread,
  PeerTrust,
  PresenceSettings,
  WindowContext
} from './agents'

import type {
  CodeAskInput,
  CodeDiffInput,
  CodeDiffView,
  CodeEvent,
  CodeFileView,
  CodeGitActionInput,
  CodeGitActionResult,
  CodeOpenInput,
  CodePrepareInput,
  CodeProjectsView,
  CodeReadinessView,
  CodeRunInput,
  CodeRunView,
  CodeSaveInput,
  CodeSaveResult,
  CodeStateView
} from './code'

export interface WindowControlState {
  maximized: boolean
  fullscreen: boolean
  minimizable: boolean
  maximizable: boolean
}

export interface WindowControlResult {
  ok: boolean
  state?: WindowControlState
}

export type AppEvent =
  | { type: 'expanded'; value: boolean }
  | { type: 'ui:mode'; mode: 'bubble' | 'panel' }
  | { type: 'ui:hidden' }
  | { type: 'ui:focus-composer' }
  | { type: 'window:state'; state: WindowControlState }
  | { type: 'call:compact'; compact: boolean }
  | { type: 'call:toggle' }
  | { type: 'call:end' }
  | { type: 'screen:look' }
  | { type: 'call:state'; active: boolean; phase: string }
  | { type: 'realtime:event'; event: RealtimeVoiceEvent }
  | { type: 'ask'; payload: { text: string; appName?: string; source: 'selection'; via: string } }
  | { type: 'shot'; payload: ShotResult }
  | { type: 'chat:delta'; id: string; text: string }
  | { type: 'chat:done'; id: string; usage?: unknown; error?: string }
  | { type: 'voice:toggle' }
  | { type: 'skydive:toggle' }
  | { type: 'speak:state'; speaking: boolean }
  | { type: 'toast'; text: string; kind?: 'info' | 'warn' | 'error'; timeout?: number }
  | { type: 'need-key' }
  | { type: 'settings:changed'; settings?: Settings }
  | { type: 'settings:open'; target?: SettingsTarget }
  | { type: 'inbox:open' }
  | { type: 'scripts:changed'; scripts: ManagedScript[] }
  | { type: 'scripts:open' }
  | { type: 'chat:prefill'; text: string; preserveDraft?: boolean }
  | { type: 'greeting:show'; content: GreetingContent }
  | { type: 'speech:show'; bubble: SpeechBubbleContent }
  | { type: 'screen-text:show'; screenText: ScreenTextContent | null }
  | { type: 'update:progress'; progress: UpdateProgressEvent }
  | { type: 'code:event'; event: CodeEvent }
  | { type: 'agent:preparing'; taskId: string; sessionId: string }
  | { type: 'agent:start'; taskId: string; goal: string; source?: string; budget?: unknown; agentId?: string; displayText?: string; sessionId?: string; originSurface?: 'chat' | 'messages'; references?: ComposerReference[]; imageDataUrl?: string; fromVoice?: boolean }
  | { type: 'agent:queued'; taskId: string; goal: string; source?: string; position: number; sessionId?: string; displayText?: string; references?: ComposerReference[]; imageDataUrl?: string; fromVoice?: boolean; delivery?: 'insert' | 'queue' }
  | { type: 'agent:round'; taskId: string; round: number; steers?: number }
  | { type: 'agent:plan'; taskId: string; plan: PlanStep[]; explanation?: string }
  | { type: 'agent:brief'; taskId: string; brief?: TaskBrief }
  | { type: 'agent:task'; taskId: string; task: AgentTask }
  | { type: 'agent:message-delta'; taskId: string; text: string }
  | { type: 'agent:tool-start'; taskId: string; callId: string; name: string; title?: string; args?: unknown; risk?: string; source?: string }
  | { type: 'agent:tool-end'; taskId: string; callId: string; name?: string; ok: boolean; output?: string; error?: string; verified?: boolean }
  | { type: 'agent:tool-progress'; taskId: string; callId: string; percent?: number; message?: string; data?: Record<string, unknown> }
  | { type: 'agent:confirm-request'; taskId: string; request: ConfirmRequest }
  | { type: 'agent:ask'; taskId: string; request: AskRequest }
  | { type: 'agent:memory-written'; taskId: string; records: MemoryRecord[] }
  | { type: 'agent:skill-proposed'; taskId: string; skill: unknown }
  | { type: 'agent:review-proposed'; taskId: string; candidate: unknown }
  | { type: 'agent:context-compacted'; taskId: string; beforeTokens: number; afterTokens: number; dropped?: number; summary?: string }
  | { type: 'agent:budget-exceeded'; taskId: string; kind: string; used: number; limit: number; message?: string }
  | { type: 'agent:done'; taskId: string; status: string; summary?: string; error?: string; usage?: unknown; sources?: Array<{ id: number; title: string; url: string; date?: string; siteName?: string }>; evidence?: string; artifacts?: string[]; images?: string[]; verification?: TaskVerification; evidenceId?: string; citations?: MaterialCitation[]; returnedMessages?: string[]; completionReport?: TaskCompletionReport; durationMs?: number }
  | { type: 'agent:stopped'; taskId: string; returnedMessages?: string[] }
  | { type: 'agent:paused'; taskId: string; reason?: string }
  | { type: 'agent:resumed'; taskId: string }
  | { type: 'agent:operation-waiting'; taskId: string; operations: ExternalOperation[] }
  | { type: 'agent:operation-updated'; taskId: string; operation: ExternalOperation }
  | { type: 'agent:operation-wake'; taskId: string; operationId: string; reason: OperationWakeReason; status: string }
  | { type: 'agent:steered'; taskId: string; text: string; mode: 'steer' | 'followup' }
  | { type: 'agent:ui-lease'; taskId: string; agentId: string; desktopKey: string }
  | { type: 'agent:ui-revoked'; taskId: string; desktopKey: string }
  | { type: 'agent:ui-waiting'; taskId: string; agentId: string; agentName: string; reason?: string }
  | { type: 'agent:ui-resumed'; taskId: string; agentId: string; desktopKey?: string }
  | {
      type: 'agent:ui-desktop'
      taskId: string
      requestId: string
      agentId: string
      agentName: string
      options: Array<{ desktopKey: string; label: string }>
    }
  | { type: 'agent:peer-result'; taskId: string; result?: unknown }
  | { type: 'peer:thread'; thread?: PeerThread }
  | { type: 'messenger:open'; target?: MessengerOpenTarget }
  | { type: 'messenger:read' }
  | { type: 'mission:changed'; missionId?: string }
  | { type: 'documents:open'; path?: string }
  | { type: 'presence:changed'; presence?: PresenceSettings }
  | { type: 'agents:changed'; agents?: AgentIdentity[] }
  | { type: 'sessions:changed'; sessionId?: string; agentId?: string; deleted?: boolean; completedTaskId?: string }
  | { type: 'lines:state'; state: unknown }
  | { type: 'agent:subagent-spawned'; subagentId: string; parentId: string; role: string; avatar: string; title: string; taskLabel: string; mode?: string; taskId?: string }
  | { type: 'agent:subagent-status'; subagentId: string; state: string; label?: string; tool?: string; step?: number }
  | { type: 'agent:subagent-message'; from: string; to: string; kind: string; preview: string; ts: number }
  | { type: 'agent:subagent-done'; subagentId: string; ok: boolean; summary?: string }
  | { type: 'agent:subagent-removed'; subagentId: string }
  | { type: 'notification:new'; notification: unknown; queued?: boolean; observed?: boolean }
  | { type: 'notification:changed' }
  | { type: 'briefing:new'; briefing?: DailyBriefing }
  | { type: 'briefing:updated'; briefingId?: string }
  | { type: 'briefing:open'; briefingId?: string }
  | { type: 'mcp:changed'; servers?: unknown }
  | { type: 'channel:status'; channelId: string; state: string; error?: string }
  | { type: 'memory:changed' }
  | { type: 'skills:changed' }
  | { type: 'capability:changed' }
  | { type: 'extensions:changed' }
  | { type: 'meeting:changed' }
  | { type: 'skills:candidates'; candidates?: unknown[] }
  | { type: 'stage:state'; subagents?: unknown[]; messages?: unknown[]; petPosition?: { x: number; y: number }; settings?: unknown; anchor?: StageAnchor }
  | { type: 'stage:pet-position'; x: number; y: number }
  | { type: 'stage:empty' }

export interface OverlaySource {
  image: string
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
}

/** 收件箱消息接口：活动完成 / 新闻邮件 / 插件与智能体投递时，本机脚本可以 POST 消息进来；只有一个用户收件箱。 */
export interface InboxFeedInfo {
  running: boolean
  /** 形如 http://127.0.0.1:45913 */
  url: string
  token: string
  port: number
}

export interface ExtensionPermissionInfo {
  kind: string
  scope: string
  access: string
  required: boolean
  description?: string
}

export interface ExecutableExtensionView {
  id: string
  name?: string
  version?: string
  description?: string
  enabled: boolean
  status: string
  activeVersion?: string
  previousVersion?: string
  installedVersions: string[]
  health: string
  healthReason?: string
  tools: string[]
  requires: ExtensionPermissionInfo[]
  missingPermissions: ExtensionPermissionInfo[]
  generated: boolean
  updatedAt: number
  /** 宿主安全存储里各凭据名的配置状态；不包含凭据值。 */
  credentials?: Array<{ name: string; configured: boolean; updatedAt?: number }>
  /** 被按工具停用的工具名（仅投影开关，不改变权限 / 审批）。 */
  disabledTools?: string[]
  /** 已安装版本的可选图标（受限大小的 data URL）。 */
  icon?: string
  /** 发布签名状态：已签名的本地安装按记录中的公钥核对是否仍受信任。 */
  signature: {
    status: 'unsigned' | 'verified' | 'untrusted' | 'invalid'
    keyId?: string
    publisher?: string
    reason?: string
  }
  /** 更新策略：manual 手动，local-source 本地目录源，remote 远程签名源。 */
  updatePolicy?: 'manual' | 'local-source' | 'remote'
  updateAvailable?: {
    version: string
    sourcePath?: string
    source: 'local-source' | 'remote'
  }
  /** 已配置的远程发布清单地址与最近一次检查结果（不包含下载文件内容）。 */
  remoteSource?: { url: string; checkedAt?: number; error?: string }
}

export interface ExecutableExtensionGrowthRecordView {
  id: string
  at: number
  finishedAt?: number
  source: 'auto' | 'manual'
  evolutionId?: string
  planId: string
  title: string
  goal: string
  status: 'running' | 'activated' | 'needs-approval' | 'failed'
  stage?: string
  attempts: number
  extensionId?: string
  version?: string
  candidateDirectory?: string
  reason?: string
  errors: string[]
  missing: ExtensionPermissionInfo[]
  checks: Array<{ name: string; ok: boolean; message: string }>
  /** 本次获取的模型调用成本记录（按模型 usage 统计）。 */
  modelCalls?: number
  promptTokens?: number
  completionTokens?: number
  costUsd?: number
  attemptDetails?: Array<{
    attempt: number
    at: number
    promptTokens: number
    completionTokens: number
    costUsd: number
    error?: string
  }>
  /** 停止 / 退避原因（如预算上限、验证失败）；nextRetryAt 仅作展示。 */
  stopReason?: string
  nextRetryAt?: number
  /** 批准后对需要真实副作用 / 网络 / 凭据用例的集成验证记录。 */
  integration?: {
    ran: boolean
    ok: boolean
    at: number
    checks: Array<{ name: string; tool: string; ok: boolean; message: string }>
    errors: string[]
    unverified: string[]
  }
}

export interface ExecutableExtensionGrowthCandidateView {
  id: string
  title: string
  status: string
  rung: number
  attempts: number
  description?: string
  expectedEffect?: string
  acceptanceCriteria: string[]
  pendingApproval?: {
    at: number
    reason: string
    extensionId?: string
    missing?: string[]
  }
}

export interface ExecutableExtensionGrowthSnapshot {
  records: ExecutableExtensionGrowthRecordView[]
  candidates: ExecutableExtensionGrowthCandidateView[]
}

export interface ExecutableExtensionGrowthResultView {
  ok: boolean
  status?: 'activated' | 'needs-approval' | 'failed'
  reason?: string
  errors?: string[]
  evolutionId?: string
  extensionId?: string
  version?: string
  attempts?: number
  missing?: ExtensionPermissionInfo[]
  recordId?: string
}

export interface ExecutableExtensionPreviewView {
  ok: boolean
  id?: string
  name?: string
  version?: string
  description?: string
  publisher?: string
  tools: string[]
  requiredPermissions: ExtensionPermissionInfo[]
  credentials: string[]
  checks: string[]
  errors: string[]
  warnings: string[]
  signature: {
    status: 'unsigned' | 'verified' | 'untrusted' | 'invalid'
    keyId?: string
    publisher?: string
    reason?: string
  }
}

export interface ExecutableExtensionActionView {
  ok: boolean
  code?: string
  reason?: string
  missing?: ExtensionPermissionInfo[]
  errors?: string[]
  extensionId?: string
  version?: string
}

/* ---------------- 自我更新候选（第 5–6 层代码演化） ---------------- */

export interface EvolutionCandidateSummary {
  agentId: string
  evolutionId: string
  title: string
  rung: number
  status: string
  updatedAt: number
  commit: string
  branch?: string
  worktree?: string
  repoRoot?: string
  verification?: string
  expectedChange?: string
  acceptanceCriteria: string[]
  files: string[]
  additions: number
  deletions: number
  /** 改动涉及签名 / 构建 / 权限边界文件，自动自我更新不会应用。 */
  protectedFiles: string[]
  merged: boolean
  mergedAt?: number
  mergeCommit?: string
  /** 候选所在仓库是不是知了自己的源码仓库。 */
  selfRepo: boolean
  mergeable: boolean
  reason?: string
}

export interface EvolutionCandidateDetail extends EvolutionCandidateSummary {
  patch: string
  patchTruncated: boolean
}

export interface EvolutionCandidateSnapshot {
  candidates: EvolutionCandidateSummary[]
}

export interface EvolutionMergeResult {
  ok: boolean
  merged?: boolean
  mergeCommit?: string
  error?: string
}

export interface EvolutionAbandonResult {
  ok: boolean
  error?: string
}

export interface SelfUpdateResult {
  ok: boolean
  stage?: 'merge' | 'validate' | 'version' | 'verify' | 'build' | 'install'
  version?: string
  mergeCommit?: string
  dmgPath?: string
  logFile?: string
  reason?: string
  /** 已交给独立更新器，应用即将为更新退出。 */
  restarting?: boolean
  protectedFiles?: string[]
}

export interface ZhiliaoApi {
  onEvent(cb: (event: AppEvent) => void): () => void
  chat(payload: AskPayload): Promise<{ ok: boolean; error?: string }>
  cancelChat(id: string): Promise<{ ok: boolean }>
  speak(text: string): Promise<{ ok: boolean }>
  stopSpeak(): Promise<{ ok: boolean }>
  submitAudio(buffer: ArrayBuffer): Promise<{ ok: boolean; text?: string; error?: string }>
  capture(): Promise<{ ok: boolean }>
  showPanel(prefill?: string): Promise<{ ok: boolean }>
  showBubble(): Promise<{ ok: boolean }>
  hideChat(): Promise<{ ok: boolean }>
  togglePanel(): Promise<{ ok: boolean }>
  chatMode(): Promise<'bubble' | 'panel'>
  /** 拖拽聊天面板的边 / 角调整大小：dx / dy 是相对按下时的屏幕坐标增量 */
  chatResizeStart(edge?: ChatResizeEdge): Promise<{ ok: boolean }>
  chatResizeMove(dx: number, dy: number): Promise<{ ok: boolean }>
  chatResizeEnd(): Promise<{ ok: boolean }>
  /** 原生窗口控制：只允许聊天面板与代码工作台，由主进程按发送方校验窗口归属 */
  windowMinimize(): Promise<WindowControlResult>
  windowToggleMaximize(): Promise<WindowControlResult>
  windowState(): Promise<WindowControlState | null>
  /** 非激活面板里系统不处理 Caps Lock 中英切换，由主进程用 TIS API 切换输入源 */
  toggleInputSource(): Promise<{ ok: boolean; from?: string; to?: string; reason?: string }>
  chatTakePrefill(): Promise<string | null>
  voiceToggle(): Promise<{ ok: boolean }>
  /** 肚子：进入 / 退出 Skydive 边做边说模式 */
  skydiveToggle(): Promise<{ ok: boolean }>
  callState(active: boolean, phase: string, skydive?: boolean): Promise<{ ok: boolean }>
  /** Skydive 收起成带宠物头像的小圆球 / 展开回对话窗口 */
  callCompact(compact: boolean): Promise<{ ok: boolean; compact: boolean }>
  callCompactDragStart(x: number, y: number): void
  callCompactDragMove(x: number, y: number): void
  callCompactDragEnd(): void
  /** Skydive 展开窗口：按住通话层任意位置整体拖动（不缩放） */
  callDragStart(x: number, y: number): void
  callDragMove(x: number, y: number): void
  callDragEnd(): void
  realtimeInfo(): Promise<RealtimeVoiceInfo>
  configureRealtimeConnection(patch: RealtimeConnectionPatch): Promise<{ ok: boolean; error?: string }>
  realtimeStart(skydive?: boolean): Promise<{ ok: boolean; error?: string }>
  realtimeAudio(chunk: ArrayBuffer): Promise<{ ok: boolean }>
  realtimeStop(): Promise<{ ok: boolean }>
  realtimeCancel(): Promise<{ ok: boolean }>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  configInfo(): Promise<ConfigInfo>
  saveConfig(patch: unknown): Promise<ConfigSaveResult>
  resetConfig(): Promise<ConfigInfo>
  openConfigFile(): Promise<{ ok: boolean; path?: string; error?: string }>
  setProviderKey(providerId: string, key: string): Promise<{ ok: boolean; hasKey: boolean; error?: string; providerKeys?: ProviderKeyStatus[] }>
  syncConnectionCatalogTemplate(ids?: string[]): Promise<{ ok: boolean; added?: number; error?: string; info?: ConfigInfo }>
  probeModels(input: ProbeModelsInput): Promise<ProbeModelsResult>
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
  sessionSave(patch: SessionPatch): Promise<ChatSession | null>
  sessionDelete(id: string): Promise<{ ok: boolean }>
  sessionClear(): Promise<{ ok: boolean }>
  appVersion(): Promise<string>
  openSettings(target?: SettingsTarget): Promise<{ ok: boolean }>
  settingsTakeOpenTarget(): Promise<SettingsTarget | null>
  openInbox(): Promise<{ ok: boolean }>
  inboxTakeOpen(): Promise<{ open: boolean }>
  checkForUpdates(): Promise<UpdateCheckResult>
  downloadUpdate(): Promise<UpdateDownloadResult>
  installUpdate(): Promise<{ ok: boolean; path?: string; error?: string; delegated?: boolean; message?: string }>
  /** 外部版本监督者状态：当前 / 上一稳定 / 候选 / 最近回退原因。 */
  supervisorStatus(): Promise<SupervisorStatusView>
  /** 可替换内核版本槽状态 / 构建 / 激活 / 回滚 / 重启。 */
  kernelStatus(): Promise<KernelStatusView>
  kernelBuild(): Promise<KernelBuildView>
  kernelActivate(slotId?: string): Promise<KernelActionView>
  kernelRollback(): Promise<KernelActionView>
  kernelRestart(): Promise<KernelActionView>
  /** 立即触发一次受预算、最短间隔与运行中任务约束的反思。 */
  reflectNow(): Promise<{ ok: boolean; reason?: string; modelCalls?: number; reflections?: number }>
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
  petContextMenu(): void
  reportPetIcon(dataUrl: string): Promise<{ ok: boolean }>
  diagnoseScreen(): Promise<{ status: string; ok: boolean; size: string; method: string }>
  agentCapture(): Promise<AgentCapture | null>
  agentAutomation(): Promise<{ ok: boolean; error?: string }>
  jevReady(): Promise<boolean>
  jevJudge(
    goal: string,
    contextText: string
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
  /* ---------------- Agent Runtime ---------------- */
  /** 输入框里的 `/` 指令、`@` 引用：文件候选、原生选择器、桌面智能体 / 最近对话、引用解析 */
  composerFiles(query: string): Promise<ComposerFileCandidate[]>
  composerPickFiles(kind: 'file' | 'folder'): Promise<{ canceled: boolean; items: ComposerFileCandidate[] }>
  composerTargets(): Promise<ComposerTargets>
  agentStart(goal: string, opts?: AgentStartOptions): Promise<AgentStartResult>
  agentStop(taskId: string): Promise<{ ok: boolean; error?: string }>
  agentPause(taskId: string): Promise<{ ok: boolean; error?: string }>
  agentSteer(taskId: string, text: string, mode?: 'steer' | 'followup'): Promise<{ ok: boolean; error?: string }>
  agentTakeover(): Promise<{ ok: boolean; paused: string[]; error?: string }>
  agentAnswer(questionId: string, text: string, taskId?: string): Promise<{ ok: boolean }>
  agentConfirm(
    callId: string,
    allow: boolean,
    remember?: boolean,
    taskId?: string
  ): Promise<{ ok: boolean }>
  agentBudgetDecision(taskId: string, decision: 'continue' | 'extend' | 'stop', extension?: number): Promise<{ ok: boolean }>
  agentUiDesktopChoice(requestId: string, desktopKey: string): Promise<{ ok: boolean }>
  agentCompact(taskId: string): Promise<{ ok: boolean; error?: string }>
  agentTasks(): Promise<AgentTask[]>
  agentStoredTasks(): Promise<AgentTask[]>
  agentTaskGet(id: string): Promise<AgentTask | null>
  agentPending(): Promise<{ asks: AskRequest[]; confirms: ConfirmRequest[] }>
  agentRollback(taskId: string): Promise<{ ok: boolean; restored: number; error?: string }>
  agentResume(taskId: string): Promise<{ taskId: string; error?: string }>
  agentStopAll(): Promise<{ ok: boolean; stopped: string[] }>
  /* ---------------- 运行中的脚本 ---------------- */
  scriptsList(): Promise<ManagedScript[]>
  scriptStop(id: string): Promise<{ ok: boolean; error?: string }>
  scriptsStopAll(): Promise<{ ok: boolean; stopped: string[] }>
  scriptsClearFinished(): Promise<{ ok: boolean }>
  scriptsOpen(): Promise<{ ok: boolean }>
  scriptsTakeOpen(): Promise<boolean>
  capabilitySuggestions(limit?: number): Promise<CapabilitySuggestion[]>
  /* ---------------- 招呼卡 ---------------- */
  greetingState(): Promise<GreetingContent | null>
  greetingDismiss(): Promise<{ ok: boolean }>
  greetingAction(action: GreetingAction): Promise<{ ok: boolean }>
  greetingShow(): Promise<{ ok: boolean }>
  agentExportTask(taskId: string): Promise<{ ok: boolean; json?: string; markdown?: string; error?: string }>
  agentEvidence(
    taskId: string,
    evidenceId: string
  ): Promise<{ ok: boolean; image?: string; app?: string; title?: string; createdAt?: number; treeText?: string; round?: number; hasImage?: boolean; error?: string }>
  agentEvidenceList(taskId: string): Promise<{ ok: boolean; items?: EvidenceSummary[]; error?: string }>
  evidenceClear(): Promise<{ ok: boolean }>
  /* ---------------- 身份 / 环境 / 显示状态 / 对等协作 ---------------- */
  agentWindowContext(): Promise<WindowContext>
  agentsList(): Promise<AgentIdentity[]>
  agentGet(id: string): Promise<AgentIdentity | null>
  agentCreate(input: CreateAgentInput): Promise<{ ok: boolean; agent?: AgentIdentity; error?: string }>
  agentUpdate(id: string, patch: AgentUpdate): Promise<{ ok: boolean; agent?: AgentIdentity; error?: string }>
  agentUpdateEnvironment(id: string, patch: AgentEnvironmentUpdate): Promise<{ ok: boolean; agent?: AgentIdentity; error?: string }>
  agentDelete(id: string): Promise<{ ok: boolean; error?: string }>
  agentClone(fromId: string, input: CreateAgentInput): Promise<{ ok: boolean; agent?: AgentIdentity; error?: string }>
  agentWorkContent(agentId?: string): Promise<AgentWorkContent>
  presenceGet(): Promise<PresenceSettings>
  presenceSetMode(mode: AgentUsageMode): Promise<{ ok: boolean; result?: ModeSwitchResult; error?: string }>
  presencePreviewMode(mode: AgentUsageMode): Promise<{ ok: boolean; result?: ModeSwitchResult; error?: string }>
  presenceShow(agentId: string, desktopKey?: string): Promise<{ ok: boolean; changed?: boolean; error?: string }>
  presenceHide(agentId: string, desktopKey?: string): Promise<{ ok: boolean; result?: HideAgentResult; error?: string }>
  presenceHideEverywhere(agentId: string): Promise<{ ok: boolean; result?: HideAgentResult; error?: string }>
  presenceSetCurrent(agentId: string, desktopKey?: string): Promise<{ ok: boolean; error?: string }>
  presenceStopDesktop(desktopKey?: string): Promise<{ ok: boolean; stopped: string[]; scriptsStopped: string[]; desktopKey: string }>
  presenceSetFavorite(agentId: string, favorite: boolean): Promise<{ ok: boolean }>
  peerThreads(): Promise<PeerThread[]>
  peerThreadGet(id: string): Promise<PeerThread | null>
  peerThreadOpen(id: string): Promise<{ ok: boolean; error?: string }>
  peerThreadStop(id: string): Promise<{ ok: boolean; stoppedTaskIds?: string[]; error?: string }>
  peerThreadDelete(id: string): Promise<{ ok: boolean; error?: string }>
  peerPruneFinished(days?: number): Promise<{ ok: boolean; removed: number }>
  peerTrusts(): Promise<PeerTrust[]>
  peerTrustRevoke(callerAgentId: string, targetAgentId: string): Promise<{ ok: boolean; removed: boolean }>
  /** 从聊天输入框 `/call` / `@` 直接发给另一个智能体（当前窗口身份为发送方）。 */
  peerCall(input: {
    targetAgentIds: string[]
    text: string
    newSession?: boolean
    title?: string
  }): Promise<{ ok: boolean; content?: string; error?: string; threadId?: string }>
  /** 在消息中心里以用户身份往某个共享会话插话。 */
  peerUserSend(
    threadId: string,
    text: string,
    targetAgentId?: string,
    targetAgentIds?: string[]
  ): Promise<{ ok: boolean; content?: string; error?: string; threadId?: string }>
  /** 在消息中心里给某个共享会话另开一个上下文隔离的空白 session。 */
  peerNewSession(threadId: string): Promise<{ ok: boolean; error?: string; threadId?: string }>
  /* ---------------- 消息中心 ---------------- */
  messengerSnapshot(): Promise<MessengerSnapshot>
  messengerUnreadCount(): Promise<number>
  messengerMarkRead(input: {
    kind: 'chat' | 'peer'
    id: string
    agentId?: string
  }): Promise<{ ok: boolean; error?: string }>
  /** 消息中心读取任意智能体的日常对话 session（与 ChatApp 的存储完全一致）。 */
  messengerChatGet(sessionId: string, agentId: string): Promise<ChatSession | null>
  messengerChatSave(patch: SessionPatch & { agentId: string }): Promise<ChatSession | null>
  messengerChatDelete(sessionId: string, agentId: string): Promise<{ ok: boolean; error?: string }>
  messengerNewChatSession(
    agentId: string
  ): Promise<{ ok: boolean; sessionId?: string; error?: string }>
  openMessages(target?: MessengerOpenTarget): Promise<{ ok: boolean }>
  messengerTakeOpen(): Promise<MessengerOpenTarget | null>
  messengerCreateGroup(
    input: MessengerGroupInput
  ): Promise<{ ok: boolean; conversationId?: string; threadId?: string; error?: string }>
  messengerUpdateGroup(input: MessengerGroupUpdate): Promise<{ ok: boolean; error?: string }>
  /* ---------------- 协作任务（Mission） ---------------- */
  missionSnapshot(): Promise<MissionSnapshot>
  missionGet(id: string): Promise<MissionView | null>
  missionCreate(input: MissionCreateInput): Promise<MissionActionResult>
  missionUpdate(id: string, input: MissionUpdateInput): Promise<MissionActionResult>
  missionStart(id: string): Promise<MissionActionResult>
  missionPause(id: string): Promise<MissionActionResult>
  missionResume(id: string): Promise<MissionActionResult>
  missionStop(id: string): Promise<MissionActionResult>
  missionRetry(id: string, input?: MissionRetryInput): Promise<MissionActionResult>
  missionApprove(id: string): Promise<MissionActionResult>
  missionRequestRevision(id: string, note: string): Promise<MissionActionResult>
  missionDelete(id: string, removeFiles?: boolean): Promise<{ ok: boolean; error?: string }>
  missionAddSubtask(id: string, input: MissionSubtaskInput): Promise<MissionActionResult>
  missionUpdateSubtask(
    id: string,
    subtaskId: string,
    input: MissionSubtaskUpdateInput
  ): Promise<MissionActionResult>
  missionRemoveSubtask(id: string, subtaskId: string): Promise<MissionActionResult>
  missionAddNote(id: string, text: string): Promise<MissionActionResult>
  missionAttachFiles(id: string): Promise<{ ok: boolean; artifacts?: MissionArtifact[]; error?: string }>
  missionReadArtifact(
    id: string,
    artifactIdOrName: string,
    version?: number
  ): Promise<{ ok: boolean; artifact?: MissionArtifact; path?: string; text?: string; binary?: boolean; error?: string }>
  missionReveal(id: string, artifactId?: string): Promise<{ ok: boolean; error?: string }>
  openMissions(target?: MissionOpenTarget): Promise<{ ok: boolean }>
  /* ---------------- Memory ---------------- */
  memoryList(): Promise<MemoryRecord[]>
  memorySearch(query: string, opts?: MemorySearchOpts): Promise<MemoryRecord[]>
  memoryWrite(input: {
    kind: MemoryKind
    content: string
    tags?: string[]
    scope?: MemoryScope
    scopeKey?: string
    importance?: number
    confidence?: number
  }): Promise<{ ok: boolean; record?: MemoryRecord; error?: string }>
  memoryDelete(id: string): Promise<{ ok: boolean }>
  memoryForget(query: string): Promise<{ removed: number }>
  memoryClear(): Promise<{ ok: boolean }>
  memoryPin(id: string, pinned: boolean): Promise<{ ok: boolean }>
  memoryCandidates(opts?: {
    agentId?: string
    status?: 'pending' | 'accepted' | 'dismissed' | 'all'
  }): Promise<MemoryCandidate[]>
  memoryCandidateAccept(id: string): Promise<{ ok: boolean; record?: MemoryRecord; error?: string }>
  memoryCandidateDismiss(id: string): Promise<{ ok: boolean; error?: string }>
  memoryConsolidate(agentId?: string): Promise<{ ok: boolean; created: number; error?: string }>
  memoryShares(opts?: {
    ownerAgentId?: string
    granteeAgentId?: string
    includeRevoked?: boolean
  }): Promise<MemoryShare[]>
  memoryShare(input: {
    memoryId?: string
    ref?: string
    granteeAgentId: string
    note?: string
    expiresAt?: number
  }): Promise<{ ok: boolean; share?: MemoryShare; error?: string }>
  memoryUnshare(shareId: string): Promise<{ ok: boolean; error?: string }>
  memoryVersions(memoryId: string): Promise<{ ok: boolean; versions?: MemoryVersion[]; error?: string }>
  memoryRestore(memoryId: string, version: number): Promise<{ ok: boolean; record?: MemoryRecord; error?: string }>
  memoryExport(agentId?: string): Promise<{ ok: boolean; path?: string; count?: number; error?: string }>
  memoryImport(agentId?: string): Promise<{ ok: boolean; imported?: number; merged?: number; skipped?: number; error?: string }>
  /* ---------------- Skills ---------------- */
  skillsList(): Promise<SkillMeta[]>
  /** 当前对话身份真正可用的 Skill（按身份 / 能力包范围过滤过），用于入口分流。 */
  skillsAvailable(): Promise<SkillMeta[]>
  skillRead(name: string): Promise<{ name: string; body: string; builtin: boolean; dir?: string } | null>
  skillSave(name: string, content: string): Promise<{ ok: boolean; error?: string }>
  skillImport(): Promise<{ ok: boolean; name?: string; error?: string }>
  skillDelete(name: string): Promise<{ ok: boolean; error?: string }>
  skillToggle(name: string, enabled: boolean): Promise<{ ok: boolean }>
  skillCandidates(): Promise<SkillCandidate[]>
  skillAcceptCandidate(id: string): Promise<{ ok: boolean; name?: string; error?: string }>
  skillDismissCandidate(id: string): Promise<{ ok: boolean }>
  materialsList(): Promise<MaterialMeta[]>
  materialsImportFile(ownerAgentId?: string): Promise<{ ok: boolean; material?: MaterialMeta; duplicate?: boolean; error?: string }>
  materialsImportUrl(url: string, ownerAgentId?: string): Promise<{ ok: boolean; material?: MaterialMeta; duplicate?: boolean; error?: string }>
  materialsRefresh(id: string): Promise<{ ok: boolean; material?: MaterialMeta; changed?: boolean; snapshotId?: string; error?: string }>
  materialsSearch(query: string): Promise<{ ok: boolean; hits?: MaterialSearchHit[]; error?: string }>
  materialsCitation(citation: MaterialCitation): Promise<MaterialCitationDetail>
  materialsReveal(id: string): Promise<{ ok: boolean; error?: string }>
  /* ---------------- 文稿 ---------------- */
  /** 打开文稿阅读器窗口；传 path 可直接定位到该文件，相对路径按 agentId 的工作区解析。 */
  openDocumentReader(path?: string, agentId?: string): Promise<{ ok: boolean; error?: string }>
  /** 原生文件选择器：返回选中文稿的路径，取消时 canceled=true。 */
  documentsPick(): Promise<{ canceled: boolean; path?: string; error?: string }>
  /** 阅读器启动 / 复用窗口时取一次待打开路径。 */
  documentsTakeOpen(): Promise<{ path?: string } | null>
  documentsRead(path: string, options?: DocumentReadOptions): Promise<DocumentReadResult>
  /** PDF 交给阅读器用 PDF.js 渲染；其他格式走结构化块。 */
  documentsPdf(path: string): Promise<DocumentPdfPayload>
  /** 内置和已安装能力包声明的文稿格式（含停用原因）。 */
  documentsProviders(): Promise<DocumentProviderInfo[]>
  materialsDelete(id: string): Promise<{ ok: boolean; error?: string }>
  materialsToggle(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>
  capabilityPackExport(): Promise<{ ok: boolean; path?: string; error?: string }>
  capabilityPackImport(): Promise<{
    ok: boolean
    importedSkills?: string[]
    skippedSkills?: string[]
    importedServers?: string[]
    skippedServers?: string[]
    error?: string
  }>
  capabilityInstallations(): Promise<CapabilityInstallRecord[]>
  capabilityPreviewInstall(): Promise<{
    ok: boolean
    canceled?: boolean
    path?: string
    preview?: CapabilityInstallPreview
    error?: string
  }>
  capabilityInstall(path: string): Promise<CapabilityInstallResult>
  capabilitySetInstallEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>
  capabilitySetInstallAgents(id: string, agentIds: string[] | null): Promise<{ ok: boolean; error?: string }>
  capabilityRefreshHealth(): Promise<CapabilityInstallRecord[]>
  capabilityHooks(): Promise<CapabilityInstallHookView[]>
  capabilitySetHookApproval(
    installId: string,
    hookId: string,
    approved: boolean
  ): Promise<{ ok: boolean; error?: string }>
  capabilityUpgradeInstall(id: string): Promise<CapabilityInstallResult>
  capabilityUninstall(id: string, purgeData?: boolean): Promise<{ ok: boolean; error?: string }>
  extensionsList(agentId?: string): Promise<ExecutableExtensionView[]>
  extensionsPreview(agentId?: string): Promise<{
    ok: boolean
    canceled?: boolean
    path?: string
    preview?: ExecutableExtensionPreviewView
    error?: string
  }>
  extensionsInstall(agentId: string | undefined, path: string): Promise<{
    ok: boolean
    extensionId?: string
    version?: string
    activated?: boolean
    errors?: string[]
    warnings?: string[]
  }>
  extensionsEnable(agentId: string | undefined, id: string, approve?: boolean): Promise<ExecutableExtensionActionView>
  /** 配置 / 轮换某个扩展的凭据；值只进入系统钥匙串保护的加密封存，不返回给渲染层。 */
  extensionsSetCredential(
    agentId: string | undefined,
    id: string,
    name: string,
    value: string
  ): Promise<{ ok: boolean; error?: string; configured?: boolean }>
  extensionsClearCredential(
    agentId: string | undefined,
    id: string,
    name: string
  ): Promise<{ ok: boolean; error?: string; configured?: boolean }>
  /** 按工具启停投影；不改变扩展权限与审批边界。 */
  extensionsSetToolEnabled(
    agentId: string | undefined,
    id: string,
    tool: string,
    enabled: boolean
  ): Promise<{ ok: boolean; error?: string }>
  /** 清理该扩展自己的数据目录并重新挂载；不触碰用户工作区。 */
  extensionsClearData(
    agentId: string | undefined,
    id: string
  ): Promise<{ ok: boolean; error?: string }>
  /** 从记录的本地来源 / 已安装版本重新验证、安装并尝试启用。 */
  extensionsReinstall(
    agentId: string | undefined,
    id: string
  ): Promise<{ ok: boolean; reason?: string; code?: string; version?: string }>
  extensionsSetUpdatePolicy(
    agentId: string | undefined,
    id: string,
    policy: 'manual' | 'local-source'
  ): Promise<{ ok: boolean; error?: string }>
  /** 配置 / 清除远程签名发布清单地址；空字符串清除并回到手动策略。 */
  extensionsSetRemoteSource(
    agentId: string | undefined,
    id: string,
    url: string
  ): Promise<{ ok: boolean; error?: string; url?: string }>
  /** 检查远程源；只验签并比较版本，不下载或安装文件。 */
  extensionsCheckUpdate(
    agentId: string | undefined,
    id: string
  ): Promise<{
    ok: boolean
    updateAvailable?: { version: string; source: 'remote'; sourcePath: string }
    error?: string
    checkedAt: number
  }>
  /** 下载、重新验签并按原启停状态应用更新；不自动批准新增权限。 */
  extensionsApplyUpdate(
    agentId: string | undefined,
    id: string
  ): Promise<{ ok: boolean; reason?: string; code?: string; version?: string }>
  /** 已导入的扩展发布公钥（只含公开信息）。 */
  extensionsTrustKeys(): Promise<
    Array<{ keyId: string; publicKey: string; publisher?: string; addedAt: number }>
  >
  extensionsImportTrustKey(): Promise<{
    ok: boolean
    canceled?: boolean
    error?: string
    key?: { keyId: string; publicKey: string; publisher?: string; addedAt: number }
  }>
  extensionsRemoveTrustKey(keyId: string): Promise<{ ok: boolean; error?: string }>
  extensionsDisable(agentId: string | undefined, id: string): Promise<ExecutableExtensionActionView>
  extensionsRollback(agentId: string | undefined, id: string): Promise<ExecutableExtensionActionView>
  extensionsUninstall(agentId: string | undefined, id: string): Promise<{ ok: boolean; reason?: string }>
  extensionsGrowth(agentId?: string): Promise<ExecutableExtensionGrowthSnapshot>
  extensionsGrow(
    agentId: string | undefined,
    request: { evolutionId?: string; goal?: string }
  ): Promise<ExecutableExtensionGrowthResultView>
  evolutionCandidates(agentId?: string): Promise<EvolutionCandidateSnapshot>
  evolutionCandidateDetail(
    agentId: string,
    evolutionId: string
  ): Promise<EvolutionCandidateDetail | { ok: false; error: string }>
  evolutionMerge(
    agentId: string,
    evolutionId: string
  ): Promise<EvolutionMergeResult>
  evolutionAbandon(
    agentId: string,
    evolutionId: string
  ): Promise<EvolutionAbandonResult>
  evolutionSelfUpdate(
    agentId: string,
    evolutionId: string,
    options?: { approveProtected?: boolean }
  ): Promise<SelfUpdateResult>
  contextBundlePreviewExport(selection: ContextBundleExportSelection): Promise<ContextBundleExportPreviewView>
  contextBundlePickArtifacts(): Promise<{ ok: boolean; canceled?: boolean; files: string[] }>
  contextBundleExport(
    selection: ContextBundleExportSelection,
    options?: { allowSensitive?: boolean; overwrite?: boolean }
  ): Promise<ContextBundleExportResponse>
  contextBundlePreviewImport(kind: 'directory' | 'archive'): Promise<ContextBundleImportPreviewResponse>
  contextBundleCancelImport(token: string): Promise<{ ok: boolean }>
  contextBundleImport(options: ContextBundleImportOptions): Promise<ContextBundleImportResult>
  contextBundleImports(): Promise<ContextBundleImportRecord[]>
  contextBundleForgetImport(id: string): Promise<{ ok: boolean; error?: string }>
  contextBundleSetInstructionEnabled(
    id: string,
    enabled: boolean
  ): Promise<{ ok: boolean; error?: string }>
  contextBundlePreviewReexport(id: string): Promise<ContextBundleExportPreviewView>
  contextBundleReexport(
    id: string,
    options?: { allowSensitive?: boolean; overwrite?: boolean }
  ): Promise<ContextBundleExportResponse>
  agentPluginExportOptions(): Promise<AgentPluginExportOptions>
  agentPluginPreviewExport(
    selection: AgentPluginExportSelection
  ): Promise<AgentPluginExportPreviewView>
  agentPluginExport(
    selection: AgentPluginExportSelection,
    options?: { allowSensitive?: boolean; overwrite?: boolean }
  ): Promise<AgentPluginExportResponse>
  /* ---------------- 特权能力：会议会话（阶段 5） ---------------- */
  meetingList(): Promise<MeetingSessionView[]>
  meetingGet(id: string): Promise<MeetingSessionView | null>
  meetingStart(request?: {
    title?: string
    allowedAgentIds?: string[]
  }): Promise<{ ok: boolean; session?: MeetingSessionView; error?: string }>
  meetingPause(id: string): Promise<{ ok: boolean; session?: MeetingSessionView; error?: string }>
  meetingResume(id: string): Promise<{ ok: boolean; session?: MeetingSessionView; error?: string }>
  meetingStop(id: string): Promise<{ ok: boolean; session?: MeetingSessionView; error?: string }>
  meetingAppendTranscript(
    id: string,
    input: { text: string; speaker?: string; at?: number }
  ): Promise<{ ok: boolean; line?: MeetingTranscriptLine; error?: string }>
  reviewCandidates(): Promise<ReviewCandidate[]>
  reviewAcceptCandidate(id: string): Promise<{ ok: boolean; recordId?: string; error?: string }>
  reviewDismissCandidate(id: string): Promise<{ ok: boolean }>
  preferenceRules(): Promise<PreferenceRule[]>
  preferenceRevoke(id: string): Promise<{ ok: boolean; error?: string }>
  /* ---------------- MCP ---------------- */
  mcpList(): Promise<unknown[]>
  mcpRaw(): Promise<Record<string, unknown>>
  mcpRemoveServer(name: string): Promise<{ ok: boolean }>
  mcpOpenConfig(): Promise<{ ok: boolean; path?: string; error?: string }>
  /** 在访达中显示 mcp.json */
  mcpRevealConfig(): Promise<{ ok: boolean; path?: string; error?: string }>
  mcpTest(name: string): Promise<{ ok: boolean; error?: string; tools?: number }>
  mcpOAuthLogin(name: string): Promise<{ ok: boolean; error?: string }>
  mcpOAuthLogout(name: string): Promise<{ ok: boolean }>
  mcpReload(): Promise<{ ok: boolean }>
  mcpSetEnabled(name: string, enabled: boolean): Promise<{ ok: boolean }>
  mcpSetTools(name: string, tools: { allow?: string[]; deny?: string[]; confirm?: string[] }): Promise<{ ok: boolean }>
  mcpSaveServers(servers: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>
  mcpSetSecrets(patch: Record<string, string>): Promise<{ ok: boolean }>
  /* ---------------- Web ---------------- */
  webTest(query: string): Promise<{ ok: boolean; results?: Array<{ title: string; url: string; snippet: string }>; error?: string }>
  webClearCache(): Promise<{ ok: boolean }>
  /* ---------------- Proactive / Notifications / Automations ---------------- */
  notificationsList(limit?: number): Promise<AppNotification[]>
  notificationRead(id: string): Promise<{ ok: boolean }>
  notificationDelete(id: string): Promise<{ ok: boolean }>
  notificationsClear(): Promise<{ ok: boolean }>
  notificationFeedback(
    id: string,
    value: 'useful' | 'not-useful'
  ): Promise<{ ok: boolean; autoPaused?: boolean; error?: string }>
  notificationStatus(id: string, status: 'done' | 'dismissed' | 'new'): Promise<{ ok: boolean }>
  notificationSnooze(id: string, ms: number): Promise<{ ok: boolean }>
  /** 收件箱一键完成：待处理提醒全部标为完成，待确认承诺按忽略处理 */
  notificationsCompleteAll(): Promise<{ ok: boolean; completed: number; commitments: number }>
  /** 聊天窗口已经看过的任务结果，把对应收件箱完成提醒一并结清（不再留红点） */
  notificationsAckTasks(taskIds: string[]): Promise<{ ok: boolean; completed: number }>
  notificationAct(id: string, actionId: string): Promise<{ ok: boolean; error?: string; taskId?: string; watchId?: string }>
  notificationAnswer(
    id: string,
    text: string
  ): Promise<{ ok: boolean; resumed?: boolean; queued?: boolean; error?: string }>
  notificationConfirm(id: string, allow: boolean): Promise<{ ok: boolean; error?: string }>
  briefingsList(limit?: number): Promise<DailyBriefing[]>
  briefingItems(id: string): Promise<AppNotification[]>
  briefingRead(id: string): Promise<DailyBriefing | null>
  briefingOpen(id?: string): Promise<{ ok: boolean }>
  briefingTakeOpen(): Promise<{ briefingId?: string }>
  inboxFeedInfo(): Promise<InboxFeedInfo>
  inboxFeedTest(): Promise<{ ok: boolean; id?: string; duplicate?: boolean; error?: string }>
  watchesList(): Promise<Watch[]>
  watchSave(watch: Partial<Watch> & { name: string; goal: string }): Promise<{ ok: boolean; watch?: Watch; error?: string }>
  watchDelete(id: string): Promise<{ ok: boolean }>
  watchToggle(id: string, enabled: boolean): Promise<{ ok: boolean }>
  watchRun(id: string): Promise<{ ok: boolean; taskId?: string; summary?: string; error?: string }>
  watchPreview(id: string): Promise<{ ok: boolean; taskId?: string; summary?: string; error?: string }>
  watchesPaused(): Promise<boolean>
  watchesPauseAll(paused: boolean): Promise<{ ok: boolean }>
  goalsList(): Promise<ProactiveGoal[]>
  goalSave(goal: Partial<ProactiveGoal> & { name: string }): Promise<{ ok: boolean; goal?: ProactiveGoal; error?: string }>
  goalSetStatus(id: string, status: ProactiveGoal['status']): Promise<{ ok: boolean }>
  goalDelete(id: string): Promise<{ ok: boolean }>
  goalReview(id: string, summary: string, progress?: number): Promise<{ ok: boolean; goal?: ProactiveGoal; error?: string }>
  commitmentsList(): Promise<CommitmentCandidate[]>
  commitmentConfirm(id: string): Promise<{ ok: boolean; candidate?: CommitmentCandidate; watchId?: string; error?: string }>
  commitmentReject(id: string): Promise<{ ok: boolean; candidate?: CommitmentCandidate; error?: string }>
  policyList(): Promise<ProactivePolicyRule[]>
  policySave(rule: Record<string, unknown>): Promise<{ ok: boolean; rule?: ProactivePolicyRule; error?: string }>
  policyDelete(id: string): Promise<{ ok: boolean; error?: string }>
  policyToggle(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>
  proactiveMetrics(days?: number): Promise<ProactiveMetrics>
  automationsList(): Promise<Automation[]>
  automationSave(a: Partial<Automation> & { name: string; goal: string; trigger: Automation['trigger'] }): Promise<{ ok: boolean; automation?: Automation; error?: string }>
  automationDelete(id: string): Promise<{ ok: boolean }>
  automationToggle(id: string, enabled: boolean): Promise<{ ok: boolean }>
  automationRun(id: string): Promise<{ ok: boolean; taskId?: string; error?: string }>
  automationPreview(id: string): Promise<{ ok: boolean; taskId?: string; error?: string }>
  /* ---------------- Channels ---------------- */
  channelsList(): Promise<unknown[]>
  channelSave(c: Partial<ChannelConfig> & { id: string }): Promise<{ ok: boolean; error?: string }>
  channelDelete(id: string): Promise<{ ok: boolean }>
  channelToggle(id: string, enabled: boolean): Promise<{ ok: boolean }>
  channelTest(id: string): Promise<{ ok: boolean; detail?: string; username?: string; error?: string }>
  channelPairCode(id: string): Promise<{ ok: boolean; code?: string; expiresAt?: number; link?: string; error?: string }>
  channelSetSecrets(id: string, patch: Record<string, string>): Promise<{ ok: boolean }>
  /** 连线窗口挂载后主动拉一次当前状态，避免 did-finish-load 时事件订阅还没建立 */
  linesRefresh(): Promise<{ ok: boolean }>
  /** 当前说话气泡窗口对应的气泡内容（窗口挂载后主动拉一次） */
  speechState(): Promise<SpeechBubbleContent | null>
  /** 点击说话气泡：收起气泡并展开这个身份的完整对话面板 */
  speechOpen(): Promise<{ ok: boolean; error?: string }>
  /** 在当前桌面角落弹出一个说话气泡；不传文字时用示例文字，供菜单 / 设置预览 */
  speechShow(text?: string): Promise<{ ok: boolean; error?: string }>
  /** 当前屏幕文字窗口对应的内容（窗口挂载后主动拉一次） */
  screenTextState(): Promise<ScreenTextContent | null>
  /** 以当前身份在屏幕中央显示大字；传空字符串清除，durationMs 省略时自动收起 */
  screenTextShow(text: string, durationMs?: number): Promise<{ ok: boolean; error?: string }>
  /** 关闭当前屏幕文字卡片（右上角 ×） */
  screenTextClose(): Promise<boolean>
  /** 鼠标在屏幕文字的 × 上时允许点击，移开恢复整屏点击穿透 */
  screenTextSetMouse(interactive: boolean): void
  /** 把截图 / 图片复制到系统剪贴板 */
  imageCopy(dataUrl: string): Promise<{ ok: boolean; error?: string }>
  /** 弹出保存对话框，把截图 / 图片存成 PNG 文件 */
  imageSave(dataUrl: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  stageState(): Promise<{ subagents: unknown[]; messages: unknown[]; petPosition: { x: number; y: number }; settings: unknown; anchor?: StageAnchor }>
  stageSetMouse(interactive: boolean): void
  pickFolder(): Promise<{ ok: boolean; path?: string }>
  /* ---------------- 代码工作台 ---------------- */
  codeOpen(input: CodeOpenInput): Promise<{ ok: boolean; error?: string }>
  codeTakeOpen(): Promise<CodeOpenInput | null>
  codeState(root?: string, sessionId?: string): Promise<CodeStateView>
  codeTrust(root: string, trusted: boolean): Promise<{ ok: boolean; state?: CodeStateView; error?: string }>
  codePrepare(input: CodePrepareInput): Promise<{ ok: boolean; readiness?: CodeReadinessView; error?: string }>
  codeRead(root: string, path: string): Promise<{ ok: boolean; file?: CodeFileView; error?: string }>
  codeSave(input: CodeSaveInput): Promise<CodeSaveResult>
  codeDiff(input: CodeDiffInput): Promise<CodeDiffView>
  codeGitAction(input: CodeGitActionInput): Promise<CodeGitActionResult>
  codeRun(input: CodeRunInput): Promise<{ ok: boolean; run?: CodeRunView; error?: string }>
  codeCancelRun(runId: string): Promise<{ ok: boolean }>
  codeAsk(input: CodeAskInput): Promise<{ ok: boolean; taskId?: string; sessionId?: string; queued?: boolean; error?: string }>
  codeStopTask(taskId: string): Promise<{ ok: boolean; error?: string }>
  codePickRoot(): Promise<{ canceled?: boolean; root?: string; error?: string }>
  codeProjects(): Promise<CodeProjectsView>
  codeOpenProject(root: string): Promise<{ ok: boolean; root?: string; error?: string }>
  codeForgetProject(root: string): Promise<{ ok: boolean; error?: string }>
  codePinProject(root: string, pinned: boolean): Promise<{ ok: boolean; error?: string }>
  codeRevealProject(root: string): Promise<{ ok: boolean; error?: string }>

  overlay: {
    ready(): Promise<OverlaySource | null>
    confirm(result: ShotResult): Promise<{ ok: boolean }>
    cancel(): Promise<{ ok: boolean }>
  }
}
