import type { PlanStep, ToolRisk } from './agent'
import type { IdentityConfig } from './config'

/** 主身份（知了）的固定 id；不可删除，可隐藏。 */
export const MAIN_AGENT_ID = 'zhiliao'

/**
 * 智能体使用方式：
 * - single：只有知了，显示状态在所有桌面同步；
 * - multi：所有身份可用，每个桌面分别记录显示状态；
 * - multi-sync：所有身份可用，所有桌面使用同一组显示状态（同一组窗口、位置和浮层）。
 */
export type AgentUsageMode = 'single' | 'multi' | 'multi-sync'

export const AGENT_USAGE_MODE_LABELS: Record<AgentUsageMode, string> = {
  single: '单智能体',
  multi: '多智能体',
  'multi-sync': '多智能体（所有桌面一致）'
}

/** Windows 没有 Space；全局同步模式在 Windows 上叫「全局一致」（不复制到每块显示器） */
export function agentUsageModeLabel(
  mode: AgentUsageMode,
  desktopUnit: 'space' | 'display' = 'space'
): string {
  if (mode === 'multi-sync' && desktopUnit === 'display') {
    return '多智能体（全局一致）'
  }
  return AGENT_USAGE_MODE_LABELS[mode]
}

export function isAgentUsageMode(value: unknown): value is AgentUsageMode {
  return value === 'single' || value === 'multi' || value === 'multi-sync'
}

/** 是否有多个身份可用（按桌面分别调出、所有桌面一致都算多智能体模式）。 */
export function isMultiAgentMode(mode: AgentUsageMode): boolean {
  return mode !== 'single'
}

/** 显示 / 隐藏是否是全局开关（单智能体和所有桌面一致模式）。 */
export function isSynchronizedVisibility(mode: AgentUsageMode): boolean {
  return mode === 'single' || mode === 'multi-sync'
}

export interface PetPosition {
  x: number
  y: number
  displayId?: string
}

export interface PanelState {
  /** 浮层是否打开；关闭浮层不等于隐藏宠物或停止工作 */
  open: boolean
  x: number
  y: number
  displayId?: string
  /** 用户拖拽调整后的完整面板大小；缺省时使用默认尺寸 */
  width?: number
  height?: number
}

export interface SingleDesktopLayout {
  petPosition?: PetPosition
  panel?: PanelState
}

export interface SinglePresence {
  /** 单智能体模式只有知了；它在所有桌面同步显示 / 隐藏 */
  visible: boolean
  /** 各桌面的位置与浮层布局；可见性另外由 visible 统一控制 */
  desktops: Record<string, SingleDesktopLayout>
}

export interface DesktopPresence {
  /** 可以显式为空；缺少桌面记录时才使用'默认知了' */
  visibleAgentIds: string[]
  currentAgentId: string | null
  petPositions: Record<string, PetPosition>
  /** 每只宠物自己的对话浮层；不是 context */
  panels: Record<string, PanelState>
  /** 最近使用顺序；当前宠物隐藏后从这里回退 */
  recentAgentIds?: string[]
}

export interface SyncedPresence {
  /** 是否已经保存过布局；首次进入时用当前模式的显示状态初始化，避免切换时无谓停止工作 */
  initialized: boolean
  /** 所有桌面共同显示的身份；新桌面直接继承 */
  visibleAgentIds: string[]
  /** 所有桌面共同的当前宠物 */
  currentAgentId: string | null
  recentAgentIds: string[]
  /** 所有桌面共享的位置：同一组窗口固定在所有桌面，不再按桌面拆分 */
  petPositions: Record<string, PetPosition>
  /** 所有桌面共享的浮层 */
  panels: Record<string, PanelState>
}

export interface PresenceSettings {
  mode: AgentUsageMode
  single: SinglePresence
  desktops: Record<string, DesktopPresence>
  synced: SyncedPresence
  favoriteAgentIds: string[]
}

export interface HideAgentResult {
  agentId: string
  desktopKey?: string
  changed: boolean
  /** 隐藏后该身份是否在所有桌面都不可见 */
  nowInactive: boolean
  /** desktop = 只影响这个桌面；all = 它已经完全不工作 */
  scope: 'desktop' | 'all'
}

export interface ModeSwitchResult {
  previousMode: AgentUsageMode
  mode: AgentUsageMode
  previousActiveAgentIds: string[]
  activeAgentIds: string[]
  /** 因为切换到新模式而完全不可见 / 不可用的身份（需要停止全部工作） */
  stoppedAgentIds: string[]
}

export interface AgentToolSelection {
  /** '*' / 未设置 = 全部内置工具；数组 = 只启用这些内置/MCP/技能工具名 */
  enabled?: string[] | '*'
  /** 未设置 = 全部已连接的 MCP；数组 = 只启用这些 server */
  mcpServers?: string[] | null
  /** 未设置 = 全部已启用的 Skill；数组 = 只启用这些名字 */
  skills?: string[] | null
}

export interface AgentModelOverride {
  providerId?: string
  model: string
}

export interface AgentVoiceOverride {
  engine?: 'say' | 'deepseek'
  name?: string
  dsVoice?: 'stella' | 'tide'
}

export interface AgentEnvironment {
  /** 项目根 / 工作区；文件工具、相对路径和项目记忆以它为根 */
  workspaceRoot: string
  tools: AgentToolSelection
  /** 权限档案 id；只能收紧，不能突破全局硬边界 */
  permissionProfileId: string
  /** 留空跟随全局默认 */
  model?: AgentModelOverride
  /** 留空跟随全局默认 */
  voice?: AgentVoiceOverride
}

export interface PermissionProfile {
  id: string
  name: string
  description: string
  /** 未设置 = 允许全部风险；设置后只允许这些风险 */
  allowRisks?: ToolRisk[]
  /** 这些风险即使全局关闭了确认也逐次确认；全局确认设置仍可进一步收紧 */
  confirmRisks?: ToolRisk[]
  /** 默认 false：文件工具只允许工作区内路径 */
  allowOutsideWorkspace?: boolean
}

export interface AgentIdentity {
  id: string
  kind: 'main' | 'agent'
  name: string
  description: string
  avatar: string
  color: string
  identity: IdentityConfig
  environment: AgentEnvironment
  callable: boolean
  /** 是否允许其他活跃智能体读取工作内容；默认开 */
  shareWork: boolean
  createdAt: number
  updatedAt: number
}

export interface CreateAgentInput {
  id?: string
  name: string
  description?: string
  avatar?: string
  color?: string
  identity?: Partial<IdentityConfig>
  environment?: Partial<AgentEnvironment>
  callable?: boolean
  shareWork?: boolean
  /** 从已有身份复制人设 / 环境；不会复制会话、记忆、任务 */
  cloneFromId?: string
  /** 默认复制人设与环境；可以按用户选择只复制其中一个 */
  cloneIdentity?: boolean
  cloneEnvironment?: boolean
}

export interface CloneAgentInput extends CreateAgentInput {
  /** 复制源不必重复写 cloneFromId */
  fromId?: string
}

export interface AgentEnvironmentUpdate {
  workspaceRoot?: string
  tools?: AgentToolSelection
  permissionProfileId?: string
  model?: AgentModelOverride | null
  voice?: AgentVoiceOverride | null
}

export interface AgentUpdate {
  name?: string
  description?: string
  avatar?: string
  color?: string
  identity?: Partial<IdentityConfig>
  environment?: AgentEnvironmentUpdate
  callable?: boolean
  shareWork?: boolean
}

export interface ResolvedAgentEnvironment {
  agentId: string
  agentName: string
  agentKind: AgentIdentity['kind']
  workspaceRoot: string
  tools: AgentToolSelection
  permissionProfile: PermissionProfile
  model?: AgentModelOverride
  voice?: AgentVoiceOverride
  allowOutsideWorkspace: boolean
}

/* ---------------------------- 对等协作 ---------------------------- */

export type PeerDelivery = 'insert' | 'queue'
export type PeerThreadKind = 'message' | 'delegation'
export type PeerConversationKind = 'direct' | 'group'
export type PeerThreadStatus =
  | 'pending-confirm'
  | 'queued'
  | 'running'
  | 'waiting-user'
  | 'done'
  | 'failed'
  | 'stopped'

export interface PeerMessage {
  id: string
  /** 发送者：智能体 id、`user`（用户）或 `system`（状态消息） */
  from: string
  text: string
  ts: number
  /** message = 调用方消息；response = 目标回复；work = 工作内容返回；system = 状态 */
  kind?: 'message' | 'response' | 'work' | 'system'
  /** 这一条消息点名给谁看 / 由谁处理。群聊里可以只点名部分成员。 */
  recipients?: string[]
  contextRefs?: string[]
}

export interface PeerResult {
  ok: boolean
  summary?: string
  error?: string
  taskId?: string
}

export interface PeerThread {
  id: string
  /**
   * 逻辑会话 id。同一个智能体对话的所有 session 共享这个 id；
   * `id` 表示其中一个独立上下文 / 窗口（session）。
   */
  conversationId: string
  /** direct = 两个身份；group = 三个及以上身份（用户也可以旁观 / 插话） */
  conversationKind: PeerConversationKind
  /** 这个对话的全部参与者（不含用户；用户始终可以查看和插话） */
  participantAgentIds: string[]
  /** 对话标题，例如「知了 ↔ 小蜜」或群聊名 */
  title: string
  /** 会话内第几个 session，从 1 开始；用于窗口标题和排序 */
  sessionIndex: number
  /** 尚未被对应智能体读取的消息提醒（用于实时状态 / 未读提示） */
  unreadForAgentIds?: string[]
  callerAgentId: string
  targetAgentId: string
  /** 工作来源桌面：用于停止 / 隐藏 / 归属；消息本身可以跨桌面 */
  originDesktopKey: string
  /** 目标忙时用户选择的投递方式；默认插进来 */
  delivery: PeerDelivery
  kind: PeerThreadKind
  status: PeerThreadStatus
  /** 目标当前正在哪个桌面执行 UI；允许与 originDesktopKey 不同 */
  uiDesktopKey?: string
  /** 这是否是一条显式共享上下文线程 */
  sharedContext?: boolean
  messages: PeerMessage[]
  workRefs?: string[]
  result?: PeerResult
  /** 当前最近一条消息对应的目标任务 */
  taskId?: string
  /** 这个 session 里仍在运行 / 排队的任务（@ 多人时可以并行存在多个） */
  activeTaskIds?: string[]
  /** 发起这次对等请求的调用者任务；用于把异步委托结果推回调用者 / 收件箱 */
  callerTaskId?: string
  /** 异步委托完成后是否把结果推回调用者或收件箱；同步等待时由工具直接返回，不重复投递 */
  deliverResult?: boolean
  /** 协作结束（done / failed / stopped）后的归档时间 */
  archivedAt?: number
  createdAt: number
  updatedAt: number
}

/** 群聊本身的信息。一个群聊可以有多个独立的 session，由 PeerThread 承载。 */
export interface PeerGroup {
  id: string
  title: string
  participantAgentIds: string[]
  /** 建群者：'user' 或某个智能体 id */
  createdBy: string
  createdAt: number
  updatedAt: number
}

/** 统一消息中心里的对话类型。 */
export type MessengerConversationKind = 'human-agent' | 'agent-agent' | 'group'

/** 消息中心左侧的一条对话（逻辑对话，下面可以展开多个 session）。 */
export interface MessengerSessionSummary {
  /** 跨对话 / 类型的稳定键，用于已读位置与选中状态。 */
  key: string
  id: string
  kind: 'chat' | 'peer'
  /** human-agent 对话所属的智能体；agent-agent / group 为空。 */
  agentId?: string
  title: string
  preview: string
  updatedAt: number
  unread: number
  active: boolean
  status?: PeerThreadStatus
  messageCount: number
  sessionIndex?: number
}

export interface MessengerConversationSummary {
  id: string
  kind: MessengerConversationKind
  title: string
  participantAgentIds: string[]
  createdBy?: string
  updatedAt: number
  unread: number
  active: boolean
  lastMessage?: {
    from: string
    text: string
    ts: number
  }
  sessions: MessengerSessionSummary[]
}

export interface MessengerSnapshot {
  conversations: MessengerConversationSummary[]
  generatedAt: number
}

/** 打开消息中心时要定位到的界面状态。 */
export interface MessengerOpenTarget {
  /** 会话或协作任务标签；缺省打开会话。 */
  view?: 'chats' | 'missions'
  conversationId?: string
  sessionId?: string
  threadId?: string
  agentId?: string
  newSession?: boolean
  /** 打开任务标签时要定位到的协作任务。 */
  missionId?: string
}

export interface MessengerGroupInput {
  title?: string
  participantAgentIds: string[]
}

export interface MessengerGroupUpdate {
  conversationId: string
  title?: string
  participantAgentIds?: string[]
}

export interface PeerAgentSummary {
  id: string
  name: string
  description: string
  avatar: string
  color: string
  kind: AgentIdentity['kind']
  callable: boolean
  shareWork: boolean
  /** 至少在一个桌面可见 */
  active: boolean
  /** 当前在哪些桌面是当前宠物（不含隐藏桌面） */
  currentDesktopKeys: string[]
}

export interface PeerTrust {
  callerAgentId: string
  targetAgentId: string
  createdAt: number
}

/* ---------------------------- 工作内容 ---------------------------- */

export type WorkContentStatus = 'idle' | 'working' | 'waiting-user'

export interface WorkContentTask {
  id: string
  status: string
  goal: string
  plan: PlanStep[]
  summary?: string
  artifacts?: string[]
  updatedAt: number
}

export interface AgentWorkContent {
  agentId: string
  agentName: string
  status: WorkContentStatus
  goal?: string
  currentTaskId?: string
  plan?: PlanStep[]
  summary?: string
  artifacts: string[]
  /** 只包含状态 / 目标 / 计划摘要 / 产物 / 结论；不含私有 context 或环境 */
  tasks: WorkContentTask[]
  updatedAt: number
}

/* ---------------------------- 同桌面协作连线 ---------------------------- */

export interface LineNode {
  agentId: string
  x: number
  y: number
  width: number
  height: number
}

export interface LineEdge {
  id: string
  from: string
  to: string
  kind: 'message' | 'delegation' | 'shared'
  status: string
  label?: string
}

export interface LinesState {
  desktopKey: string
  width: number
  height: number
  originX: number
  originY: number
  nodes: LineNode[]
  edges: LineEdge[]
}

/* ---------------------------- 窗口上下文 ---------------------------- */

export interface WindowContext {
  role: 'pet' | 'chat' | 'settings' | 'stage' | 'overlay' | 'lines' | 'messages'
  mode: AgentUsageMode
  agentId?: string
  desktopKey?: string
}
