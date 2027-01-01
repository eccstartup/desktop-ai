/**
 * 桌面代码工作台共享契约。
 *
 * 内核代码能力包（vendor/zhiliao-core/src/code）定义跨宿主语义；
 * 这里只定义桌面宿主把真实工作区、Git、就绪状态、命令运行记录
 * 暴露给渲染层时使用的视图与 IPC 参数。界面和模型读取同一份真实状态。
 */

export type CodeIntentMode = 'user' | 'evolution'

export type CodeReadinessState = 'preparing' | 'ready' | 'blocked' | 'degraded'

export type CodeFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict' | 'copied'

export interface CodeProjectInfo {
  root: string
  name: string
  branch?: string
  upstream?: string
  worktree?: string
  mainWorkspace?: string
  isolatedWorktree?: boolean
  vcs: 'git' | 'none' | 'unknown'
  dirty: boolean
  changedFiles: string[]
  trusted: boolean
  trustedAt?: number
  readable: boolean
  writable: boolean
  permission: 'granted' | 'denied' | 'unknown'
  toolchains: Record<string, boolean | string>
  allowedCommands?: string[]
  networkAllowed?: boolean
  validationAvailable?: boolean
  note?: string
}

export interface CodeReadinessCheckView {
  id: string
  description: string
  required: boolean
  ok: boolean
  reason?: string
}

export interface CodeReadinessView {
  state: CodeReadinessState
  checkedAt: number
  mode: CodeIntentMode
  allowsEditing: boolean
  reason?: string
  checks: CodeReadinessCheckView[]
  blockers: CodeReadinessCheckView[]
  degradations: CodeReadinessCheckView[]
  environmentReady: boolean
  permission: { confirmed: boolean; note?: string }
  workspace: CodeProjectInfo
  basis: 'host-observed'
}

export interface CodeTreeEntry {
  path: string
  name: string
  kind: 'file' | 'directory'
  /** 相对根的目录深度（0 起），方便界面缩进而不重复解析路径。 */
  depth: number
  status?: CodeFileStatus
  ignored?: boolean
  /** 目录下有多少个带 Git 状态的文件；界面用它提示未展开目录里也有改动。 */
  changedCount?: number
}

export interface CodeTreeView {
  root: string
  entries: CodeTreeEntry[]
  truncated: boolean
}

export interface CodeFileView {
  root: string
  path: string
  content: string
  sha256: string
  bytes: number
  truncated: boolean
  /** 这是保存成功后的写入结果；读取时为 undefined。 */
  saved?: boolean
  /** 磁盘上有未提交改动。 */
  modified?: boolean
}

export interface CodeDiffView {
  ok: boolean
  root: string
  path?: string
  text: string
  truncated?: boolean
  error?: string
}

export interface CodeGitChange {
  path: string
  status: CodeFileStatus
  /** 原始 porcelain 状态码，例如 M, A, D, R, UU。 */
  code: string
}

export interface CodeGitStatus {
  ok: boolean
  branch?: string
  upstream?: string
  ahead: number
  behind: number
  staged: CodeGitChange[]
  unstaged: CodeGitChange[]
  untracked: CodeGitChange[]
  conflicted: CodeGitChange[]
  error?: string
}

export interface CodeGitCommit {
  hash: string
  shortHash: string
  subject: string
  author: string
  date: string
}

export interface CodeGitView {
  status: CodeGitStatus
  commits: CodeGitCommit[]
  remotes: Array<{ name: string; url: string }>
  /** 是否支持从这里手动推送（未配置远端时给出原因）。 */
  pushable: boolean
  pushReason?: string
}

export type CodeGitAction = 'stage' | 'unstage' | 'commit' | 'pull' | 'push' | 'discard'

export interface CodeGitActionInput {
  root: string
  action: CodeGitAction
  paths?: string[]
  message?: string
  remote?: string
  branch?: string
}

export interface CodeGitActionResult {
  ok: boolean
  output?: string
  error?: string
  git?: CodeGitView
}

export type CodeRunSource = 'agent' | 'user'

export interface CodeRunView {
  id: string
  root: string
  command: string
  args: string[]
  cwd: string
  source: CodeRunSource
  startedAt: number
  finishedAt?: number
  durationMs: number
  exitCode?: number | null
  stdout: string
  stderr: string
  running: boolean
  timedOut?: boolean
  cancelled?: boolean
  ok?: boolean
  /** 用户终端里这条命令是否被拒绝（例如就绪检查未通过）。 */
  blocked?: boolean
  error?: string
}

export interface CodeSessionView {
  /** 代码窗口当前绑定的对话 session。 */
  sessionId: string
  root: string
  goal?: string
  mode: CodeIntentMode
  taskId?: string
  taskStatus?: string
  /** 模型/用户对话摘要（按时间顺序，供右侧聊天面板显示）。 */
  messages: Array<{ id: string; role: 'user' | 'assistant' | 'system'; text: string; at: number; pending?: boolean; error?: string }>
}

export interface CodeStateView {
  root?: string
  project?: CodeProjectInfo
  readiness?: CodeReadinessView
  tree?: CodeTreeView
  git?: CodeGitView
  runs: CodeRunView[]
  session?: CodeSessionView
  /** 信任登记表（绝对路径），供界面管理与提示。 */
  trustedRepos: Array<{ path: string; trustedAt: number; trustedBy?: string }>
  error?: string
}

/** 项目管理里的一条最近项目记录。 */
export interface CodeProjectSummary {
  root: string
  name: string
  lastOpenedAt: number
  pinned: boolean
  trusted: boolean
  /** 目录当前是否还在磁盘上。 */
  exists: boolean
  isCurrent: boolean
}

export interface CodeProjectRegistryView {
  currentRoot?: string
  projects: CodeProjectSummary[]
  trustedRepos: TrustedRepoRecord[]
}

export interface CodeProjectsView extends CodeProjectRegistryView {
  ok: boolean
  error?: string
}

export interface CodePrepareInput {
  root: string
  goal?: string
  mode?: CodeIntentMode
  /** 用户明确点击“写代码”/提出改代码目标时才为 true；自主演化由宿主策略决定。 */
  authorized?: boolean
  agentId?: string
}

export interface CodeOpenInput {
  root?: string
  goal?: string
  mode?: CodeIntentMode
  agentId?: string
  sessionId?: string
  focus?: boolean
  /** 只有用户明确动作（点击按钮 / 自然语言改代码请求）才允许打开到前台并授权编辑。 */
  userAction?: boolean
}

export interface CodeAskInput {
  root: string
  goal: string
  sessionId?: string
  agentId?: string
  /** 代码任务固定的开工模式。 */
  mode?: CodeIntentMode
}

export interface CodeSaveInput {
  root: string
  path: string
  content: string
  /** 打开文件时拿到的 sha256；磁盘被改动 / 他人写入时保存冲突。 */
  expectedSha256?: string
  mode?: CodeIntentMode
}

export interface CodeSaveResult {
  ok: boolean
  file?: CodeFileView
  conflict?: boolean
  error?: string
  readiness?: CodeReadinessView
}

export interface CodeDiffInput {
  root: string
  path?: string
  /** base：相对 HEAD（含暂存）；working：工作区相对暂存区；all：全部未提交。 */
  scope?: 'all' | 'staged' | 'working'
  staged?: boolean
  untracked?: boolean
}

export interface CodeRunInput {
  root: string
  command: string
  args?: string[]
  cwd?: string
  timeoutMs?: number
  source?: CodeRunSource
}

export interface CodeEvent {
  type:
    | 'code:state-changed'
    | 'code:trust-changed'
    | 'code:readiness-changed'
    | 'code:runs-changed'
    | 'code:run-output'
    | 'code:task-started'
    | 'code:task-queued'
    | 'code:task-event'
    | 'code:open'
  root?: string
  sessionId?: string
  /** 运行记录的增量（code:run-output 时带上）。 */
  run?: CodeRunView
  /** 变更说明（供界面提示）。 */
  detail?: string
  input?: CodeOpenInput
  event?: Record<string, unknown>
}

/** 信任仓库登记表里的持久记录。 */
export interface TrustedRepoRecord {
  path: string
  trustedAt: number
  trustedBy?: string
}
