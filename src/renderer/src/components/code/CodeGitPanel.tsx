import { useEffect, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type {
  CodeGitAction,
  CodeGitActionResult,
  CodeGitChange,
  CodeGitView
} from '../../../../shared/code'
import { RefreshIcon } from '../Icons'
import { errorText, statusLetter, statusLabel } from './helpers'

export interface GitActionPayload {
  action: CodeGitAction
  paths?: string[]
  message?: string
  remote?: string
  branch?: string
}

interface Props {
  root?: string
  git?: CodeGitView
  canMutate: boolean
  lockReason?: string
  onRefresh: () => void
  onAction: (input: GitActionPayload) => Promise<CodeGitActionResult>
}

interface Group {
  key: 'staged' | 'unstaged' | 'untracked' | 'conflicted'
  title: string
  changes: CodeGitChange[]
}

export function CodeGitPanel({ root, git, canMutate, lockReason, onRefresh, onAction }: Props) {
  const [message, setMessage] = useState('')
  const [remote, setRemote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  const remotes = git?.remotes ?? []
  const remoteNames = remotes.map((item) => item.name).join(',')

  useEffect(() => {
    const names = remoteNames ? remoteNames.split(',') : []
    if (names.length === 0) {
      setRemote((prev) => (prev ? '' : prev))
      return
    }
    setRemote((prev) => {
      if (prev && names.includes(prev)) return prev
      return names.includes('origin') ? 'origin' : names[0]
    })
  }, [remoteNames])

  const run = async (label: string, input: GitActionPayload): Promise<boolean> => {
    if (busy || !root) return false
    setBusy(label)
    try {
      const result = await onAction(input)
      if (result.ok) {
        setFeedback({ ok: true, text: result.output?.trim() || `${label}完成` })
        return true
      }
      setFeedback({ ok: false, text: result.error || result.output?.trim() || `${label}失败` })
      return false
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err) })
      return false
    } finally {
      setBusy(null)
    }
  }

  if (!git) {
    return (
      <div className="code-git">
        <div className="code-git-head">
          <span className="code-git-branch">Git</span>
          <span className="code-git-spacer" />
          <button type="button" className="code-btn code-btn--sm" onClick={onRefresh}>
            <RefreshIcon size={13} /> 刷新
          </button>
        </div>
        <div className="code-git-empty">
          {root ? '还没有读取到 Git 状态。' : '打开项目后可以查看 Git 状态。'}
        </div>
      </div>
    )
  }

  const status = git.status
  const locked = !canMutate || busy !== null
  const lockTitle = lockReason || '当前就绪状态不允许修改 Git'

  if (!status.ok) {
    return (
      <div className="code-git">
        <div className="code-git-head">
          <span className="code-git-branch">Git</span>
          <span className="code-git-spacer" />
          <button type="button" className="code-btn code-btn--sm" onClick={onRefresh}>
            <RefreshIcon size={13} /> 刷新
          </button>
        </div>
        <div className="code-git-feedback is-error">
          {status.error || 'Git 不可用：这个项目可能不在 Git 仓库中。'}
        </div>
      </div>
    )
  }

  const groups: Group[] = [
    { key: 'staged', title: '已暂存', changes: status.staged },
    { key: 'unstaged', title: '未暂存', changes: status.unstaged },
    { key: 'untracked', title: '未跟踪', changes: status.untracked },
    { key: 'conflicted', title: '冲突', changes: status.conflicted }
  ]

  const discardPaths = (paths: string[], preview?: string): void => {
    if (paths.length === 0 || locked) return
    const name = preview ?? (paths.length === 1 ? paths[0] : `${paths.length} 个文件`)
    if (!window.confirm(`丢弃 ${name} 的未提交修改？此操作不可恢复。`)) return
    void run('丢弃修改', { action: 'discard', paths })
  }

  const stage = (paths: string[]): void => {
    if (paths.length === 0 || locked) return
    void run('暂存', { action: 'stage', paths })
  }

  const unstage = (paths: string[]): void => {
    if (paths.length === 0 || locked) return
    void run('取消暂存', { action: 'unstage', paths })
  }

  const commit = async (): Promise<void> => {
    const text = message.trim()
    if (!text || status.staged.length === 0 || locked) return
    const ok = await run('提交', { action: 'commit', message: text })
    if (ok) setMessage('')
  }

  const push = (): void => {
    if (!git.pushable || locked) return
    void run('推送', { action: 'push', remote: remote || undefined, branch: status.branch })
  }

  const pull = (): void => {
    if (locked) return
    void run('拉取', { action: 'pull', remote: remote || undefined, branch: status.branch })
  }

  const onCommitKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void commit()
    }
  }

  return (
    <div className="code-git">
      <div className="code-git-head">
        <span className="code-git-branch" title={status.branch ? `当前分支 ${status.branch}` : '当前分支'}>
          分支 {status.branch ?? '—'}
        </span>
        {status.upstream && (
          <span className="code-chip" title={`上游 ${status.upstream}`}>
            上游 {status.upstream}
          </span>
        )}
        {status.ahead > 0 && (
          <span className="code-git-sync is-ahead" title={`领先上游 ${status.ahead} 个提交`}>
            ↑ {status.ahead}
          </span>
        )}
        {status.behind > 0 && (
          <span className="code-git-sync is-behind" title={`落后上游 ${status.behind} 个提交`}>
            ↓ {status.behind}
          </span>
        )}
        {status.ahead === 0 && status.behind === 0 && status.upstream && (
          <span className="code-chip">已与上游同步</span>
        )}
        <span className="code-git-spacer" />
        {remotes.length > 1 && (
          <select
            className="code-git-remote-select"
            title="推送 / 拉取使用的远端"
            aria-label="远端"
            value={remote}
            onChange={(event) => setRemote(event.target.value)}
          >
            {remotes.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="code-btn code-btn--sm"
          onClick={onRefresh}
          disabled={busy !== null}
          title="刷新 Git 状态"
        >
          <RefreshIcon size={13} /> 刷新
        </button>
        <button
          type="button"
          className="code-btn code-btn--sm"
          onClick={pull}
          disabled={locked}
          title={canMutate ? '从远端拉取当前分支' : lockTitle}
        >
          {busy === '拉取' ? '拉取中…' : '拉取'}
        </button>
        <button
          type="button"
          className="code-btn code-btn--sm code-btn--primary"
          onClick={push}
          disabled={locked || !git.pushable}
          title={!canMutate ? lockTitle : git.pushable ? '推送当前分支到远端' : git.pushReason || '当前不能推送'}
        >
          {busy === '推送' ? '推送中…' : '推送'}
        </button>
      </div>

      {!git.pushable && git.pushReason && (
        <div className="code-git-push-reason">不能推送：{git.pushReason}</div>
      )}
      <div className="code-git-remotes">
        {remotes.length > 0
          ? `远端：${remotes.map((item) => `${item.name} → ${item.url}`).join(' · ')}`
          : '没有配置远端。'}
      </div>
      {!canMutate && (
        <div className="code-git-locked">
          {lockTitle}（Git 操作已锁定，仅可查看）
        </div>
      )}

      {feedback && (
        <div className={`code-git-feedback${feedback.ok ? '' : ' is-error'}`} role="status">
          {feedback.text}
        </div>
      )}

      <div className="code-git-groups">
        {groups.map((group) => {
          const paths = group.changes.map((change) => change.path)
          return (
            <div className="code-git-group" key={group.key}>
              <div className="code-git-group-head">
                <span>{group.title}</span>
                <span className="code-git-count">{group.changes.length}</span>
                <span className="code-git-group-actions">
                  {group.key === 'staged' && group.changes.length > 0 && (
                    <button
                      type="button"
                      className="code-btn code-btn--sm"
                      disabled={locked}
                      title={canMutate ? '全部取消暂存' : lockTitle}
                      onClick={() => unstage(paths)}
                    >
                      全部取消暂存
                    </button>
                  )}
                  {(group.key === 'unstaged' || group.key === 'untracked') && group.changes.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="code-btn code-btn--sm"
                        disabled={locked}
                        title={canMutate ? '全部暂存' : lockTitle}
                        onClick={() => stage(paths)}
                      >
                        全部暂存
                      </button>
                      <button
                        type="button"
                        className="code-btn code-btn--sm code-btn--danger"
                        disabled={locked}
                        title={canMutate ? '全部丢弃' : lockTitle}
                        onClick={() => discardPaths(paths)}
                      >
                        全部丢弃
                      </button>
                    </>
                  )}
                </span>
              </div>
              {group.changes.length === 0 ? (
                <div className="code-git-empty">无</div>
              ) : (
                group.changes.map((change) => {
                  const title = `${statusLabel(change.status)}${change.code ? `（${change.code}）` : ''}`
                  return (
                    <div className="code-git-row" key={`${group.key}:${change.path}`}>
                      <span className={`code-status code-status--${change.status}`} title={title}>
                        {statusLetter(change.status)}
                      </span>
                      <span className="code-git-row-path" title={change.path}>
                        {change.path}
                      </span>
                      <span className="code-git-row-actions">
                        {group.key === 'staged' && (
                          <button
                            type="button"
                            className="code-btn code-btn--sm"
                            disabled={locked}
                            title={canMutate ? '取消暂存该文件' : lockTitle}
                            onClick={() => unstage([change.path])}
                          >
                            取消暂存
                          </button>
                        )}
                        {(group.key === 'unstaged' || group.key === 'untracked' || group.key === 'conflicted') && (
                          <button
                            type="button"
                            className="code-btn code-btn--sm"
                            disabled={locked}
                            title={canMutate ? '暂存该文件' : lockTitle}
                            onClick={() => stage([change.path])}
                          >
                            暂存
                          </button>
                        )}
                        {(group.key === 'unstaged' || group.key === 'untracked' || group.key === 'conflicted') && (
                          <button
                            type="button"
                            className="code-btn code-btn--sm code-btn--danger"
                            disabled={locked}
                            title={canMutate ? '丢弃该文件的未提交修改' : lockTitle}
                            onClick={() => discardPaths([change.path])}
                          >
                            丢弃
                          </button>
                        )}
                      </span>
                    </div>
                  )
                })
              )}
            </div>
          )
        })}
      </div>

      <div className="code-git-commit">
        <textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={onCommitKeyDown}
          placeholder="提交说明（Commit message），⌘/Ctrl+Enter 提交"
          rows={3}
          disabled={!canMutate}
          aria-label="提交说明"
        />
        <div className="code-git-commit-row">
          <span>
            {status.staged.length > 0
              ? `已暂存 ${status.staged.length} 个文件`
              : '还没有暂存文件；先暂存要提交的改动。'}
          </span>
          <button
            type="button"
            className="code-btn code-btn--primary"
            onClick={() => void commit()}
            disabled={locked || !message.trim() || status.staged.length === 0}
            title={
              !canMutate
                ? lockTitle
                : status.staged.length === 0
                  ? '没有已暂存的改动'
                  : !message.trim()
                    ? '请填写提交说明'
                    : '提交已暂存的改动'
            }
          >
            {busy === '提交' ? '提交中…' : '提交'}
          </button>
        </div>
      </div>

      <div className="code-git-section-title">提交历史</div>
      <div className="code-git-commits">
        {git.commits.length === 0 ? (
          <div className="code-git-empty">还没有提交记录。</div>
        ) : (
          git.commits.map((item) => (
            <div className="code-git-commit-item" key={item.hash} title={item.hash}>
              <span className="code-git-commit-hash">{item.shortHash || item.hash.slice(0, 7)}</span>
              <span className="code-git-commit-subject">{item.subject}</span>
              <span className="code-git-commit-meta">
                {item.author}
                {item.author && item.date ? ' · ' : ''}
                {item.date}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
