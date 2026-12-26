import { useCallback, useEffect, useState } from 'react'
import type { MeetingSessionView } from '../../../../shared/meeting'

interface Props {
  onNote: (text: string) => void
}

function fmtTime(ts?: number): string {
  if (!ts) return '-'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

/**
 * 会议会话（阶段 5 特权能力宿主验证）：由宿主领域服务持有的长会话。
 * 这里只展示转写文本；原始系统音频不进入事件流，也不会暴露给普通插件 / 智能体。
 */
export function MeetingSection({ onNote }: Props) {
  const [sessions, setSessions] = useState<MeetingSessionView[]>([])
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([])
  const [title, setTitle] = useState('会议记录')
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [speaker, setSpeaker] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    void window.zhiliao
      .meetingList()
      .then((list) => setSessions(list))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    void window.zhiliao
      .agentsList()
      .then((list) => setAgents(list.map((agent) => ({ id: agent.id, name: agent.name }))))
      .catch(() => undefined)
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'meeting:changed') refresh()
    })
  }, [refresh])

  const selected = sessions.find((session) => session.id === selectedId) ?? sessions[0]

  const start = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const res = await window.zhiliao.meetingStart({
        title: title.trim() || '会议记录',
        allowedAgentIds
      })
      if (!res.ok || !res.session) {
        onNote(res.error ?? '会议会话启动失败')
        return
      }
      setSelectedId(res.session.id)
      refresh()
      onNote('会议会话已开始（仅保存在本机）')
    } finally {
      setBusy(false)
    }
  }

  const act = async (
    fn: (id: string) => Promise<{ ok: boolean; error?: string }>,
    okText: string
  ): Promise<void> => {
    if (busy || !selected) return
    setBusy(true)
    try {
      const res = await fn(selected.id)
      if (!res.ok) onNote(res.error ?? '操作失败')
      else onNote(okText)
      refresh()
    } finally {
      setBusy(false)
    }
  }

  const append = async (): Promise<void> => {
    if (busy || !selected) return
    const content = text.trim()
    if (!content) return
    setBusy(true)
    try {
      const res = await window.zhiliao.meetingAppendTranscript(selected.id, {
        text: content,
        ...(speaker.trim() ? { speaker: speaker.trim() } : {})
      })
      if (!res.ok) {
        onNote(res.error ?? '写入转写失败')
        return
      }
      setText('')
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sec">
      <h2>会议会话（特权能力宿主）</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">开始一个会议记录会话</div>
          <div className="row-desc">
            会议会话是主进程宿主领域服务持有的长会话：只通过事件流提供转写文本，不向普通插件暴露原始系统音频。
            只有这里勾选的智能体能读取这次会话的转写；会话记录只写入本机。
          </div>
          <div>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="会议标题"
              style={{ minWidth: 280 }}
            />{' '}
            <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void start()}>
              开始会议
            </button>
          </div>
          <div className="row-desc">
            {agents.length === 0
              ? '（没有可选智能体）'
              : agents.map((agent) => (
                  <label key={agent.id} style={{ marginRight: 12 }}>
                    <input
                      type="checkbox"
                      checked={allowedAgentIds.includes(agent.id)}
                      onChange={(event) =>
                        setAllowedAgentIds((current) =>
                          event.target.checked
                            ? [...current, agent.id]
                            : current.filter((id) => id !== agent.id)
                        )
                      }
                    />{' '}
                    {agent.name}
                  </label>
                ))}
          </div>
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">会议会话（{sessions.length}）</div>
            <div className="row-desc" style={{ maxHeight: 140, overflowY: 'auto' }}>
              {sessions.map((session) => (
                <div key={session.id}>
                  <label>
                    <input
                      type="radio"
                      name="meeting-session"
                      checked={selected?.id === session.id}
                      onChange={() => setSelectedId(session.id)}
                    />{' '}
                    {fmtTime(session.createdAt)} · {session.title} · {session.state} · 转写{' '}
                    {session.transcript.length} 段
                    {session.error ? ` · ${session.error}` : ''}
                  </label>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {selected && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              {selected.title} · {selected.state}
              {selected.endedAt ? ` · 结束于 ${fmtTime(selected.endedAt)}` : ''}
            </div>
            <div>
              <button
                className="btn btn--ghost btn--sm"
                disabled={busy || selected.state !== 'live'}
                onClick={() => void act((id) => window.zhiliao.meetingPause(id), '已暂停会议会话')}
              >
                暂停
              </button>
              <button
                className="btn btn--ghost btn--sm"
                disabled={busy || selected.state !== 'paused'}
                onClick={() => void act((id) => window.zhiliao.meetingResume(id), '已继续会议会话')}
              >
                继续
              </button>
              <button
                className="btn btn--ghost btn--sm"
                disabled={busy || selected.state === 'ended' || selected.state === 'failed'}
                onClick={() => void act((id) => window.zhiliao.meetingStop(id), '已结束会议会话')}
              >
                结束
              </button>
            </div>
            <div className="row-desc" style={{ maxHeight: 200, overflowY: 'auto' }}>
              {selected.transcript.length === 0
                ? '还没有转写文本。'
                : selected.transcript.map((line) => (
                    <div key={line.id}>
                      #{line.seq} {line.speaker ? `${line.speaker}: ` : ''}
                      {line.text}
                    </div>
                  ))}
            </div>
            {selected.state === 'live' || selected.state === 'paused' ? (
              <div>
                <input
                  value={speaker}
                  onChange={(event) => setSpeaker(event.target.value)}
                  placeholder="发言人（可选）"
                  style={{ width: 140 }}
                />{' '}
                <input
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="粘贴 / 填写一段转写文本"
                  style={{ minWidth: 320 }}
                />{' '}
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={busy || !text.trim()}
                  onClick={() => void append()}
                >
                  追加转写
                </button>
              </div>
            ) : (
              <div className="row-desc">会话已结束；转写历史仍只在本机保留。</div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
