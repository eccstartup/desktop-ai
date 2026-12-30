import type { CodeTreeView } from '../../../../shared/code'
import { FileIcon, FolderIcon } from './CodeIcons'
import { statusLabel, statusLetter } from './helpers'

interface Props {
  root?: string
  tree?: CodeTreeView
  activePath: string | null
  loading: boolean
  /** 开工阻断（未受信任 / blocked / preparing）时暂不允许打开文件。 */
  disabled?: boolean
  onOpen: (path: string) => void
}

export function CodeFileTree({ root, tree, activePath, loading, disabled, onOpen }: Props) {
  const entries = tree?.entries ?? []
  const changed = entries.filter((entry) => entry.status).length

  return (
    <nav className="code-tree" aria-label="文件树">
      <div className="code-tree-head">
        <span>文件</span>
        {changed > 0 && (
          <span className="code-tree-changed" title={`${changed} 个文件有变更`}>
            {changed} 个变更
          </span>
        )}
      </div>
      <div className="code-tree-list">
        {!root ? (
          <div className="code-tree-empty">还没有打开项目。选择项目目录后，这里会显示仓库文件。</div>
        ) : !tree ? (
          <div className="code-tree-empty">{loading ? '正在读取文件…' : '暂时没有文件树。'}</div>
        ) : entries.length === 0 ? (
          <div className="code-tree-empty">这个目录里没有可显示的文件。</div>
        ) : (
          entries.map((entry) => {
            const isDirectory = entry.kind === 'directory'
            const paddingLeft = 10 + Math.max(0, entry.depth) * 14
            if (isDirectory) {
              return (
                <div
                  key={`dir:${entry.path}`}
                  className="code-tree-row code-tree-row--dir"
                  style={{ paddingLeft }}
                  title={entry.path}
                >
                  <FolderIcon size={14} className="code-tree-icon" />
                  <span className="code-tree-name">{entry.name}</span>
                  {entry.status && (
                    <span
                      className={`code-status code-status--${entry.status}`}
                      title={statusLabel(entry.status)}
                    >
                      {statusLetter(entry.status)}
                    </span>
                  )}
                </div>
              )
            }
            const active = activePath === entry.path
            return (
              <button
                key={`file:${entry.path}`}
                type="button"
                className={`code-tree-row code-tree-row--file${active ? ' is-active' : ''}`}
                style={{ paddingLeft }}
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
        {tree?.truncated && <div className="code-tree-truncated">文件树过长，已截断显示。</div>}
      </div>
    </nav>
  )
}
