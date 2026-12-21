import { useCallback, useEffect, useState } from 'react'
import type { ManagedScript } from '../../../shared/scripts'
import { CloseIcon, RefreshIcon, StopIcon } from './Icons'

function statusLabel(script: ManagedScript): string {
  if (script.status === 'running') return '运行中'
  if (script.status === 'exited') return '已结束'
  if (script.status === 'stopped') return '已停止'
  return '失败'
}

function kindLabel(script: ManagedScript): string {
  if (script.kind === 'skill') return 'Skill 脚本'
  if (script.kind === 'custom') return '自定义工具'
  if (script.kind === 'loop') return '循环脚本'
  return '命令'
}

function loopLabel(script: ManagedScript): string {
  const loop = script.loop
  if (!loop) return ''
  const every = loop.everyMs >= 60_000 ? `${Math.round(loop.everyMs / 60_000)} 分钟` : `${Math.round(loop.everyMs / 1000)} 秒`
  const count = loop.maxRuns ? `${loop.runCount}/${loop.maxRuns} 次` : `${loop.runCount} 次`
  return `每 ${every} · 已跑 ${count}`
}

/**
 * 运行控制台：知了启动的每一个命令 / 脚本都在这里。
 * 这是用户「按停止」之外的第二条控制路径，尤其适合停掉单独的循环脚本。
 */
export function ScriptsView({ onClose }: { onClose: () => void }) {
  const [scripts, setScripts] = useState<ManagedScript[]>([])
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      setScripts(await window.zhiliao.scriptsList())
    } catch {
      setNote('读取运行列表失败')
    } finally {
      setRefreshing(false)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'scripts:changed') {
        setScripts(evt.scripts)
        setLoading(false)
      }
    })
    return off
  }, [refresh])

  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(''), 3200)
    return () => window.clearTimeout(timer)
  }, [note])

  const running = scripts.filter((s) => s.status === 'running')
  const recent = scripts.filter((s) => s.status !== 'running').slice(0, 12)

  const stop = (id: string): void => {
    void window.zhiliao.scriptStop(id).then((r) => {
      if (!r.ok) setNote(r.error ?? '停止失败')
    })
  }

  const stopAll = (): void => {
    void window.zhiliao.scriptsStopAll().then((r) => {
      setNote(r.stopped.length ? `已停止 ${r.stopped.length} 个脚本` : '没有运行中的脚本')
    })
  }

  const renderScript = (script: ManagedScript) => (
    <div className="brief-item script-item" key={script.id}>
      <div className="brief-item-main">
        <div className="brief-item-title">
          <span>{script.label}</span>
          <span className={`pill ${script.status === 'running' ? 'pill--warn' : script.status === 'failed' ? 'pill--danger' : 'pill--ok'}`}>
            {statusLabel(script)}
          </span>
          <span className="pill">{kindLabel(script)}</span>
        </div>
        <div className="brief-item-meta">
          {new Date(script.startedAt).toLocaleTimeString()}
          {script.loop ? ` · ${loopLabel(script)}` : ''}
          {script.pid ? ` · PID ${script.pid}` : ''}
          {script.taskId ? ` · 任务 ${script.taskId}` : ''}
          {script.endedAt ? ` · 结束于 ${new Date(script.endedAt).toLocaleTimeString()}` : ''}
        </div>
        {script.error ? <div className="brief-item-reason">{script.error}</div> : null}
        <pre className="script-command">{script.command}</pre>
        {script.outputTail.trim() ? (
          <pre className="script-output">{script.outputTail.trim().slice(-1600)}</pre>
        ) : null}
      </div>
      <div className="brief-item-actions">
        {script.status === 'running' ? (
          <button className="btn btn--danger btn--sm" onClick={() => stop(script.id)}>
            <StopIcon size={13} />
            停止
          </button>
        ) : null}
      </div>
    </div>
  )

  return (
    <div className="briefing inbox">
      <div className="briefing-top">
        <div className="briefing-heading">
          <span>运行中的脚本</span>
          {running.length > 0 ? <span className="pill pill--warn">{running.length} 个运行中</span> : null}
        </div>
        <div className="briefing-top-actions">
          {running.length > 0 ? (
            <button className="btn btn--danger btn--sm" onClick={stopAll}>
              <StopIcon size={13} />
              全部停止
            </button>
          ) : null}
          <button className="icon-btn" title="刷新" onClick={() => void refresh()} disabled={refreshing}>
            <RefreshIcon />
          </button>
          <button className="icon-btn" title="返回对话" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </div>

      <div className="briefing-body">
        {loading ? (
          <div className="briefing-empty">正在读取运行列表…</div>
        ) : (
          <>
            <section className="brief-group">
              <div className="brief-group-title">正在运行 · {running.length}</div>
              {running.length === 0 ? (
                <div className="briefing-empty-line">
                  没有正在运行的命令。知了用 start_script 启动的循环脚本、后台脚本和长命令都会出现在这里。
                </div>
              ) : (
                running.map(renderScript)
              )}
            </section>

            <section className="brief-group">
              <div className="brief-group-title">
                最近结束 · {recent.length}
                {recent.length > 0 ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      void window.zhiliao.scriptsClearFinished().then(() => {
                        void refresh()
                      })
                    }
                  >
                    清空记录
                  </button>
                ) : null}
              </div>
              {recent.length === 0 ? (
                <div className="briefing-empty-line">还没有结束的脚本记录。</div>
              ) : (
                recent.map(renderScript)
              )}
            </section>
          </>
        )}
      </div>
      {note && <div className="toast toast--settings">{note}</div>}
    </div>
  )
}
