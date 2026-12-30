import { useEffect, useMemo, useRef } from 'react'
import { CloseIcon } from '../Icons'
import { LockIcon } from './CodeIcons'
import { diffHasChanges, parseUnifiedDiff } from './helpers'

export interface EditorDiffState {
  loading: boolean
  text?: string
  error?: string
  truncated?: boolean
}

export interface EditorTab {
  path: string
  name: string
  content: string
  savedContent: string
  sha256: string
  loading: boolean
  saving?: boolean
  error?: string
  truncated?: boolean
  conflict?: boolean
  view: 'edit' | 'diff'
  diff?: EditorDiffState
}

interface Props {
  tabs: EditorTab[]
  activePath: string | null
  allowsEditing: boolean
  lockReason?: string
  onSelectTab: (path: string) => void
  onCloseTab: (path: string) => void
  onChange: (path: string, content: string) => void
  onSave: (path: string) => void
  onReload: (path: string) => void
  onToggleDiff: (path: string) => void
  onRefreshDiff: (path: string) => void
}

function DiffPane({ diff }: { diff?: EditorDiffState }) {
  if (!diff || diff.loading) {
    return <div className="code-diff-empty">正在生成差异…</div>
  }
  if (diff.error) {
    return <div className="code-diff-error">{diff.error}</div>
  }
  const text = diff.text ?? ''
  const lines = parseUnifiedDiff(text)
  const binary = /Binary files|GIT binary patch/.test(text)
  if (lines.length === 0 || (!diffHasChanges(lines) && !binary)) {
    return <div className="code-diff-empty">没有差异</div>
  }
  return (
    <div className="code-diff" role="region" aria-label="文件差异">
      {diff.truncated && <div className="code-diff-banner">差异过长，已截断显示。</div>}
      {lines.map((line, index) => (
        <div key={index} className={`code-diff-line is-${line.kind}`}>
          <span className="code-diff-no">{line.oldLine ?? ''}</span>
          <span className="code-diff-no">{line.newLine ?? ''}</span>
          <span className="code-diff-sign" aria-hidden="true">
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'context' ? ' ' : ''}
          </span>
          <span className="code-diff-text">{line.text}</span>
        </div>
      ))}
    </div>
  )
}

export function CodeEditor({
  tabs,
  activePath,
  allowsEditing,
  lockReason,
  onSelectTab,
  onCloseTab,
  onChange,
  onSave,
  onReload,
  onToggleDiff,
  onRefreshDiff
}: Props) {
  const active = tabs.find((tab) => tab.path === activePath) ?? tabs[0]
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)

  const content = active?.content ?? ''
  const lineNumbers = useMemo(() => {
    const count = content.split('\n').length
    return Array.from({ length: count }, (_, index) => index + 1)
  }, [content])

  const view = active?.view ?? 'edit'

  useEffect(() => {
    // 切换文件/视图后从顶部开始显示，并同步行号滚动条。
    if (textareaRef.current) textareaRef.current.scrollTop = 0
    if (gutterRef.current) gutterRef.current.scrollTop = 0
  }, [activePath, view])

  if (!active) {
    return (
      <div className="code-editor">
        <div className="code-editor-empty">
          <strong>从左侧文件树打开一个文件</strong>
          <span>查看内容、保存修改，或切换到 diff 逐行看变化。未保存的修改会在标签上标记。</span>
        </div>
      </div>
    )
  }

  const dirty = active.content !== active.savedContent
  const isDiff = active.view === 'diff'
  const saveBlocked = !allowsEditing || active.loading || !!active.saving || active.conflict
  const saveTitle = !allowsEditing
    ? lockReason || '当前就绪状态不允许编辑和保存'
    : active.conflict
      ? '磁盘已被修改，请先重新载入'
      : '保存（⌘S）'

  const handleScroll = (el: HTMLTextAreaElement): void => {
    const gutter = gutterRef.current
    if (gutter) gutter.scrollTop = el.scrollTop
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!saveBlocked) onSave(active.path)
      return
    }
    if (
      event.key === 'Tab' &&
      allowsEditing &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault()
      const el = event.currentTarget
      const start = el.selectionStart
      const end = el.selectionEnd
      const next = active.content.slice(0, start) + '  ' + active.content.slice(end)
      onChange(active.path, next)
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current
        if (ta) {
          ta.selectionStart = start + 2
          ta.selectionEnd = start + 2
        }
      })
    }
  }

  return (
    <div className="code-editor">
      <div className="code-filetabs" role="tablist" aria-label="打开的文件">
        {tabs.map((tab) => {
          const tabDirty = tab.content !== tab.savedContent
          const isActive = tab.path === active.path
          return (
            <div key={tab.path} className={`code-filetab${isActive ? ' is-active' : ''}`}>
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="code-filetab-main"
                title={tab.path}
                onClick={() => onSelectTab(tab.path)}
              >
                <span className="code-filetab-name">{tab.name}</span>
                {tabDirty && <span className="code-dirty-dot" title="有未保存的修改" />}
                {tab.conflict && <span className="code-filetab-conflict">冲突</span>}
              </button>
              <button
                type="button"
                className="code-filetab-close"
                title="关闭文件"
                aria-label={`关闭 ${tab.name}`}
                onClick={() => onCloseTab(tab.path)}
              >
                <CloseIcon size={11} />
              </button>
            </div>
          )
        })}
      </div>

      <div className="code-editor-toolbar">
        <span className="code-editor-path" title={active.path}>
          {active.path}
        </span>
        {dirty && <span className="code-dirty-badge">未保存</span>}
        <span className="code-editor-toolbar-spacer" />
        {isDiff && (
          <button
            type="button"
            className="code-btn code-btn--sm"
            onClick={() => onRefreshDiff(active.path)}
            disabled={!!active.diff?.loading}
            title="重新生成差异"
          >
            刷新
          </button>
        )}
        <button
          type="button"
          className="code-btn code-btn--sm"
          onClick={() => onToggleDiff(active.path)}
          title={isDiff ? '返回编辑' : '查看 diff'}
        >
          {isDiff ? '返回编辑' : '查看 diff'}
        </button>
        <button
          type="button"
          className="code-btn code-btn--sm"
          onClick={() => onReload(active.path)}
          disabled={active.loading || !!active.saving}
          title="重新从磁盘载入（放弃未保存的修改）"
        >
          重新载入
        </button>
        <button
          type="button"
          className="code-btn code-btn--sm code-btn--primary"
          onClick={() => onSave(active.path)}
          disabled={saveBlocked || !dirty}
          title={saveTitle}
        >
          {active.saving ? '保存中…' : '保存'}
        </button>
      </div>

      {active.conflict && (
        <div className="code-editor-banner is-error">
          磁盘已被修改：文件在你打开后被其他进程写入，保存不会覆盖磁盘。请重新载入后再合并你的修改。
          <span className="code-editor-banner-actions">
            <button
              type="button"
              className="code-btn code-btn--sm"
              onClick={() => onReload(active.path)}
              disabled={active.loading}
            >
              重新载入
            </button>
          </span>
        </div>
      )}

      {active.error && !active.conflict && (
        <div className="code-editor-banner is-error">
          {active.error}
          <span className="code-editor-banner-actions">
            <button
              type="button"
              className="code-btn code-btn--sm"
              onClick={() => onReload(active.path)}
              disabled={active.loading}
            >
              重试
            </button>
          </span>
        </div>
      )}

      {!allowsEditing && !active.error && (
        <div className="code-editor-banner is-warn">
          <LockIcon size={13} />
          {lockReason || '当前就绪状态不允许编辑，只能查看。'}
        </div>
      )}

      {active.truncated && (
        <div className="code-editor-banner is-warn">文件过长，内容已截断；保存会以截断后的内容为准，请谨慎编辑。</div>
      )}

      {active.loading && !active.content ? (
        <div className="code-editor-empty">
          <span className="code-spinner" aria-hidden="true" />
          正在读取文件…
        </div>
      ) : isDiff ? (
        <DiffPane diff={active.diff} />
      ) : (
        <div className={`code-editor-body${allowsEditing ? '' : ' is-readonly'}`}>
          <div className="code-editor-gutter" ref={gutterRef} aria-hidden="true">
            {lineNumbers.map((line) => (
              <div className="code-editor-line-no" key={line}>
                {line}
              </div>
            ))}
          </div>
          <textarea
            key={active.path}
            ref={textareaRef}
            className={`code-editor-textarea${allowsEditing ? '' : ' is-readonly'}`}
            value={active.content}
            readOnly={!allowsEditing}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            aria-label={`编辑 ${active.path}`}
            onChange={(event) => onChange(active.path, event.target.value)}
            onScroll={(event) => handleScroll(event.currentTarget)}
            onKeyDown={handleKeyDown}
          />
        </div>
      )}

      <div className="code-editor-status">
        <span>{lineNumbers.length} 行</span>
        <span>{content.length} 字符</span>
        {active.sha256 && <span title="磁盘上该内容的 sha256">sha256 {active.sha256.slice(0, 8)}</span>}
        <span className="code-editor-status-spacer" />
        {active.savedContent !== active.content ? <span>未保存</span> : <span>已同步磁盘</span>}
      </div>
    </div>
  )
}
