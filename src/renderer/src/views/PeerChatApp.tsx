import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentIdentity, PeerThread } from '../../../shared/agents'
import type { AskRequest, ConfirmRequest } from '../../../shared/agent'
import { Markdown } from '../components/Markdown'

const STATUS_LABEL: Record<string, string> = {
  'pending-confirm': '等待确认',
  queued: '排队中',
  running: '处理中',
  'waiting-user': '等待回复',
  done: '空闲',
  failed: '上一条失败',
  stopped: '已停止'
}

function isActive(thread: PeerThread): boolean {
  return ['pending-confirm', 'queued', 'running', 'waiting-user'].includes(thread.status)
}

function timeText(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/**
 * 智能体之间独立会话窗口：一条共享消息时间线 + 可指定收件人的用户插话。
 * 与某个智能体的日常对话浮层完全分开；停止任务不等于删除对话。
 */
export function PeerChatApp() {
  const [threadId, setThreadId] = useState<string | null>(null)
  const [thread, setThread] = useState<PeerThread | null>(null)
  const [agents, setAgents] = useState<AgentIdentity[]>([])
  const [input, setInput] = useState('')
  const [targetAgentId, setTargetAgentId] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState('')
  const [asks, setAsks] = useState<AskRequest[]>([])
  const [confirms, setConfirms] = useState<ConfirmRequest[]>([])
  const [askDrafts, setAskDrafts] = useState<Record<string, string>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const threadRef = useRef<PeerThread | null>(null)
  threadRef.current = thread

  const load = useCallback(async (id: string) => {
    const next = await window.zhiliao.peerThreadGet(id)
    setThread(next)
    if (!next) setError('这个会话已经不存在了')
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const ctx = await window.zhiliao.agentWindowContext()
        if (!alive) return
        if (!ctx.threadId) {
          setError('这个窗口没有对应的智能体会话')
          return
        }
        setThreadId(ctx.threadId)
        const [next, list] = await Promise.all([
          window.zhiliao.peerThreadGet(ctx.threadId),
          window.zhiliao.agentsList()
        ])
        if (!alive) return
        setThread(next)
        setAgents(list)
        if (!next) setError('这个会话已经不存在了')
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!thread) return
    setTargetAgentId((current) =>
      thread.participantAgentIds.includes(current) ? current : thread.targetAgentId
    )
  }, [thread])

  useEffect(() => {
    if (!threadId) return
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'peer:thread' && evt.thread?.id === threadId) setThread(evt.thread)
      if (evt.type === 'agents:changed' && evt.agents) setAgents(evt.agents)
      if (evt.type === 'agent:ask' || evt.type === 'agent:confirm-request') {
        const current = threadRef.current
        const belongs =
          current &&
          (current.taskId === evt.taskId || current.activeTaskIds?.includes(evt.taskId))
        if (!belongs) return
        if (evt.type === 'agent:ask') {
          setAsks((prev) =>
            prev.some((item) => item.questionId === evt.request.questionId)
              ? prev
              : [...prev, evt.request]
          )
        } else {
          const request = evt.request as ConfirmRequest
          setConfirms((prev) =>
            prev.some((item) => item.callId === request.callId) ? prev : [...prev, request]
          )
        }
      }
      if (evt.type === 'agent:done' || evt.type === 'agent:stopped') {
        setAsks((prev) => prev.filter((item) => item.taskId !== evt.taskId))
        setConfirms((prev) => prev.filter((item) => item.taskId !== evt.taskId))
      }
    })
  }, [threadId])

  const threadTaskKey = thread
    ? [...(thread.activeTaskIds ?? []), thread.taskId ?? ''].join('|')
    : ''
  useEffect(() => {
    if (!threadId || !thread) return
    let alive = true
    const taskIds = new Set(thread.activeTaskIds ?? [])
    if (thread.taskId) taskIds.add(thread.taskId)
    void window.zhiliao.agentPending().then((pending) => {
      if (!alive) return
      setAsks(pending.asks.filter((item) => taskIds.has(item.taskId)))
      setConfirms(pending.confirms.filter((item) => taskIds.has(item.taskId)))
    })
    return () => {
      alive = false
    }
    // threadTaskKey 覆盖 activeTaskIds 与 taskId 变化，避免每个 updatedAt 都重查。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, threadTaskKey])

  useEffect(() => {
    if (thread?.updatedAt) {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    }
  }, [thread?.updatedAt, thread?.messages.length])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        void window.zhiliao.peerChatClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const byId = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents])
  const nameOf = useCallback(
    (id: string): string => {
      if (id === 'user') return '你'
      if (id === 'system') return '系统'
      return byId.get(id)?.name ?? id
    },
    [byId]
  )
  const colorOf = (id: string): string => byId.get(id)?.color || 'var(--accent)'

  const send = async (): Promise<void> => {
    if (!thread || !input.trim() || sending) return
    setSending(true)
    setError('')
    const res = await window.zhiliao.peerChatSend(input.trim(), targetAgentId || thread.targetAgentId)
    setSending(false)
    if (!res.ok) {
      setError(res.error ?? '发送失败')
      return
    }
    setInput('')
    await load(thread.id)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  const newSession = async (): Promise<void> => {
    setError('')
    const res = await window.zhiliao.peerChatNewSession()
    if (!res.ok) {
      setError(res.error ?? '创建新会话失败')
      return
    }
    setNote('已新开一个上下文隔离的会话窗口')
    window.setTimeout(() => setNote(''), 2600)
  }

  const stop = async (): Promise<void> => {
    if (!thread) return
    const res = await window.zhiliao.peerThreadStop(thread.id)
    if (!res.ok) setError(res.error ?? '停止失败')
    else await load(thread.id)
  }

  const decideConfirm = async (request: ConfirmRequest, allow: boolean): Promise<void> => {
    const res = await window.zhiliao.agentConfirm(
      request.callId,
      allow,
      undefined,
      request.taskId
    )
    if (res.ok) setConfirms((prev) => prev.filter((item) => item.callId !== request.callId))
    else setError('这条确认已经失效')
  }

  const answerAsk = async (request: AskRequest, text: string): Promise<void> => {
    const answer = text.trim()
    if (!answer) return
    const res = await window.zhiliao.agentAnswer(request.questionId, answer, request.taskId)
    if (res.ok) {
      setAsks((prev) => prev.filter((item) => item.questionId !== request.questionId))
      setAskDrafts((prev) => {
        const next = { ...prev }
        delete next[request.questionId]
        return next
      })
    } else {
      setError('这条提问已经失效')
    }
  }

  const running = thread ? isActive(thread) : false

  return (
    <div className="peer-chat-shell">
      <header className="peer-chat-head">
        <div className="peer-chat-head-main">
          <div className="peer-chat-title">{thread?.title ?? '智能体会话'}</div>
          <div className="peer-chat-sub">
            {thread
              ? `session ${thread.sessionIndex} · ${thread.participantAgentIds
                  .map((id) => nameOf(id))
                  .join('、')} · ${STATUS_LABEL[thread.status] ?? thread.status}`
              : '正在载入…'}
          </div>
        </div>
        <div className="peer-chat-actions">
          <button
            className="btn btn--ghost btn--sm"
            title="同一对话里另起一个上下文隔离的 session"
            onClick={() => void newSession()}
          >
            新会话
          </button>
          {running && (
            <button className="btn btn--danger btn--sm" onClick={() => void stop()}>
              停止
            </button>
          )}
          <button
            className="peer-chat-close"
            title="关闭窗口"
            aria-label="关闭窗口"
            onClick={() => void window.zhiliao.peerChatClose()}
          >
            ×
          </button>
        </div>
      </header>

      <main className="peer-chat-thread" ref={scrollRef}>
        {!thread && !error && <div className="peer-chat-empty">正在打开会话…</div>}
        {thread && thread.messages.length === 0 && (
          <div className="peer-chat-empty">
            <div>这是一个全新的 session</div>
            <p>它和同对话的其他 session 上下文互相隔离。在下面发一条消息开始。</p>
          </div>
        )}
        {thread?.messages.map((message) => {
          const mine = message.from === 'user'
          const system = message.from === 'system' || message.kind === 'system'
          const name = nameOf(message.from)
          const recipients = (message.recipients ?? []).map((id) => nameOf(id))
          return (
            <div
              key={message.id}
              className={`peer-msg ${
                system ? 'peer-msg--system' : mine ? 'peer-msg--user' : 'peer-msg--agent'
              }`}
            >
              {!system && !mine && (
                <span
                  className="peer-msg-avatar"
                  style={{ backgroundColor: colorOf(message.from) }}
                  aria-hidden="true"
                >
                  {name.slice(0, 1)}
                </span>
              )}
              <div className="peer-msg-main">
                {!system && (
                  <div className="peer-msg-meta">
                    <span>{name}</span>
                    {recipients.length > 0 && (
                      <span className="peer-msg-to">→ {recipients.join('、')}</span>
                    )}
                    <time>{timeText(message.ts)}</time>
                  </div>
                )}
                <div className="peer-msg-bubble">
                  {system ? (
                    <span>{message.text}</span>
                  ) : (
                    <Markdown text={message.text} />
                  )}
                </div>
              </div>
            </div>
          )
        })}
        {confirms.map((request) => (
          <div className="peer-chat-request" key={request.callId}>
            <div className="peer-chat-request-title">需要你确认：{request.title}</div>
            <div className="peer-chat-request-meta">
              {request.tool} · {request.risk}
            </div>
            <div className="peer-chat-request-actions">
              <button
                className="btn btn--primary btn--sm"
                onClick={() => void decideConfirm(request, true)}
              >
                允许
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void decideConfirm(request, false)}
              >
                拒绝
              </button>
            </div>
          </div>
        ))}
        {asks.map((request) => (
          <div className="peer-chat-request" key={request.questionId}>
            <div className="peer-chat-request-title">需要你回答</div>
            <p>{request.question}</p>
            {request.options?.length ? (
              <div className="peer-chat-request-options">
                {request.options.map((option) => (
                  <button
                    key={option}
                    className="chip"
                    onClick={() => void answerAsk(request, option)}
                  >
                    {option}
                  </button>
                ))}
              </div>
            ) : null}
            {request.allowFreeText !== false && (
              <div className="peer-chat-request-actions">
                <input
                  className="input"
                  value={askDrafts[request.questionId] ?? ''}
                  placeholder="输入你的回答"
                  onChange={(event) =>
                    setAskDrafts((prev) => ({
                      ...prev,
                      [request.questionId]: event.target.value
                    }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      void answerAsk(request, askDrafts[request.questionId] ?? '')
                    }
                  }}
                />
                <button
                  className="btn btn--primary btn--sm"
                  onClick={() => void answerAsk(request, askDrafts[request.questionId] ?? '')}
                >
                  回答
                </button>
              </div>
            )}
          </div>
        ))}
        {thread && running && (
          <div className="peer-chat-working">
            <span className="dots">
              <span />
              <span />
              <span />
            </span>
            {nameOf(thread.targetAgentId)} 正在处理…
          </div>
        )}
      </main>

      <footer className="peer-chat-composer">
        {note && <div className="peer-chat-note">{note}</div>}
        {error && <div className="peer-chat-error">{error}</div>}
        {thread && thread.participantAgentIds.length > 1 && (
          <div className="peer-chat-target">
            <span>回给</span>
            <select
              className="select"
              value={targetAgentId}
              onChange={(event) => setTargetAgentId(event.target.value)}
              aria-label="这条消息由谁回复"
            >
              {thread.participantAgentIds.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
            <span className="peer-chat-target-hint">正文里 @ 名字也可以点名其他成员</span>
          </div>
        )}
        <div className="peer-chat-input-row">
          <textarea
            ref={inputRef}
            className="peer-chat-input"
            rows={2}
            value={input}
            placeholder={
              thread && running
                ? '以你的身份插话…（会排队给当前处理中的智能体）'
                : '在会话里说点什么…（Enter 发送，Shift+Enter 换行）'
            }
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <button
            className="btn btn--primary peer-chat-send"
            disabled={!input.trim() || sending}
            onClick={() => void send()}
          >
            {sending ? '发送中…' : '发送'}
          </button>
        </div>
      </footer>
    </div>
  )
}
