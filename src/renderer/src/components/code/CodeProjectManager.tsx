import { useEffect } from 'react'
import type { CodeProjectSummary, TrustedRepoRecord } from '../../../../shared/code'
import { CloseIcon, RefreshIcon } from '../Icons'
import { basename, relativeTime } from './helpers'

interface Props {
  open: boolean
  loading?: boolean
  projects: CodeProjectSummary[]
  trustedRepos: TrustedRepoRecord[]
  currentRoot?: string
  busy: string | null
  onClose: () => void
  onRefresh: () => void
  onOpenProject: (root: string) => void
  onOpenOther: () => void
  onForget: (root: string) => void
  onPin: (root: string, pinned: boolean) => void
  onReveal: (root: string) => void
  onTrust: (root: string, trusted: boolean) => void
}

function ProjectTile({ name }: { name: string }) {
  return (
    <span className="code-project-tile" aria-hidden="true">
      {(name || '?').slice(0, 1).toUpperCase()}
    </span>
  )
}

export function CodeProjectManager({
  open,
  loading,
  projects,
  trustedRepos,
  currentRoot,
  busy,
  onClose,
  onRefresh,
  onOpenProject,
  onOpenOther,
  onForget,
  onPin,
  onReveal,
  onTrust
}: Props) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="code-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="code-modal code-project-modal" role="dialog" aria-modal="true" aria-label="项目管理">
        <div className="code-modal-head">
          <div>
            <h2>项目管理</h2>
            <p>选择要工作的本地项目，管理最近打开和受信任的仓库。</p>
          </div>
          <div className="code-modal-head-actions">
            <button
              type="button"
              className="code-icon-btn"
              onClick={onRefresh}
              disabled={loading}
              title="刷新项目列表"
              aria-label="刷新项目列表"
            >
              <RefreshIcon size={14} />
            </button>
            <button
              type="button"
              className="code-icon-btn"
              onClick={onClose}
              title="关闭"
              aria-label="关闭项目管理"
            >
              <CloseIcon size={15} />
            </button>
          </div>
        </div>

        <div className="code-modal-body">
          <section className="code-project-section">
            <div className="code-project-section-head">
              <h3>最近项目</h3>
              <span>{projects.length}</span>
            </div>
            {loading && projects.length === 0 ? (
              <div className="code-project-empty">正在读取项目列表…</div>
            ) : projects.length === 0 ? (
              <div className="code-project-empty">
                还没有打开过项目。选择本地文件夹后会出现在这里，下次可以直接打开。
              </div>
            ) : (
              <ul className="code-project-list">
                {projects.map((project) => {
                  const current = project.isCurrent || project.root === currentRoot
                  const busyThis = busy === `project:${project.root}`
                  return (
                    <li
                      key={project.root}
                      className={`code-project-item${current ? ' is-current' : ''}${
                        project.exists ? '' : ' is-missing'
                      }`}
                    >
                      <button
                        type="button"
                        className="code-project-open"
                        onClick={() => onOpenProject(project.root)}
                        disabled={!project.exists || busyThis}
                        title={project.exists ? `打开 ${project.root}` : '目录已不存在'}
                      >
                        <ProjectTile name={project.name} />
                        <span className="code-project-meta">
                          <span className="code-project-name-row">
                            <strong>{project.name}</strong>
                            {project.pinned && <span className="code-project-badge">已固定</span>}
                            {current && <span className="code-project-badge is-current">当前</span>}
                            {project.trusted ? (
                              <span className="code-project-badge is-trusted">已信任</span>
                            ) : (
                              <span className="code-project-badge is-untrusted">未信任</span>
                            )}
                            {!project.exists && (
                              <span className="code-project-badge is-missing">目录不存在</span>
                            )}
                          </span>
                          <span className="code-project-path" title={project.root}>
                            {project.root}
                          </span>
                          <span className="code-project-time">
                            {current ? '正在使用' : `最近打开 ${relativeTime(project.lastOpenedAt)}`}
                          </span>
                        </span>
                      </button>
                      <div className="code-project-actions">
                        <button
                          type="button"
                          className="code-project-action"
                          onClick={() => onPin(project.root, !project.pinned)}
                          disabled={!project.exists || busyThis}
                          title={project.pinned ? '取消固定' : '固定到列表顶部'}
                        >
                          {project.pinned ? '取消固定' : '固定'}
                        </button>
                        <button
                          type="button"
                          className="code-project-action"
                          onClick={() => onReveal(project.root)}
                          disabled={!project.exists}
                          title="在 Finder 中打开项目目录"
                        >
                          显示
                        </button>
                        <button
                          type="button"
                          className="code-project-action"
                          onClick={() => onTrust(project.root, !project.trusted)}
                          disabled={!project.exists || busy === `trust:${project.root}`}
                          title={
                            project.trusted
                              ? '取消信任登记后，编辑、保存与发送会被锁定'
                              : '登记为受信任仓库'
                          }
                        >
                          {project.trusted ? '取消信任' : '信任'}
                        </button>
                        <button
                          type="button"
                          className="code-project-action code-project-action--danger"
                          onClick={() => onForget(project.root)}
                          disabled={current || busyThis}
                          title={current ? '当前项目不能从列表移除，请先切换到其它项目' : '从最近列表移除，不删除文件'}
                        >
                          移除
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="code-project-section">
            <div className="code-project-section-head">
              <h3>受信任仓库</h3>
              <span>{trustedRepos.length}</span>
            </div>
            <p className="code-project-hint">
              仓库的 hooks、构建和测试会执行代码，只有明确登记的仓库才能开启代码任务；登记不代表跳过权限确认。点击仓库名称或“切换”即可打开为当前项目。
            </p>
            {trustedRepos.length === 0 ? (
              <div className="code-project-empty">还没有登记任何受信任仓库。</div>
            ) : (
              <ul className="code-trust-list">
                {trustedRepos.map((repo) => {
                  const name = basename(repo.path)
                  const current = currentRoot === repo.path
                  const busyThis = busy === `project:${repo.path}`
                  return (
                    <li
                      key={repo.path}
                      className={`code-trust-item${current ? ' is-current' : ''}`}
                    >
                      <button
                        type="button"
                        className="code-trust-open"
                        onClick={() => onOpenProject(repo.path)}
                        disabled={current || busyThis}
                        title={current ? '当前项目' : `打开并切换到 ${repo.path}`}
                      >
                        <span className="code-trust-mark" aria-hidden="true">
                          {name.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="code-trust-text">
                          <strong>
                            {name}
                            {current && <span className="code-project-badge is-current">当前</span>}
                            {busyThis && <span className="code-project-badge">打开中…</span>}
                          </strong>
                          <span className="code-project-path" title={repo.path}>
                            {repo.path}
                          </span>
                          <span className="code-project-time">
                            登记于 {new Date(repo.trustedAt).toLocaleDateString('zh-CN')}
                          </span>
                        </span>
                      </button>
                      <div className="code-trust-actions">
                        {!current && (
                          <button
                            type="button"
                            className="code-project-action"
                            onClick={() => onOpenProject(repo.path)}
                            disabled={busyThis}
                            title="切换到这个项目"
                          >
                            {busyThis ? '打开中…' : '切换'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="code-project-action"
                          onClick={() => onReveal(repo.path)}
                          title="在 Finder 中打开"
                        >
                          显示
                        </button>
                        <button
                          type="button"
                          className="code-project-action code-project-action--danger"
                          onClick={() => onTrust(repo.path, false)}
                          disabled={busy === `trust:${repo.path}`}
                          title="取消信任登记"
                        >
                          取消信任
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>

        <div className="code-modal-foot">
          <span className="code-project-foot-hint">移除项目只清理列表，不会删除磁盘上的文件。</span>
          <div className="code-modal-foot-actions">
            <button type="button" className="code-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="code-btn code-btn--primary"
              onClick={onOpenOther}
              disabled={busy === 'pick'}
            >
              {busy === 'pick' ? '正在选择…' : '打开其他文件夹…'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
