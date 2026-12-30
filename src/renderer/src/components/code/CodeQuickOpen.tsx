import { useEffect, useMemo, useRef, useState } from 'react'
import type { CodeTreeEntry } from '../../../../shared/code'
import { FileIcon, SearchIcon } from './CodeIcons'
import { quickOpenMatches, statusLabel, statusLetter } from './helpers'

interface Props {
  open: boolean
  files: CodeTreeEntry[]
  onOpen: (path: string) => void
  onClose: () => void
}

function directoryOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(0, index) : '.'
}

export function CodeQuickOpen({ open, files, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const matches = useMemo(() => {
    return quickOpenMatches(files, query)
  }, [files, query])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setSelected(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    setSelected(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [selected, open])

  if (!open) return null

  const choose = (path: string): void => {
    onOpen(path)
    onClose()
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSelected((value) => (matches.length ? (value + 1) % matches.length : 0))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSelected((value) => (matches.length ? (value - 1 + matches.length) % matches.length : 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const target = matches[selected] ?? matches[0]
      if (target) choose(target.path)
    }
  }

  return (
    <div
      className="code-modal-backdrop code-quickopen-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="code-quickopen" role="dialog" aria-modal="true" aria-label="快速打开文件">
        <div className="code-quickopen-input-row">
          <SearchIcon size={15} className="code-quickopen-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="输入文件名或路径，快速打开文件"
            aria-label="快速打开文件"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="code-quickopen-list" role="listbox" ref={listRef}>
          {matches.length === 0 ? (
            <div className="code-quickopen-empty">
              {files.length === 0 ? '这个项目里还没有可打开的文件。' : `没有匹配「${query.trim()}」的文件。`}
            </div>
          ) : (
            matches.map((entry, index) => (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={index === selected}
                data-index={index}
                className={`code-quickopen-row${index === selected ? ' is-selected' : ''}`}
                onMouseEnter={() => setSelected(index)}
                onClick={() => choose(entry.path)}
              >
                <FileIcon size={14} className="code-quickopen-file-icon" />
                <span className="code-quickopen-name">{entry.name}</span>
                <span className="code-quickopen-path">{directoryOf(entry.path)}</span>
                {entry.status && (
                  <span
                    className={`code-status code-status--${entry.status}`}
                    title={statusLabel(entry.status)}
                  >
                    {statusLetter(entry.status)}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
        <div className="code-quickopen-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>{matches.length} / {files.length} 个文件</span>
        </div>
      </div>
    </div>
  )
}
