import { useEffect, useMemo, useRef, useState } from 'react'
import type { CodeTreeView } from '../../../../shared/code'
import { RefreshIcon } from '../Icons'
import {
  ChevronIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  SearchIcon
} from './CodeIcons'
import {
  basename,
  statusLabel,
  statusLetter,
  treeAncestors,
  treeDirectoryPaths,
  visibleTreeEntries
} from './helpers'

interface Props {
  root?: string
  tree?: CodeTreeView
  activePath: string | null
  loading: boolean
  /** 开工阻断（未受信任 / blocked / preparing）时暂不允许打开文件。 */
  disabled?: boolean
  onOpen: (path: string) => void
  onRefresh?: () => void
  onManageProjects?: () => void
}

function storageKey(root: string): string {
  return `zhiliao.code.tree.collapsed.${root}`
}

function readCollapsed(root: string): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(root))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return null
  }
}

export function CodeFileTree({
  root,
  tree,
  activePath,
  loading,
  disabled,
  onOpen,
  onRefresh,
  onManageProjects
}: Props) {
  const entries = tree?.entries ?? []
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const initializedRef = useRef<string | null>(null)

  // 项目第一次拿到真实文件树时恢复折叠状态；默认全部折叠，避免一打开就被目录淹没。
  useEffect(() => {
    if (!root) {
      initializedRef.current = null
      setCollapsed(new Set())
      return
    }
    if (!tree || tree.root !== root) return
    if (initializedRef.current === root) return
    initializedRef.current = root
    const stored = readCollapsed(root)
    setCollapsed(stored ?? new Set(treeDirectoryPaths(tree.entries)))
    setQuery('')
  }, [root, tree])

  useEffect(() => {
    if (!root || initializedRef.current !== root) return
    try {
      window.localStorage.setItem(storageKey(root), JSON.stringify([...collapsed]))
    } catch {
      /* 本地存储不可用时只是不记忆折叠状态 */
    }
  }, [collapsed, root])

  // 打开的当前文件必须在视野里：自动展开它的祖先目录。
  useEffect(() => {
    if (!activePath) return
    setCollapsed((prev) => {
      const ancestors = treeAncestors(activePath)
      if (!ancestors.some((dir) => prev.has(dir))) return prev
      const next = new Set(prev)
      for (const dir of ancestors) next.delete(dir)
      return next
    })
  }, [activePath])

  const visible = useMemo(
    () => visibleTreeEntries(entries, collapsed, query),
    [entries, collapsed, query]
  )
  const directories = useMemo(() => treeDirectoryPaths(entries), [entries])
  const fileCount = useMemo(() => entries.filter((entry) => entry.kind === 'file').length, [entries])
  const changed = useMemo(
    () => entries.filter((entry) => entry.kind === 'file' && entry.status).length,
    [entries]
  )
  const filtering = query.trim().length > 0
  const projectName = root ? basename(root) : ''

  const toggleDir = (path: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const expandAll = (): void => setCollapsed(new Set())
  const collapseAll = (): void => setCollapsed(new Set(directories))

  return (
    <nav className="code-tree" aria-label="资源管理器">
      <div className="code-explorer-head">
        <span>资源管理器</span>
        <div className="code-explorer-tools">
          <button
            type="button"
            className="code-tree-tool"
            onClick={expandAll}
            disabled={!root || directories.length === 0 || filtering}
            title="展开全部目录"
            aria-label="展开全部目录"
          >
            <ExpandAllIcon />
          </button>
          <button
            type="button"
            className="code-tree-tool"
            onClick={collapseAll}
            disabled={!root || directories.length === 0 || filtering}
            title="折叠全部目录"
            aria-label="折叠全部目录"
          >
            <CollapseAllIcon />
          </button>
          <button
            type="button"
            className="code-tree-tool"
            onClick={onRefresh}
            disabled={!root || !onRefresh}
            title="刷新文件树与 Git 状态"
            aria-label="刷新文件树与 Git 状态"
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </div>

      <button
        type="button"
        className={`code-project-switch${root ? '' : ' is-empty'}`}
        onClick={onManageProjects}
        title={root ? `管理项目 · ${root}` : '选择或管理项目'}
      >
        <span className={`code-project-tile${root ? '' : ' is-empty'}`} aria-hidden="true">
          {root ? projectName.slice(0, 1).toUpperCase() : <FolderOpenIcon size={14} />}
        </span>
        <span className="code-project-switch-text">
          <strong>{root ? projectName : '还没有打开项目'}</strong>
          <small>{root ?? '从最近项目或本地文件夹开始'}</small>
        </span>
        <ChevronIcon size={12} className="code-project-switch-chevron" />
      </button>

      <div className="code-tree-search">
        <SearchIcon size={13} className="code-tree-search-icon" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="筛选文件 · ⌘P 快速打开"
          aria-label="筛选文件"
          spellCheck={false}
        />
        {filtering && (
          <button
            type="button"
            className="code-tree-search-clear"
            onClick={() => setQuery('')}
            title="清除筛选"
            aria-label="清除筛选"
          >
            ×
          </button>
        )}
      </div>
      <div className="code-tree-summary">
        <span>{filtering ? `${visible.length} 个匹配` : `${fileCount} 个文件`}</span>
        {changed > 0 && (
          <span className="code-tree-changed" title={`${changed} 个文件有变更`}>
            {changed} 个变更
          </span>
        )}
      </div>

      <div className="code-tree-list" role={filtering ? 'list' : 'tree'}>
        {!root ? (
          <div className="code-tree-empty">
            <p>还没有打开项目。选择本地文件夹后，这里会显示仓库文件。</p>
            {onManageProjects && (
              <button type="button" className="code-btn code-btn--sm code-btn--primary" onClick={onManageProjects}>
                打开项目
              </button>
            )}
          </div>
        ) : !tree || tree.root !== root ? (
          <div className="code-tree-empty">{loading ? '正在读取文件…' : '暂时没有文件树。'}</div>
        ) : entries.length === 0 ? (
          <div className="code-tree-empty">这个目录里没有可显示的文件。</div>
        ) : visible.length === 0 ? (
          <div className="code-tree-empty">
            {filtering ? `没有匹配「${query.trim()}」的文件。` : '这个目录里没有可显示的文件。'}
          </div>
        ) : (
          visible.map((entry) => {
            const isDirectory = entry.kind === 'directory'
            const paddingLeft = 8 + Math.max(0, entry.depth) * 13
            if (isDirectory) {
              const expanded = !collapsed.has(entry.path)
              return (
                <button
                  key={`dir:${entry.path}`}
                  type="button"
                  role="treeitem"
                  aria-expanded={expanded}
                  className={`code-tree-row code-tree-row--dir${expanded ? ' is-expanded' : ''}`}
                  style={{ paddingLeft }}
                  title={entry.path}
                  onClick={() => toggleDir(entry.path)}
                >
                  <ChevronIcon size={11} className="code-tree-chevron" expanded={expanded} />
                  {expanded ? (
                    <FolderOpenIcon size={14} className="code-tree-icon" />
                  ) : (
                    <FolderIcon size={14} className="code-tree-icon" />
                  )}
                  <span className="code-tree-name">{entry.name}</span>
                  {entry.changedCount ? (
                    <span
                      className={`code-tree-count${entry.status ? ` is-${entry.status}` : ''}`}
                      title={`目录内有 ${entry.changedCount} 个变更文件`}
                    >
                      {entry.changedCount}
                    </span>
                  ) : (
                    entry.status && (
                      <span
                        className={`code-status code-status--${entry.status}`}
                        title={statusLabel(entry.status)}
                      >
                        {statusLetter(entry.status)}
                      </span>
                    )
                  )}
                </button>
              )
            }
            const active = activePath === entry.path
            return (
              <button
                key={`file:${entry.path}`}
                type="button"
                role={filtering ? 'listitem' : 'treeitem'}
                className={`code-tree-row code-tree-row--file${active ? ' is-active' : ''}`}
                style={{ paddingLeft: paddingLeft + (filtering ? 0 : 13) }}
                title={disabled ? '就绪检查通过后才能打开文件' : entry.path}
                disabled={disabled}
                onClick={() => onOpen(entry.path)}
              >
                <FileIcon size={14} className="code-tree-icon" />
                <span className="code-tree-name">{entry.name}</span>
                {entry.status && (
                  <span
                    className={`code-status code-status--${entry.status}`}
                    title={statusLabel(entry.status)}
                  >
                    {statusLetter(entry.status)}
                  </span>
                )}
              </button>
            )
          })
        )}
        {tree?.truncated && (
          <div className="code-tree-truncated">
            文件过多，只显示前 {entries.length} 个；可用筛选查找其它文件。
          </div>
        )}
      </div>
    </nav>
  )
}
