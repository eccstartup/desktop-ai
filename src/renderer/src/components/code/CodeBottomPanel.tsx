import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { CodeRunView } from '../../../../shared/code'
import { ChevronIcon, RefreshIcon } from '../Icons'
import { PlayIcon } from './CodeIcons'
import {
  errorText,
  formatDuration,
  relativeToRoot,
  resolveCwd,
  runCommandLine,
  runDuration,
  runExitLabel
} from './helpers'

interface Props {
  root?: string
  runs: CodeRunView[]
  onCancelRun: (runId: string) => void
  onRefresh: () => void
}

interface TermEntry {
  id: string
  command: string
  cwd: string
  at: number
  runId?: string
  /** codeRun 返回时的快照；之后优先用 runs 里的最新记录。 */
  run?: CodeRunView
  note?: string
  error?: string
}

function newId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `term-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export function CodeBottomPanel({ root, runs, onCancelRun, onRefresh }: Props) {
  const [open, setOpen] = useState(true)
  const [tab, setTab] = useState<'agent' | 'terminal'>('agent')
  const [input, setInput] = useState('')
  const [cwd, setCwd] = useState(root ?? '')
  const [history, setHistory] = useState<string[]>([])
  const [histIndex, setHistIndex] = useState<number | null>(null)
  const [entries, setEntries] = useState<TermEntry[]>([])
  const termScrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setCwd((prev) => (prev ? prev : root ?? ''))
  }, [root])

  // codeRun 要等命令结束才返回 run；运行期间先从 state.runs 里按命令 / cwd / 时间
  // 关联出这条用户终端记录，才能实时显示输出与“运行中”状态。
  useEffect(() => {
    setEntries((prev) => {
      const claimed = new Set<string>()
      for (const entry of prev) if (entry.runId) claimed.add(entry.runId)
      const sorted = runs
        .filter((run) => run.source === 'user')
        .slice()
        .sort((a, b) => a.startedAt - b.startedAt)
      let changed = false
      const next = prev.map((entry) => {
        if (entry.runId || entry.error || entry.note) return entry
        const hit = sorted.find(
          (run) =>
            !claimed.has(run.id) &&
            run.command === entry.command &&
            run.cwd === entry.cwd &&
            run.startedAt >= entry.at - 500
        )
        if (!hit) return entry
        claimed.add(hit.id)
        changed = true
        return { ...entry, runId: hit.id }
      })
      return changed ? next : prev
    })
  }, [runs, entries])

  const agentRuns = useMemo(
    () => runs.filter((run) => run.source === 'agent').sort((a, b) => b.startedAt - a.startedAt),
    [runs]
  )

  const runById = useMemo(() => {
    const map = new Map<string, CodeRunView>()
    for (const run of runs) map.set(run.id, run)
    return map
  }, [runs])

  const termSignature = entries
    .map((entry) => {
      const run = entry.runId ? runById.get(entry.runId) ?? entry.run : entry.run
      return `${entry.id}:${run?.running ? 1 : 0}:${run?.stdout.length ?? 0}:${run?.stderr.length ?? 0}:${
        run?.finishedAt ?? 0
      }:${entry.error ?? ''}`
    })
    .join('|')

  useEffect(() => {
    if (tab !== 'terminal' || !open) return
    const el = termScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [termSignature, tab, open])

  const appendEntry = (entry: Omit<TermEntry, 'id' | 'at'>): void => {
    setEntries((prev) => [...prev.slice(-99), { ...entry, id: newId(), at: Date.now() }])
  }

  const submit = async (): Promise<void> => {
    const targetRoot = root
    const cmd = input.trim()
    if (!cmd || !targetRoot) return
    setInput('')
    setHistIndex(null)
    setHistory((prev) => (prev[prev.length - 1] === cmd ? prev : [...prev.slice(-199), cmd]))

    if (cmd === 'clear') {
      setEntries([])
      return
    }

    const cdMatch = /^cd(?:\s+([\s\S]*))?$/.exec(cmd)
    if (cdMatch) {
      const target = cdMatch[1] ?? ''
      const result = resolveCwd(targetRoot, cwd || targetRoot, target)
      if (!result.ok) {
        appendEntry({ command: cmd, cwd: cwd || targetRoot, error: result.error })
        return
      }
      setCwd(result.cwd)
      appendEntry({
        command: cmd,
        cwd: cwd || targetRoot,
        note: `已切换到 ${relativeToRoot(targetRoot, result.cwd)}`
      })
      return
    }

    const entryId = newId()
    const cwdForRun = cwd || targetRoot
    setEntries((prev) => [
      ...prev.slice(-99),
      { id: entryId, command: cmd, cwd: cwdForRun, at: Date.now() }
    ])
    try {
      const result = await window.zhiliao.codeRun({
        root: targetRoot,
        command: cmd,
        cwd: cwdForRun,
        source: 'user'
      })
      setEntries((prev) =>
        prev.map((entry) => {
          if (entry.id !== entryId) return entry
          if (result.ok && result.run) return { ...entry, runId: result.run.id, run: result.run }
          return { ...entry, error: result.error ?? '命令没有启动' }
        })
      )
    } catch (err) {
      setEntries((prev) =>
        prev.map((entry) => (entry.id === entryId ? { ...entry, error: errorText(err) } : entry))
      )
    }
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return
      event.preventDefault()
      void submit()
      return
    }
    if (event.key === 'ArrowUp') {
      if (history.length === 0) return
      event.preventDefault()
      const nextIndex = histIndex === null ? history.length - 1 : Math.max(0, histIndex - 1)
      setHistIndex(nextIndex)
      setInput(history[nextIndex])
      return
    }
    if (event.key === 'ArrowDown') {
      if (histIndex === null) return
      event.preventDefault()
      const nextIndex = histIndex + 1
      if (nextIndex >= history.length) {
        setHistIndex(null)
        setInput('')
      } else {
        setHistIndex(nextIndex)
        setInput(history[nextIndex])
      }
    }
  }

  return (
    <section className={`code-bottom${open ? ' is-open' : ''}`} aria-label="命令与终端">
      <div className="code-bottom-head">
        <button
          type="button"
          className={`code-bottom-tab${tab === 'agent' ? ' is-active' : ''}`}
          onClick={() => {
            setTab('agent')
            setOpen(true)
          }}
        >
          知了的命令
          <span className="code-bottom-count">{agentRuns.length}</span>
        </button>
        <button
          type="button"
          className={`code-bottom-tab${tab === 'terminal' ? ' is-active' : ''}`}
          onClick={() => {
            setTab('terminal')
            setOpen(true)
          }}
        >
          终端
        </button>
        <span className="code-bottom-spacer" />
        <button
          type="button"
          className="code-icon-btn"
          title="刷新运行记录"
          aria-label="刷新运行记录"
          onClick={onRefresh}
        >
          <RefreshIcon size={14} />
        </button>
        <button
          type="button"
          className="code-icon-btn"
          title={open ? '收起面板' : '展开面板'}
          aria-label={open ? '收起面板' : '展开面板'}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronIcon size={15} className={open ? '' : 'code-chevron--closed'} />
        </button>
      </div>

      {open &&
        (tab === 'agent' ? (
          <div className="code-runs">
            {agentRuns.length === 0 ? (
              <div className="code-run-empty">知了还没有运行过命令。</div>
            ) : (
              agentRuns.map((run) => (
                <div className="code-run" key={run.id}>
                  <div className="code-run-head">
                    <span className="code-run-cmd">
                      <span className="code-term-prompt">$</span> {runCommandLine(run)}
                    </span>
                    <span
                      className={`code-run-state ${
                        run.running
                          ? 'is-running'
                          : run.blocked
                            ? 'is-blocked'
                            : run.exitCode === 0
                              ? 'is-ok'
                              : 'is-fail'
                      }`}
                    >
                      {runExitLabel(run)}
                    </span>
                    {run.running && (
                      <button
                        type="button"
                        className="code-btn code-btn--sm code-btn--danger"
                        onClick={() => onCancelRun(run.id)}
                        title="取消这次运行"
                      >
                        取消
                      </button>
                    )}
                  </div>
                  <div className="code-run-meta" title={run.cwd}>
                    {relativeToRoot(root ?? '', run.cwd)} · {formatDuration(runDuration(run))} · 知了执行
                  </div>
                  {run.stdout && <pre className="code-run-output">{run.stdout}</pre>}
                  {run.stderr && <pre className="code-run-output code-run-stderr">{run.stderr}</pre>}
                  {run.error && !run.stderr && <div className="code-run-error">{run.error}</div>}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="code-terminal">
            <div className="code-term-scroll" ref={termScrollRef}>
              {entries.length === 0 && (
                <div className="code-term-hint">
                  这是你自己的终端，命令在当前项目中运行。支持 <code>cd</code> 切换目录、
                  <code>clear</code> 清屏，以及 ↑ / ↓ 浏览历史。
                </div>
              )}
              {entries.map((entry) => {
                const run = entry.runId ? runById.get(entry.runId) ?? entry.run : entry.run
                const label = run ? runExitLabel(run) : null
                return (
                  <div className="code-term-entry" key={entry.id}>
                    <div className="code-term-cmd">
                      <span className="code-term-prompt">$</span>
                      {entry.command}
                    </div>
                    {entry.note && <div className="code-term-note">{entry.note}</div>}
                    {run && (
                      <>
                        <div className="code-term-meta" title={run.cwd}>
                          {relativeToRoot(root ?? '', run.cwd)} · {label}
                          {runDuration(run) > 0 ? ` · ${formatDuration(runDuration(run))}` : ''}
                        </div>
                        {run.running && (
                          <div className="code-term-running">
                            运行中…
                            <button
                              type="button"
                              className="code-btn code-btn--sm code-btn--danger"
                              onClick={() => onCancelRun(run.id)}
                              title="取消这次运行"
                            >
                              取消
                            </button>
                          </div>
                        )}
                        {run.stdout && <pre className="code-term-output">{run.stdout}</pre>}
                        {run.stderr && (
                          <pre className="code-term-output code-term-stderr">{run.stderr}</pre>
                        )}
                        {run.error && !run.stderr && (
                          <div className="code-term-error">{run.error}</div>
                        )}
                        {run.blocked && (
                          <div className="code-term-error">
                            {run.error || '命令被拒绝：当前就绪状态不允许运行。'}
                          </div>
                        )}
                      </>
                    )}
                    {!run && entry.error && <div className="code-term-error">{entry.error}</div>}
                  </div>
                )
              })}
            </div>
            <div className="code-term-input-row">
              <span
                className="code-term-prompt-label"
                title={cwd || root}
              >
                {root ? relativeToRoot(root, cwd || root) : '—'}
              </span>
              <input
                className="code-term-input"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={onInputKeyDown}
                placeholder={root ? '输入命令，Enter 运行；支持 cd / clear' : '打开项目后可运行命令'}
                disabled={!root}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                aria-label="终端命令"
              />
              <button
                type="button"
                className="code-btn code-btn--sm code-btn--primary code-term-run-btn"
                onClick={() => void submit()}
                disabled={!root || !input.trim()}
                title="运行命令"
              >
                <PlayIcon size={11} /> 运行
              </button>
            </div>
          </div>
        ))}
    </section>
  )
}
