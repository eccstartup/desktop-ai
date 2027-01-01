import { useEffect, useState, type ReactElement } from 'react'

/**
 * 思考 / 执行过程的一步。字段与主进程 `agent:tool-start` / `agent:tool-end`
 * 事件以及聊天消息里的 tools 时间线保持一致。
 */
export interface AgentToolStep {
  callId: string
  name: string
  title?: string
  source?: string
  risk?: string
  args?: unknown
  ok?: boolean
  output?: string
  error?: string
  pending: boolean
}

function oneLine(text: string, max = 150): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function firstString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 折叠状态下的一行预览：优先给「做了什么」（命令 / 路径 / 目标），
 * 没有可读参数时退回输出的第一行。只取一行，避免把长输出带回列表。
 */
export function toolStepPreview(step: Pick<AgentToolStep, 'name' | 'args' | 'output' | 'error'>): string {
  const args =
    step.args && typeof step.args === 'object' && !Array.isArray(step.args)
      ? (step.args as Record<string, unknown>)
      : {}
  const keys = [
    'command',
    'path',
    'file',
    'from',
    'to',
    'query',
    'url',
    'goal',
    'summary',
    'action',
    'title',
    'text',
    'target',
    'app',
    'name'
  ]
  for (const key of keys) {
    const value = firstString(args[key])
    if (value.trim()) return oneLine(value)
  }
  for (const key of ['content', 'body', 'code']) {
    const value = firstString(args[key])
    if (value.trim()) return oneLine(value, 100)
  }
  const fallback = step.error ?? step.output ?? ''
  return oneLine(fallback.split('\n').find((line) => line.trim()) ?? '')
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total} 秒`
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分 ${seconds} 秒`
}

function formatArgs(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args === 'string') return args.slice(0, 2000)
  try {
    return JSON.stringify(args, null, 2).slice(0, 2000)
  } catch {
    return String(args).slice(0, 2000)
  }
}

function stepKind(step: AgentToolStep): 'exec' | 'write' | 'ui' | 'finish' | 'other' {
  if (step.name === 'finish') return 'finish'
  if (step.risk === 'exec' || step.name === 'shell' || step.name === 'run_skill_script') return 'exec'
  if (step.risk === 'write') return 'write'
  if (step.risk === 'ui') return 'ui'
  return 'other'
}

/** 每步一个行内小图标，对应常见工具类别（命令 / 文件 / 界面 / 完成）。 */
function StepGlyph({ kind }: { kind: ReturnType<typeof stepKind> }): ReactElement {
  if (kind === 'exec') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 7l5 5-5 5" />
        <path d="M13 17h6" />
      </svg>
    )
  }
  if (kind === 'write' || kind === 'finish') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 20l4-1 10-10-3-3L5 16l-1 4z" />
        <path d="M13 5l3 3" />
      </svg>
    )
  }
  if (kind === 'ui') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 3l12 8-6 1-3 6-3-15z" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
    </svg>
  )
}

/**
 * 单条思考过程：收起时只有一行摘要，点开后显示调用参数与输出 / 错误。
 * 参数和输出只在展开时才渲染，长任务不会把上百条结果一次性塞进 DOM。
 */
export function ToolStepRow({
  step,
  defaultOpen = false
}: {
  step: AgentToolStep
  defaultOpen?: boolean
}): ReactElement {
  const [open, setOpen] = useState(defaultOpen)
  const kind = stepKind(step)
  const preview = toolStepPreview(step)
  const args = formatArgs(step.args)
  return (
    <li className={`tool-step${step.pending ? ' is-running' : step.ok ? ' is-ok' : ' is-fail'}`}>
      <button
        type="button"
        className="tool-step-row"
        aria-expanded={open}
        title={preview || step.title || step.name}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-step-glyph">
          <StepGlyph kind={kind} />
        </span>
        <span className="tool-step-title">{step.title || step.name}</span>
        {preview ? <span className="tool-step-preview">· {preview}</span> : null}
        <span className="tool-step-status" aria-label={step.pending ? '进行中' : step.ok ? '成功' : '失败'}>
          {step.pending ? '…' : step.ok ? '✓' : '✗'}
        </span>
      </button>
      {open ? (
        <div className="tool-step-detail">
          {args ? (
            <>
              <div className="tool-step-field-label">调用参数</div>
              <pre className="plan-output">{args}</pre>
            </>
          ) : null}
          {step.error ? (
            <>
              <div className="tool-step-field-label">错误</div>
              <pre className="plan-output">{step.error.slice(0, 4000)}</pre>
            </>
          ) : step.pending ? (
            <div className="tool-step-field-label">执行中…</div>
          ) : step.output ? (
            <>
              <div className="tool-step-field-label">输出</div>
              <pre className="plan-output">{step.output.slice(0, 4000)}</pre>
            </>
          ) : (
            <div className="tool-step-field-label">没有输出</div>
          )}
        </div>
      ) : null}
    </li>
  )
}

/**
 * 思考 / 执行过程：默认折叠成一行；展开后先只显示每一步的一行摘要，
 * 再点单步看细节。底部状态行同时是『收起』入口，长列表滚到底也能直接收起。
 *
 * 交互参照 DSH 的过程流：外层折叠 → 单步摘要 → 单步细节，三层信息按需出现。
 */
export function AgentToolTimeline({
  tools,
  pending,
  startedAt,
  elapsedMs,
  defaultOpen = false
}: {
  tools: NonNullable<AgentToolStep[]>
  pending?: boolean
  startedAt?: number
  elapsedMs?: number
  defaultOpen?: boolean
}): ReactElement {
  const [open, setOpen] = useState(defaultOpen)
  const [now, setNow] = useState(() => Date.now())
  const running = pending === true || tools.some((t) => t.pending)
  useEffect(() => {
    if (!running || !startedAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running, startedAt])
  const elapsed =
    typeof elapsedMs === 'number'
      ? elapsedMs
      : startedAt
        ? Math.max(0, (running ? now : Date.now()) - startedAt)
        : undefined
  const elapsedText = elapsed !== undefined ? formatElapsed(elapsed) : ''
  return (
    <div className={`plan-card tool-timeline ${open ? '' : 'plan-card--collapsed'}`}>
      <button
        type="button"
        className="plan-head tool-timeline-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {running ? '正在执行…' : '思考过程'} · {tools.length} 步
        </span>
        <span className="plan-warn">
          {running ? `进行中${elapsedText ? ` · ${elapsedText}` : ''}` : elapsedText ? `已完成 · ${elapsedText}` : '已完成'}
          {' · '}
          {open ? '收起' : '展开'}
        </span>
      </button>
      {open ? (
        <>
          <ol className="plan-steps tool-step-list">
            {tools.map((t) => (
              <ToolStepRow key={t.callId} step={t} />
            ))}
          </ol>
          <button
            type="button"
            className={`tool-timeline-foot${running ? ' is-running' : ''}`}
            onClick={() => setOpen(false)}
            title="收起思考过程"
          >
            <span className="tool-timeline-dot" aria-hidden="true" />
            <span>
              {running
                ? `正在执行${elapsedText ? `，用时 ${elapsedText}` : ''}…`
                : `已完成 · ${tools.length} 步${elapsedText ? `，用时 ${elapsedText}` : ''}`}
            </span>
            <span className="tool-timeline-foot-hint">收起</span>
          </button>
        </>
      ) : null}
    </div>
  )
}
