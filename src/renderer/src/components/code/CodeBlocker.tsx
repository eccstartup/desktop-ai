import type {
  CodeProjectInfo,
  CodeProjectSummary,
  CodeReadinessCheckView,
  CodeReadinessView
} from '../../../../shared/code'
import { LockIcon } from './CodeIcons'

interface Props {
  root?: string
  project?: CodeProjectInfo
  readiness?: CodeReadinessView
  stateError?: string
  loading: boolean
  busyAction: string | null
  projects?: CodeProjectSummary[]
  busyProject?: string | null
  onPickRoot: () => void
  onRecheck: () => void
  onTrust: (trusted: boolean) => void
  onOpenProject?: (root: string) => void
  onManageProjects?: () => void
}

function CheckRow({ check, tone }: { check: CodeReadinessCheckView; tone: 'bad' | 'warn' | 'ok' }) {
  const icon = tone === 'ok' ? '✓' : tone === 'warn' ? '!' : '✗'
  return (
    <div className={`code-check${tone === 'bad' ? ' code-check--bad' : ''}`}>
      <span className={`code-check-icon is-${tone}`} aria-hidden="true">
        {icon}
      </span>
      <span className="code-check-body">
        <span className="code-check-desc">
          {check.description}
          {check.required && <span className="code-check-required">必需</span>}
        </span>
        {check.reason && <span className="code-check-reason">{check.reason}</span>}
      </span>
    </div>
  )
}

function vcsLabel(vcs: CodeProjectInfo['vcs']): string {
  return vcs === 'git' ? 'Git' : vcs === 'none' ? '无版本控制' : '未知'
}

function permissionLabel(permission: CodeProjectInfo['permission']): string {
  return permission === 'granted' ? '已授权' : permission === 'denied' ? '被拒绝' : '未知'
}

export function CodeBlocker({
  root,
  project,
  readiness,
  stateError,
  loading,
  busyAction,
  projects = [],
  busyProject = null,
  onPickRoot,
  onRecheck,
  onTrust,
  onOpenProject,
  onManageProjects
}: Props) {
  const wrapper = (children: React.ReactNode): React.JSX.Element => (
    <div className="code-blocker-wrap">
      <div className="code-blocker">{children}</div>
    </div>
  )

  if (loading && !root && !project && !stateError) {
    return wrapper(
      <>
        <div className="code-loading">
          <span className="code-spinner" aria-hidden="true" />
          正在读取项目状态…
        </div>
      </>
    )
  }

  if (!root || !project) {
    return wrapper(
      <>
        <div className="code-blocker-icon is-muted" aria-hidden="true">
          {'</>'}
        </div>
        <h2>{root ? '项目信息不可用' : '先选择一个项目'}</h2>
        {stateError && <div className="code-blocker-error">{stateError}</div>}
        <p className="code-blocker-desc">
          代码工作台需要一个本地仓库或项目目录。选择项目后，知了会先核对环境和就绪状态，再开放编辑与任务发送。
        </p>
        <div className="code-blocker-actions">
          <button
            className="code-btn code-btn--primary"
            onClick={onPickRoot}
            disabled={busyAction === 'pick'}
          >
            {busyAction === 'pick' ? '正在选择…' : '选择项目目录'}
          </button>
          {root && (
            <button className="code-btn" onClick={onRecheck} disabled={busyAction === 'recheck'}>
              {busyAction === 'recheck' ? '检查中…' : '重新检查'}
            </button>
          )}
        </div>
        {projects.length > 0 && onOpenProject && (
          <div className="code-recent">
            <div className="code-recent-head">
              <h3>最近项目</h3>
              {onManageProjects && (
                <button type="button" className="code-recent-manage" onClick={onManageProjects}>
                  管理项目
                </button>
              )}
            </div>
            <ul className="code-recent-list">
              {projects.slice(0, 6).map((item) => {
                const busyThis = busyProject === `project:${item.root}`
                return (
                  <li key={item.root}>
                    <button
                      type="button"
                      className="code-recent-item"
                      onClick={() => onOpenProject(item.root)}
                      disabled={!item.exists || busyThis}
                      title={item.exists ? `切换到 ${item.root}` : '目录已不存在，请在项目管理中移除'}
                    >
                      <span className="code-recent-tile" aria-hidden="true">
                        {(item.name || '?').slice(0, 1).toUpperCase()}
                      </span>
                      <span className="code-recent-meta">
                        <strong>
                          {item.name}
                          {item.isCurrent && <span className="code-recent-badge">当前</span>}
                          {item.pinned && <span className="code-recent-badge">已固定</span>}
                          {!item.exists && <span className="code-recent-badge is-missing">目录不存在</span>}
                        </strong>
                        <span className="code-recent-path">{item.root}</span>
                      </span>
                      <span className="code-recent-action">
                        {!item.exists ? '不可用' : busyThis ? '打开中…' : '切换'}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
            <p className="code-blocker-hint">直接切换最近打开过的项目；移除项目只清理列表，不会删除磁盘上的文件。</p>
          </div>
        )}
      </>
    )
  }

  const untrusted = !project.trusted
  const preparing = readiness?.state === 'preparing'
  const blocked = readiness?.state === 'blocked'
  const noReadiness = !readiness

  const facts: Array<[string, string]> = [
    ['项目根路径', root],
    ['分支', project.branch ?? '—'],
    ['版本控制', vcsLabel(project.vcs)],
    ['目录权限', permissionLabel(project.permission)],
    ['可写', project.writable ? '是' : '否'],
    [
      '工作区',
      project.isolatedWorktree ? `独立工作树${project.worktree ? ` · ${project.worktree}` : ''}` : '主工作区'
    ]
  ]
  if (project.upstream) facts.push(['上游', project.upstream])
  if (project.note) facts.push(['说明', project.note])
  if (project.allowedCommands?.length) facts.push(['允许命令', project.allowedCommands.join(' · ')])
  if (project.networkAllowed !== undefined) facts.push(['网络', project.networkAllowed ? '允许' : '不允许'])
  if (project.validationAvailable !== undefined) facts.push(['验证方式', project.validationAvailable ? '可用' : '不可用'])
  const toolchains = Object.entries(project.toolchains ?? {})
  if (toolchains.length > 0) {
    facts.push([
      '工具链',
      toolchains
        .map(([name, value]) => `${name}: ${value === true ? '可用' : value === false ? '不可用' : value}`)
        .join(' · ')
    ])
  }

  let icon = '!'
  let iconTone = 'is-warn'
  let title = ''
  let description = ''
  let primary: React.ReactNode = null

  if (untrusted) {
    icon = '⚠'
    iconTone = 'is-danger'
    title = '这个仓库还没有登记为受信任'
    description =
      '未受信任的仓库不会开放编辑、保存或发送代码任务。确认这是你信任的项目后再登记；登记不会替知了授予额外的系统权限。'
    primary = (
      <button
        className="code-btn code-btn--primary"
        onClick={() => onTrust(true)}
        disabled={busyAction === 'trust'}
      >
        {busyAction === 'trust' ? '登记中…' : '登记为受信任仓库'}
      </button>
    )
  } else if (preparing) {
    icon = ''
    iconTone = 'is-warn'
    title = '正在准备代码环境…'
    description = '宿主正在检查工作区、工具链和权限；就绪之前编辑和发送保持锁定。'
    primary = (
      <button className="code-btn" onClick={onRecheck} disabled={busyAction === 'recheck'}>
        {busyAction === 'recheck' ? '检查中…' : '重新检查'}
      </button>
    )
  } else if (noReadiness) {
    icon = '?'
    iconTone = 'is-warn'
    title = '还没有完成就绪检查'
    description = '开工前需要确认这个仓库当前可以读写、工具链可用。点击“重新检查”完成一次就绪检查。'
    primary = (
      <button
        className="code-btn code-btn--primary"
        onClick={onRecheck}
        disabled={busyAction === 'recheck'}
      >
        {busyAction === 'recheck' ? '检查中…' : '重新检查'}
      </button>
    )
  } else if (blocked) {
    icon = '✕'
    iconTone = 'is-danger'
    title = '现在还不能开工'
    description = '就绪检查被阻塞。解决下面的阻断项后，再点击“重新检查”。编辑区与右侧聊天暂时锁定。'
    primary = (
      <button
        className="code-btn code-btn--primary"
        onClick={onRecheck}
        disabled={busyAction === 'recheck'}
      >
        {busyAction === 'recheck' ? '检查中…' : '重新检查'}
      </button>
    )
  } else {
    // 理论上不会走到这里（ready/degraded 会进入编辑区）；保留一张可重试的卡片兜底。
    title = '就绪状态待确认'
    description = readiness?.reason ?? '请重新检查当前项目的就绪状态。'
    primary = (
      <button
        className="code-btn code-btn--primary"
        onClick={onRecheck}
        disabled={busyAction === 'recheck'}
      >
        {busyAction === 'recheck' ? '检查中…' : '重新检查'}
      </button>
    )
  }

  return wrapper(
    <>
      <div className={`code-blocker-icon ${iconTone}`} aria-hidden="true">
        {preparing ? <span className="code-spinner" /> : icon}
      </div>
      <h2>{title}</h2>
      {stateError && <div className="code-blocker-error">{stateError}</div>}
      {readiness?.reason && (
        <div className={`code-blocker-reason${blocked ? '' : ' is-info'}`}>
          {blocked ? (
            readiness.reason
          ) : (
            <>
              <LockIcon size={13} /> {readiness.reason}
            </>
          )}
        </div>
      )}
      <p className="code-blocker-desc">{description}</p>

      <div className="code-blocker-actions">
        {primary}
        {!untrusted && (
          <button
            className="code-btn"
            onClick={onPickRoot}
            disabled={busyAction === 'pick'}
          >
            {busyAction === 'pick' ? '选择中…' : '切换项目'}
          </button>
        )}
        {untrusted && (
          <button
            className="code-btn"
            onClick={onRecheck}
            disabled={busyAction === 'recheck'}
          >
            {busyAction === 'recheck' ? '检查中…' : '重新检查'}
          </button>
        )}
      </div>

      {readiness && readiness.blockers.length > 0 && (
        <div className="code-blocker-section">
          <h3>阻断项</h3>
          {readiness.blockers.map((check) => (
            <CheckRow key={`blocker-${check.id}`} check={check} tone="bad" />
          ))}
        </div>
      )}

      {readiness && readiness.degradations.length > 0 && (
        <div className="code-blocker-section">
          <h3>降级项</h3>
          {readiness.degradations.map((check) => (
            <CheckRow key={`degradation-${check.id}`} check={check} tone="warn" />
          ))}
        </div>
      )}

      {readiness && readiness.checks.length > 0 && (
        <div className="code-blocker-section">
          <h3>检查项</h3>
          {readiness.checks.map((check) => (
            <CheckRow
              key={`check-${check.id}`}
              check={check}
              tone={check.ok ? 'ok' : check.required ? 'bad' : 'warn'}
            />
          ))}
        </div>
      )}

      <div className="code-blocker-section">
        <h3>工作区</h3>
        <div className="code-facts">
          {facts.map(([label, value]) => (
            <div className="code-fact" key={label}>
              <span className="code-fact-label">{label}</span>
              <span className="code-fact-value">{value}</span>
            </div>
          ))}
        </div>
      </div>

      {readiness && (
        <p className="code-blocker-hint">
          就绪状态由宿主检查并持续更新（{new Date(readiness.checkedAt).toLocaleString()}）。只有
          readiness.allowsEditing 为真时，编辑器与任务发送才会开放。
        </p>
      )}
    </>
  )
}
