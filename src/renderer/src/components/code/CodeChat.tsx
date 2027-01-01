import { useEffect, useRef, useState } from 'react'
import type { AppEvent } from '../../../../shared/api'
import type { CodeIntentMode, CodeSessionView } from '../../../../shared/code'
import { SendIcon, StopIcon } from '../Icons'
import { AgentToolTimeline, type AgentToolStep } from '../AgentToolTimeline'
import { errorText, isTerminalTaskStatus } from './helpers'

interface Props {
  root?: string
  sessionId?: string
  agentId?: string
  mode?: CodeIntentMode
  initialMessages: CodeSessionView['messages']
  initialTaskId?: string
  initialTaskStatus?: string
  canSend: boolean
  disabledReason?: string
  collapsed: boolean
  onToggle: () => void
  onSessionId: (id: string) => void
}

type ToolEntry = AgentToolStep

interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  at: number
  pending?: boolean
  error?: string
  /** 正在流式接收的本轮回复，会被 agent:* 事件增量更新。 */
  live?: boolean
  tools?: ToolEntry[]
}

function newId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export function CodeChat({
  root,
  sessionId,
  agentId,
  mode,
  initialMessages,
  initialTaskId,
  initialTaskStatus,
  canSend,
  disabledReason,
  collapsed,
  onToggle,
  onSessionId
}: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    initialMessages
      .filter((item) => item.role === 'user' || item.text.trim() || item.error)
      .map((item) => ({ id: item.id, role: item.role, text: item.text, at: item.at, error: item.error }))
  )
  const [input, setInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [queued, setQueued] = useState(false)
  const [stopping, setStopping] = useState(false)
  /** 已交给当前任务、还没生效的插话 / 排队；设置决定默认行为。 */
  const [pendingInstructions, setPendingInstructions] = useState<
    Array<{ id: string; text: string; mode: 'steer' | 'followup' }>
  >([])
  /** 设置里统一配置的繁忙发送行为，仅用于界面提示；真正发送时再看最新设置。 */
  const [busyFollow, setBusyFollow] = useState(false)

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .getSettings()
      .then((settings) => {
        if (alive) setBusyFollow(settings.agent?.busySend === 'queue')
      })
      .catch(() => undefined)
    const off = window.zhiliao.onEvent((event) => {
      if (event.type === 'settings:changed' && event.settings) {
        setBusyFollow(event.settings.agent?.busySend === 'queue')
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const listRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const taskIdRef = useRef<string | null>(null)
  const awaitingTaskRef = useRef(false)
  const pendingGoalRef = useRef<string | null>(null)
  /** 已经在本窗口结束的任务，防止迟到的 session.taskId 再次把它接成“运行中”。 */
  const finishedTaskRef = useRef<Set<string>>(new Set())

  // 把 codeState.session.messages 合并进来：已存在的按 id / 角色+文本去重，避免刷新时重复或覆盖本地流。
  useEffect(() => {
    if (initialMessages.length === 0) return
    setMessages((prev) => {
      if (prev.length === 0) {
        return initialMessages
          .filter((item) => item.role === 'user' || item.text.trim() || item.error)
          .map((item) => ({ id: item.id, role: item.role, text: item.text, at: item.at, error: item.error }))
      }
      // 本地正在流式接收本轮回复时不要插入宿主持久化的同一轮消息，避免重复。
      if (prev.some((item) => item.live)) return prev
      const ids = new Set(prev.map((item) => item.id))
      const texts = new Set(
        prev.filter((item) => !item.live).map((item) => `${item.role}\u0000${item.text.trim()}`)
      )
      const assistantTexts = prev
        .filter((item) => !item.live && item.role === 'assistant')
        .map((item) => item.text.trim())
        .filter(Boolean)
      const extra: ChatMessage[] = []
      for (const item of initialMessages) {
        if (ids.has(item.id)) continue
        if (!item.text.trim() && !item.error) continue
        if (texts.has(`${item.role}\u0000${item.text.trim()}`)) continue
        // 持久化的最终结果可能已经包含在本地流式文本里，避免重复显示。
        if (
          item.role === 'assistant' &&
          assistantTexts.some((text) => text.includes(item.text.trim()))
        ) {
          continue
        }
        extra.push({ id: item.id, role: item.role, text: item.text, at: item.at, error: item.error })
      }
      return extra.length > 0 ? [...prev, ...extra] : prev
    })
  }, [initialMessages])

  // 重新打开窗口时，如果宿主里的任务仍在运行，接上停止按钮。
  useEffect(() => {
    if (!initialTaskId || taskIdRef.current) return
    if (finishedTaskRef.current.has(initialTaskId)) return
    const status = (initialTaskStatus ?? '').toLowerCase()
    if (!status || isTerminalTaskStatus(status)) return
    taskIdRef.current = initialTaskId
    setTaskId(initialTaskId)
    setQueued(status === 'queued')
  }, [initialTaskId, initialTaskStatus])

  useEffect(() => {
    const touchLive = (patch: (turn: ChatMessage) => ChatMessage): void => {
      setMessages((prev) => {
        let index = -1
        for (let i = prev.length - 1; i >= 0; i -= 1) {
          if (prev[i].live) {
            index = i
            break
          }
        }
        if (index < 0) {
          const blank: ChatMessage = {
            id: newId(),
            role: 'assistant',
            text: '',
            at: Date.now(),
            pending: true,
            live: true,
            tools: []
          }
          return [...prev, patch(blank)]
        }
        const next = prev.slice()
        next[index] = patch(next[index])
        return next
      })
    }

    const applyFinal = (
      turn: ChatMessage,
      status: string,
      summary: string | undefined,
      error: string | undefined,
      stopped: boolean
    ): ChatMessage => {
      const statusKey = (status ?? '').toLowerCase()
      const streamed = turn.text.trim()
      const summaryText = (summary ?? '').trim()
      let text = streamed
      let messageError = error
      const failed =
        stopped ||
        !!error ||
        statusKey === 'failed' ||
        statusKey === 'error' ||
        statusKey === 'cancelled' ||
        statusKey === 'canceled'
      if (stopped) messageError = messageError ?? '已停止'
      if (failed && !messageError) {
        messageError =
          statusKey === 'cancelled' || statusKey === 'canceled'
            ? '已取消'
            : `任务未成功（${status || 'failed'}）`
      }
      if (messageError) {
        text = summaryText || streamed
      } else if (summaryText) {
        if (!streamed) text = summaryText
        else if (streamed.includes(summaryText)) text = streamed
        else if (summaryText.includes(streamed)) text = summaryText
        else text = `${streamed}\n\n${summaryText}`
      }
      if (!text && !messageError) {
        text =
          statusKey === 'done' || statusKey === 'completed' || statusKey === 'success'
            ? '任务已完成。'
            : ''
      }
      return {
        ...turn,
        text,
        pending: false,
        live: false,
        error: messageError,
        tools: (turn.tools ?? []).map((tool) => (tool.pending ? { ...tool, pending: false } : tool))
      }
    }

    const finish = (
      status: string,
      summary: string | undefined,
      error: string | undefined,
      stopped = false
    ): void => {
      setMessages((prev) => {
        let index = -1
        for (let i = prev.length - 1; i >= 0; i -= 1) {
          if (prev[i].live) {
            index = i
            break
          }
        }
        if (index < 0) {
          if (!error && !summary && !stopped) return prev
          const blank: ChatMessage = {
            id: newId(),
            role: 'assistant',
            text: '',
            at: Date.now(),
            pending: true,
            live: true,
            tools: []
          }
          return [...prev, applyFinal(blank, status, summary, error, stopped)]
        }
        const next = prev.slice()
        next[index] = applyFinal(next[index], status, summary, error, stopped)
        return next
      })
      if (taskIdRef.current) finishedTaskRef.current.add(taskIdRef.current)
      taskIdRef.current = null
      awaitingTaskRef.current = false
      pendingGoalRef.current = null
      setTaskId(null)
      setQueued(false)
      setSubmitting(false)
      setStopping(false)
    }

    const matches = (eventTaskId: string | undefined): boolean =>
      !!eventTaskId && taskIdRef.current === eventTaskId

    const off = window.zhiliao.onEvent((event: AppEvent) => {
      switch (event.type) {
        case 'agent:queued': {
          // 宿主已经收下任务、排在当前任务之后：先接上 taskId，等真正的 agent:start 再切执行中。
          const sessionMatch = !!event.sessionId && event.sessionId === sessionIdRef.current
          const goalMatch =
            pendingGoalRef.current !== null && event.goal === pendingGoalRef.current
          if ((sessionMatch || goalMatch) && event.taskId) {
            taskIdRef.current = event.taskId
            awaitingTaskRef.current = false
            pendingGoalRef.current = null
            setTaskId(event.taskId)
            setQueued(true)
            setSubmitting(false)
          }
          return
        }
        case 'agent:start': {
          if (taskIdRef.current && event.taskId === taskIdRef.current) {
            setQueued(false)
            return
          }
          const sessionMatch =
            !!event.sessionId && event.sessionId === sessionIdRef.current
          // 上一条排队指令在当前任务结束后自动开成新任务：接上并显示成新的一轮。
          if (
            !taskIdRef.current &&
            !awaitingTaskRef.current &&
            sessionMatch &&
            event.source === 'code' &&
            event.taskId
          ) {
            taskIdRef.current = event.taskId
            setTaskId(event.taskId)
            setQueued(false)
            setSubmitting(false)
            setPendingInstructions([])
            setMessages((prev) => [
              ...prev,
              {
                id: newId(),
                role: 'user',
                text: event.displayText ?? event.goal,
                at: Date.now()
              },
              {
                id: newId(),
                role: 'assistant',
                text: '',
                at: Date.now(),
                pending: true,
                live: true,
                tools: []
              }
            ])
            return
          }
          if (taskIdRef.current || !awaitingTaskRef.current) return
          const goalMatch =
            pendingGoalRef.current !== null && event.goal === pendingGoalRef.current
          if ((sessionMatch || goalMatch) && event.taskId) {
            taskIdRef.current = event.taskId
            awaitingTaskRef.current = false
            setTaskId(event.taskId)
          }
          return
        }
        case 'agent:steered': {
          if (!matches(event.taskId)) return
          setPendingInstructions((prev) => [
            ...prev.slice(-9),
            {
              id: `${event.taskId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              text: event.text,
              mode: event.mode
            }
          ])
          return
        }
        case 'agent:round': {
          if (!matches(event.taskId) || !event.steers) return
          setPendingInstructions((prev) => {
            let remaining = event.steers ?? 0
            return prev.filter((item) => {
              if (remaining > 0 && item.mode === 'steer') {
                remaining -= 1
                return false
              }
              return true
            })
          })
          return
        }
        case 'agent:message-delta': {
          if (!matches(event.taskId) || !event.text) return
          touchLive((turn) => ({ ...turn, text: turn.text + event.text, pending: true }))
          return
        }
        case 'agent:tool-start': {
          if (!matches(event.taskId)) return
          touchLive((turn) => ({
            ...turn,
            pending: true,
            tools: [
              ...(turn.tools ?? []),
              {
                callId: event.callId,
                name: event.name,
                title: event.title,
                args: event.args,
                risk: event.risk,
                source: event.source,
                pending: true
              }
            ]
          }))
          return
        }
        case 'agent:tool-end': {
          if (!matches(event.taskId)) return
          touchLive((turn) => {
            const tools = turn.tools ?? []
            const index = tools.findIndex((tool) => tool.callId === event.callId)
            if (index >= 0) {
              const next = tools.slice()
              next[index] = {
                ...next[index],
                pending: false,
                ok: event.ok,
                output: event.output,
                error: event.error,
                name: next[index].name || event.name || '工具'
              }
              return { ...turn, tools: next }
            }
            return {
              ...turn,
              tools: [
                ...tools,
                {
                  callId: event.callId,
                  name: event.name ?? '工具',
                  pending: false,
                  ok: event.ok,
                  output: event.output,
                  error: event.error
                }
              ]
            }
          })
          return
        }
        case 'agent:done': {
          if (!matches(event.taskId)) return
          if (event.returnedMessages?.length) {
            const returned = event.returnedMessages
            setInput((prev) => [prev.trim(), ...returned].filter(Boolean).join('\n'))
          }
          setPendingInstructions([])
          finish(event.status, event.summary, event.error)
          return
        }
        case 'agent:stopped': {
          if (!matches(event.taskId)) return
          if (event.returnedMessages?.length) {
            const returned = event.returnedMessages
            setInput((prev) => [prev.trim(), ...returned].filter(Boolean).join('\n'))
          }
          setPendingInstructions([])
          finish('stopped', undefined, undefined, true)
          return
        }
        default:
          return
      }
    })
    return off
  }, [])

  useEffect(() => {
    if (!stickRef.current) return
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  const failLive = (message: string): void => {
    setMessages((prev) => {
      let index = -1
      for (let i = prev.length - 1; i >= 0; i -= 1) {
        if (prev[i].live) {
          index = i
          break
        }
      }
      if (index < 0) {
        return [
          ...prev,
          { id: newId(), role: 'system', text: message, at: Date.now(), error: message }
        ]
      }
      const next = prev.slice()
      next[index] = { ...next[index], pending: false, live: false, error: message }
      return next
    })
  }

  const send = async (invertMode = false): Promise<void> => {
    const text = input.trim()
    const targetRoot = root
    if (!text || !targetRoot || !canSend) return
    if (stopping) return
    if (taskIdRef.current) {
      // 任务执行中：按设置把这条输入插入当前任务，或排在它完成之后。
      setInput('')
      const settings = await window.zhiliao.getSettings().catch(() => null)
      const preferred = settings?.agent?.busySend === 'queue' ? 'followup' : 'steer'
      const result = await window.zhiliao.agentSteer(
        taskIdRef.current,
        text,
        invertMode ? (preferred === 'followup' ? 'steer' : 'followup') : preferred
      )
      if (!result.ok) {
        setInput((prev) => prev || text)
        setMessages((prev) => [
          ...prev,
          {
            id: newId(),
            role: 'system',
            text: result.error ?? '发送失败',
            at: Date.now(),
            error: result.error ?? '发送失败'
          }
        ])
      }
      return
    }
    if (awaitingTaskRef.current) return
    setInput('')
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'user', text, at: Date.now() },
      { id: newId(), role: 'assistant', text: '', at: Date.now(), pending: true, live: true, tools: [] }
    ])
    awaitingTaskRef.current = true
    pendingGoalRef.current = text
    setSubmitting(true)
    setStopping(false)
    stickRef.current = true
    try {
      const result = await window.zhiliao.codeAsk({
        root: targetRoot,
        goal: text,
        sessionId: sessionIdRef.current,
        agentId,
        mode
      })
      if (!result.ok) {
        awaitingTaskRef.current = false
        pendingGoalRef.current = null
        setSubmitting(false)
        failLive(result.error ?? '任务没有启动')
        return
      }
      if (result.sessionId && result.sessionId !== sessionIdRef.current) {
        sessionIdRef.current = result.sessionId
        onSessionId(result.sessionId)
      }
      if (result.taskId) {
        taskIdRef.current = result.taskId
        awaitingTaskRef.current = false
        setTaskId(result.taskId)
        setQueued(result.queued === true)
        setSubmitting(false)
      } else {
        // 宿主可能先返回 ok，随后通过 agent:start 给出 taskId。
        setSubmitting(false)
        window.setTimeout(() => {
          if (!taskIdRef.current) awaitingTaskRef.current = false
        }, 6000)
      }
    } catch (err) {
      awaitingTaskRef.current = false
      pendingGoalRef.current = null
      setSubmitting(false)
      failLive(errorText(err))
    }
  }

  const stop = async (): Promise<void> => {
    const id = taskIdRef.current
    if (!id || stopping) return
    setStopping(true)
    try {
      const result = await window.zhiliao.codeStopTask(id)
      if (!result.ok) {
        setStopping(false)
        const message = result.error ?? '停止任务失败'
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: 'system', text: message, at: Date.now(), error: message }
        ])
        return
      }
      // 成功后等待 agent:stopped / agent:done；若宿主没有回事件，4 秒后允许重试。
      window.setTimeout(() => {
        if (taskIdRef.current === id) setStopping(false)
      }, 4000)
    } catch (err) {
      setStopping(false)
      const message = `停止任务失败：${errorText(err)}`
      setMessages((prev) => [
        ...prev,
        { id: newId(), role: 'system', text: message, at: Date.now(), error: message }
      ])
    }
  }

  const onListScroll = (): void => {
    const el = listRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send(event.metaKey || event.ctrlKey)
    }
  }

  if (collapsed) {
    return (
      <aside className="code-chat code-chat--collapsed" aria-label="知了聊天（已收起）">
        <button type="button" className="code-chat-expand" title="展开聊天" onClick={onToggle}>
          知了
        </button>
      </aside>
    )
  }

  const running = taskId !== null
  const sendDisabled = stopping || !canSend || !input.trim() || submitting
  const sendTitle = !canSend
      ? disabledReason || '当前就绪状态不允许发送'
      : submitting
        ? '正在提交任务…'
        : !input.trim()
          ? '输入要让知了做的事'
          : running
            ? busyFollow
              ? '排队发送：当前任务结束后执行（⌘/Ctrl+Enter 插话）'
              : '插话发送：下个安全点生效（⌘/Ctrl+Enter 排队）'
            : '发送'

  return (
    <aside className="code-chat" aria-label="知了聊天">
      <div className="code-chat-head">
        <strong>知了</strong>
        <span className="code-chat-sub">
          {queued
            ? '排队中…'
            : running
              ? '执行中…'
              : submitting
                ? '发送中…'
                : canSend
                  ? '在这个仓库里改代码'
                  : '已锁定'}
        </span>
        <button
          type="button"
          className="code-chat-collapse"
          onClick={onToggle}
          title="收起聊天"
          aria-label="收起聊天"
        >
          »
        </button>
      </div>

      {!canSend && (
        <div className="code-chat-blocked">{disabledReason || '当前就绪状态不允许发送代码任务。'}</div>
      )}

      <div className="code-chat-list" ref={listRef} onScroll={onListScroll}>
        {messages.length === 0 && (
          <div className="code-chat-empty">
            {root
              ? '告诉知了要改什么。它会在这个仓库里读文件、改代码、运行验证；流式回复和工具调用会实时显示在这里。'
              : '打开项目后，就可以让知了改代码。'}
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`code-msg code-msg--${message.role}${message.error ? ' is-error' : ''}`}
          >
            <div className="code-msg-role">
              {message.role === 'user' ? '你' : message.role === 'system' ? '系统' : '知了'}
            </div>
            {message.tools && message.tools.length > 0 && (
              <AgentToolTimeline
                tools={message.tools}
                pending={message.pending === true}
                startedAt={message.pending ? message.at : undefined}
              />
            )}
            {message.text && <div className="code-msg-text">{message.text}</div>}
            {message.pending && !message.text && (
              <div className="code-msg-pending">
                <span className="code-spinner" aria-hidden="true" />
                知了正在处理…
              </div>
            )}
            {message.error && <div className="code-msg-error">{message.error}</div>}
          </div>
        ))}
      </div>

      <div className="code-chat-composer">
        {pendingInstructions.length > 0 && (
          <div className="pending-instructions" aria-label="等待生效的指令">
            {pendingInstructions.map((item) => (
              <div
                key={item.id}
                className={`pending-instruction pending-instruction--${item.mode}`}
              >
                <span className="pending-instruction-kind">
                  {item.mode === 'followup' ? '排队' : '插话'}
                </span>
                <span className="pending-instruction-text">{item.text}</span>
                <span className="pending-instruction-state">
                  {item.mode === 'followup' ? '完成后执行' : '下个安全点生效'}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="code-chat-input-row">
          <textarea
            className="code-chat-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onInputKeyDown}
            rows={2}
            placeholder={
              canSend ? '描述要改什么…（Enter 发送，Shift+Enter 换行）' : disabledReason || '当前不能发送'
            }
            disabled={!canSend}
            aria-label="给知了的代码任务"
          />
          {running && (
            <button
              type="button"
              className="code-chat-send code-chat-send--stop"
              onClick={() => void stop()}
              disabled={stopping}
              title={stopping ? '正在停止…' : '停止当前任务'}
              aria-label={stopping ? '正在停止…' : '停止当前任务'}
            >
              <StopIcon size={16} />
            </button>
          )}
          <button
            type="button"
            className="code-chat-send"
            onClick={() => void send()}
            disabled={sendDisabled}
            title={sendTitle}
            aria-label={sendTitle}
          >
            <SendIcon size={16} />
          </button>
        </div>
        <div className="code-chat-hint">
          {queued
            ? '知了正在执行其他任务；这条任务已排队，轮到它时自动开始。'
            : running
              ? busyFollow
                ? '执行中 · Enter 排队，完成后执行 · ⌘/Ctrl+Enter 插话'
                : '执行中 · Enter 插话，下个安全点生效 · ⌘/Ctrl+Enter 排队'
            : '就绪状态不通过时不会发送；任务进度与工具结果实时显示。'}
        </div>
      </div>
    </aside>
  )
}
