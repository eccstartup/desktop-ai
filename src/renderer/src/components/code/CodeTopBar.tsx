import type { CodeProjectInfo, CodeReadinessView } from '../../../../shared/code'
import { RefreshIcon, WindowMaximizeIcon, WindowRestoreIcon } from '../Icons'
import {
  ChevronIcon,
  CodeIcon,
  PanelLeftIcon,
  PanelRightIcon,
  ProjectIcon,
  SearchIcon
} from './CodeIcons'
import { READINESS_LABEL, basename } from './helpers'

interface Props {
  root?: string
  project?: CodeProjectInfo
  readiness?: CodeReadinessView
  busyAction: string | null
  agentRunning?: boolean
  chatCollapsed: boolean
  explorerCollapsed: boolean
  windowMaximized: boolean
  onToggleChat: () => void
  onToggleExplorer: () => void
  onToggleWindowMaximize: () => void
  onRecheck: () => void
  onTrust: (trusted: boolean) => void
  onManageProjects: () => void
  onQuickOpen: () => void
}

export function CodeTopBar({
  root,
  project,
  readiness,
  busyAction,
  agentRunning,
  chatCollapsed,
  explorerCollapsed,
  windowMaximized,
  onToggleChat,
  onToggleExplorer,
  onToggleWindowMaximize,
  onRecheck,
  onTrust,
  onManageProjects,
  onQuickOpen
}: Props) {
  const trusted = project?.trusted ?? readiness?.workspace.trusted ?? false
  const name = project?.name || (root ? basename(root) : '代码工作台')
  const branch = project?.branch ?? readiness?.workspace.branch
  const reasonText = readiness
    ? [readiness.reason, ...readiness.blockers.map((item) => item.reason || item.description)]
        .filter(Boolean)
        .join('\n')
    : undefined

  return (
    <header className="code-topbar">
      <button
        type="button"
        className="code-topbar-brand"
        onClick={onManageProjects}
        title={root ? `项目管理 · ${root}` : '选择或管理项目'}
      >
        <span className="code-topbar-mark">
          <CodeIcon size={15} />
        </span>
        <div className="code-topbar-title">
          <strong title={root ?? name}>{name}</strong>
          <span title={root}>{root ?? '还没有打开项目'}</span>
        </div>
        <ChevronIcon size={12} className="code-topbar-chevron" />
      </button>

      {branch && (
        <span className="code-chip code-chip--branch" title="当前分支">
          分支 {branch}
        </span>
      )}
      {project?.upstream && (
        <span className="code-chip code-chip--upstream" title={`上游 ${project.upstream}`}>
          上游 {project.upstream}
        </span>
      )}
      {project?.isolatedWorktree && (
        <span
          className="code-chip code-chip--warn code-chip--worktree"
          title={project.worktree ?? '独立工作树'}
        >
          独立工作树
        </span>
      )}

      {readiness ? (
        <span className={`code-readiness is-${readiness.state}`} title={reasonText || `就绪状态：${READINESS_LABEL[readiness.state]}`}>
          <span className="code-readiness-dot" />
          {READINESS_LABEL[readiness.state]}
        </span>
      ) : project ? (
        <span className="code-readiness is-preparing" title="尚未完成就绪检查">
          <span className="code-readiness-dot" />
          待检查
        </span>
      ) : null}
      {readiness?.reason && (
        <span className="code-readiness-reason" title={reasonText}>
          {readiness.reason}
        </span>
      )}
      {agentRunning && (
        <span className="code-chip code-chip--busy" title="知了正在执行代码任务，文件可能在变化">
          知了执行中
        </span>
      )}

      {project && !trusted && <span className="code-untrusted">未受信任 · 编辑已锁定</span>}

      <div className="code-topbar-actions">
        <button
          className="code-icon-btn"
          onClick={onQuickOpen}
          disabled={!root}
          title="快速打开文件（⌘P）"
          aria-label="快速打开文件"
        >
          <SearchIcon size={14} />
        </button>
        <button
          className="code-btn code-btn--sm"
          onClick={onRecheck}
          disabled={!root || busyAction === 'recheck'}
          title="重新检查环境与就绪状态"
        >
          <RefreshIcon size={13} />
          {busyAction === 'recheck' ? '检查中…' : '重新检查'}
        </button>
        {root && project && (
          <button
            className={`code-btn code-btn--sm${trusted ? '' : ' code-btn--primary'}`}
            onClick={() => onTrust(!trusted)}
            disabled={busyAction === 'trust'}
            title={trusted ? '取消信任登记后，编辑、保存与发送会被锁定' : '登记为受信任仓库，允许知了读取、编辑和运行命令'}
          >
            {busyAction === 'trust' ? '处理中…' : trusted ? '取消信任' : '信任登记'}
          </button>
        )}
        <button
          className="code-btn code-btn--sm"
          onClick={onManageProjects}
          title="项目管理：最近项目、固定项目和受信任仓库"
        >
          <ProjectIcon size={13} />
          项目管理
        </button>
        <button
          className="code-icon-btn"
          onClick={onToggleExplorer}
          title={explorerCollapsed ? '显示资源管理器（⌘B）' : '隐藏资源管理器（⌘B）'}
          aria-label={explorerCollapsed ? '显示资源管理器' : '隐藏资源管理器'}
        >
          <PanelLeftIcon />
        </button>
        <button
          className="code-icon-btn"
          onClick={onToggleChat}
          title={chatCollapsed ? '展开聊天' : '收起聊天'}
          aria-label={chatCollapsed ? '展开聊天' : '收起聊天'}
        >
          <PanelRightIcon />
        </button>
        <button
          className="code-icon-btn code-window-btn"
          onClick={onToggleWindowMaximize}
          title={windowMaximized ? '还原窗口（双击标题栏）' : '最大化（双击标题栏）'}
          aria-label={windowMaximized ? '还原窗口' : '最大化'}
          aria-pressed={windowMaximized}
        >
          {windowMaximized ? <WindowRestoreIcon size={15} /> : <WindowMaximizeIcon size={15} />}
        </button>
      </div>
    </header>
  )
}
