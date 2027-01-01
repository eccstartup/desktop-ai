import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  UIEvent,
  KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { createPortal } from 'react-dom'
import type { AppEvent } from '../../../shared/api'
import { msgsFromStored, savedTurnsOf, taskToMsg, type Msg } from '../lib/chatMessages'
import { useRealtimeTranscript } from '../hooks/useRealtimeTranscript'
import type { RealtimeVoiceEvent } from '../../../shared/realtime'
import type { AgentStep, AgentStepResult, ChatResizeEdge, ChatSession, ScreenMap, SessionMeta, SessionPatch, Settings, ShotIntent, ShotResult, StoredTurn } from '../../../shared/types'
import type { AgentTask, AskRequest, ConfirmRequest, PlanStep, TaskBrief } from '../../../shared/agent'
import type { ExternalOperation } from '../../../shared/operations'
import { SAVE_SKILL_TOOL, type SkillDraft } from '../../../shared/agent'
import type { AgentIdentity } from '../../../shared/agents'
import type {
  ComposerFileCandidate,
  ComposerMenuItem,
  ComposerReference,
  ComposerTargets,
  ComposerTrigger,
  ParsedSlashCommand
} from '../../../shared/composer'
import {
  COMPOSER_SUBAGENT_DIRECTIVE,
  applyComposerTrigger,
  buildAtMentionMenu,
  composerAgentMentionText,
  composerCommandMenuItems,
  composerMentionText,
  composerReferenceKey,
  composerReferenceLabel,
  composerTextWithoutAgentMentions,
  composerTriggerKey,
  dedupeComposerReferences,
  detectComposerTrigger,
  findComposerCommand,
  parseSlashCommand,
  splitAgentCommandInput
} from '../../../shared/composer'
import type { ManagedScript } from '../../../shared/scripts'
import { CAPABILITY_SUGGESTIONS, type CapabilitySuggestion } from '../../../shared/capabilities'
import { settingsTarget } from '../../../shared/settings-registry'
import { inboxPendingCount } from '../../../shared/inbox'
import { isChatModelReady } from '../../../shared/config'
import { PetAvatar } from '../components/Avatar'
import { Markdown } from '../components/Markdown'
import { CitationCards } from '../components/CitationCards'
import { EvidenceHistory } from '../components/EvidenceHistory'
import { BriefingView } from '../components/BriefingView'
import { InboxView } from '../components/InboxView'
import { ThemeMenu } from '../components/ThemeMenu'
import { ComposerMenu } from '../components/ComposerMenu'
import { ScriptsView } from '../components/ScriptsView'
import { TaskCard } from '../components/TaskCard'
import { AgentToolTimeline } from '../components/AgentToolTimeline'
import {
  BriefingIcon,
  CloseIcon,
  ExpandIcon,
  CopyIcon,
  FrameIcon,
  GearIcon,
  EyeIcon,
  HistoryIcon,
  InboxIcon,
  MicIcon,
  NewChatIcon,
  TrashIcon,
  RefreshIcon,
  SendIcon,
  SpeakerIcon,
  StopIcon,
  MessagesIcon,
  WindowMinimizeIcon,
  WindowMaximizeIcon,
  WindowRestoreIcon
} from '../components/Icons'
import { CodeIcon } from '../components/code/CodeIcons'
import { useRecorder } from '../hooks/useRecorder'
import { SentenceStream, decideInterruption } from '../lib/voiceCall'
import { PcmPlayer } from '../lib/pcmPlayer'
import { SKYDIVE_TASK_NOTE, shouldSteerSkydiveTask, skydiveView } from '../../../shared/skydive'
import { LEGACY_VOICE_HANGUP_NOTE, extractVoiceHangup } from '../../../shared/voiceHangup'

/** 稳定引用 + 永远调用最新闭包：给 memo 的消息行用，不因为每次渲染重建回调而失效。 */
function useLatestCallback<T extends (...args: any[]) => any>(fn: T): T {
  const ref = useRef(fn)
  ref.current = fn
  return useCallback(((...args: any[]) => ref.current(...args)) as T, [])
}

const INPUT_HEIGHT_STORAGE_KEY = 'zhiliao.chat.inputHeight'
const INPUT_HEIGHT_MIN = 38

/** 输入框最多占用窗口的 55%（且不超过 420px），给对话和工具栏留出空间。 */
function clampInputHeight(value: number): number {
  const viewportMax = Math.floor(window.innerHeight * 0.55)
  const max = Math.min(420, Math.max(INPUT_HEIGHT_MIN, viewportMax))
  return Math.round(Math.min(max, Math.max(INPUT_HEIGHT_MIN, value)))
}

/** 截图 / 图片旁的「复制」「保存」按钮：对应主进程的剪贴板和保存对话框。 */
function ShotActions({
  src,
  notify,
  className
}: {
  src: string
  notify: (text: string, kind?: string, timeout?: number) => void
  className?: string
}) {
  const [busy, setBusy] = useState<'copy' | 'save' | null>(null)

  const copy = async (): Promise<void> => {
    if (busy) return
    setBusy('copy')
    try {
      const r = await window.zhiliao.imageCopy(src)
      if (r.ok) notify('截图已复制到剪贴板', 'info', 1800)
      else notify(r.error ?? '复制截图失败', 'warn')
    } catch (err) {
      notify(`复制截图失败：${err instanceof Error ? err.message : String(err)}`, 'warn')
    } finally {
      setBusy(null)
    }
  }

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy('save')
    try {
      const r = await window.zhiliao.imageSave(src)
      if (r.ok) notify(r.path ? `截图已保存：${r.path}` : '截图已保存', 'info', 3200)
      else if (!r.canceled) notify(r.error ?? '保存截图失败', 'warn')
    } catch (err) {
      notify(`保存截图失败：${err instanceof Error ? err.message : String(err)}`, 'warn')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={`shot-actions${className ? ` ${className}` : ''}`}>
      <button
        type="button"
        className="shot-action"
        title="复制截图到剪贴板"
        aria-label="复制截图到剪贴板"
        disabled={busy !== null}
        onClick={() => void copy()}
      >
        {busy === 'copy' ? '复制中' : '复制'}
      </button>
      <button
        type="button"
        className="shot-action"
        title="保存截图到本地（PNG）"
        aria-label="保存截图到本地"
        disabled={busy !== null}
        onClick={() => void save()}
      >
        {busy === 'save' ? '保存中' : '保存'}
      </button>
    </div>
  )
}

interface PreviewImage {
  src: string
  alt: string
}

/**
 * 可点开放大的截图。点一下进入大图预览，再点一下（或 Esc）收起；
 * 大图由 ChatApp 统一渲染，方便同时接管 Esc，避免误把聊天窗口一起关掉。
 */
function ZoomImage({
  src,
  alt,
  className,
  onZoom
}: {
  src: string
  alt: string
  className?: string
  onZoom: (image: PreviewImage) => void
}) {
  return (
    <img
      className={`zoomable${className ? ` ${className}` : ''}`}
      src={src}
      alt={alt}
      role="button"
      tabIndex={0}
      title="点击放大查看"
      draggable={false}
      onClick={() => onZoom({ src, alt })}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onZoom({ src, alt })
        }
      }}
    />
  )
}

type CallPhase = 'off' | 'connecting' | 'listening' | 'thinking' | 'speaking'

/**
 * 一轮语音回答的播放状态。
 * 和 React 状态分开放在 ref 里，是为了在朗读循环、录音回调和 IPC 事件之间共享，
 * 不会被下一次渲染的旧闭包覆盖。
 */
interface VoiceTurn {
  /** 正在回答/朗读的 assistant 消息 id */
  id: string | null
  /** 模型还在生成 */
  streaming: boolean
  /** 模型已经生成完 */
  done: boolean
  /** 流式分句器 */
  buffer: SentenceStream
  /** 还没朗读的句子 */
  queue: string[]
  /** 正在朗读的这一句 */
  current: string
  /** 上一句（刚念完的），用来识别喇叭漏音 */
  lastSentence: string
  /** 这一轮已经完整念出来的文字 */
  spoken: string
  /** 被用户开口打断，正在等 ASR 确认 */
  paused: boolean
  /** 朗读循环是否在跑 */
  pumping: boolean
  /** 这一轮已经作废（被打断或挂断） */
  interrupted: boolean
  /** 每次打断/新回答递增，让旧朗读循环退出 */
  session: number
  /** 正在处理的一次插话：记下打断瞬间正在读的句子，用来判断是不是漏音 */
  barge: { spoken: string } | null
  /** 这一轮回答里模型要求结束通话：等最后一句念完再挂断 */
  hangup: boolean
}

function newVoiceTurn(): VoiceTurn {
  return {
    id: null,
    streaming: false,
    done: false,
    buffer: new SentenceStream(),
    queue: [],
    current: '',
    lastSentence: '',
    spoken: '',
    paused: false,
    pumping: false,
    interrupted: false,
    session: 0,
    barge: null,
    hangup: false
  }
}

function extractActions(text: string): { text: string; steps: AgentStep[] } | null {
  const m = text.match(/```actions\s*([\s\S]*?)```/)
  if (!m) return null
  try {
    const arr = JSON.parse(m[1].trim()) as unknown[]
    if (!Array.isArray(arr)) return null
    const steps = arr
      .filter((s): s is AgentStep => {
        if (!s || typeof s !== 'object') return false
        const a = (s as { action?: string }).action
        return (
          a === 'press' ||
          a === 'set_value' ||
          a === 'focus' ||
          a === 'click' ||
          a === 'double_click' ||
          a === 'right_click' ||
          a === 'drag' ||
          a === 'switch_desktop' ||
          a === 'type' ||
          a === 'key' ||
          a === 'scroll' ||
          a === 'wait' ||
          a === 'open' ||
          a === 'activate' ||
          a === 'shell'
        )
      })
      .slice(0, 100)
    if (!steps.length) return null
    const cleaned = (text.slice(0, m.index) + text.slice(m.index! + m[0].length)).trim()
    return { text: cleaned, steps }
  } catch {
    return null
  }
}

function describeStep(step: AgentStep, nodes?: Record<number, string>): string {
  const label = (id: number): string => {
    const t = nodes?.[id]
    return t ? `「${t.slice(0, 20)}」` : `#${id}`
  }
  switch (step.action) {
    case 'press':
      return step.note || `点击 ${label(step.id)}`
    case 'set_value':
      return step.note || `填写 ${label(step.id)}：${step.text.slice(0, 20)}`
    case 'focus':
      return step.note || `聚焦 ${label(step.id)}`
    case 'click':
      return (
        step.note ||
        `点击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
      )
    case 'double_click':
      return step.note || `双击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'right_click':
      return step.note || `右键 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'drag':
      return (
        step.note ||
        `拖拽 (${(step.fromRx * 100).toFixed(1)}%, ${(step.fromRy * 100).toFixed(1)}%) → (${(
          step.toRx * 100
        ).toFixed(1)}%, ${(step.toRy * 100).toFixed(1)}%)`
      )
    case 'switch_desktop':
      return step.note || (step.direction === 'left' ? '切换到左侧桌面' : '切换到右侧桌面')
    case 'type':
      return step.note ? `输入：${step.note}` : `输入「${step.text.slice(0, 28)}」`
    case 'key':
      return step.note ? `按键：${step.note}` : `按键 ${step.key}`
    case 'scroll':
      return step.note || (step.dy > 0 ? '向下滚动' : '向上滚动')
    case 'wait':
      return step.note || `等待 ${step.ms}ms`
    case 'open':
      return step.note || `打开 ${step.target}`
    case 'activate':
      return step.note || `切到 ${step.app}`
    case 'shell':
      return step.note || `运行命令：${step.command.slice(0, 60)}`
    default:
      return '未知动作'
  }
}

function formatWhen(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`
  const yest = new Date(now.getTime() - 86400000).toDateString()
  if (d.toDateString() === yest) return `昨天 ${hm}`
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

const PHASE_LABEL: Record<CallPhase, string> = {
  off: '',
  connecting: '正在接通…',
  listening: '在听你说…',
  thinking: '正在想…',
  speaking: '正在回答你…'
}

const VOICE_CALL_TASK_NOTE = [
  '用户正在通过语音和你说话，你的最终答复会被直接念出来。',
  '请先给结论，用口语短句，不要 Markdown 标题、长列表或代码块；需要展开时再问用户要不要听。',
  '需要看屏幕或操作界面、读写文件、运行命令、查资料或记忆、联系其他智能体时，按正常流程使用工具。',
  '当前用户能听到你的语音，不要调用 screen_text 把回答重复贴到屏幕上。'
].join('\n')

function OperationWaitingCard({ operations }: { operations: ExternalOperation[] }): ReactElement {
  const active = operations.filter((operation) => operation.status === 'running' || operation.status === 'unknown')
  return (
    <div className="msg-note">
      {active.length ? '后台操作进行中，模型已休眠，完成或异常时再唤醒：' : '后台操作状态：'}
      {operations.map((operation) => (
        <div key={operation.id}>
          {operation.label} ·{' '}
          {operation.status === 'running'
            ? '运行中'
            : operation.status === 'succeeded'
              ? '已完成'
              : operation.status === 'failed'
                ? '失败'
                : operation.status === 'cancelled'
                  ? '已取消'
                  : '状态未知'}
          {typeof operation.progress === 'number' ? ` · ${operation.progress}%` : ''}
          {operation.message ? ` · ${operation.message}` : ''}
        </div>
      ))}
    </div>
  )
}

type ComposerFileReference = Extract<ComposerReference, { kind: 'file' }>

interface TurnRowActions {
  showToast: (text: string, kind?: string, timeout?: number) => void
  openImage: (image: PreviewImage) => void
  openAttachment: (ref: ComposerFileReference) => void
  loadEvidenceImage: (messageId: string, taskId: string, evidenceId: string) => void
  speakOrStop: (text?: string) => void
  retry: (botId: string) => void
  runPlan: (m: Msg) => void
  dropPlan: (id: string) => void
  setHistoryTask: (v: { taskId: string; evidenceId?: string }) => void
  /** 在消息上点过：把这次任务完成时写进收件箱的提醒一并结清 */
  ackTask: (taskId: string) => void
}

interface TurnRowProps {
  m: Msg
  speaking: boolean
  planRunning: string | null
  actions: TurnRowActions
}

/** 用户消息里随消息发出的文件：芯片可见，点击用文稿阅读器预览。 */
function MessageFileRefs({
  references,
  onOpen,
  className
}: {
  references?: ComposerReference[]
  onOpen: (ref: ComposerFileReference) => void
  className?: string
}) {
  const files = (references ?? []).filter(
    (ref): ref is ComposerFileReference => ref.kind === 'file'
  )
  if (!files.length) return null
  return (
    <div className={className ? `msg-refs ${className}` : 'msg-refs'}>
      {files.map((ref, index) => (
        <button
          key={`${ref.path}-${index}`}
          type="button"
          className="msg-ref"
          title={`点击预览：${ref.path}`}
          onClick={() => onOpen(ref)}
        >
          <span className="msg-ref-kind">文件</span>
          <span className="msg-ref-name">{composerReferenceLabel(ref)}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * 一条消息。memo 之后，流式合帧/输入变化只会让内容真正变了的那一条重渲染；
 * 其它消息的文本对象没变，就直接复用上一次的渲染结果。
 */
const TurnRow = memo(function TurnRow({ m, speaking, planRunning, actions }: TurnRowProps) {
  const { showToast, openImage, openAttachment, loadEvidenceImage, speakOrStop, retry, runPlan, dropPlan, setHistoryTask, ackTask } =
    actions

  const planCard = (m: Msg) => (
    <div className="plan-card">
      <div className="plan-head">
        <span>操作计划 · {m.plan?.length} 步</span>
        <span className="plan-warn">执行前请自己确认一遍</span>
      </div>
      <ol className="plan-steps">
        {(m.plan ?? []).map((step, i) => {
          const r = m.results?.find((x) => x.index === i)
          return (
            <li key={i} className={r ? (r.ok ? 'plan-ok' : 'plan-fail') : ''}>
              {describeStep(step, m.nodeTitles)}
              {r && (
                <span className="plan-tag">
                  {r.ok ? (r.verified ? '✓ 已校验' : '✓ 已执行') : '✗ 失败'}
                </span>
              )}
              {r?.output && <pre className="plan-output">{r.output}</pre>}
            </li>
          )
        })}
      </ol>
      <div className="plan-actions">
        <button
          className="btn btn--primary btn--sm"
          disabled={planRunning === m.id}
          onClick={() => void runPlan(m)}
        >
          {planRunning === m.id ? '执行中…' : '执行'}
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => dropPlan(m.id)}>
          忽略
        </button>
      </div>
    </div>
  )

  const agentPlanCard = (m: Msg) =>
    m.agentPlan?.length ? (
      <div className="plan-card">
        <div className="plan-head">
          <span>计划 · {m.agentPlan.length} 步</span>
        </div>
        <ol className="plan-steps">
          {m.agentPlan.map((step) => (
            <li
              key={step.id}
              className={
                step.status === 'done'
                  ? 'plan-ok'
                  : step.status === 'failed'
                    ? 'plan-fail'
                    : ''
              }
            >
              {step.title}
              <span className="plan-tag">
                {step.status === 'done'
                  ? '✓ 完成'
                  : step.status === 'running'
                    ? '进行中'
                    : step.status === 'failed'
                      ? '✗ 失败'
                      : '待办'}
              </span>
            </li>
          ))}
        </ol>
      </div>
    ) : null

  if (m.role === 'user') {
    return (
      <div className="msg msg--user">
        {m.image && (
          <div className="shot-figure">
            <ZoomImage src={m.image} alt="框选区域" className="msg-image" onZoom={openImage} />
            <ShotActions src={m.image} notify={showToast} className="shot-actions--overlay" />
          </div>
        )}
        <MessageFileRefs references={m.references} onOpen={openAttachment} />
        <div className="bubble-text">{m.text}</div>
        {(m.note || m.fromVoice) && (
          <div className="msg-note">{m.fromVoice ? '语音提问' : m.note}</div>
        )}
      </div>
    )
  }

  return (
      <div
        className="msg msg--bot"
        onPointerDown={() => {
          if (m.taskId && !m.pending) ackTask(m.taskId)
        }}
      >
        <div className="bot-body">
          {m.text ? (
            <Markdown text={m.text} streaming={m.pending === true} />
          ) : m.taskStatus === 'queued' ? (
            <div className="msg-note msg-queued">排队中，等当前任务结束后自动开始…</div>
          ) : m.pending && !m.waitingOperations?.length ? (
            <div className="dots">
              <span />
              <span />
              <span />
            </div>
          ) : null}
          {m.images?.map((img, i) => (
            <div className="shot-figure" key={i}>
              <ZoomImage src={img} alt="回复图片" className="msg-image" onZoom={openImage} />
              <ShotActions src={img} notify={showToast} className="shot-actions--overlay" />
            </div>
          ))}
          {m.error && (
            <div className="err">
              {m.error === 'NO_KEY' ? '先连接主模型，再重试这条消息。' : m.error}
              {m.error === 'NO_KEY' && (
                <button className="link" onClick={() => void window.zhiliao.openSettings(settingsTarget('models/setup'))}>
                  快速设置
                </button>
              )}
            </div>
          )}
        </div>

        {m.waitingOperations?.length ? <OperationWaitingCard operations={m.waitingOperations} /> : null}
        {m.plan && planCard(m)}
        {agentPlanCard(m)}
        {m.taskId ? <TaskCard taskId={m.taskId} /> : null}
        {m.tools?.length ? (
          <AgentToolTimeline
            tools={m.tools}
            pending={m.pending && !m.waitingOperations?.length}
            startedAt={m.startedAt}
            elapsedMs={m.elapsedMs}
          />
        ) : null}
        {m.compaction && <div className="msg-note">{m.compaction}</div>}
        {m.interrupted && (
          <div className="msg-note">语音回答被打断，后面没念的内容不会进入上下文</div>
        )}
        {m.sources?.length ? (
          <div className="msg-note">
            来源：{m.sources.map((src) => (
              <a
                key={src.id}
                href="#"
                onClick={(e) => {
                  e.preventDefault()
                  void window.zhiliao.openExternal(src.url)
                }}
              >
                [{src.id}] {src.title || src.url}
              </a>
            ))}
          </div>
        ) : null}
        {m.artifacts?.length ? (
          <div className="msg-note">产物：{m.artifacts.join(' · ')}</div>
        ) : null}
        {m.verification && (
          <div className={`msg-note verification verification--${m.verification.status}`}>
            验证：
            {m.verification.status === 'verified'
              ? '已验证'
              : m.verification.status === 'failed'
                ? '验证失败'
                : m.verification.status === 'unknown'
                  ? '验证未知'
                  : '完成但未验证'}
            {m.verification.summary ? ` · ${m.verification.summary}` : ''}
          </div>
        )}
        {m.evidenceId && (
          <div className="msg-note">
            <button
              className="link"
              onClick={() => loadEvidenceImage(m.id, m.taskId ?? m.id, m.evidenceId!)}
            >
              查看最后画面
            </button>
            {(m.taskId ?? (m.id.startsWith('task_') ? m.id : '')) && (
              <button
                className="link"
                onClick={() =>
                  setHistoryTask({ taskId: m.taskId ?? m.id, evidenceId: m.evidenceId })
                }
              >
                视觉历史
              </button>
            )}
          </div>
        )}
        {!m.evidenceId && m.taskId && (
          <div className="msg-note">
            <button
              className="link"
              onClick={() => setHistoryTask({ taskId: m.taskId! })}
            >
              视觉历史
            </button>
          </div>
        )}
        {m.evidenceImage && (
          <div className="shot-figure">
            <ZoomImage
              src={m.evidenceImage}
              alt="任务最后画面"
              className="msg-image"
              onZoom={openImage}
            />
            <ShotActions src={m.evidenceImage} notify={showToast} className="shot-actions--overlay" />
          </div>
        )}
        {m.citations?.length ? <CitationCards citations={m.citations} /> : null}

        {!m.pending && (m.text || m.error) && (
          <div className="msg-actions">
            {m.text && (
              <>
                <button className="act" onClick={() => speakOrStop(m.text)}>
                  {speaking ? <StopIcon /> : <SpeakerIcon />}
                  朗读
                </button>
                <button className="act" onClick={() => void window.zhiliao.copy(m.text)}>
                  <CopyIcon />
                  复制
                </button>
                <button className="act" onClick={() => retry(m.id)}>
                  <RefreshIcon />
                  重答
                </button>
                <button
                  className="act"
                  title="回答满意，记住偏好"
                  onClick={() => {
                    void window.zhiliao
                      .memoryWrite({
                        kind: 'profile',
                        content: '用户对这次回答表示满意（反馈）',
                        tags: ['feedback']
                      })
                      .then(() => showToast('已记录反馈', 'info', 1800))
                  }}
                >
                  👍
                </button>
                <button
                  className="act"
                  title="回答不满意，记住教训"
                  onClick={() => {
                    void window.zhiliao
                      .memoryWrite({
                        kind: 'profile',
                        content: '用户对这次回答不满意，后续避免类似回答（反馈）',
                        tags: ['feedback']
                      })
                      .then(() => showToast('已记录反馈', 'info', 1800))
                  }}
                >
                  👎
                </button>
              </>
            )}
            {m.usage && (
              <span className="usage">
                约 ¥{(m.usage.costUsd * 7.2).toFixed(4)} ·{' '}
                {Math.round(m.usage.promptTokens + m.usage.completionTokens)} tokens
              </span>
            )}
          </div>
        )}
      </div>
  )
})

function sessionStorageKey(agentId: string): string {
  return `zhiliao.session.${agentId}`
}

function rememberSession(owner: string | undefined, id: string): void {
  if (!owner) return
  try {
    localStorage.setItem(sessionStorageKey(owner), id)
  } catch {
    /* 本地存储不可用时仍可从历史记录打开 */
  }
}

const INTENT_LABEL: Record<string, string> = {
  ocr: '提取图中的文字',
  translate: '翻译图中的文字',
  table: '提取图中的表格'
}

interface ChatArgs {
  id: string
  text: string
  source: 'selection' | 'typed' | 'image' | 'voice'
  intent?: ShotIntent
  imageDataUrl?: string
  appName?: string
  history: Array<{ role: 'user' | 'assistant'; text: string }>
  /** 这一轮是在语音通话里说的，允许模型主动结束通话 */
  voiceCall?: boolean
  /** 输入框里用 @ / 指令添加的参考资料 */
  references?: ComposerReference[]
}

export function ChatApp() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [chatModelReady, setChatModelReady] = useState<boolean | null>(null)
  const [agent, setAgent] = useState<AgentIdentity | null>(null)
  const [mode, setMode] = useState<'bubble' | 'panel'>('bubble')
  const [windowMaximized, setWindowMaximized] = useState(false)
  /** 当前窗口是否真的在看；收起成小圆点时不会被当成「已读聊天结果」 */
  const [chatFocused, setChatFocused] = useState(() => document.hasFocus())
  const [turns, setTurns] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [inputHeight, setInputHeight] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(INPUT_HEIGHT_STORAGE_KEY))
      if (Number.isFinite(saved) && saved >= INPUT_HEIGHT_MIN) return clampInputHeight(saved)
    } catch {
      /* localStorage 不可用时用默认高度 */
    }
    return null
  })
  const [image, setImage] = useState<string | null>(null)
  const [previewImage, setPreviewImage] = useState<PreviewImage | null>(null)
  const previewImageRef = useRef<PreviewImage | null>(previewImage)
  previewImageRef.current = previewImage
  const openImage = useCallback((img: PreviewImage) => setPreviewImage(img), [])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; kind: string; timeout?: number } | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [sessionId, setSessionId] = useState<string>(() => crypto.randomUUID())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [todayOpen, setTodayOpen] = useState(false)
  const [todayBriefingId, setTodayBriefingId] = useState<string | null>(null)
  const [briefingUnread, setBriefingUnread] = useState(0)
  const [inboxOpen, setInboxOpen] = useState(false)
  const [inboxCount, setInboxCount] = useState(0)
  /** 消息中心未读（智能体私聊 / 群聊 / 你和其他智能体的对话）；不在这里弹窗，只给入口角标。 */
  const [messengerUnread, setMessengerUnread] = useState(0)
  const [scriptsOpen, setScriptsOpen] = useState(false)
  const [scripts, setScripts] = useState<ManagedScript[]>([])
  const [suggestions, setSuggestions] = useState<CapabilitySuggestion[]>(() =>
    CAPABILITY_SUGGESTIONS.slice(0, 3)
  )
  const modeEventSeenRef = useRef(false)
  const [sessions, setSessions] = useState<SessionMeta[]>([])
  const createdAtRef = useRef(Date.now())
  const savedSnapshotRef = useRef<{ id: string; turns: StoredTurn[] } | null>(null)
  const sessionOptions = useCallback((id: string) =>
    savedSnapshotRef.current?.id === id ? {} : { createdAt: createdAtRef.current }, [])
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const agentIdRef = useRef<string | undefined>(agent?.id)
  agentIdRef.current = agent?.id

  const restoredSessionRef = useRef(false)
  const pendingMapRef = useRef<Map<string, ScreenMap>>(new Map())
  const screenCtxRef = useRef<{
    token: string
    map: ScreenMap
    treeText: string
    nodeTitles: Record<number, string>
  } | null>(null)
  const pendingExtraRef = useRef<
    Map<string, { token: string; goal: string; nodeTitles: Record<number, string> }>
  >(new Map())
  const [planRunning, setPlanRunning] = useState<string | null>(null)
  const planRunningRef = useRef(false)
  const [capturing, setCapturing] = useState(false)
  const [autoRunning, setAutoRunning] = useState(false)
  const [autoPaused, setAutoPaused] = useState(false)
  /** 已经交给当前任务、还没生效的插话 / 排队（显示在输入框上方，避免以为没发出去）。 */
  const [pendingInstructions, setPendingInstructions] = useState<
    Array<{ id: string; text: string; mode: 'steer' | 'followup' }>
  >([])
  const [tempChat, setTempChat] = useState(false)
  const [agentDeep, setAgentDeep] = useState(false)
  /** 输入框里用 @ / 指令显式添加的参考资料（发送后清空） */
  const [composerRefs, setComposerRefs] = useState<ComposerReference[]>([])
  const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger | null>(null)
  /** Esc 关闭之后同一个触发 token 不再复弹；查询一变就自然失效 */
  const [composerDismissed, setComposerDismissed] = useState('')
  const [composerIndex, setComposerIndex] = useState(0)
  const [composerLauncherOpen, setComposerLauncherOpen] = useState(false)
  const [composerFiles, setComposerFiles] = useState<ComposerFileCandidate[]>([])
  const [composerTargets, setComposerTargets] = useState<ComposerTargets | null>(null)
  const [composerLoading, setComposerLoading] = useState(false)
  const composerTriggerRef = useRef<ComposerTrigger | null>(null)
  composerTriggerRef.current = composerTrigger
  const composerMenuOpenRef = useRef(false)
  const composerFileSeqRef = useRef(0)
  const composerCommandRef = useRef<(line: ParsedSlashCommand, original: string) => Promise<boolean>>(
    async () => false
  )

  const composerMenuOpen =
    composerLauncherOpen ||
    Boolean(composerTrigger && composerTriggerKey(composerTrigger) !== composerDismissed)
  composerMenuOpenRef.current = composerMenuOpen
  const composerMenuItems = useMemo(() => {
    if (composerLauncherOpen) return composerCommandMenuItems('')
    if (!composerTrigger) return []
    if (composerTrigger.kind === 'slash') return composerCommandMenuItems(composerTrigger.query)
    return buildAtMentionMenu({
      query: composerTrigger.query,
      files: composerFiles,
      targets: composerTargets,
      selfAgentId: agentIdRef.current
    })
  }, [composerLauncherOpen, composerTrigger, composerFiles, composerTargets, agent?.id])
  const agentTaskRef = useRef<string | null>(null)
  const [agentAsk, setAgentAsk] = useState<{ taskId: string; request: AskRequest } | null>(null)
  const [agentAnswerText, setAgentAnswerText] = useState('')
  const [agentBudget, setAgentBudget] = useState<{
    taskId: string
    kind: string
    used: number
    limit: number
    message?: string
  } | null>(null)
  const [agentBudgetLimit, setAgentBudgetLimit] = useState('')
  const [agentConfirm, setAgentConfirm] = useState<{
    taskId: string
    request: ConfirmRequest
  } | null>(null)
  const [historyTask, setHistoryTask] = useState<{ taskId: string; evidenceId?: string } | null>(null)
  const [uiDesktop, setUiDesktop] = useState<{
    taskId: string
    requestId: string
    agentName: string
    options: Array<{ desktopKey: string; label: string }>
  } | null>(null)
  const [jevReady, setJevReady] = useState(false)
  const startingRef = useRef<{ sessionId: string; taskId?: string; stopped: boolean } | null>(null)
  const stopAgent = useCallback(() => {
    const starting = startingRef.current
    if (starting) starting.stopped = true
    const id = agentTaskRef.current ?? starting?.taskId
    if (id) void window.zhiliao.agentStop(id)
  }, [])
  const [callPhase, setCallPhase] = useState<CallPhase>(location.hash.includes('call') ? 'listening' : 'off')
  const [callHint, setCallHint] = useState(location.hash.includes('call') ? '帮我解释一下什么是边际成本' : '')
  const [realtimeActive, setRealtimeActive] = useState(false)
  const { realtimeLive, realtimeTurns, onTranscript } = useRealtimeTranscript(setTurns)

  /** 右下角拖拽缩放手柄：指针按下时的屏幕坐标 + 最近一次要发送的增量（rAF 合帧） */
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  /** Skydive 小圆点：按住拖动，没移动才算点击展开 */
  const skyballDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  /** Skydive 展开窗口：按住任意位置整体拖动，没移动时按钮照常点击 */
  const callDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const callDragSuppressRef = useRef(false)
  const [callDragging, setCallDragging] = useState(false)
  const resizeDragRef = useRef<{
    pointerId: number
    x: number
    y: number
    dx: number
    dy: number
    frame: number | null
  } | null>(null)
  const flushPanelResize = (): void => {
    const drag = resizeDragRef.current
    if (!drag) return
    drag.frame = null
    void window.zhiliao.chatResizeMove(drag.dx, drag.dy).catch(() => undefined)
  }
  const onPanelResizeDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    edge: ChatResizeEdge = 'se'
  ): void => {
    if (e.button !== 0 || windowMaximized) return
    e.preventDefault()
    resizeCleanupRef.current?.()
    const target = e.currentTarget
    const pointerId = e.pointerId
    const startX = e.screenX
    const startY = e.screenY
    const drag = { pointerId, x: startX, y: startY, dx: 0, dy: 0, frame: null as number | null }
    resizeDragRef.current = drag
    try {
      target.setPointerCapture(pointerId)
    } catch {
      /* 个别环境不支持 pointer capture，窗口级监听仍能完成拖拽 */
    }
    void window.zhiliao.chatResizeStart(edge).catch(() => undefined)
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      window.removeEventListener('blur', onCancel)
      if (drag.frame !== null) window.cancelAnimationFrame(drag.frame)
      if (resizeDragRef.current === drag) resizeDragRef.current = null
      try {
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      } catch {
        /* 指针已释放 */
      }
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null
    }
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      drag.dx = ev.screenX - startX
      drag.dy = ev.screenY - startY
      if (drag.frame === null) drag.frame = window.requestAnimationFrame(flushPanelResize)
    }
    const end = (lastX: number | null, lastY: number | null): void => {
      cleanup()
      if (lastX !== null && lastY !== null) {
        void window.zhiliao.chatResizeMove(lastX - startX, lastY - startY).catch(() => undefined)
      }
      void window.zhiliao.chatResizeEnd().catch(() => undefined)
    }
    const onEnd = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      if (ev.type === 'pointerup') end(ev.screenX, ev.screenY)
      else end(null, null)
    }
    const onCancel = (): void => end(null, null)
    resizeCleanupRef.current = cleanup
    // 窗口变大会让手柄从指针下方移走，只靠手柄上的 pointermove 会在第一次调整后停住；
    // 因此拖拽期间在窗口级别监听，直到 pointerup / pointercancel / 失焦。
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    window.addEventListener('blur', onCancel)
  }
  useEffect(() => () => resizeCleanupRef.current?.(), [])

  const minimizeWindow = (): void => {
    void window.zhiliao.windowMinimize().catch(() => undefined)
  }
  const toggleWindowMaximize = (): void => {
    void window.zhiliao
      .windowToggleMaximize()
      .then((result) => {
        if (result.state) setWindowMaximized(result.state.maximized || result.state.fullscreen)
      })
      .catch(() => undefined)
  }

  /** 输入框上沿的分隔条：上下拖拽调整输入框高度，松手后写入 localStorage。 */
  const composerResizeCleanupRef = useRef<(() => void) | null>(null)
  const onComposerResizeDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const inputEl = inputRef.current
    if (!inputEl) return
    e.preventDefault()
    composerResizeCleanupRef.current?.()
    const target = e.currentTarget
    const pointerId = e.pointerId
    const startY = e.screenY
    const startHeight = inputEl.getBoundingClientRect().height
    const previous = inputHeight
    let next = startHeight
    let frame: number | null = null
    try {
      target.setPointerCapture(pointerId)
    } catch {
      /* 窗口级监听仍能完成拖拽 */
    }
    document.body.classList.add('composer-resizing')
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      if (frame !== null) window.cancelAnimationFrame(frame)
      try {
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      } catch {
        /* 指针已释放 */
      }
      document.body.classList.remove('composer-resizing')
      if (composerResizeCleanupRef.current === cleanup) composerResizeCleanupRef.current = null
    }
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      next = startHeight + (startY - ev.screenY)
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null
          setInputHeight(clampInputHeight(next))
        })
      }
    }
    const onEnd = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      const height = clampInputHeight(startHeight + (startY - ev.screenY))
      cleanup()
      if (Math.abs(height - Math.round(startHeight)) < 1) return
      setInputHeight(height)
      try {
        localStorage.setItem(INPUT_HEIGHT_STORAGE_KEY, String(height))
      } catch {
        /* 记不住高度也不影响本次拖拽 */
      }
    }
    const onCancel = (): void => {
      cleanup()
      setInputHeight(previous)
    }
    composerResizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
  }
  useEffect(() => () => composerResizeCleanupRef.current?.(), [])

  // 窗口变矮时把过高的输入框收回来，别让它把对话区挤没。
  useEffect(() => {
    const onResize = (): void => {
      setInputHeight((h) => (h === null ? h : clampInputHeight(h)))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const nudgeInputHeight = (delta: number): void => {
    const current = inputHeight ?? inputRef.current?.getBoundingClientRect().height ?? INPUT_HEIGHT_MIN
    const height = clampInputHeight(current + delta)
    setInputHeight(height)
    try {
      localStorage.setItem(INPUT_HEIGHT_STORAGE_KEY, String(height))
    } catch {
      /* ignore */
    }
  }

  const turnsRef = useRef<Msg[]>([])
  turnsRef.current = turns
  const settingsRef = useRef<Settings | null>(null)
  settingsRef.current = settings
  const streamRef = useRef<Map<string, string>>(new Map())
  /** 还没合帧的流式文本：一段 rAF 内的所有 delta 只触发一次 setTurns */
  const pendingDeltasRef = useRef<Map<string, string>>(new Map())
  const deltaFrameRef = useRef<number | null>(null)
  const imageRef = useRef<string | null>(null)
  imageRef.current = image
  const callRef = useRef(false)
  /** 由 listenAgain 在最后一句念完后调用；真正的 endCall 稍后绑定 */
  const endCallRef = useRef<() => void>(() => {})
  const skydiveRef = useRef(false)
  const [skydiveActive, setSkydiveActive] = useState(false)
  const [skydiveCompact, setSkydiveCompact] = useState(false)
  const skydiveCompactRef = useRef(false)
  skydiveCompactRef.current = skydiveCompact
  /** Skydive 通话期间临时露出对话 / 任务界面，语音任务继续运行 */
  const [skydivePeek, setSkydivePeek] = useState(false)
  const skydivePeekRef = useRef(false)
  skydivePeekRef.current = skydivePeek
  const compactBusyRef = useRef(false)
  const compactTimerRef = useRef<number | null>(null)
  /** 已经通知主进程结清过收件箱的任务 id，避免流式刷新时重复发 IPC */
  const ackedInboxTasksRef = useRef<Set<string>>(new Set())
  const phaseRef = useRef<CallPhase>('off')
  const recorderRef = useRef<ReturnType<typeof useRecorder> | null>(null)
  const voiceRef = useRef<VoiceTurn>(newVoiceTurn())
  /** 这一轮语音输入已经交给 Agent Runtime，等 agent:start 事件把 taskId 接回 voiceRef */
  const voiceAwaitingAgentRef = useRef(false)
  /** 正在用语音驱动的 Agent 任务 id；打断时要停止它，而不是 cancelChat */
  const voiceAgentTaskIdsRef = useRef<Set<string>>(new Set())
  const realtimeRef = useRef(false)
  const realtimePlayerRef = useRef<PcmPlayer | null>(null)
  const realtimeKeyToastRef = useRef(false)

  const threadRef = useRef<HTMLDivElement>(null)
  const bubbleScrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  /** 离底部多少 px 以内仍算「本来就在底部」，新流光进来时继续跟随 */
  const atBottomRef = useRef(true)
  /** 最近一次已经滚动到可见位置的待处理交互，避免用户操作输入框时反复拉回底部 */
  const lastInteractionScrollKeyRef = useRef('')

  const showToast = useCallback(
    (text: string, kind = 'info', timeout?: number) => setToast({ text, kind, timeout }),
    []
  )

  const openAttachment = useCallback(
    async (ref: ComposerFileReference) => {
      const result = await window.zhiliao.openDocumentReader(ref.path, agentIdRef.current)
      if (!result.ok) showToast(result.error ?? '无法预览这份文件', 'warn')
    },
    [showToast]
  )

  /** 剪贴板图片挂到输入框；发送前不弹提示，缩略图本身就是反馈。 */
  const attachClipboardImage = useCallback(
    (file: File) => {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result !== 'string') return
        // 剪贴板图片不是当前屏幕截图，不沿用旧的屏幕坐标 / AX 上下文。
        screenCtxRef.current = null
        setImage(reader.result)
        window.setTimeout(() => inputRef.current?.focus(), 0)
      }
      reader.onerror = () => showToast('读取剪贴板图片失败', 'warn')
      reader.readAsDataURL(file)
    },
    [showToast]
  )

  const handleComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      const clipboard = event.clipboardData
      if (!clipboard) return
      const itemFile = Array.from(clipboard.items ?? [])
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .find((file): file is File => Boolean(file))
      const file =
        itemFile ??
        Array.from(clipboard.files ?? []).find((entry) => entry.type.startsWith('image/'))
      if (!file) return
      event.preventDefault()
      attachClipboardImage(file)
    },
    [attachClipboardImage]
  )

  const changeTheme = useCallback(
    (theme: Settings['theme']): void => {
      setSettings((cur) => (cur ? { ...cur, theme } : cur))
      void window.zhiliao
        .setSettings({ theme })
        .then(setSettings)
        .catch((err) => {
          showToast(`切换主题失败：${err instanceof Error ? err.message : String(err)}`, 'warn')
        })
    },
    [showToast]
  )

  const flushPendingDeltas = useCallback(() => {
    if (deltaFrameRef.current !== null) {
      window.cancelAnimationFrame(deltaFrameRef.current)
      deltaFrameRef.current = null
    }
    const pending = pendingDeltasRef.current
    if (!pending.size) return
    pendingDeltasRef.current = new Map()
    setTurns((list) =>
      list.map((m) => {
        const delta = pending.get(m.id)
        return delta ? { ...m, text: m.text + delta } : m
      })
    )
  }, [])

  const queueDelta = useCallback(
    (id: string, text: string) => {
      if (!text) return
      const pending = pendingDeltasRef.current
      pending.set(id, (pending.get(id) ?? '') + text)
      if (deltaFrameRef.current !== null) return
      deltaFrameRef.current = window.requestAnimationFrame(() => {
        deltaFrameRef.current = null
        flushPendingDeltas()
      })
    },
    [flushPendingDeltas]
  )

  const resetPendingDeltas = useCallback(() => {
    if (deltaFrameRef.current !== null) {
      window.cancelAnimationFrame(deltaFrameRef.current)
      deltaFrameRef.current = null
    }
    pendingDeltasRef.current = new Map()
  }, [])

  useEffect(() => () => resetPendingDeltas(), [resetPendingDeltas])

  const onThreadScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }, [])

  const loadEvidenceImage = useCallback(
    (messageId: string, taskId: string, evidenceId: string) => {
      void window.zhiliao.agentEvidence(taskId, evidenceId).then((r) => {
        if (!r.ok || !r.image) {
          showToast(r.error ?? '这条画面证据已不可用', 'info', 2600)
          return
        }
        setTurns((list) =>
          list.map((m) =>
            m.id === messageId ? { ...m, evidenceImage: r.image } : m
          )
        )
      })
    },
    [showToast]
  )

  const setPhase = useCallback((p: CallPhase) => {
    phaseRef.current = p
    setCallPhase(p)
    void window.zhiliao.callState(p !== 'off', p, skydiveRef.current)
  }, [])

  useEffect(() => {
    void window.zhiliao.getSettings().then((s) => {
      setSettings(s)
    })
  }, [])

  useEffect(() => {
    void window.zhiliao.jevReady().then(setJevReady)
  }, [settings])

  // 首次设置入口只在主模型还没接好时出现；接好后（包括之后重启）不再打扰。
  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void Promise.all([window.zhiliao.configInfo(), window.zhiliao.hasApiKey()])
        .then(([info, hasMain]) => {
          if (alive) setChatModelReady(isChatModelReady(info, hasMain))
        })
        .catch(() => {
          if (alive) setChatModelReady(false)
        })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      window.removeEventListener('focus', refresh)
    }
  }, [settings])

  useEffect(() => {
    const loadAgent = (): void => {
      void window.zhiliao.agentWindowContext().then(async (ctx) => {
        if (ctx.agentId) setAgent(await window.zhiliao.agentGet(ctx.agentId))
      })
    }
    loadAgent()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type !== 'agents:changed') return
      loadAgent()
    })
    return off
  }, [])

  // 输入框 @ / 指令：桌面智能体与最近对话的候选（打开菜单时取最新状态）。
  useEffect(() => {
    const refresh = (): void => {
      void window.zhiliao.composerTargets().then(setComposerTargets).catch(() => undefined)
    }
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'agents:changed') refresh()
    })
    return off
  }, [agent?.id])

  useEffect(() => {
    if (!composerMenuOpen) return
    let alive = true
    void window.zhiliao
      .composerTargets()
      .then((targets) => {
        if (alive) setComposerTargets(targets)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [composerMenuOpen, agent?.id])

  const composerAtQuery = composerTrigger?.kind === 'at' ? composerTrigger.query : null
  useEffect(() => {
    if (composerAtQuery === null) {
      setComposerLoading(false)
      return
    }
    if (/^https?:\/\//i.test(composerAtQuery)) {
      // 网址查询只需要「添加链接」候选，不需要扫工作区。
      setComposerFiles([])
      setComposerLoading(false)
      return
    }
    let alive = true
    const seq = ++composerFileSeqRef.current
    setComposerLoading(true)
    // 连续打字时不要每个字符都扫一次工作区目录。
    const timer = window.setTimeout(() => {
      void window.zhiliao
        .composerFiles(composerAtQuery)
        .then((files) => {
          if (!alive || seq !== composerFileSeqRef.current) return
          setComposerFiles(files)
          setComposerLoading(false)
        })
        .catch(() => {
          if (!alive || seq !== composerFileSeqRef.current) return
          setComposerFiles([])
          setComposerLoading(false)
        })
    }, 70)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [composerAtQuery])

  useEffect(() => {
    setComposerIndex(0)
  }, [composerTrigger?.kind, composerTrigger?.start, composerTrigger?.query, composerLauncherOpen])

  // 点菜单 / 输入框 / ＋ 按钮以外的地方关闭菜单；键盘 Esc 由 keydown 处理。
  useEffect(() => {
    if (!composerMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null
      if (!target || typeof target.closest !== 'function') return
      if (target.closest('.composer-menu, .composer-plus, .input')) return
      setComposerLauncherOpen(false)
      setComposerDismissed(composerTriggerKey(composerTriggerRef.current))
      setComposerTrigger(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [composerMenuOpen])

  useEffect(() => {
    setComposerIndex((index) => Math.min(index, Math.max(0, composerMenuItems.length - 1)))
  }, [composerMenuItems.length])

  // 窗口打开 / 重连时，把主进程里仍在等待用户回答或确认的卡片恢复出来
  useEffect(() => {
    let alive = true
    void window.zhiliao
      .agentPending()
      .then((r) => {
        if (!alive) return
        if (r.asks[0]) setAgentAsk({ taskId: r.asks[0].taskId, request: r.asks[0] })
        if (r.confirms[0]) {
          setAgentConfirm({ taskId: r.confirms[0].taskId, request: r.confirms[0] })
        }
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [agent?.id])

  // 窗口重建后，从主进程持久任务补回结果/等待/交付物；不依赖当时的流式连接。
  useEffect(() => {
    if (!sessionId) return
    let alive = true
    void window.zhiliao
      .agentStoredTasks()
      .then((tasks) => {
        if (!alive) return
        const relevant = tasks
          .filter(
            (task) =>
              task.sessionId === sessionId &&
              (!task.source || task.source === 'chat') &&
              task.agentId === (agent?.id ?? task.agentId)
          )
          .sort((a, b) => a.createdAt - b.createdAt)
        if (!relevant.length) return
        setTurns((prev) => {
          let next = prev
          for (const task of relevant) {
            const existing = next.findIndex((m) => m.id === task.id)
            if (task.chatUserTurnId) {
              // 新任务由主进程落盘。只修复检查点与会话之间中断的交付，避免补回已裁剪的历史。
              if (!['done', 'failed', 'stopped'].includes(task.status)) continue
              if (existing >= 0 && next[existing].taskStatus === task.status) continue
              const question = next.findIndex((m) => m.id === task.chatUserTurnId)
              if (existing < 0 && question < 0) continue
              next = next.slice()
              if (existing < 0) next.splice(question + 1, 0, taskToMsg(task))
              else next[existing] = taskToMsg(task)
              continue
            }
            if (existing >= 0) {
              next = next.map((m) =>
                m.id === task.id
                  ? {
                      ...m,
                      ...taskToMsg(task),
                      text: task.summary || m.text,
                      ts: m.ts ?? task.updatedAt
                    }
                  : m
              )
              continue
            }
            if (!next.some((m) => m.id === `${task.id}-q`)) {
              next = [
                ...next,
                {
                  id: `${task.id}-q`,
                  role: 'user',
                  text: task.goal,
                  ts: task.createdAt
                },
                taskToMsg(task)
              ]
            }
          }
          return next
        })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [sessionId, agent?.id])

  const applyStoredSession = useCallback((session: ChatSession) => {
    const restored = msgsFromStored(session.turns)
    savedSnapshotRef.current = { id: session.id, turns: savedTurnsOf(restored) }
    sessionIdRef.current = session.id
    createdAtRef.current = session.createdAt
    setSessionId(session.id)
    setTurns(restored)
  }, [])

  const syncStoredTurns = useCallback((session: ChatSession) => {
    const restored = msgsFromStored(session.turns)
    savedSnapshotRef.current = { id: session.id, turns: savedTurnsOf(restored) }
    setTurns((current) => {
      const local = new Map(current.map((turn) => [turn.id, turn]))
      return restored.map((turn) => {
        const previous = local.get(turn.id)
        return previous ? { ...previous, pending: false, waitingOperations: undefined, ...turn } : turn
      })
    })
  }, [])

  // 同一身份的各桌面宠物共享当前会话：新开浮层时恢复上次使用的会话
  useEffect(() => {
    const id = agent?.id
    if (!id || restoredSessionRef.current) return
    restoredSessionRef.current = true
    if (turnsRef.current.length) return
    let saved = ''
    try {
      saved = localStorage.getItem(sessionStorageKey(id)) ?? ''
    } catch {
      /* ignore */
    }
    if (!saved) return
    const initialId = sessionIdRef.current
    void window.zhiliao.sessionGet(saved).then((s) => {
      if (!s || sessionIdRef.current !== initialId || turnsRef.current.length) return
      applyStoredSession(s)
    }).catch(() => showToast('无法恢复上次对话', 'warn'))
  }, [agent?.id, applyStoredSession, showToast])

  useEffect(() => {
    if (!atBottomRef.current) return
    const el = threadRef.current
    if (!el) return
    // 强制排版（scrollTop = scrollHeight）也留到一帧里只做一次；
    // 用户明确往上翻之后，新内容进来不再把视野拉回底部。
    const frame = window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [turns])

  // 待处理交互属于对话流：出现时主动滚到它那里，而不是浮在内容上挡住阅读。
  const pendingInteractionKey = [
    agentAsk ? `ask:${agentAsk.request.questionId}` : '',
    agentBudget ? `budget:${agentBudget.taskId}:${agentBudget.kind}:${agentBudget.used}` : '',
    agentConfirm ? `confirm:${agentConfirm.request.callId}` : '',
    uiDesktop ? `desktop:${uiDesktop.requestId}` : ''
  ]
    .filter(Boolean)
    .join('|')
  useEffect(() => {
    if (!pendingInteractionKey) {
      lastInteractionScrollKeyRef.current = ''
      return
    }
    const key = `${mode}:${pendingInteractionKey}`
    if (lastInteractionScrollKeyRef.current === key) return
    const scroller = mode === 'panel' ? threadRef.current : bubbleScrollRef.current
    if (!scroller) return
    const frame = window.requestAnimationFrame(() => {
      scroller.scrollTop = scroller.scrollHeight
      lastInteractionScrollKeyRef.current = key
    })
    return () => window.cancelAnimationFrame(frame)
  }, [inboxOpen, mode, pendingInteractionKey, scriptsOpen, todayOpen])

  // 回合结束或进入外部等待时立即提交，切换会话不会取消旧会话的保存。
  useLayoutEffect(() => {
    if (!turns.length || turns.some((m) => m.pending && !m.waitingOperations?.length)) return
    const stored = savedTurnsOf(turns).slice(-200)
    if (!stored.length) return
    const previous = savedSnapshotRef.current
    const base = previous?.id === sessionId ? previous.turns : []
    const byId = new Map(base.map((turn) => [turn.id, turn]))
    const changes: SessionPatch['changes'] = []
    const visible = new Set(turns.map((turn) => turn.id))
    for (const before of base) {
      if (!visible.has(before.id)) changes.push({ before })
    }
    for (const after of stored) {
      const before = byId.get(after.id)
      if (before && JSON.stringify(before) === JSON.stringify(after)) continue
      const replyTo = after.role === 'assistant' && visible.has(`${after.id}-q`) ? `${after.id}-q` : undefined
      changes.push({ before, after, replyTo })
    }
    if (!changes.length) return
    const snapshot = { id: sessionId, turns: stored }
    savedSnapshotRef.current = snapshot
    rememberSession(agentIdRef.current, sessionId)
    const title = turns.find((m) => m.role === 'user')?.text.slice(0, 40) || '新对话'
    void window.zhiliao.sessionSave({
      id: sessionId,
      ...(previous?.id !== sessionId ? { create: { title, createdAt: createdAtRef.current } } : {}),
      changes
    }).then((result) => {
      if (!result) throw new Error('会话已删除')
      if (savedSnapshotRef.current !== snapshot || sessionIdRef.current !== sessionId) return
      if (turnsRef.current !== turns || streamRef.current.size || agentTaskRef.current) return
      if (JSON.stringify(stored) !== JSON.stringify(savedTurnsOf(msgsFromStored(result.turns)))) {
        syncStoredTurns(result)
      }
    }).catch(() => {
      if (savedSnapshotRef.current === snapshot) savedSnapshotRef.current = previous
      showToast('对话未能保存到历史记录', 'warn')
    })
  }, [turns, sessionId, showToast, syncStoredTurns])

  // 从会话历史恢复的 waiting 回合：重新接上任务，等待卡片 / 停止按钮才能继续工作。
  useEffect(() => {
    if (agentTaskRef.current) return
    const waiting = turns.find((m) => m.waitingOperations?.length && m.taskId)
    if (!waiting?.taskId) return
    agentTaskRef.current = waiting.taskId
    setAutoRunning(true)
    setAutoPaused(false)
  }, [turns])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), toast.timeout ?? 4600)
    return () => window.clearTimeout(t)
  }, [toast])

  const historyOf = (list: Msg[]): ChatArgs['history'] =>
    list
      .map((m) => ({
        m,
        // 被打断的语音回答只把用户真正听到的部分交给模型；没念出来的已经不成立了
        text: m.role === 'assistant' && m.spoken !== undefined ? m.spoken : m.text
      }))
      .filter(({ m, text }) => text.trim() && !m.pending)
      .slice(-8)
      .map(({ m, text }) => ({ role: m.role, text: text.slice(0, 2000) }))

  const chatWaiters = useRef<Map<string, (r: { text: string; error?: string }) => void>>(new Map())

  const startChat = useCallback((args: ChatArgs) => {
    streamRef.current.set(args.id, '')
    setBusyId(args.id)
    const done = new Promise<{ text: string; error?: string }>((resolve) => {
      chatWaiters.current.set(args.id, resolve)
    })
    void window.zhiliao
      .chat({
      id: args.id,
      text: args.text,
      source: args.source,
      intent: args.intent,
      imageDataUrl: args.imageDataUrl,
      context: args.appName ? { appName: args.appName } : undefined,
      history: args.history,
      voiceCall: args.voiceCall,
      ...(args.references?.length ? { references: args.references } : {})
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.message : String(err)
        const waiter = chatWaiters.current.get(args.id)
        chatWaiters.current.delete(args.id)
        streamRef.current.delete(args.id)
        setBusyId((cur) => (cur === args.id ? null : cur))
        setTurns((list) =>
          list.map((m) => (m.id === args.id ? { ...m, pending: false, error } : m))
        )
        waiter?.({ text: '', error })
      })
    return done
  }, [])

  const cancelInflightChats = useCallback(() => {
    for (const id of chatWaiters.current.keys()) void window.zhiliao.cancelChat(id)
  }, [])

  const askSelection = useCallback(
    (payload: { text: string; appName?: string }) => {
      const id = crypto.randomUUID()
      setTurns((prev) => [
        ...prev,
        {
          id: `${id}-q`,
          role: 'user',
          text: payload.text,
          note: payload.appName ? `来自 ${payload.appName}` : undefined
        },
        { id, role: 'assistant', text: '', pending: true }
      ])
      startChat({
        id,
        text: payload.text,
        source: 'selection',
        appName: payload.appName,
        history: historyOf(turnsRef.current)
      })
    },
    [startChat]
  )

  /** 带图提问：显示一句短话，实际带上 intent 让主进程换提示词 */
  const sendImageQuestion = useCallback(
    (img: string, display: string, intent?: ShotIntent, fresh = false) => {
      const id = crypto.randomUUID()
      setTurns((prev) => [
        ...prev,
        { id: `${id}-q`, role: 'user', text: display, image: img },
        { id, role: 'assistant', text: '', pending: true }
      ])
      startChat({
        id,
        text: display,
        source: 'image',
        intent,
        imageDataUrl: img,
        history: fresh ? [] : historyOf(turnsRef.current)
      })
      setInput('')
      setImage(null)
    },
    [startChat]
  )

  /** 框选完成后：提取文字/翻译直接做，普通提问就挂到输入框等你写 */
  const attachShot = useCallback(
    (shot: ShotResult) => {
      // 每次截图都当作一个新 session：先清空上文，避免上一轮的内容干扰识图
      newSessionRef.current()

      const intent = shot.intent
      if (intent === 'ocr' || intent === 'translate' || intent === 'table') {
        sendImageQuestion(shot.dataUrl, INTENT_LABEL[intent], intent, true)
        return
      }
      setImage(shot.dataUrl)
      window.setTimeout(() => inputRef.current?.focus(), 120)
    },
    [sendImageQuestion]
  )

  const listenAgain = useCallback(async () => {
    if (!callRef.current) return
    if (realtimeRef.current) return
    const v = voiceRef.current
    if (v.hangup) {
      v.hangup = false
      endCallRef.current()
      return
    }
    v.barge = null
    v.paused = false
    v.current = ''
    // 这一轮已经完整念完；之后用户开口是新一轮，不再算打断
    v.id = null
    v.streaming = false
    v.done = false
    setPhase('listening')
    const rec = recorderRef.current
    if (!rec) return
    try {
      if (rec.recording) {
        // 麦克风一直开着（朗读期间在 monitor），这里只需要切回「收音」并丢掉旧的
        rec.reset()
        rec.setMode('listen')
      } else {
        await rec.start('listen')
      }
    } catch {
      /* useRecorder 自己会报错 */
    }
  }, [setPhase])

  /** 思考/朗读期间把麦克风开成「只听不送」，用来抓打断；echo 表示此时正在外放朗读 */
  const ensureMonitor = useCallback(async (echo: boolean) => {
    const rec = recorderRef.current
    if (!rec) return
    try {
      if (!rec.recording) {
        await rec.start('monitor', { echo })
        return
      }
      if (rec.monitorEcho() === echo) return
      rec.setMode('monitor', { echo })
    } catch {
      /* ignore */
    }
  }, [])

  /** 边生成边念：队列里有完整句子就马上读，读完再等下一句 */
  const drainVoiceSpeech = useCallback(async () => {
    const v = voiceRef.current
    if (!callRef.current || v.pumping || v.paused || v.interrupted) return
    v.pumping = true
    const session = v.session
    try {
      while (callRef.current && v.session === session && !v.paused && !v.interrupted) {
        const sentence = v.queue.shift()
        if (!sentence) break
        if (recorderRef.current?.monitorEcho() !== true) await ensureMonitor(true)
        if (v.session !== session || !callRef.current || v.paused || v.interrupted) break
        v.current = sentence
        setPhase('speaking')
        try {
          await window.zhiliao.speak(sentence)
        } catch {
          /* 单句合成失败不挡后面 */
        }
        if (v.session !== session || !callRef.current || v.paused || v.interrupted) break
        v.spoken += sentence
        v.lastSentence = sentence
        v.current = ''
      }
    } finally {
      if (v.session === session) v.pumping = false
    }
    if (v.session !== session || !callRef.current || v.paused || v.interrupted) return
    if (v.queue.length) {
      // 退出循环时正好又收到新句子
      void drainVoiceSpeech()
      return
    }
    if (v.done) void listenAgain()
  }, [ensureMonitor, listenAgain, setPhase])
  const drainVoiceRef = useRef(drainVoiceSpeech)
  drainVoiceRef.current = drainVoiceSpeech

  /** 误触发（噪音/喇叭漏音）：回到原来的回答，从下一句接着念 */
  const resumeVoiceTurn = useCallback(() => {
    const v = voiceRef.current
    if (!callRef.current) return
    v.barge = null
    v.paused = false
    // 误报时刚才那句被掐断了，从这句开头接着念，别漏内容
    if (v.current) {
      v.queue.unshift(v.current)
      v.current = ''
    }
    if (v.queue.length || v.done) {
      void drainVoiceSpeech()
      return
    }
    if (v.streaming) {
      setPhase('thinking')
      void ensureMonitor(false)
      return
    }
    void listenAgain()
  }, [drainVoiceSpeech, ensureMonitor, listenAgain, setPhase])

  /**
   * 真正打断/挂断：停播、丢掉后面没念的句子、取消还在生成的回答，
   * 并把这条 assistant 消息截断到「已经念出来」的部分，
   * 避免模型以为用户听过没听到的话（对应 OpenAI 的 conversation.item.truncate）。
   */
  const abortVoiceTurn = useCallback((): { id: string; spoken: string } | null => {
    const v = voiceRef.current
    v.session += 1
    v.paused = false
    v.queue = []
    v.buffer.reset()
    v.streaming = false
    v.done = false
    v.interrupted = true
    v.current = ''
    v.barge = null
    v.hangup = false
    const id = v.id
    const spoken = v.spoken
    v.id = null
    v.spoken = ''
    void window.zhiliao.stopSpeak()
    if (!id) return null
    if (voiceAgentTaskIdsRef.current.has(id)) void window.zhiliao.agentStop(id)
    else void window.zhiliao.cancelChat(id)
    setTurns((list) =>
      list.map((m) => (m.id === id ? { ...m, interrupted: true, spoken, pending: false } : m))
    )
    return { id, spoken }
  }, [])
  const abortVoiceRef = useRef(abortVoiceTurn)
  abortVoiceRef.current = abortVoiceTurn

  /**
   * 朗读或思考时听到用户开口：立刻停播，把最近的声音留作这一轮输入，
   * 等用户说完后整段交给 ASR 确认。确认是插话就直接成为下一轮，不用重说。
   */
  const beginBarge = useCallback(() => {
    if (!callRef.current) return
    if (realtimeRef.current) return
    const v = voiceRef.current
    if (v.barge) return
    const phase = phaseRef.current
    if (phase !== 'speaking' && phase !== 'thinking') return
    if (!v.id && !v.streaming) return
    v.barge = { spoken: v.current || v.lastSentence }
    v.paused = true
    void window.zhiliao.stopSpeak()
    setPhase('listening')
    const rec = recorderRef.current
    if (rec?.recording) rec.captureBarge(2.6)
    else void rec?.start('listen')
  }, [setPhase])
  const beginBargeRef = useRef(beginBarge)
  beginBargeRef.current = beginBarge

  const newSessionRef = useRef<() => void>(() => {})

  const handleAudio = useCallback(
    async (wav: ArrayBuffer) => {
      const s = settingsRef.current
      if (s && !s.asrEnabled) {
        showToast('语音识别已经在设置里关掉了', 'warn')
        if (callRef.current) await listenAgain()
        return
      }
      const inCall = callRef.current
      if (inCall) setPhase('thinking')
      else setTranscribing(true)
      try {
        const res = await window.zhiliao.submitAudio(wav)
        if (!res.ok) {
          showToast(res.error ?? '语音识别失败', 'error')
          if (callRef.current) {
            if (voiceRef.current.barge) resumeVoiceTurn()
            else await listenAgain()
          }
          return
        }
        const text = (res.text ?? '').trim()
        const v = voiceRef.current
        // 这次录音是「打断时开口说的话」：先确认不是喇叭漏音或噪音
        if (inCall && v.barge) {
          if (!text || decideInterruption(text, v.barge.spoken) === 'ignore') {
            resumeVoiceTurn()
            return
          }
        }
        if (!text) {
          if (inCall) {
            if (v.barge) resumeVoiceTurn()
            else await listenAgain()
          } else {
            showToast('没听清，再说一次？', 'warn')
          }
          return
        }
        // Skydive 里边做边听：用户开口是在调整正在执行的任务，不是要推倒重来。
        const activeAgentTask = agentTaskRef.current
        if (
          activeAgentTask &&
          shouldSteerSkydiveTask({
            inCall,
            barge: Boolean(v.barge),
            skydive: skydiveRef.current,
            hasAgentTask: true,
            voiceTask: voiceAgentTaskIdsRef.current.has(activeAgentTask)
          })
        ) {
          const steer = await window.zhiliao.agentSteer(activeAgentTask, text, 'steer')
          if (steer.ok) {
            v.barge = null
            v.hangup = false
            v.paused = false
            v.queue = []
            v.current = ''
            v.buffer.reset()
            setCallHint(text)
            setTurns((prev) => [
              ...prev,
              { id: `${crypto.randomUUID()}-steer`, role: 'user', text, fromVoice: true }
            ])
            setPhase('thinking')
            void ensureMonitor(false)
            return
          }
        }
        // 确认是插话：作废旧回答，只保留用户真正听到的部分
        const interrupted = inCall && v.barge ? abortVoiceTurn() : null
        setCallHint(text)
        const id = crypto.randomUUID()
        const img = imageRef.current
        const ctx = screenCtxRef.current
        let prompt = text
        if (img && ctx) {
          prompt = [
            text,
            '',
            `（当前屏幕截图 ${ctx.map.pixelWidth}×${ctx.map.pixelHeight} 像素，对应屏幕 ${ctx.map.screenWidth}×${ctx.map.screenHeight} 点）`,
            ctx.treeText
              ? `界面元素（能对上就用 id 操作）：\n${ctx.treeText}`
              : '（没有读到界面元素，只能用坐标）'
          ].join('\n')
          pendingMapRef.current.set(id, ctx.map)
          pendingExtraRef.current.set(id, { token: ctx.token, goal: text, nodeTitles: ctx.nodeTitles })
        }
        const historySource = interrupted
          ? turnsRef.current.map((m) =>
              m.id === interrupted.id
                ? { ...m, interrupted: true, spoken: interrupted.spoken, pending: false }
                : m
            )
          : turnsRef.current
        // 语音提问（含打电话）默认交给同一身份的 Agent Runtime，不再靠关键词判断能否动手。
        // 只有显式关闭「启用主进程 Agent 循环」时才回退到原来的低延迟语音链路。
        if (settingsRef.current?.agent.enabled !== false) {
          if (inCall) voiceAwaitingAgentRef.current = true
          let res: { taskId: string; error?: string }
          try {
            res = await window.zhiliao.agentStart(text, {
              source: 'chat',
              ...(inCall ? { suppressScreenText: true } : { fromVoice: true }),
              sessionId,
              chatSession: sessionOptions(sessionId),
              noMemory: tempChat,
              deepPlan: agentDeep,
              history: historyOf(historySource),
              ...(img ? { imageDataUrl: img } : {}),
              ...(inCall
                ? {
                    contextNote: `${skydiveRef.current ? SKYDIVE_TASK_NOTE : VOICE_CALL_TASK_NOTE}\n\n${LEGACY_VOICE_HANGUP_NOTE}`
                  }
                : {})
            })
          } catch (err) {
            if (inCall) voiceAwaitingAgentRef.current = false
            showToast(err instanceof Error ? err.message : String(err), 'warn')
            if (inCall) {
              if (!callRef.current) return
              await listenAgain()
            }
            return
          }
          if (!res.taskId) {
            if (inCall) voiceAwaitingAgentRef.current = false
            showToast(res.error ?? '任务没有启动', 'warn')
            if (inCall) {
              if (!callRef.current) return
              await listenAgain()
            }
            return
          }
          if (inCall) {
            if (!callRef.current) {
              // 等 agentStart 返回的间隙用户已经挂断：别让任务在后台继续操作电脑
              voiceAwaitingAgentRef.current = false
              void window.zhiliao.agentStop(res.taskId)
              return
            }
            // 任务正在跑：把麦克风开成监听，用户随时开口都能打断；taskId 会在 agent:start 里接上
            void ensureMonitor(false)
            return
          }
          // 普通语音提问：和文字发送一样清掉挂着的图和屏幕快照上下文
          setImage(null)
          screenCtxRef.current = null
          return
        }
        const userMsg: Msg = {
          id: `${id}-q`,
          role: 'user',
          text,
          image: img ?? undefined,
          fromVoice: inCall
        }
        const assistantMsg: Msg = { id, role: 'assistant', text: '', pending: true }
        if (inCall) {
          const vt = voiceRef.current
          vt.session += 1
          vt.id = id
          vt.streaming = true
          vt.done = false
          vt.buffer.reset()
          vt.queue = []
          vt.current = ''
          vt.lastSentence = ''
          vt.spoken = ''
          vt.paused = false
          vt.pumping = false
          vt.interrupted = false
          vt.barge = null
          vt.hangup = false
          const nextTurns = [...historySource, userMsg, assistantMsg]
          setTurns(nextTurns)
          turnsRef.current = nextTurns
        } else {
          setTurns((prev) => [...prev, userMsg, assistantMsg])
        }
        startChat({
          id,
          text: prompt,
          source: img ? 'image' : 'voice',
          intent: img && ctx ? 'screen' : undefined,
          imageDataUrl: img ?? undefined,
          history: historyOf(historySource),
          voiceCall: inCall
        })
        if (img) {
          setImage(null)
          screenCtxRef.current = null
        }
        // 回答还没出来就把麦克风开成监听：思考时用户也能开口打断
        if (inCall) void ensureMonitor(false)
      } finally {
        if (!inCall) setTranscribing(false)
      }
    },
    [
      abortVoiceTurn,
      agentDeep,
      ensureMonitor,
      listenAgain,
      resumeVoiceTurn,
      sessionId,
      setPhase,
      showToast,
      startChat,
      tempChat
    ]
  )

  const cleanupRealtimeLocal = useCallback(() => {
    realtimePlayerRef.current?.stop()
    realtimePlayerRef.current?.close()
    realtimePlayerRef.current = null
    recorderRef.current?.cancel()
    realtimeRef.current = false
    setRealtimeActive(false)
    onTranscript({ kind: 'clear-live' })
  }, [onTranscript])

  /** 通话结束 / 异常中断时确保从 Skydive 小圆点恢复成对话窗口 */
  const releaseSkydiveCompact = useCallback(() => {
    if (compactTimerRef.current !== null) {
      window.clearTimeout(compactTimerRef.current)
      compactTimerRef.current = null
    }
    if (!skydiveCompactRef.current) return
    compactBusyRef.current = true
    void window.zhiliao
      .callCompact(false)
      .catch(() => undefined)
      .finally(() => {
        if (skydiveCompactRef.current) {
          skydiveCompactRef.current = false
          setSkydiveCompact(false)
        }
        compactBusyRef.current = false
      })
  }, [])

  const finishRealtimeCall = useCallback(() => {
    callRef.current = false
    skydiveRef.current = false
    setSkydiveActive(false)
    skydivePeekRef.current = false
    setSkydivePeek(false)
    releaseSkydiveCompact()
    cleanupRealtimeLocal()
    setCallHint('')
    setPhase('off')
  }, [cleanupRealtimeLocal, releaseSkydiveCompact, setPhase])

  const handleRealtimeEvent = useCallback(
    (event: RealtimeVoiceEvent) => {
      switch (event.kind) {
        case 'state': {
          if (!realtimeRef.current) break
          if (event.state === 'off') {
            finishRealtimeCall()
            break
          }
          setPhase(event.state)
          break
        }
        case 'audio': {
          if (!realtimeRef.current) break
          realtimePlayerRef.current?.pushBase64(event.audio)
          break
        }
        case 'clear': {
          realtimePlayerRef.current?.stop()
          break
        }
        case 'live':
          if (realtimeRef.current) onTranscript(event)
          break
        case 'turn':
        case 'turn-update':
        case 'drop':
          onTranscript(event)
          break
        case 'error': {
          showToast(event.message, event.fatal ? 'error' : 'warn')
          break
        }
        case 'hangup': {
          // 模型已经调用 end_call 并说完告别：等播放器里的最后一段音频放完再收线。
          const player = realtimePlayerRef.current
          const startedAt = Date.now()
          const waitForPlayback = (): void => {
            if (!realtimeRef.current || realtimePlayerRef.current !== player) return
            if (player?.playing && Date.now() - startedAt < 20_000) {
              window.setTimeout(waitForPlayback, 80)
              return
            }
            void window.zhiliao.realtimeStop()
            finishRealtimeCall()
          }
          waitForPlayback()
          break
        }
        case 'closed': {
          if (realtimeRef.current || callRef.current) finishRealtimeCall()
          break
        }
      }
    },
    [finishRealtimeCall, onTranscript, setPhase, showToast]
  )
  const realtimeEventHandlerRef = useRef(handleRealtimeEvent)
  realtimeEventHandlerRef.current = handleRealtimeEvent

  const sendRealtimePcm = useCallback((chunk: ArrayBuffer) => {
    if (!realtimeRef.current) return
    void window.zhiliao.realtimeAudio(chunk)
  }, [])

  const recorder = useRecorder({
    onDone: (wav) => {
      if (!realtimeRef.current) void handleAudio(wav)
    },
    onError: (msg) => {
      showToast(msg, 'warn')
      if (realtimeRef.current) {
        void window.zhiliao.realtimeStop()
        finishRealtimeCall()
        return
      }
      if (callRef.current) {
        callRef.current = false
        skydiveRef.current = false
        setSkydiveActive(false)
        skydivePeekRef.current = false
        setSkydivePeek(false)
        abortVoiceRef.current()
        setPhase('off')
      }
    },
    // 朗读或思考时听到人声 → 立刻停播，进入插话确认
    onSpeechStart: () => {
      if (!realtimeRef.current) beginBargeRef.current()
    },
    onPcm: sendRealtimePcm
  })
  recorderRef.current = recorder

  const startCall = useCallback(async (opts?: { skydive?: boolean }) => {
    if (callRef.current) return
    const skydive = opts?.skydive === true
    callRef.current = true
    skydiveRef.current = skydive
    setSkydiveActive(skydive)
    skydivePeekRef.current = false
    setSkydivePeek(false)
    // 通话接管麦克风：先把面板里正在进行的语音输入停掉，避免复用错采样率的录音上下文
    if (recorderRef.current?.recording) recorderRef.current.cancel()
    const s = settingsRef.current
    // 在用户点击 / 快捷键的手势里把播放音频上下文先唤醒
    const gesturePlayer = new PcmPlayer()
    void gesturePlayer.ensure().catch(() => undefined)
    let info: Awaited<ReturnType<typeof window.zhiliao.realtimeInfo>> | null = null
    try {
      info = await window.zhiliao.realtimeInfo()
    } catch {
      info = null
    }
    if (!callRef.current) {
      gesturePlayer.close()
      return
    }
    if (info?.config.enabled) {
      if (!info.ready) {
        if (!realtimeKeyToastRef.current) {
          realtimeKeyToastRef.current = true
          showToast(
            `千问实时语音还没配置好：${info.error ?? '请在设置里配置 routerplus 的 qwen-realtime 连接'}，先用原来的语音链路`,
            'warn',
            3600
          )
        }
      } else {
        realtimeRef.current = true
        setRealtimeActive(true)
        onTranscript({ kind: 'reset' })
        setCallHint('')
        setPhase('connecting')
        const v = voiceRef.current
        v.session += 1
        v.id = null
        v.streaming = false
        v.done = false
        v.buffer.reset()
        v.queue = []
        v.current = ''
        v.lastSentence = ''
        v.spoken = ''
        v.paused = false
        v.pumping = false
        v.interrupted = false
        v.barge = null
        v.hangup = false
        const player = gesturePlayer
        realtimePlayerRef.current = player
        let connected = false
        try {
          await player.ensure()
          if (!callRef.current || realtimePlayerRef.current !== player) {
            player.close()
            return
          }
          const mic = await window.zhiliao.requestMic()
          if (!callRef.current || realtimePlayerRef.current !== player) {
            player.close()
            return
          }
          if (!mic) throw new Error('麦克风没被允许')
          const started = await window.zhiliao.realtimeStart(skydive)
          if (!callRef.current || realtimePlayerRef.current !== player) {
            if (started.ok) void window.zhiliao.realtimeStop()
            player.close()
            return
          }
          if (!started.ok) throw new Error(started.error ?? '实时语音连接失败')
          connected = true
          await recorder.start('stream', { echo: false })
          // 接通后由主进程的 state 事件推进 phase
          return
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          const owned = realtimePlayerRef.current === player
          if (owned) {
            if (connected) void window.zhiliao.realtimeStop()
            player.close()
            realtimePlayerRef.current = null
            recorderRef.current?.cancel()
            realtimeRef.current = false
            setRealtimeActive(false)
            onTranscript({ kind: 'clear-live' })
            setPhase('off')
          } else {
            player.close()
          }
          if (!owned || !callRef.current) return
          showToast(`千问实时语音没接通：${message}，先用原来的语音链路`, 'warn', 4200)
        }
      }
    }
    if (!callRef.current) {
      if (realtimePlayerRef.current === gesturePlayer) {
        gesturePlayer.close()
        realtimePlayerRef.current = null
      } else {
        gesturePlayer.close()
      }
      return
    }
    if (realtimePlayerRef.current === gesturePlayer) {
      gesturePlayer.close()
      realtimePlayerRef.current = null
    }
    if (s && !s.asrEnabled) {
      showToast('语音识别已经在设置里关掉了', 'warn')
      callRef.current = false
      skydiveRef.current = false
      setSkydiveActive(false)
      skydivePeekRef.current = false
      setSkydivePeek(false)
      setPhase('off')
      return
    }
    voiceAwaitingAgentRef.current = false
    callRef.current = true
    const v = voiceRef.current
    v.session += 1
    v.id = null
    v.streaming = false
    v.done = false
    v.buffer.reset()
    v.queue = []
    v.current = ''
    v.lastSentence = ''
    v.spoken = ''
    v.paused = false
    v.pumping = false
    v.interrupted = false
    v.barge = null
    v.hangup = false
    setCallHint('')
    setPhase('listening')
    await window.zhiliao.requestMic()
    await recorder.start('listen')
  }, [onTranscript, recorder, setPhase, showToast])

  /** 手动点「打断」：停掉当前回答并开始听下一句 */
  const interruptCall = useCallback(() => {
    if (!callRef.current) return
    if (realtimeRef.current) {
      realtimePlayerRef.current?.stop()
      void window.zhiliao.realtimeCancel()
      return
    }
    abortVoiceTurn()
    setPhase('listening')
    const rec = recorderRef.current
    if (rec?.recording) {
      rec.reset()
      rec.setMode('listen')
    } else {
      void rec?.start('listen')
    }
  }, [abortVoiceTurn, setPhase])

  const endCall = useCallback(() => {
    if (!callRef.current) return
    voiceAwaitingAgentRef.current = false
    skydiveRef.current = false
    setSkydiveActive(false)
    skydivePeekRef.current = false
    setSkydivePeek(false)
    releaseSkydiveCompact()
    if (realtimeRef.current) {
      void window.zhiliao.realtimeStop()
      realtimeRef.current = false
      callRef.current = false
      realtimePlayerRef.current?.stop()
      realtimePlayerRef.current?.close()
      realtimePlayerRef.current = null
      recorder.cancel()
      setRealtimeActive(false)
      onTranscript({ kind: 'clear-live' })
      setCallHint('')
      setPhase('off')
      return
    }
    callRef.current = false
    abortVoiceTurn()
    recorder.cancel()
    setPhase('off')
  }, [abortVoiceTurn, onTranscript, recorder, releaseSkydiveCompact, setPhase])

  /** Skydive 收起：先播一小段圆点出现的动画，再把窗口真正缩成 104×104 */
  const collapseSkydive = useCallback(() => {
    if (!skydiveRef.current || skydiveCompactRef.current || compactBusyRef.current) return
    compactBusyRef.current = true
    skydiveCompactRef.current = true
    setSkydiveCompact(true)
    if (compactTimerRef.current !== null) window.clearTimeout(compactTimerRef.current)
    compactTimerRef.current = window.setTimeout(() => {
      compactTimerRef.current = null
      if (!skydiveRef.current) {
        // 收起动画还没播完通话就结束了：不要再把窗口缩成小圆点
        skydiveCompactRef.current = false
        setSkydiveCompact(false)
        compactBusyRef.current = false
        return
      }
      void window.zhiliao
        .callCompact(true)
        .then((r) => {
          if (r.ok) return
          skydiveCompactRef.current = false
          setSkydiveCompact(false)
          compactBusyRef.current = false
        })
        .catch(() => {
          skydiveCompactRef.current = false
          setSkydiveCompact(false)
          compactBusyRef.current = false
        })
    }, 160)
  }, [])

  const expandSkydive = useCallback(() => {
    if (!skydiveCompactRef.current || compactBusyRef.current) return
    compactBusyRef.current = true
    void window.zhiliao
      .callCompact(false)
      .then((r) => {
        if (!r.ok) {
          compactBusyRef.current = false
          return
        }
        // 主进程通常先发出 call:compact(false) 事件；没收到时在这里兜底展开
        if (!skydiveCompactRef.current) return
        skydiveCompactRef.current = false
        setSkydiveCompact(false)
        compactBusyRef.current = false
      })
      .catch(() => {
        compactBusyRef.current = false
      })
  }, [])

  useEffect(
    () => () => {
      if (compactTimerRef.current !== null) window.clearTimeout(compactTimerRef.current)
    },
    []
  )

  const askSelectionRef = useRef(askSelection)
  askSelectionRef.current = askSelection
  const attachShotRef = useRef(attachShot)
  attachShotRef.current = attachShot
  const startCallRef = useRef(startCall)
  startCallRef.current = startCall
  endCallRef.current = endCall
  const showToastRef = useRef(showToast)
  showToastRef.current = showToast
  const listenAgainRef = useRef(listenAgain)
  listenAgainRef.current = listenAgain

  const refreshBriefingUnread = useCallback((): void => {
    void window.zhiliao
      .briefingsList(60)
      .then((list) => setBriefingUnread(list.filter((b) => !b.read && !b.quiet).length))
      .catch(() => undefined)
  }, [])
  const refreshBriefingUnreadRef = useRef(refreshBriefingUnread)
  refreshBriefingUnreadRef.current = refreshBriefingUnread

  const refreshInboxCount = useCallback((): void => {
    void Promise.all([
      window.zhiliao.notificationsList(1000),
      window.zhiliao.commitmentsList()
    ])
      .then(([notifications, commitments]) => {
        // 与收件箱页的分组同一口径：不含稍后提醒、观察候选、每日简报的指针提醒，
        // 待确认承诺只算一次（不再同时把它对应的 commitment 提醒也算进待处理）。
        setInboxCount(inboxPendingCount(notifications, commitments))
      })
      .catch(() => undefined)
  }, [])

  // 只有窗口真的在前台、并且看的是对话（不是收件箱 / 简报 / 历史）时，
  // 才把当前会话里已经完成的任务结果视为用户已经看过。
  useEffect(() => {
    const sync = (): void => setChatFocused(document.hasFocus())
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  useEffect(() => {
    if (!chatFocused || inboxOpen || todayOpen || scriptsOpen || historyOpen || historyTask) return
    const ids: string[] = []
    for (const m of turns) {
      if (m.role !== 'assistant' || !m.taskId || m.pending) continue
      const finished =
        m.taskStatus === 'done' ||
        m.taskStatus === 'failed' ||
        (!m.taskStatus && Boolean(m.text.trim() || m.error))
      if (!finished || ackedInboxTasksRef.current.has(m.taskId)) continue
      ackedInboxTasksRef.current.add(m.taskId)
      ids.push(m.taskId)
    }
    if (!ids.length) return
    void window.zhiliao
      .notificationsAckTasks(ids)
      .then((r) => {
        if (r.completed > 0) refreshInboxCount()
      })
      .catch(() => {
        // 发送失败时允许下次聚焦 / 切换会话再试
        for (const id of ids) ackedInboxTasksRef.current.delete(id)
      })
  }, [
    chatFocused,
    turns,
    inboxOpen,
    todayOpen,
    scriptsOpen,
    historyOpen,
    historyTask,
    refreshInboxCount
  ])

  /** 用户在某条任务结果上点了一下：即使窗口焦点状态来得慢，也立刻结清对应收件箱提醒 */
  const ackInboxTask = useCallback(
    (taskId: string): void => {
      if (!taskId || ackedInboxTasksRef.current.has(taskId)) return
      ackedInboxTasksRef.current.add(taskId)
      void window.zhiliao
        .notificationsAckTasks([taskId])
        .then((r) => {
          if (r.completed > 0) refreshInboxCount()
        })
        .catch(() => {
          ackedInboxTasksRef.current.delete(taskId)
        })
    },
    [refreshInboxCount]
  )

  useEffect(() => {
    const refresh = (): void => {
      void window.zhiliao
        .messengerUnreadCount()
        .then(setMessengerUnread)
        .catch(() => undefined)
    }
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (
        evt.type === 'peer:thread' ||
        evt.type === 'sessions:changed' ||
        evt.type === 'agents:changed' ||
        evt.type === 'presence:changed' ||
        evt.type === 'messenger:read'
      ) {
        refresh()
      }
    })
    return off
  }, [])

  // 主进程在窗口还没加载完时打开简报，会把请求暂存下来，这里挂载后取走
  useEffect(() => {
    void window.zhiliao
      .windowState()
      .then((state) => setWindowMaximized(Boolean(state?.maximized || state?.fullscreen)))
      .catch(() => undefined)
    void window.zhiliao
      .chatMode()
      .then((mode) => {
        if (!modeEventSeenRef.current) {
          setMode(mode)
          // 打开的就是完整面板时，主进程的 focus 会停在标题栏按钮上；
          // 把焦点还给输入框，免得「看得到输入框却打不了字」。
          if (mode === 'panel') {
            window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 80)
          }
        }
      })
      .catch(() => undefined)
    refreshBriefingUnread()
    let alive = true
    void window.zhiliao
      .briefingTakeOpen()
      .then((r) => {
        if (!alive || !r.briefingId) return
        setTodayBriefingId(r.briefingId === 'latest' ? null : r.briefingId)
        setTodayOpen(true)
        setMode('panel')
      })
      .catch(() => undefined)
    void window.zhiliao
      .inboxTakeOpen()
      .then((r) => {
        if (!alive || !r.open) return
        setInboxOpen(true)
        setTodayOpen(false)
        setMode('panel')
      })
      .catch(() => undefined)
    void window.zhiliao
      .scriptsTakeOpen()
      .then((open) => {
        if (!alive || !open) return
        setScriptsOpen(true)
        setInboxOpen(false)
        setTodayOpen(false)
        setMode('panel')
      })
      .catch(() => undefined)
    void window.zhiliao
      .chatTakePrefill()
      .then((text) => {
        if (!alive || !text) return
        setInput(text)
        setMode('panel')
        window.setTimeout(() => inputRef.current?.focus(), 120)
      })
      .catch(() => undefined)
    void window.zhiliao
      .scriptsList()
      .then((list) => {
        if (alive) setScripts(list)
      })
      .catch(() => undefined)
    void window.zhiliao
      .capabilitySuggestions(3)
      .then((list) => {
        if (alive && list.length) setSuggestions(list)
      })
      .catch(() => undefined)
    refreshInboxCount()
    return () => {
      alive = false
    }
  }, [refreshBriefingUnread, refreshInboxCount])

  useEffect(() => {
    const off = window.zhiliao.onEvent((evt: AppEvent) => {
      // 带身份归属的事件只由该身份的窗口消费（主进程已按窗口路由，这里再兜底一层）。
      const ownerAgent = agentIdRef.current
      if (ownerAgent && 'agentId' in evt && typeof evt.agentId === 'string' && evt.agentId !== ownerAgent) {
        return
      }
      switch (evt.type) {
        case 'ui:mode':
          modeEventSeenRef.current = true
          setMode(evt.mode)
          break
        case 'ui:hidden':
          if (callRef.current) endCallRef.current()
          break
        case 'ui:focus-composer':
          window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60)
          break
        case 'window:state':
          setWindowMaximized(evt.state.maximized || evt.state.fullscreen)
          break
        case 'briefing:new':
        case 'briefing:updated':
          refreshBriefingUnreadRef.current()
          // 打开简报会把它对应的「简报已生成」提醒标为已处理，顺便同步收件箱徽标
          refreshInboxCount()
          break
        case 'inbox:open':
          setInboxOpen(true)
          setTodayOpen(false)
          setScriptsOpen(false)
          setMode('panel')
          setHistoryOpen(false)
          refreshInboxCount()
          void window.zhiliao.inboxTakeOpen()
          break
        case 'scripts:open':
          setScriptsOpen(true)
          setInboxOpen(false)
          setTodayOpen(false)
          setMode('panel')
          setHistoryOpen(false)
          void window.zhiliao.scriptsTakeOpen()
          break
        case 'scripts:changed':
          setScripts(evt.scripts)
          break
        case 'chat:prefill':
          setMode('panel')
          setScriptsOpen(false)
          setInboxOpen(false)
          setTodayOpen(false)
          setHistoryOpen(false)
          setInput((current) => evt.preserveDraft && current.trim() ? current : evt.text)
          void window.zhiliao.chatTakePrefill()
          window.setTimeout(() => inputRef.current?.focus(), 120)
          break
        case 'notification:new':
          refreshInboxCount()
          break
        case 'notification:changed':
          refreshInboxCount()
          break
        case 'briefing:open':
          setTodayBriefingId(
            evt.briefingId && evt.briefingId !== 'latest' ? evt.briefingId : null
          )
          setTodayOpen(true)
          // 从收件箱里的「查看简报」/ 系统通知过来时，面板可能还停在收件箱
          setInboxOpen(false)
          setScriptsOpen(false)
          setMode('panel')
          setHistoryOpen(false)
          refreshBriefingUnreadRef.current()
          void window.zhiliao.briefingTakeOpen()
          break
        case 'ask':
          askSelectionRef.current(evt.payload)
          break
        case 'shot':
          attachShotRef.current(evt.payload)
          break
        case 'screen:look':
          void lookAtScreenRef.current()
          break
        case 'call:toggle':
          if (callRef.current) endCallRef.current()
          else void startCallRef.current()
          break
        case 'call:compact':
          if (!evt.compact && compactTimerRef.current !== null) {
            window.clearTimeout(compactTimerRef.current)
            compactTimerRef.current = null
          }
          skydiveCompactRef.current = evt.compact
          setSkydiveCompact(evt.compact)
          compactBusyRef.current = false
          break
        case 'skydive:toggle':
          if (callRef.current) endCallRef.current()
          else void startCallRef.current({ skydive: true })
          break
        case 'call:end':
          if (callRef.current) endCallRef.current()
          break
        case 'realtime:event':
          realtimeEventHandlerRef.current(evt.event)
          break
        case 'chat:delta': {
          streamRef.current.set(evt.id, (streamRef.current.get(evt.id) ?? '') + evt.text)
          queueDelta(evt.id, evt.text)
          const vt = voiceRef.current
          if (callRef.current && vt.id === evt.id && !vt.interrupted) {
            const sentences = vt.buffer.push(evt.text)
            if (sentences.length) {
              vt.queue.push(...sentences)
              if (!vt.paused) void drainVoiceRef.current()
            }
          }
          break
        }
        case 'chat:done': {
          flushPendingDeltas()
          setBusyId((cur) => (cur === evt.id ? null : cur))
          const full = streamRef.current.get(evt.id) ?? ''
          streamRef.current.delete(evt.id)
          const target = turnsRef.current.find((m) => m.id === evt.id)
          const parsed = evt.error ? null : extractActions(full)
          const map = pendingMapRef.current.get(evt.id)
          const extra = pendingExtraRef.current.get(evt.id)
          pendingMapRef.current.delete(evt.id)
          pendingExtraRef.current.delete(evt.id)
          const s = settingsRef.current
          const vt = voiceRef.current
          const isVoiceTurn = callRef.current && vt.id === evt.id && !vt.interrupted
          const voiceEnd =
            isVoiceTurn && !evt.error
              ? extractVoiceHangup(parsed ? parsed.text : full)
              : null
          if (isVoiceTurn) vt.hangup = voiceEnd?.hangup === true
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.id
                ? {
                    ...m,
                    pending: false,
                    error: evt.error,
                    text: voiceEnd ? voiceEnd.text : parsed ? parsed.text : m.text || full,
                    plan: parsed?.steps,
                    map,
                    token: extra?.token,
                    goal: extra?.goal,
                    nodeTitles: extra?.nodeTitles,
                    usage: evt.usage as Msg['usage']
                  }
                : m
            )
          )
          const waiter = chatWaiters.current.get(evt.id)
          chatWaiters.current.delete(evt.id)
          waiter?.({ text: full, error: evt.error })

          if (isVoiceTurn) {
            vt.streaming = false
            vt.done = true
            if (!evt.error) {
              const rest = vt.buffer.finish()
              if (rest.length) vt.queue.push(...rest)
              if (vt.paused) {
                // 用户正在插话，等 ASR 确认后再决定接着念还是换话题
              } else if (vt.queue.length) {
                void drainVoiceRef.current()
              } else {
                void listenAgainRef.current()
              }
            } else {
              vt.buffer.reset()
              vt.queue = []
              if (!vt.paused) void listenAgainRef.current()
            }
          } else if (!evt.error && full && target?.fromVoice && s?.autoRead && s?.ttsEnabled) {
            void window.zhiliao.speak(full)
          }
          // 已经有语音输出（通话朗读 / 实时语音）就不再重复贴屏幕文字；
          // 没声音可听时才用屏幕文字兜底。
          const hasVoiceOutput =
            isVoiceTurn || Boolean(target?.fromVoice && s?.autoRead && s?.ttsEnabled)
          if (!evt.error && s?.screenTextReplies && !hasVoiceOutput) {
            const replyText = parsed?.text ?? full
            if (replyText) void window.zhiliao.screenTextShow(replyText)
          }
          break
        }
        case 'speak:state':
          setSpeaking(evt.speaking)
          break
        case 'toast':
          showToastRef.current(evt.text, evt.kind ?? 'info', evt.timeout)
          break
        case 'settings:changed':
          if (evt.settings) setSettings(evt.settings)
          break
        case 'sessions:changed': {
          const owner = agentIdRef.current
          if (evt.agentId && owner && evt.agentId !== owner) break
          if (evt.deleted) {
            if (evt.sessionId && evt.sessionId !== sessionIdRef.current) break
            if (savedSnapshotRef.current?.id === sessionIdRef.current) newSessionRef.current()
            break
          }
          if (!evt.sessionId) break
          const targetId = evt.sessionId
          if (targetId !== sessionIdRef.current) break
          const currentTurns = turnsRef.current
          // 其他桌面恢复过同一张等待卡片，也要接收终态。只有发起窗口会收到 agent:done。
          const completed = evt.completedTaskId
          if (streamRef.current.size || (agentTaskRef.current && agentTaskRef.current !== completed)) break
          if (currentTurns.some((m) => m.pending && !(m.id === completed && m.waitingOperations?.length))) break
          void window.zhiliao.sessionGet(targetId).then((s) => {
            if (!s || sessionIdRef.current !== targetId) return
            if (streamRef.current.size || (agentTaskRef.current && agentTaskRef.current !== completed)) return
            if (turnsRef.current !== currentTurns) return
            if (completed && agentTaskRef.current === completed) {
              agentTaskRef.current = null
              setAutoRunning(false)
              setAutoPaused(false)
              setPendingInstructions([])
            }
            if (JSON.stringify(savedTurnsOf(currentTurns).slice(-200)) === JSON.stringify(savedTurnsOf(msgsFromStored(s.turns)))) return
            syncStoredTurns(s)
          }).catch(() => showToastRef.current('无法同步对话记录', 'warn'))
          break
        }
        case 'agent:preparing': {
          const starting = startingRef.current
          if (starting?.sessionId === evt.sessionId) {
            starting.taskId = evt.taskId
            if (starting.stopped) void window.zhiliao.agentStop(evt.taskId)
          }
          break
        }
        case 'agent:start': {
          if (evt.source && evt.source !== 'chat') break
          if (evt.sessionId && evt.sessionId !== sessionIdRef.current) break
          if (evt.sessionId && savedSnapshotRef.current?.id !== evt.sessionId) {
            savedSnapshotRef.current = { id: evt.sessionId, turns: [] }
            rememberSession(agentIdRef.current, evt.sessionId)
          }
          const taskId = evt.taskId
          agentTaskRef.current = taskId
          setAutoRunning(true)
          setAutoPaused(false)
          setTurns((prev) => {
            if (prev.some((m) => m.id === taskId)) {
              // 排队任务轮到执行：占位消息已经在列表里，只把状态切成运行中。
              return prev.map((m) =>
                m.id === taskId
                  ? {
                      ...m,
                      pending: true,
                      taskStatus: 'running',
                      startedAt: m.startedAt ?? Date.now()
                    }
                  : m
              )
            }
            const question: Msg = {
              id: `${taskId}-q`,
              role: 'user',
              text: evt.displayText ?? evt.goal,
              fromVoice: evt.fromVoice,
              references: evt.references,
              image: evt.imageDataUrl
            }
            const withQuestion = prev.some((m) => m.id === question.id) ? prev : [...prev, question]
            return [
              ...withQuestion,
              {
                id: taskId,
                role: 'assistant',
                text: '',
                pending: true,
                taskStatus: 'running',
                startedAt: Date.now(),
                taskId
              }
            ]
          })
          if (callRef.current && !realtimeRef.current && voiceAwaitingAgentRef.current) {
            voiceAwaitingAgentRef.current = false
            voiceAgentTaskIdsRef.current.add(taskId)
            const vt = voiceRef.current
            vt.session += 1
            vt.id = taskId
            vt.streaming = true
            vt.done = false
            vt.buffer.reset()
            vt.queue = []
            vt.current = ''
            vt.lastSentence = ''
            vt.spoken = ''
            vt.paused = false
            vt.pumping = false
            vt.interrupted = false
            vt.barge = null
            vt.hangup = false
            setPhase('thinking')
          }
          break
        }
        case 'agent:queued': {
          // 身份正在别的窗口 / 代码工作台执行任务：任务已排到其后，先显示排队占位；
          // 真正的 agent:start 到来时再把同一条消息切成运行中。
          if (evt.source && evt.source !== 'chat') break
          if (evt.sessionId && evt.sessionId !== sessionIdRef.current) break
          const taskId = evt.taskId
          setTurns((prev) => {
            if (prev.some((m) => m.id === taskId)) return prev
            const question: Msg = {
              id: `${taskId}-q`,
              role: 'user',
              text: evt.displayText ?? evt.goal,
              fromVoice: evt.fromVoice,
              references: evt.references,
              image: evt.imageDataUrl
            }
            const withQuestion = prev.some((m) => m.id === question.id) ? prev : [...prev, question]
            return [
              ...withQuestion,
              {
                id: taskId,
                role: 'assistant',
                text: '',
                pending: true,
                taskStatus: 'queued',
                taskId
              }
            ]
          })
          break
        }
        case 'agent:paused':
          if (agentTaskRef.current === evt.taskId) {
            if (evt.reason === 'user') {
              setAutoRunning(false)
              setAutoPaused(true)
            }
          }
          break
        case 'agent:resumed':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId ? { ...m, waitingOperations: undefined } : m
            )
          )
          if (agentTaskRef.current === evt.taskId) {
            setAutoRunning(true)
            setAutoPaused(false)
          }
          break
        case 'agent:operation-waiting':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? { ...m, waitingOperations: evt.operations as ExternalOperation[] }
                : m
            )
          )
          break
        case 'agent:operation-updated':
          setTurns((list) =>
            list.map((m) => {
              if (m.id !== evt.taskId || !m.waitingOperations?.length) return m
              const operation = evt.operation as ExternalOperation
              const existing = m.waitingOperations.findIndex((item) => item.id === operation.id)
              const waitingOperations = [...m.waitingOperations]
              if (existing >= 0) waitingOperations[existing] = operation
              else waitingOperations.push(operation)
              return { ...m, waitingOperations }
            })
          )
          break
        case 'agent:operation-wake':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId ? { ...m, waitingOperations: undefined } : m
            )
          )
          break
        case 'agent:steered':
          if (agentTaskRef.current === evt.taskId) {
            const instruction = {
              id: `${evt.taskId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              text: evt.text,
              mode: evt.mode
            }
            setPendingInstructions((prev) => [...prev.slice(-9), instruction])
            showToastRef.current(
              evt.mode === 'followup'
                ? '已排到当前任务之后'
                : '已加入引导，下一个安全边界生效',
              'info',
              2200
            )
          }
          break
        case 'agent:round':
          // 只撤回本轮真正并入上下文的插话；排队项要等任务真正结束。
          {
            const consumed = evt.steers
            if (
              agentTaskRef.current === evt.taskId &&
              typeof consumed === 'number' &&
              consumed > 0
            ) {
              setPendingInstructions((prev) => {
                let remaining = consumed
                return prev.filter((item) => {
                  if (remaining > 0 && item.mode === 'steer') {
                    remaining -= 1
                    return false
                  }
                  return true
                })
              })
            }
          }
          break
        case 'agent:message-delta': {
          queueDelta(evt.taskId, evt.text)
          const vt = voiceRef.current
          if (
            callRef.current &&
            !realtimeRef.current &&
            vt.id === evt.taskId &&
            !vt.interrupted
          ) {
            const sentences = vt.buffer.push(evt.text)
            if (sentences.length) {
              vt.queue.push(...sentences)
              if (!vt.paused) void drainVoiceRef.current()
            }
          }
          break
        }
        case 'agent:plan':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId ? { ...m, agentPlan: evt.plan as PlanStep[] } : m
            )
          )
          break
        case 'agent:brief':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId ? { ...m, brief: evt.brief as TaskBrief | undefined } : m
            )
          )
          break
        case 'agent:task': {
          const task = evt.task as AgentTask | undefined
          if (!task) break
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? {
                    ...m,
                    text: task.summary ?? m.text,
                    pending: task.status === 'running' || task.status === 'queued',
                    taskStatus: task.status,
                    brief: task.brief,
                    completionReport: task.completionReport,
                    agentPlan: task.plan,
                    verification: task.verification,
                    artifacts: task.artifacts,
                    waitingReason: task.waitingReason,
                    waitingMessage: task.waitingMessage,
                    taskId: task.id
                  }
                : m
            )
          )
          break
        }
        case 'agent:tool-start':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? {
                    ...m,
                    tools: [
                      ...(m.tools ?? []),
                      {
                        callId: evt.callId,
                        name: evt.name,
                        title: evt.title,
                        source: evt.source,
                        risk: evt.risk,
                        args: evt.args,
                        pending: true
                      }
                    ]
                  }
                : m
            )
          )
          break
        case 'agent:tool-end':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? {
                    ...m,
                    tools: (m.tools ?? []).map((t) =>
                      t.callId === evt.callId
                        ? { ...t, pending: false, ok: evt.ok, output: evt.output, error: evt.error }
                        : t
                    )
                  }
                : m
            )
          )
          break
        case 'agent:ask':
          setAgentAsk({ taskId: evt.taskId, request: evt.request })
          break
        case 'agent:budget-exceeded':
          setAgentBudget({
            taskId: evt.taskId,
            kind: evt.kind,
            used: evt.used,
            limit: evt.limit,
            message: evt.message
          })
          setAgentBudgetLimit(String(evt.limit + (evt.kind === 'webSearch' ? 20 : 10)))
          break
        case 'agent:confirm-request':
          setAgentConfirm({ taskId: evt.taskId, request: evt.request as ConfirmRequest })
          break
        case 'agent:ui-waiting':
          showToastRef.current(
            `任务在等待：${evt.reason ?? `请在某个桌面点击「${evt.agentName}」把它设为当前宠物`}`,
            'warn',
            5000
          )
          break
        case 'agent:ui-resumed':
          showToastRef.current('已获得当前宠物资格，继续执行界面操作', 'info', 2600)
          break
        case 'agent:ui-desktop':
          setUiDesktop({
            taskId: evt.taskId,
            requestId: evt.requestId,
            agentName: evt.agentName,
            options: evt.options
          })
          break
        case 'agent:context-compacted':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? { ...m, compaction: `上下文已压缩：${evt.beforeTokens} → ${evt.afterTokens} tokens` }
                : m
            )
          )
          break
        case 'agent:memory-written': {
          const records = evt.records ?? []
          if (records.length) {
            showToastRef.current(`已记住：${records[0].content.slice(0, 40)}`, 'info', 2600)
          }
          break
        }
        case 'agent:skill-proposed':
          showToastRef.current('任务成功，已生成可复用的 Skill 候选（设置 → Skills 可保存）', 'info', 3600)
          break
        case 'agent:review-proposed':
          showToastRef.current('任务失败，已生成一条复盘教训候选（设置 → 任务检查点可采纳）', 'info', 3600)
          break
        case 'agent:done': {
          const vt = voiceRef.current
          const isVoiceTask =
            callRef.current && !realtimeRef.current && vt.id === evt.taskId && !vt.interrupted
          const streamedTaskText =
            (turnsRef.current.find((m) => m.id === evt.taskId)?.text ?? '') +
            (pendingDeltasRef.current.get(evt.taskId) ?? '')
          flushPendingDeltas()
          const finishedVoice =
            isVoiceTask && evt.status === 'done'
              ? extractVoiceHangup(evt.summary || streamedTaskText)
              : null
          if (finishedVoice) {
            vt.hangup =
              finishedVoice.hangup || extractVoiceHangup(streamedTaskText).hangup
          }
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? {
                    ...m,
                    pending: false,
                    text: finishedVoice ? finishedVoice.text : evt.summary || m.text,
                    error: evt.status === 'failed' ? evt.error || evt.summary : undefined,
                    elapsedMs:
                      typeof evt.durationMs === 'number'
                        ? evt.durationMs
                        : m.startedAt
                          ? Math.max(0, Date.now() - m.startedAt)
                          : m.elapsedMs,
                    taskStatus: evt.status,
                    waitingOperations: undefined,
                    usage: evt.usage as Msg['usage'],
                    sources: evt.sources,
                    artifacts: evt.artifacts,
                    images: evt.images,
                    verification: evt.verification,
                    completionReport: evt.completionReport,
                    evidenceId: evt.evidenceId,
                    taskId: evt.taskId,
                    citations: evt.citations
                  }
                : m
            )
          )
          setAgentAsk((cur) => (cur?.taskId === evt.taskId ? null : cur))
          setAgentBudget((cur) => (cur?.taskId === evt.taskId ? null : cur))
          setAgentConfirm((cur) => (cur?.taskId === evt.taskId ? null : cur))
          setUiDesktop((cur) => (cur?.taskId === evt.taskId ? null : cur))
          {
            if (isVoiceTask) {
              vt.streaming = false
              vt.done = true
              if (evt.status === 'done') {
                const rest = vt.buffer.finish()
                if (rest.length) vt.queue.push(...rest)
                if (!vt.paused) {
                  if (vt.queue.length) void drainVoiceRef.current()
                  else void listenAgainRef.current()
                }
              } else {
                vt.buffer.reset()
                vt.queue = []
                if (!vt.paused) void listenAgainRef.current()
              }
            }
          }
          if (agentTaskRef.current === evt.taskId) {
            if (evt.returnedMessages?.length && evt.status !== 'stopped') {
              const returned = evt.returnedMessages
              setInput((prev) => [prev.trim(), ...returned].filter(Boolean).join('\n'))
            }
            agentTaskRef.current = null
            setAutoRunning(false)
            setAutoPaused(false)
            setPendingInstructions([])
          }
          break
        }
        case 'agent:stopped':
          setTurns((list) =>
            list.map((m) =>
              m.id === evt.taskId
                ? {
                    ...m,
                    pending: false,
                    taskStatus: 'stopped',
                    waitingOperations: undefined
                  }
                : m
            )
          )
          setUiDesktop((cur) => (cur?.taskId === evt.taskId ? null : cur))
          if (agentTaskRef.current === evt.taskId) {
            if (evt.returnedMessages?.length) {
              const returned = evt.returnedMessages
              setInput((prev) => [prev.trim(), ...returned].filter(Boolean).join('\n'))
            }
            agentTaskRef.current = null
            setAutoRunning(false)
            setAutoPaused(false)
            setPendingInstructions([])
          }
          break
        default:
          break
      }
    })
    return off
  }, [syncStoredTurns, setPhase])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        newSessionRef.current()
        return
      }
      if (e.key !== 'Escape') return
      if (composerMenuOpenRef.current) {
        e.preventDefault()
        composerMenuOpenRef.current = false
        setComposerLauncherOpen(false)
        setComposerDismissed(composerTriggerKey(composerTriggerRef.current))
        setComposerTrigger(null)
        return
      }
      if (previewImageRef.current) {
        e.preventDefault()
        setPreviewImage(null)
        return
      }
      if (callRef.current) {
        endCallRef.current()
        return
      }
      void window.zhiliao.hideChat()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /**
   * 普通对话默认交给主进程 Agent Runtime：抓屏、规划、调用工具、复核都由它完成。
   * 设置里关闭「启用主进程 Agent 循环」后才回退到轻量问答。
   */
  const runAgent = useCallback(
    async (
      goal: string,
      priorHistory?: ChatArgs['history'],
      extra?: {
        references?: ComposerReference[]
        contextNote?: string
        displayText?: string
        imageDataUrl?: string
      }
    ) => {
      if (startingRef.current) return false
      const starting = { sessionId, stopped: false }
      startingRef.current = starting
      setAutoRunning(true)
      setAutoPaused(false)
      try {
        const res = await window.zhiliao.agentStart(goal, {
          source: 'chat',
          sessionId,
          chatSession: sessionOptions(sessionId),
          noMemory: tempChat,
          deepPlan: agentDeep,
          history: priorHistory ?? historyOf(turnsRef.current),
          ...(extra?.references?.length ? { references: extra.references } : {}),
          ...(extra?.contextNote ? { contextNote: extra.contextNote } : {}),
          ...(extra?.displayText ? { displayText: extra.displayText } : {}),
          ...(extra?.imageDataUrl ? { imageDataUrl: extra.imageDataUrl } : {})
        })
        if (sessionIdRef.current !== sessionId) return false
        if (res.error || !res.taskId) {
          setAutoRunning(false)
          if (res.busy) {
            // 同一个会话里已经有任务在跑（例如另一个窗口刚启动的），按设置把它插进当前任务或排在它后面。
            if (extra?.imageDataUrl || extra?.references?.length) {
              showToast('这个会话有任务正在执行；图片和参考资料请等它结束再发', 'warn', 3200)
              return false
            }
            const mode =
              settingsRef.current?.agent.busySend === 'queue' ? 'followup' : 'steer'
            agentTaskRef.current = res.busy.taskId
            setAutoRunning(true)
            const steered = await window.zhiliao.agentSteer(res.busy.taskId, goal, mode)
            if (!steered.ok) {
              agentTaskRef.current = null
              setAutoRunning(false)
              if (!starting.stopped) {
                showToast(steered.error ?? '任务仍在执行，请稍后再发', 'warn')
              }
              return false
            }
            return !starting.stopped
          }
          if (!starting.stopped && res.error !== 'NO_KEY') showToast(res.error ?? '任务未启动', 'warn')
          return false
        }
        // 只有 agent:start 绑定任务，极短任务可能在 IPC 返回前已经结束。
        return !starting.stopped
      } catch (err) {
        if (sessionIdRef.current === sessionId) {
          setAutoRunning(false)
          showToast(err instanceof Error ? err.message : '任务启动失败', 'warn')
        }
        return false
      } finally {
        if (startingRef.current === starting) startingRef.current = null
      }
    },
    [sessionId, sessionOptions, showToast, tempChat, agentDeep]
  )

  /**
   * `/call` 和 `@智能体` 都走这里：直接以当前智能体身份把消息投到消息中心。
   * 不再先启动一次“代理任务”再让模型决定是否调用工具，所以发完消息不会把
   * 当前窗口留在运行中状态，也不会出现模型把消息当普通聊天回复的问题。
   */
  const callPeerDirect = useCallback(
    async (
      agentRefs: Array<Extract<ComposerReference, { kind: 'agent' }>>,
      text: string,
      newSession = false
    ): Promise<boolean> => {
      const targetAgentIds = [...new Set(agentRefs.map((ref) => ref.agentId))]
      if (!targetAgentIds.length) return false
      const res = await window.zhiliao.peerCall({
        targetAgentIds,
        text,
        newSession
      })
      if (!res.ok) {
        showToast(res.error ?? '消息未发送', 'warn', 3600)
        return false
      }
      showToast(
        targetAgentIds.length > 1 ? '已发到群聊 · 正在打开消息中心' : '已发到会话 · 正在打开消息中心',
        'info',
        2400
      )
      return true
    },
    [showToast]
  )

  const sendTyped = useCallback(async (overrideMode?: 'steer' | 'followup') => {
    const text = input.trim()
    const img = image
    const refs = composerRefs

    if (/^\/(?:msg|message|发消息)(?=\s|$)/i.test(text)) {
      setInput(text.replace(/^\/(?:msg|message|发消息)/i, '/call'))
      showToast('发消息和布置任务已经合并为一个 /call，已帮你改写；再按 Enter 发送', 'info', 3600)
      return
    }

    // / 指令先于普通发送 / 引导处理：运行中的 /stop、/new、/call 也要能立即生效。
    const commandLine = parseSlashCommand(text)
    if (commandLine && (await composerCommandRef.current(commandLine, text))) return

    const hasAgentRef = refs.some((ref) => ref.kind === 'agent')
    const goal = composerTextWithoutAgentMentions(text, refs)
    if (hasAgentRef) {
      if (img) {
        showToast('呼叫智能体的会话暂不支持同时发送图片；请分开发送', 'warn', 3200)
        return
      }
      if (!goal) {
        showToast('在 @ 智能体 后面写下要发送的内容或任务', 'warn')
        return
      }
      if (refs.some((ref) => ref.kind !== 'agent')) {
        showToast('发给智能体时暂只收文字，文件 / 链接参考请单独发送', 'warn', 3600)
        return
      }
      if (await callPeerDirect(refs.filter((ref) => ref.kind === 'agent'), goal, false)) {
        setInput('')
        setComposerRefs([])
        setComposerTrigger(null)
        setComposerLauncherOpen(false)
        setComposerDismissed('')
      }
      return
    }

    if (agentTaskRef.current && (autoRunning || autoPaused)) {
      if (img) {
        showToast('任务执行中暂不支持追加图片作为引导；请先停止或等任务结束', 'warn')
        return
      }
      if (refs.length) {
        showToast('任务执行中暂不支持追加参考资料；请等任务结束或新开对话', 'warn', 3600)
        return
      }
      if (!text) return
      const mode =
        overrideMode ??
        (settingsRef.current?.agent.busySend === 'queue' ? 'followup' : 'steer')
      const r = await window.zhiliao.agentSteer(agentTaskRef.current, text, mode)
      if (!r.ok) showToast(r.error ?? '引导发送失败', 'warn')
      else {
        setInput('')
      }
      return
    }
    if (img) {
      sendWithImage()
      return
    }
    if (!text && refs.length === 0) return

    // 默认交给主进程 Agent Runtime；关闭「启用主进程 Agent 循环」后才回退轻量问答。
    if (settingsRef.current?.agent.enabled !== false) {
      if (
        await runAgent(goal || '请看看我添加的参考资料。', undefined, {
          ...(refs.length ? { references: refs } : {})
        })
      ) {
        setInput('')
        setComposerRefs([])
        setComposerTrigger(null)
        setComposerLauncherOpen(false)
        setComposerDismissed('')
      }
      return
    }

    const id = crypto.randomUUID()
    const question = text || '请看看我添加的参考资料。'
    setTurns((prev) => [
      ...prev,
      {
        id: `${id}-q`,
        role: 'user',
        text: question,
        ...(refs.length ? { references: refs } : {})
      },
      { id, role: 'assistant', text: '', pending: true }
    ])
    startChat({
      id,
      text: question,
      source: 'typed',
      history: historyOf(turnsRef.current),
      ...(refs.length ? { references: refs } : {})
    })
    setInput('')
    setImage(null)
    setComposerRefs([])
    setComposerTrigger(null)
    setComposerLauncherOpen(false)
    setComposerDismissed('')
  }, [
    autoPaused,
    autoRunning,
    callPeerDirect,
    composerRefs,
    image,
    input,
    runAgent,
    startChat,
    showToast
  ])

  const sendWithImage = useCallback(
    async (preset?: string) => {
      const img = imageRef.current
      if (!img) return
      const ctx = screenCtxRef.current
      const refs = composerRefs
      const question =
        (preset ?? input).trim() ||
        (ctx ? '这个界面，我接下来该怎么做？' : '这张图片里有什么我需要弄明白的？')
      // 默认连同图片交给 Agent Runtime：它有视觉输入和桌面工具，能识别图片并继续操作。
      // 关闭「启用主进程 Agent 循环」后，才回退到下面的轻量识图链路。
      if (settingsRef.current?.agent.enabled !== false) {
        const started = await runAgent(question, historyOf(turnsRef.current), {
          ...(refs.length ? { references: refs } : {}),
          imageDataUrl: img
        })
        if (!started) return
        setInput('')
        setImage(null)
        setComposerRefs([])
        setComposerTrigger(null)
        setComposerLauncherOpen(false)
        setComposerDismissed('')
        screenCtxRef.current = null
        return
      }
      const id = crypto.randomUUID()
      let prompt = question
      if (ctx) {
        prompt = [
          question,
          '',
          `（当前屏幕截图 ${ctx.map.pixelWidth}×${ctx.map.pixelHeight} 像素，对应屏幕 ${ctx.map.screenWidth}×${ctx.map.screenHeight} 点）`,
          ctx.treeText
            ? `界面元素（能对上就用 id 操作）：\n${ctx.treeText}`
            : '（没有读到界面元素，只能用坐标）'
        ].join('\n')
        pendingMapRef.current.set(id, ctx.map)
        pendingExtraRef.current.set(id, {
          token: ctx.token,
          goal: question,
          nodeTitles: ctx.nodeTitles
        })
      }
      setTurns((prev) => [
        ...prev,
        {
          id: `${id}-q`,
          role: 'user',
          text: question,
          image: img,
          ...(refs.length ? { references: refs } : {})
        },
        { id, role: 'assistant', text: '', pending: true }
      ])
      startChat({
        id,
        text: prompt,
        source: 'image',
        intent: ctx ? 'screen' : undefined,
        imageDataUrl: img,
        history: historyOf(turnsRef.current),
        ...(refs.length ? { references: refs } : {})
      })
      setInput('')
      setImage(null)
      setComposerRefs([])
      setComposerTrigger(null)
      setComposerLauncherOpen(false)
      setComposerDismissed('')
      screenCtxRef.current = null
    },
    [composerRefs, input, runAgent, startChat]
  )

  /** 开一段新对话：清空上下文、挂着的图、正在跑的请求和通话 */
  const newSession = useCallback(() => {
    stopAgent()
    agentTaskRef.current = null
    setAutoRunning(false)
    setAutoPaused(false)
    setPendingInstructions([])
    cancelInflightChats()
    if (callRef.current) endCallRef.current()
    streamRef.current.clear()
    resetPendingDeltas()
    atBottomRef.current = true
    const nextId = crypto.randomUUID()
    sessionIdRef.current = nextId
    setSessionId(nextId)
    rememberSession(agentIdRef.current, nextId)
    createdAtRef.current = Date.now()
    setHistoryOpen(false)
    setTurns([])
    setInput('')
    setImage(null)
    setComposerRefs([])
    setComposerTrigger(null)
    setComposerLauncherOpen(false)
    setComposerDismissed('')
    screenCtxRef.current = null
    setToast(null)
    window.setTimeout(() => inputRef.current?.focus(), 80)
  }, [cancelInflightChats, resetPendingDeltas, stopAgent])

  newSessionRef.current = newSession

  /** 抓屏 + 生成快照，把截图、坐标映射、无障碍元素列表一起挂到这次提问上 */
  const askScreen = useCallback(
    async (displayText: string, goal: string) => {
      if (capturing) return
      setCapturing(true)
      let shot = null
      try {
        shot = await window.zhiliao.agentCapture()
      } finally {
        setCapturing(false)
      }
      if (!shot) {
        await window.zhiliao.ensureChat()
        showToast('抓不到屏幕，先确认「屏幕录制」权限', 'warn')
        return
      }
      await window.zhiliao.ensureChat()
      const id = crypto.randomUUID()
      const nodeTitles: Record<number, string> = {}
      for (const n of shot.nodes) nodeTitles[n.id] = n.title || n.role.replace(/^AX/, '')

      pendingMapRef.current.set(id, {
        pixelWidth: shot.pixelWidth,
        pixelHeight: shot.pixelHeight,
        screenWidth: shot.screenWidth,
        screenHeight: shot.screenHeight,
        originX: shot.originX,
        originY: shot.originY
      })
      pendingExtraRef.current.set(id, { token: shot.token, goal, nodeTitles })

      const appLine = shot.app ? `（${shot.app}${shot.title ? ` · ${shot.title}` : ''}）` : ''
      const prompt = [
        goal,
        '',
        `（当前屏幕截图 ${shot.pixelWidth}×${shot.pixelHeight} 像素，对应屏幕 ${shot.screenWidth}×${shot.screenHeight} 点）${appLine}`,
        shot.treeText
          ? `界面元素（能对上就用 id 操作，对不上再用坐标）：\n${shot.treeText}`
          : '（没有读到界面元素，只能用坐标）'
      ].join('\n')

      setTurns((prev) => [
        ...prev,
        { id: `${id}-q`, role: 'user', text: displayText, image: shot.dataUrl },
        { id, role: 'assistant', text: '', pending: true }
      ])
      startChat({
        id,
        text: prompt,
        source: 'image',
        intent: 'screen',
        imageDataUrl: shot.dataUrl,
        history: historyOf(turnsRef.current)
      })
    },
    [showToast, startChat]
  )

  /** 截取屏幕按钮 / ⌥A / 👁：只抓图挂到输入框，等用户自己提要求 */
  const attachScreen = useCallback(async () => {
    if (capturing) return
    setCapturing(true)
    let shot = null
    try {
      shot = await window.zhiliao.agentCapture()
    } finally {
      setCapturing(false)
    }
    await window.zhiliao.ensureChat()
    if (!shot) {
      showToast('抓不到屏幕，先确认「屏幕录制」权限', 'warn')
      return
    }
    const nodeTitles: Record<number, string> = {}
    for (const n of shot.nodes) nodeTitles[n.id] = n.title || n.role.replace(/^AX/, '')
    screenCtxRef.current = {
      token: shot.token,
      map: {
        pixelWidth: shot.pixelWidth,
        pixelHeight: shot.pixelHeight,
        screenWidth: shot.screenWidth,
        screenHeight: shot.screenHeight,
        originX: shot.originX,
        originY: shot.originY
      },
      treeText: shot.treeText,
      nodeTitles
    }
    setImage(shot.dataUrl)
    showToast('图挂好了，说说你想让我做什么', 'info', 2600)
    window.setTimeout(() => inputRef.current?.focus(), 140)
  }, [capturing, showToast])

  const lookAtScreen = attachScreen

  const lookAtScreenRef = useRef(lookAtScreen)
  lookAtScreenRef.current = lookAtScreen

  const runPlan = useCallback(
    async (msg: Msg) => {
      if (!msg.plan) return
      if (!msg.map || !msg.token) {
        // 这次计划不是基于快照给的，重新看一眼，让它用当前界面元素重排
        const shot = await window.zhiliao.agentCapture()
        if (!shot) {
          showToast('抓不到屏幕，先确认「屏幕录制」权限', 'warn')
          return
        }
        const planned = msg.plan.map((st) => describeStep(st, msg.nodeTitles)).join('\n')
        const text = [
          '这是当前界面，请把下面这份计划改成能直接执行的版本：',
          planned,
          '',
          '要求：优先用界面元素列表里的 id（press / set_value），没有合适元素才用坐标。'
        ].join('\n')
        const newTurnsId = crypto.randomUUID()
        setTurns((prev) => [
          ...prev,
          { id: `${newTurnsId}-q`, role: 'user', text: '按这个计划重排一下', image: shot.dataUrl },
          { id: newTurnsId, role: 'assistant', text: '', pending: true }
        ])
        startChat({
          id: newTurnsId,
          text,
          source: 'image',
          intent: 'screen',
          imageDataUrl: shot.dataUrl,
          history: historyOf(turnsRef.current)
        })
        return
      }
      if (planRunningRef.current) {
        showToast('上一个操作计划还在执行，等它结束再试', 'warn')
        return
      }
      planRunningRef.current = true
      setPlanRunning(msg.id)
      try {
        const res = await window.zhiliao.agentRun(msg.token ?? '', msg.plan, msg.map)
        setTurns((list) =>
          list.map((m) => (m.id === msg.id ? { ...m, results: res.results } : m))
        )
        if (res.ok) {
          showToast(`做完了（${res.done} 步），我再截屏复核一下`, 'info', 5000)
        } else {
          showToast(`第 ${res.done + 1} 步没成功：${res.error ?? '未知错误'}`, 'error', 8000)
        }
        if (res.done > 0) void verifyAfterRun(msg, res)
      } finally {
        planRunningRef.current = false
        setPlanRunning(null)
      }
    },
    [showToast]
  )

  /** 执行完再截一张图，让模型自己判断目标达成没有 */
  const verifyAfterRun = useCallback(
    async (msg: Msg, res: { ok: boolean; results: AgentStepResult[] }) => {
      const shot = await window.zhiliao.agentCapture()
      if (!shot) return
      const summary = res.results
        .map(
          (r, i) =>
            `${i + 1}. ${r.note}${r.verified ? '（读回校验通过）' : ''}${r.ok ? '' : '（失败）'}`
        )
        .join('\n')
      const prompt = [
        `刚才按计划执行了：\n${summary}`,
        '',
        `目标：${msg.goal ?? '（没记录）'}`,
        '',
        `这是执行之后的屏幕（${shot.pixelWidth}×${shot.pixelHeight} 像素）。请判断目标达成没有：达成了一句话确认；没达成说清还差什么。不要给新的 actions。`
      ].join('\n')

      const id = crypto.randomUUID()
      setTurns((prev) => [
        ...prev,
        { id: `${id}-q`, role: 'user', text: '执行完了，帮我复核一下' },
        { id, role: 'assistant', text: '', pending: true }
      ])
      startChat({
        id,
        text: prompt,
        source: 'image',
        intent: 'screen',
        imageDataUrl: shot.dataUrl,
        history: historyOf(turnsRef.current)
      })
    },
    [startChat]
  )

  const dropPlan = useCallback((id: string) => {
    setTurns((list) => list.map((m) => (m.id === id ? { ...m, plan: undefined } : m)))
  }, [])

  const openHistory = useCallback(async () => {
    setSessions(await window.zhiliao.sessions())
    setHistoryOpen(true)
  }, [])

  const loadSession = useCallback(async (id: string) => {
    if (startingRef.current || agentTaskRef.current || streamRef.current.size || callRef.current) {
      showToast('请先结束当前任务或通话，再切换历史对话', 'info')
      return
    }
    const originalId = sessionIdRef.current
    const s = await window.zhiliao.sessionGet(id)
    if (!s || originalId !== sessionIdRef.current || startingRef.current || agentTaskRef.current || streamRef.current.size || callRef.current) return
    applyStoredSession(s)
    rememberSession(agentIdRef.current, s.id)
    atBottomRef.current = true
    setHistoryOpen(false)
    window.setTimeout(() => inputRef.current?.focus(), 100)
  }, [applyStoredSession, showToast])

  const removeSession = useCallback(
    async (id: string) => {
      if (!window.confirm('确定删除这段聊天记录？删除后无法恢复。')) return
      await window.zhiliao.sessionDelete(id)
      setSessions(await window.zhiliao.sessions())
      if (id === sessionIdRef.current) newSessionRef.current()
    },
    []
  )

  const clearAllSessions = useCallback(async () => {
    if (!window.confirm('确定清空全部聊天记录？此操作无法恢复。')) return
    const originalId = sessionIdRef.current
    await window.zhiliao.sessionClear()
    setSessions([])
    if (sessionIdRef.current === originalId) newSessionRef.current()
  }, [])

  const stopCurrent = useCallback(() => {
    stopAgent()
    cancelInflightChats()
    if (busyId) void window.zhiliao.cancelChat(busyId)
  }, [busyId, cancelInflightChats, stopAgent])

  const retry = useCallback(
    async (botId: string) => {
      const idx = turns.findIndex((t) => t.id === botId)
      if (idx < 0) return
      const userMsg = [...turns.slice(0, idx)].reverse().find((t) => t.role === 'user')
      if (!userMsg) return
      const refs = userMsg.references ?? []
      if (settingsRef.current?.agent.enabled !== false) {
        // 新任务成功启动后再移除旧问答，启动失败时仍可重试。
        const userIdx = turns.findIndex((t) => t.id === userMsg.id)
        const started = await runAgent(userMsg.text, historyOf(turns.slice(0, Math.max(0, userIdx))), {
          ...(refs.length ? { references: refs } : {}),
          ...(userMsg.image ? { imageDataUrl: userMsg.image } : {})
        })
        if (started) setTurns((list) => list.filter((m) => m.id !== botId && m.id !== userMsg.id))
        return
      }
      const id = crypto.randomUUID()
      setTurns((list) =>
        list.map((m) => (m.id === botId ? { id, role: 'assistant', text: '', pending: true } : m))
      )
      startChat({
        id,
        text: userMsg.text,
        source: userMsg.image ? 'image' : 'typed',
        imageDataUrl: userMsg.image,
        history: historyOf(turns.slice(0, idx - 1)),
        ...(refs.length ? { references: refs } : {})
      })
    },
    [runAgent, startChat, turns]
  )

  const speakOrStop = useCallback(
    (text?: string) => {
      if (speaking) {
        void window.zhiliao.stopSpeak()
        setSpeaking(false)
      } else if (text) {
        void window.zhiliao.speak(text)
      }
    },
    [speaking]
  )

  /* ---------------- 派生 ---------------- */

  const lastBotIndex = (() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === 'assistant') return i
    }
    return -1
  })()
  const bot = lastBotIndex >= 0 ? turns[lastBotIndex] : undefined
  const question =
    lastBotIndex > 0
      ? [...turns.slice(0, lastBotIndex)].reverse().find((t) => t.role === 'user')
      : undefined
  const statusText = busyId
    ? '正在想…'
    : transcribing
      ? '正在转成文字…'
      : image
        ? '图挂好了，说说你想做什么'
        : '回答好了'
  /** 设置 → 外观与交互 → 交互与快捷键：执行中 Enter / 发送按钮的行为。 */
  const busyFollow = settings?.agent?.busySend === 'queue'
  const isCall = callPhase !== 'off'
  const canSend = Boolean(input.trim() || image || composerRefs.length)
  const runningScripts = scripts.filter((s) => s.status === 'running')

  const toggleRecording = useCallback(async () => {
    if (recorder.recording) {
      recorder.stop()
      return
    }
    const s = settingsRef.current
    if (s && !s.asrEnabled) {
      showToast('语音识别已经在设置里关掉了', 'warn')
      return
    }
    await window.zhiliao.requestMic()
    await recorder.start()
  }, [recorder, showToast])

  const planCard = (m: Msg) => (
    <div className="plan-card">
      <div className="plan-head">
        <span>操作计划 · {m.plan?.length} 步</span>
        <span className="plan-warn">执行前请自己确认一遍</span>
      </div>
      <ol className="plan-steps">
        {(m.plan ?? []).map((step, i) => {
          const r = m.results?.find((x) => x.index === i)
          return (
            <li key={i} className={r ? (r.ok ? 'plan-ok' : 'plan-fail') : ''}>
              {describeStep(step, m.nodeTitles)}
              {r && (
                <span className="plan-tag">
                  {r.ok ? (r.verified ? '✓ 已校验' : '✓ 已执行') : '✗ 失败'}
                </span>
              )}
              {r?.output && <pre className="plan-output">{r.output}</pre>}
            </li>
          )
        })}
      </ol>
      <div className="plan-actions">
        <button
          className="btn btn--primary btn--sm"
          disabled={planRunning === m.id}
          onClick={() => void runPlan(m)}
        >
          {planRunning === m.id ? '执行中…' : '执行'}
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => dropPlan(m.id)}>
          忽略
        </button>
      </div>
    </div>
  )

  const agentPlanCard = (m: Msg) =>
    m.agentPlan?.length ? (
      <div className="plan-card">
        <div className="plan-head">
          <span>计划 · {m.agentPlan.length} 步</span>
        </div>
        <ol className="plan-steps">
          {m.agentPlan.map((step) => (
            <li
              key={step.id}
              className={
                step.status === 'done'
                  ? 'plan-ok'
                  : step.status === 'failed'
                    ? 'plan-fail'
                    : ''
              }
            >
              {step.title}
              <span className="plan-tag">
                {step.status === 'done'
                  ? '✓ 完成'
                  : step.status === 'running'
                    ? '进行中'
                    : step.status === 'failed'
                      ? '✗ 失败'
                      : '待办'}
              </span>
            </li>
          ))}
        </ol>
      </div>
    ) : null

  const skillDraft = agentConfirm?.request.tool === SAVE_SKILL_TOOL
    ? agentConfirm.request.args as SkillDraft
    : null
  const submitAgentAnswer = (answer: string): void => {
    const current = agentAsk
    if (!current || !answer.trim()) return
    const questionId = current.request.questionId
    void window.zhiliao.agentAnswer(questionId, answer)
    setAgentAsk((cur) => (cur?.request.questionId === questionId ? null : cur))
    setAgentAnswerText('')
  }

  const agentCards = () => {
    if (!pendingInteractionKey) return null
    return (
    <div className="chat-interactions">
      {agentAsk && (
        <section className="interaction-card interaction-card--ask" aria-label={`${agent?.name ?? '知了'}在等你回答`}>
          <div className="interaction-title">{agent?.name ?? '知了'}在等你回答</div>
          <div className="interaction-question">{agentAsk.request.question}</div>
          {agentAsk.request.options?.length ? (
            <div className="interaction-options" aria-label="可选回答">
              {agentAsk.request.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="interaction-option"
                  onClick={() => submitAgentAnswer(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          ) : null}
          {agentAsk.request.allowFreeText !== false && (
            <div className="interaction-reply">
              <input
                className="input interaction-input"
                aria-label="输入回答"
                placeholder="输入回答…"
                value={agentAnswerText}
                onChange={(e) => setAgentAnswerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    submitAgentAnswer(agentAnswerText)
                  }
                }}
              />
              <button
                className="btn btn--primary btn--sm"
                disabled={!agentAnswerText.trim()}
                onClick={() => submitAgentAnswer(agentAnswerText)}
              >
                回答
              </button>
            </div>
          )}
        </section>
      )}
      {agentBudget && (
        <section className="interaction-card" aria-label="预算达到上限">
          <div className="interaction-title">预算达到上限</div>
          <div className="interaction-body">
            {agentBudget.message ?? `${agentBudget.kind}：已用 ${agentBudget.used} / 上限 ${agentBudget.limit}`}
          </div>
          <div className="interaction-actions">
            <button
              className="btn btn--primary btn--sm"
              onClick={() => {
                void window.zhiliao.agentBudgetDecision(agentBudget.taskId, 'continue')
                setAgentBudget(null)
              }}
            >
              继续
            </button>
            <input
              className="input input--mini"
              value={agentBudgetLimit}
              onChange={(e) => setAgentBudgetLimit(e.target.value)}
            />
            <button
              className="btn btn--sm"
              onClick={() => {
                const n = Number(agentBudgetLimit)
                if (Number.isFinite(n) && n > 0) {
                  void window.zhiliao.agentBudgetDecision(agentBudget.taskId, 'extend', n)
                  setAgentBudget(null)
                }
              }}
            >
              调整上限
            </button>
            <button
              className="btn btn--danger btn--sm"
              onClick={() => {
                void window.zhiliao.agentBudgetDecision(agentBudget.taskId, 'stop')
                setAgentBudget(null)
              }}
            >
              停止
            </button>
          </div>
        </section>
      )}
      {agentConfirm && (
        <section className="interaction-card" aria-label="需要你确认">
          <div className="interaction-title">
            {skillDraft ? `技能草稿 · ${skillDraft.name}` : `需要你确认：${agentConfirm.request.title}`}
          </div>
          {skillDraft ? (
            <div className="interaction-body">
              {skillDraft.description}
              <pre className="plan-output" tabIndex={0} aria-label="技能草稿正文">{skillDraft.body}</pre>
            </div>
          ) : (
            <div className="interaction-body">
              {agentConfirm.request.tool}（{agentConfirm.request.source} / {agentConfirm.request.risk}）
              {agentConfirm.request.effect?.preview ? (
                <pre className="plan-output" aria-label="这次审批绑定的具体效果">
                  {agentConfirm.request.effect.preview}
                </pre>
              ) : (
                <pre className="plan-output">
                  {JSON.stringify(agentConfirm.request.args, null, 2).slice(0, 2000)}
                </pre>
              )}
              {agentConfirm.request.effect ? (
                <div className="msg-note">
                  批准只绑定这次的目标与内容；执行前目标变化会重新询问。界面动作仍需重新观察。
                </div>
              ) : null}
            </div>
          )}
          <div className="interaction-actions">
            <button
              className="btn btn--primary btn--sm"
              onClick={() => {
                void window.zhiliao.agentConfirm(
                  agentConfirm.request.callId,
                  true,
                  false,
                  agentConfirm.taskId
                )
                setAgentConfirm(null)
              }}
            >
              {skillDraft ? '确认添加' : '允许'}
            </button>
            <button
              className="btn btn--danger btn--sm"
              onClick={() => {
                void window.zhiliao.agentConfirm(
                  agentConfirm.request.callId,
                  false,
                  false,
                  agentConfirm.taskId
                )
                setAgentConfirm(null)
              }}
            >
              {skillDraft ? '取消' : '拒绝'}
            </button>
          </div>
        </section>
      )}
      {uiDesktop && (
        <section className="interaction-card" aria-label={`「${uiDesktop.agentName}」同时在多个桌面`}>
          <div className="interaction-title">「{uiDesktop.agentName}」同时在多个桌面</div>
          <div className="interaction-body">
            它第一次需要执行界面操作，请选择使用哪个桌面；20 秒不选会使用最近聚焦的桌面。
          </div>
          <div className="interaction-actions">
            {uiDesktop.options.map((option) => (
              <button
                key={option.desktopKey}
                className="btn btn--primary btn--sm"
                onClick={() => {
                  void window.zhiliao.agentUiDesktopChoice(uiDesktop.requestId, option.desktopKey)
                  setUiDesktop(null)
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
    )
  }

  /** 从气泡/面板进入今日简报；气泡里顺便展开完整面板 */
  const openToday = (id?: string): void => {
    setTodayBriefingId(id ?? null)
    setTodayOpen(true)
    setInboxOpen(false)
    setScriptsOpen(false)
    setMode('panel')
    setHistoryOpen(false)
    refreshBriefingUnread()
    void window.zhiliao.showPanel()
  }

  /** 待处理内容统一进收件箱 */
  const openInbox = (): void => {
    setInboxOpen(true)
    setTodayOpen(false)
    setScriptsOpen(false)
    setMode('panel')
    setHistoryOpen(false)
    refreshInboxCount()
    void window.zhiliao.showPanel()
  }

  /* ---------------- 输入框的 / 指令与 @ 引用 ---------------- */

  const resetComposerMenu = (): void => {
    setComposerTrigger(null)
    setComposerLauncherOpen(false)
    setComposerDismissed('')
    setComposerIndex(0)
  }

  const addComposerReference = (ref: ComposerReference): boolean => {
    const key = composerReferenceKey(ref)
    const exists = composerRefs.some((item) => composerReferenceKey(item) === key)
    if (!exists && composerRefs.length >= 8) {
      showToast('一次最多添加 8 条参考', 'warn')
      return false
    }
    setComposerRefs((prev) => dedupeComposerReferences([...prev, ref]))
    return true
  }

  /** 把 @ 触发的 token 替换成选中的提及，并把焦点和光标放回输入框。 */
  const insertComposerMention = (insertion: string): void => {
    const trigger = composerTriggerRef.current
    if (!trigger) return
    const next = applyComposerTrigger(input, trigger, insertion)
    setInput(next.text)
    resetComposerMenu()
    // 提及后面紧跟标点时没有自动补空格；光标落回去后不要被同一个 token 重新弹开菜单。
    const stillAtTrigger = detectComposerTrigger(next.text, next.caret)
    setComposerDismissed(stillAtTrigger ? composerTriggerKey(stillAtTrigger) : '')
    window.setTimeout(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(next.caret, next.caret)
    }, 0)
  }

  const runComposerCommand = async (commandId: string, rawInput = ''): Promise<boolean> => {
    const def = findComposerCommand(commandId)
    if (!def) return false
    const arg = rawInput.trim()
    const canonical = def.names[0]
    const displayLine = input.trim() || `/${canonical}${arg ? ` ${arg}` : ''}`

    const awaitArg = (): boolean => {
      setInput(`/${canonical} `)
      resetComposerMenu()
      window.setTimeout(() => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }, 0)
      if (def.argHint) showToast(`继续输入：${def.argHint}`, 'info', 3200)
      return true
    }

    switch (commandId) {
      case 'file':
      case 'folder': {
        const kind = commandId === 'folder' ? 'folder' : 'file'
        if (arg) {
          const path = arg.replace(/^@/, '').replace(/^"?|"$/g, '').trim()
          if (!path) return awaitArg()
          if (addComposerReference({ kind, path })) {
            setInput('')
            resetComposerMenu()
          }
          return true
        }
        try {
          const picked = await window.zhiliao.composerPickFiles(kind)
          if (picked.canceled) return true
          const room = Math.max(0, 8 - composerRefs.length)
          for (const candidate of picked.items.slice(0, room)) {
            addComposerReference({ kind: candidate.kind === 'folder' ? 'folder' : 'file', path: candidate.path })
          }
          if (picked.items.length > room) showToast('一次最多添加 8 条参考，多余的没有加入', 'warn')
          setInput('')
          resetComposerMenu()
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'warn')
        }
        return true
      }
      case 'link': {
        if (!arg) return awaitArg()
        let normalized = ''
        try {
          normalized = new URL(arg.trim().replace(/^<|>$/g, '')).toString()
        } catch {
          showToast('链接格式不对，示例：/link https://example.com/page', 'warn')
          return true
        }
        if (!/^https?:\/\//i.test(normalized)) {
          showToast('只支持 http / https 链接', 'warn')
          return true
        }
        if (addComposerReference({ kind: 'link', url: normalized })) {
          setInput('')
          resetComposerMenu()
          showToast('链接已添加，可以继续提问', 'info', 2400)
        }
        return true
      }
      case 'screen':
        resetComposerMenu()
        setInput('')
        void lookAtScreen()
        return true
      case 'voice':
        resetComposerMenu()
        setInput('')
        await toggleRecording()
        return true
      case 'new':
        newSessionRef.current()
        return true
      case 'compact': {
        const taskId = agentTaskRef.current
        resetComposerMenu()
        setInput('')
        if (!taskId) {
          showToast('当前没有正在运行的 Agent 任务可以压缩', 'info', 2600)
          return true
        }
        const r = await window.zhiliao.agentCompact(taskId)
        if (r.ok) showToast('已压缩上下文，继续当前任务', 'info', 2600)
        else showToast(r.error ?? '压缩失败', 'warn')
        return true
      }
      case 'stop':
        stopCurrent()
        resetComposerMenu()
        setInput('')
        return true
      case 'temp': {
        const next = !tempChat
        setTempChat(next)
        showToast(next ? '临时对话已开：不写长期记忆' : '临时对话已关闭', 'info', 2400)
        resetComposerMenu()
        setInput('')
        return true
      }
      case 'deep': {
        const next = !agentDeep
        setAgentDeep(next)
        showToast(next ? '深度规划已开：首轮启用 thinking' : '深度规划已关闭', 'info', 2400)
        resetComposerMenu()
        setInput('')
        return true
      }
      case 'history':
        resetComposerMenu()
        setInput('')
        void openHistory()
        return true
      case 'messages':
        resetComposerMenu()
        setInput('')
        void window.zhiliao.openMessages()
        return true
      case 'settings':
        resetComposerMenu()
        setInput('')
        void window.zhiliao.openSettings()
        return true
      case 'model':
        resetComposerMenu()
        setInput('')
        void window.zhiliao.openSettings(settingsTarget('models/setup'))
        return true
      case 'agents':
        resetComposerMenu()
        setInput('')
        void window.zhiliao.openSettings(settingsTarget('agents/usage'))
        return true
      case 'help':
        setInput('')
        setComposerTrigger(null)
        setComposerDismissed('')
        setComposerLauncherOpen(true)
        setComposerIndex(0)
        window.setTimeout(() => inputRef.current?.focus(), 20)
        return true
      case 'subagent': {
        if (!arg) return awaitArg()
        const started = await runAgent(arg, undefined, {
          contextNote: COMPOSER_SUBAGENT_DIRECTIVE,
          displayText: displayLine
        })
        if (started) {
          setInput('')
          resetComposerMenu()
        }
        return true
      }
      case 'call': {
        if (!arg) return awaitArg()
        const { targets: targetNames, text: body, newSession } = splitAgentCommandInput(arg)
        if (!targetNames.length || !body) {
          showToast(def.argHint ?? `用法：/${canonical} 智能体名字 内容`, 'warn', 3600)
          return true
        }
        let targets = composerTargets
        try {
          targets = await window.zhiliao.composerTargets()
          setComposerTargets(targets)
        } catch {
          /* 继续用已有名单 */
        }
        const refs: Array<Extract<ComposerReference, { kind: 'agent' }>> = []
        for (const targetRaw of targetNames) {
          const key = targetRaw.toLowerCase()
          const target = targets?.peers.find(
            (peer) =>
              peer.id === targetRaw ||
              peer.name === targetRaw ||
              peer.name.toLowerCase() === key
          )
          if (!target) {
            showToast(`没有这个桌面智能体：${targetRaw}`, 'warn')
            return true
          }
          if (!target.active) {
            showToast(`「${target.name}」现在不在桌面上显示，先让它显示出来`, 'warn')
            return true
          }
          if (!target.callable) {
            showToast(`「${target.name}」已关闭「可被呼叫」`, 'warn')
            return true
          }
          refs.push({ kind: 'agent', agentId: target.id, name: target.name })
        }
        if (await callPeerDirect(refs, body, newSession)) {
          setInput('')
          resetComposerMenu()
        }
        return true
      }
      default:
        return false
    }
  }

  const pickComposerMenuItem = (item: ComposerMenuItem): void => {
    const action = item.action
    if (action.type === 'command') {
      void runComposerCommand(action.commandId)
      return
    }
    if (action.type === 'file' || action.type === 'folder') {
      const ref: ComposerReference = {
        kind: action.type === 'folder' ? 'folder' : 'file',
        path: action.candidate.path
      }
      if (!addComposerReference(ref)) return
      insertComposerMention(composerMentionText(action.candidate.relative, action.candidate.kind))
      return
    }
    if (action.type === 'link') {
      if (!addComposerReference({ kind: 'link', url: action.url })) return
      insertComposerMention(action.url)
      return
    }
    if (action.type === 'agent') {
      if (
        !addComposerReference({
          kind: 'agent',
          agentId: action.agentId,
          name: action.name
        })
      ) {
        return
      }
      insertComposerMention(composerAgentMentionText(action.name))
      return
    }
    if (action.type === 'session') {
      if (
        !addComposerReference({
          kind: 'session',
          sessionId: action.sessionId,
          title: action.title
        })
      ) {
        return
      }
      insertComposerMention(`@「${action.title}」`)
    }
  }

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (!composerMenuOpen) return
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!composerMenuItems.length) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setComposerIndex((index) => (index + step + composerMenuItems.length) % composerMenuItems.length)
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (!composerMenuItems.length) {
        if (composerTrigger?.kind === 'slash') {
          e.preventDefault()
          showToast('没有这个指令。输入 / 查看全部指令。', 'warn', 2600)
          return
        }
        if (composerTrigger?.kind === 'at') {
          setComposerDismissed(composerTriggerKey(composerTrigger))
        }
        return
      }
      e.preventDefault()
      const target =
        composerMenuItems[Math.min(composerIndex, composerMenuItems.length - 1)] ??
        composerMenuItems[0]
      if (target) pickComposerMenuItem(target)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setComposerLauncherOpen(false)
      setComposerDismissed(composerTriggerKey(composerTriggerRef.current))
      setComposerTrigger(null)
    }
  }

  composerCommandRef.current = async (line) => runComposerCommand(line.command.id, line.rawInput)

  /* ---------------- 气泡 ---------------- */

  const renderBubble = () => (
    <div className="bubble">
      <div className="bubble-head">
        <div className="bubble-avatar">
          <PetAvatar avatar={agent?.avatar ?? 'zhiliao'} size={26} animate={false} />
        </div>
        <div className="bubble-status">{statusText}</div>
        <div className="bubble-tools">
          <button
            className="icon-btn"
            title={briefingUnread ? `每日简报（${briefingUnread} 条未读）` : '每日简报'}
            onClick={() => openToday()}
          >
            <BriefingIcon />
            {briefingUnread > 0 ? (
              <span className="icon-badge">{briefingUnread > 9 ? '9+' : briefingUnread}</span>
            ) : null}
          </button>
          <button
            className="icon-btn"
            title={inboxCount ? `收件箱（${inboxCount} 条待处理）` : '收件箱'}
            onClick={openInbox}
          >
            <InboxIcon />
            {inboxCount > 0 ? (
              <span className="icon-badge">{inboxCount > 9 ? '9+' : inboxCount}</span>
            ) : null}
          </button>
          <button
            className="icon-btn"
            title="截取整个屏幕（⌥A）"
            aria-label="截取整个屏幕"
            onClick={() => void lookAtScreen()}
          >
            <EyeIcon />
          </button>
          <button className="icon-btn" title="新对话（⌘N）" onClick={newSession}>
            <NewChatIcon />
          </button>
          <button
            className="icon-btn"
            title={speaking ? '停止朗读' : '朗读'}
            onClick={() => speakOrStop(bot?.text)}
          >
            {speaking ? <StopIcon /> : <SpeakerIcon />}
          </button>
          <ThemeMenu theme={settings?.theme ?? 'dark'} onChange={changeTheme} />
          <button
            className="icon-btn"
            title="展开完整面板"
            onClick={() => void window.zhiliao.showPanel()}
          >
            <ExpandIcon />
          </button>
          <button className="icon-btn" title="关闭（Esc）" aria-label="关闭" onClick={() => void window.zhiliao.hideChat()}>
            <CloseIcon />
          </button>
        </div>
      </div>

      {skydiveView(skydiveActive, skydiveCompact, skydivePeek) === 'chat' && renderSkydiveBar()}

      <div className="bubble-scroll" ref={bubbleScrollRef}>
        {question && (
          <>
            <MessageFileRefs
              references={question.references}
              onOpen={(ref) => void openAttachment(ref)}
              className="msg-refs--bubble"
            />
            <div className="bubble-q">
              {question.image && (
                <ZoomImage
                  className="bubble-thumb"
                  src={question.image}
                  alt="提问截图"
                  onZoom={openImage}
                />
              )}
              <span>{question.text}</span>
            </div>
          </>
        )}
        {bot ? (
          bot.text ? (
            <Markdown text={bot.text} streaming={bot.pending === true} />
          ) : bot.pending ? (
            <div className="dots">
              <span />
              <span />
              <span />
            </div>
          ) : null
        ) : (
          <div className="bubble-empty">
            选中一段文字按 ⌥Space；点左耳框选截图，点右上眼睛截取整个屏幕
          </div>
        )}
        {bot?.error && (
          <div className="err">
            {bot.error === 'NO_KEY' ? '先连接主模型，再重试这条消息。' : bot.error}
            {bot.error === 'NO_KEY' && (
              <button className="link" onClick={() => void window.zhiliao.openSettings(settingsTarget('models/setup'))}>
                快速设置
              </button>
            )}
          </div>
        )}
        {bot && agentPlanCard(bot)}
        {bot?.taskId ? <TaskCard taskId={bot.taskId} /> : null}
        {bot?.tools?.length ? (
          <AgentToolTimeline
            tools={bot.tools}
            pending={bot.pending}
            startedAt={bot.startedAt}
            elapsedMs={bot.elapsedMs}
          />
        ) : null}
        {bot?.compaction && <div className="msg-note">{bot.compaction}</div>}
        {bot?.interrupted && <div className="msg-note">语音回答被打断</div>}
        {bot?.verification && (
          <div className={`msg-note verification verification--${bot.verification.status}`}>
            验证：{bot.verification.summary ?? bot.verification.status}
          </div>
        )}
        {bot && (bot.evidenceId || bot.taskId) && (
          <div className="msg-note">
            {bot.evidenceId && (
              <button
                className="link"
                onClick={() =>
                  loadEvidenceImage(bot.id, bot.taskId ?? bot.id, bot.evidenceId!)
                }
              >
                查看最后画面
              </button>
            )}
            {(bot.taskId ?? (bot.id.startsWith('task_') ? bot.id : '')) && (
              <button
                className="link"
                onClick={() =>
                  setHistoryTask({
                    taskId: bot.taskId ?? bot.id,
                    evidenceId: bot.evidenceId
                  })
                }
              >
                视觉历史
              </button>
            )}
          </div>
        )}
        {bot?.evidenceImage && (
          <div className="shot-figure">
            <ZoomImage
              src={bot.evidenceImage}
              alt="任务最后画面"
              className="msg-image"
              onZoom={openImage}
            />
            <ShotActions src={bot.evidenceImage} notify={showToast} className="shot-actions--overlay" />
          </div>
        )}
        {bot?.citations?.length ? <CitationCards citations={bot.citations} /> : null}
        {agentCards()}
      </div>

      {image && (
        <div className="shot-compose">
          <div className="shot-preview">
            <ZoomImage src={image} alt="框选区域" onZoom={openImage} />
            <span className="shot-zoom-hint">点击放大</span>
            <button
              className="shot-x"
              onClick={() => {
                setImage(null)
                screenCtxRef.current = null
              }}
              aria-label="移除"
            >
              ×
            </button>
            <ShotActions src={image} notify={showToast} className="shot-actions--overlay" />
          </div>
          <div className="shot-row">
            <textarea
              ref={inputRef}
              className="shot-input"
              rows={1}
              placeholder="想问这张图的什么？（Enter 发送）"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handleComposerPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  sendWithImage()
                }
              }}
            />
            <button
              className={`icon-btn ${recorder.recording ? 'icon-btn--rec' : ''}`}
              title="语音提问"
              onClick={() => void toggleRecording()}
            >
              <MicIcon />
            </button>
            <button className="send" onClick={() => sendWithImage()} title="发送">
              <SendIcon size={16} />
            </button>
          </div>
          <div className="shot-chips">
            {(['ocr', 'translate'] as ShotIntent[]).map((k) => (
              <button
                key={k}
                className="chip"
                onClick={() => {
                  const img = imageRef.current
                  if (img) sendImageQuestion(img, INTENT_LABEL[k], k)
                }}
              >
                {INTENT_LABEL[k]}
              </button>
            ))}
            <button className="chip" onClick={() => sendWithImage('这是什么？')}>
              这是什么
            </button>
          </div>
          {recorder.recording && <div className="shot-listening">正在听你说…（再点一下麦克风结束）</div>}
        </div>
      )}

      <div className="bubble-foot">
        <button className="act" onClick={() => bot?.text && void window.zhiliao.copy(bot.text)}>
          <CopyIcon />
          复制
        </button>
        {bot?.plan && planCard(bot)}
        {bot && !bot.pending && (
          <button className="act" onClick={() => retry(bot.id)}>
            <RefreshIcon />
            重答
          </button>
        )}
        <button className="btn btn--primary btn--sm" onClick={() => void window.zhiliao.showPanel()}>
          继续追问
        </button>
      </div>
    </div>
  )

  /* ---------------- 完整面板 ---------------- */

  const renderPanel = () => (
    <div className="panel">
      <header className="panel-head">
        <div className="brand">
          <div className="brand-orb">
            <PetAvatar avatar={agent?.avatar ?? 'zhiliao'} size={22} animate={false} />
          </div>
          <span className="brand-name">{agent?.name ?? '知了'}</span>
        </div>

        <div className="head-actions">
          <button
            className="icon-btn"
            title={
              messengerUnread
                ? `消息中心（${messengerUnread} 条未读）`
                : '消息中心：私聊、智能体协作与群聊'
            }
            aria-label="打开消息中心"
            onClick={() => void window.zhiliao.openMessages()}
          >
            <MessagesIcon />
            {messengerUnread > 0 ? (
              <span className="icon-badge">{messengerUnread > 9 ? '9+' : messengerUnread}</span>
            ) : null}
          </button>
          <button
            className={`icon-btn ${todayOpen ? 'icon-btn--on' : ''}`}
            title={briefingUnread ? `每日简报（${briefingUnread} 条未读）` : '每日简报'}
            onClick={() => {
              if (todayOpen) setTodayOpen(false)
              else {
                refreshBriefingUnread()
                setInboxOpen(false)
                setScriptsOpen(false)
                setTodayOpen(true)
              }
            }}
          >
            <BriefingIcon />
            {briefingUnread > 0 && !todayOpen ? (
              <span className="icon-badge">{briefingUnread > 9 ? '9+' : briefingUnread}</span>
            ) : null}
          </button>
          <button
            className={`icon-btn ${inboxOpen ? 'icon-btn--on' : ''}`}
            title={inboxCount ? `收件箱（${inboxCount} 条待处理）` : '收件箱'}
            onClick={() => {
              if (inboxOpen) setInboxOpen(false)
              else {
                setScriptsOpen(false)
                openInbox()
              }
            }}
          >
            <InboxIcon />
            {inboxCount > 0 && !inboxOpen ? (
              <span className="icon-badge">{inboxCount > 9 ? '9+' : inboxCount}</span>
            ) : null}
          </button>
          <button
            className="icon-btn"
            title="截取整个屏幕（⌥A）"
            aria-label="截取整个屏幕"
            onClick={() => void lookAtScreen()}
          >
            <EyeIcon />
          </button>
          <button
            className="icon-btn"
            title="写代码"
            aria-label="写代码"
            onClick={() => {
              const projectRoot = settings?.project?.root?.trim()
              void window.zhiliao
                .codeOpen({ root: projectRoot || undefined, userAction: true, focus: true })
                .then((result) => {
                  if (!result.ok) showToast(result.error || '打开代码工作台失败', 'error')
                })
                .catch((err: unknown) => showToast(String(err), 'error'))
            }}
          >
            <CodeIcon size={17} />
          </button>
          <button className="icon-btn" title="历史对话" onClick={() => void openHistory()}>
            <HistoryIcon />
          </button>
          <button className="icon-btn" title="新对话（⌘N）" onClick={newSession}>
            <NewChatIcon />
          </button>
          <ThemeMenu theme={settings?.theme ?? 'dark'} onChange={changeTheme} />
          <button className="icon-btn" title="设置" onClick={() => void window.zhiliao.openSettings()}>
            <GearIcon size={17} />
          </button>
          <div className="window-controls" role="group" aria-label="窗口控制">
            <button
              className="icon-btn window-controls-btn"
              title="最小化"
              aria-label="最小化"
              onClick={minimizeWindow}
            >
              <WindowMinimizeIcon />
            </button>
            <button
              className="icon-btn window-controls-btn"
              title={windowMaximized ? '还原窗口（双击标题栏）' : '最大化（双击标题栏）'}
              aria-label={windowMaximized ? '还原窗口' : '最大化'}
              aria-pressed={windowMaximized}
              onClick={toggleWindowMaximize}
            >
              {windowMaximized ? <WindowRestoreIcon /> : <WindowMaximizeIcon />}
            </button>
            <button
              className="icon-btn window-controls-btn"
              title="关闭（Esc）"
              aria-label="关闭"
              onClick={() => void window.zhiliao.hideChat()}
            >
              <CloseIcon size={17} />
            </button>
          </div>
        </div>
      </header>

      {skydiveView(skydiveActive, skydiveCompact, skydivePeek) === 'chat' && renderSkydiveBar()}

      {scriptsOpen ? (
        <ScriptsView onClose={() => setScriptsOpen(false)} />
      ) : inboxOpen ? (
        <InboxView
          onClose={() => {
            setInboxOpen(false)
            refreshInboxCount()
          }}
        />
      ) : todayOpen ? (
        <BriefingView
          selectedId={todayBriefingId}
          onSelect={setTodayBriefingId}
          onClose={() => setTodayOpen(false)}
        />
      ) : (
        <>
      <main className="thread" ref={threadRef} onScroll={onThreadScroll}>
        {turns.length === 0 && (
          <div className="empty">
            <div className="empty-title">想弄明白什么，或者让我做点什么？</div>
            <ul className="hints">
              <li>
                <kbd>⌥ Space</kbd> 选中文字，直接问
              </li>
              <li>
                <kbd>⌥ ⇧ Space</kbd> 框住屏幕上的内容
              </li>
              <li>
                <kbd>⌥ V</kbd> 打电话，边聊边听
              </li>
            </ul>
            {chatModelReady === false && (
              <button className="link chat-setup-link" onClick={() => void window.zhiliao.openSettings(settingsTarget('models/setup'))}>
                配置模型、语音与权限
              </button>
            )}
            <div className="chips">
              {suggestions.slice(0, 3).map((s) => (
                <button key={s.id} className="chip" title={s.prompt} onClick={() => setInput(s.prompt)}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((m) => (
          <TurnRow
            key={m.id}
            m={m}
            speaking={speaking}
            planRunning={planRunning}
            actions={rowActions}
          />
        ))}
        {agentCards()}
      </main>

      <footer className="composer">
        <div
          className="composer-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖拽调整输入框高度"
          title="上下拖拽调整输入框高度"
          tabIndex={0}
          onPointerDown={onComposerResizeDown}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            nudgeInputHeight(e.key === 'ArrowUp' ? 24 : -24)
          }}
        />
        {composerMenuOpen && (
          <ComposerMenu
            items={composerMenuItems}
            activeIndex={Math.min(composerIndex, Math.max(0, composerMenuItems.length - 1))}
            loading={composerLoading && composerTrigger?.kind === 'at'}
            emptyText={
              composerTrigger?.kind === 'at'
                ? '没有匹配的文件、对话或智能体（输入网址可添加链接）'
                : '没有匹配的指令'
            }
            footer={composerTrigger?.kind === 'at' ? '网址可直接添加为链接' : '也可以点左侧 ＋ 打开'}
            onHover={setComposerIndex}
            onPick={(item) => pickComposerMenuItem(item)}
          />
        )}
        {recorder.recording && !isCall && (
          <div className="listen">
            <span className="rec-dot" />
            <span>正在听…</span>
            <div className="meter">
              <i style={{ width: `${Math.round(recorder.level * 100)}%` }} />
            </div>
            <button className="link" onClick={() => recorder.stop()}>
              结束
            </button>
          </div>
        )}
        {transcribing && <div className="listen listen--dim">正在转成文字…</div>}

        {image && (
          <div className="attach">
            <ZoomImage src={image} alt="附件" onZoom={openImage} />
            <span className="shot-zoom-hint">点击放大</span>
            <button
              className="attach-x"
              onClick={() => {
                setImage(null)
                screenCtxRef.current = null
              }}
              title="移除"
            >
              ×
            </button>
            <ShotActions src={image} notify={showToast} className="shot-actions--overlay" />
          </div>
        )}

        {composerRefs.length > 0 && (
          <div className="composer-refs" aria-label="已添加的参考资料">
            {composerRefs.map((ref) => (
              <span
                key={composerReferenceKey(ref)}
                className={`composer-ref composer-ref--${ref.kind}`}
                title={
                  ref.kind === 'file' || ref.kind === 'folder'
                    ? ref.path
                    : ref.kind === 'link'
                      ? ref.url
                      : ref.kind === 'agent'
                        ? '打开 / 继续与这个智能体的独立会话'
                        : '引用历史对话'
                }
              >
                <span className="composer-ref-kind">
                  {ref.kind === 'file'
                    ? '文件'
                    : ref.kind === 'folder'
                      ? '文件夹'
                      : ref.kind === 'link'
                        ? '链接'
                        : ref.kind === 'agent'
                          ? '呼叫'
                          : '对话'}
                </span>
                <span className="composer-ref-name">{composerReferenceLabel(ref)}</span>
                <button
                  type="button"
                  className="composer-ref-x"
                  aria-label="移除这条参考"
                  title="移除"
                  onClick={() =>
                    setComposerRefs((prev) =>
                      prev.filter((item) => composerReferenceKey(item) !== composerReferenceKey(ref))
                    )
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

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
                  {item.mode === 'followup'
                    ? '完成后执行'
                    : autoPaused
                      ? '恢复后生效'
                      : '下个安全点生效'}
                </span>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          className="input"
          style={
            inputHeight === null
              ? undefined
              : { minHeight: inputHeight, maxHeight: inputHeight }
          }
          rows={1}
          placeholder="问点什么…  / 指令 · @ 引用文件、链接或智能体"
          value={input}
          onPaste={handleComposerPaste}
          onChange={(e) => {
            const value = e.target.value
            setInput(value)
            setComposerLauncherOpen(false)
            setComposerDismissed('')
            setComposerTrigger(detectComposerTrigger(value, e.target.selectionStart ?? value.length))
          }}
          onSelect={(e) => {
            const el = e.currentTarget
            setComposerTrigger(detectComposerTrigger(el.value, el.selectionStart ?? el.value.length))
          }}
          onKeyDown={(e) => {
            handleComposerKeyDown(e)
            if (e.defaultPrevented) return
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              const inverse = e.metaKey || e.ctrlKey
              const preferred =
                settingsRef.current?.agent.busySend === 'queue' ? 'followup' : 'steer'
              const other = preferred === 'followup' ? 'steer' : 'followup'
              void sendTyped(inverse ? other : undefined)
            }
          }}
          onBlur={() => {
            // 焦点去了别的控件（Tab / 程序化焦点）就收起菜单；菜单与 ＋ 的 mousedown 已 preventDefault。
            setComposerLauncherOpen(false)
            setComposerDismissed(composerTriggerKey(composerTriggerRef.current))
            setComposerTrigger(null)
          }}
        />

        <div className="composer-row">
          <div className="left">
            <button
              className={`icon-btn composer-plus ${composerLauncherOpen ? 'icon-btn--on' : ''}`}
              title="添加参考 / 指令（也可以输入 / 或 @）"
              aria-label="添加参考或指令"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setComposerLauncherOpen((open) => !open)
                setComposerTrigger(null)
                setComposerDismissed('')
                setComposerIndex(0)
                window.setTimeout(() => inputRef.current?.focus(), 0)
              }}
            >
              ＋
            </button>
            <button
              className={`icon-btn ${recorder.recording ? 'icon-btn--rec' : ''}`}
              title="语音提问 ⌥V"
              onClick={() => void toggleRecording()}
            >
              <MicIcon />
            </button>
            <button className="icon-btn" title="框选屏幕 ⌥⇧Space" onClick={() => void window.zhiliao.capture()}>
              <FrameIcon />
            </button>
            <button
              className="icon-btn"
              title="截取整个屏幕（⌥A）"
              aria-label="截取整个屏幕"
              onClick={() => void lookAtScreen()}
            >
              <EyeIcon />
            </button>
            <button
              className={`icon-btn ${tempChat ? 'icon-btn--on' : ''}`}
              title={tempChat ? '临时对话：不写记忆（点击关闭）' : '临时对话：不写记忆'}
              onClick={() => setTempChat((v) => !v)}
            >
              临时
            </button>
            <button
              className={`icon-btn ${agentDeep ? 'icon-btn--on' : ''}`}
              title={agentDeep ? '深度规划已开：首轮启用 thinking（模型支持时）' : '深度规划：首轮启用 thinking'}
              onClick={() => setAgentDeep((v) => !v)}
            >
              深度
            </button>
            {runningScripts.length > 0 && (
              <button
                className="chip chip--on"
                title="查看并停止正在运行的命令 / 循环脚本"
                onClick={() => {
                  setInboxOpen(false)
                  setTodayOpen(false)
                  setScriptsOpen(true)
                }}
              >
                脚本 {runningScripts.length > 9 ? '9+' : runningScripts.length}
              </button>
            )}
            {(autoRunning || autoPaused) && (
              <>
                {autoRunning ? (
                  <button
                    className="chip"
                    title="在当前动作和结果结束时暂停，释放鼠标键盘"
                    onClick={() => {
                      const id = agentTaskRef.current
                      if (id) {
                        void window.zhiliao.agentPause(id).then((r) => {
                          if (!r.ok) showToast(r.error ?? '暂停失败', 'warn')
                        })
                      }
                    }}
                  >
                    暂停
                  </button>
                ) : (
                  <button
                    className="chip"
                    title="重新观察当前界面后继续任务"
                    onClick={() => {
                      const id = agentTaskRef.current
                      if (id) {
                        void window.zhiliao.agentResume(id).then((r) => {
                          if (r.error) showToast(r.error, 'warn')
                        })
                      }
                    }}
                  >
                    继续
                  </button>
                )}
                <button
                  className="chip"
                  title="接管当前桌面：暂停正在使用鼠标键盘的任务"
                  onClick={() => {
                    void window.zhiliao.agentTakeover().then((r) => {
                      if (r.error) showToast(r.error, 'info', 2400)
                    })
                  }}
                >
                  接管
                </button>
              </>
            )}
            <span className="composer-hint">
              {autoPaused
                ? busyFollow
                  ? '已暂停 · Enter 排队，当前任务完成后执行'
                  : '已暂停 · Enter 插话，点继续后生效'
                : autoRunning
                ? busyFollow
                  ? '执行中 · Enter 排队，完成后执行 · ⌘/Ctrl+Enter 插话'
                  : '执行中 · Enter 插话，下个安全点生效 · ⌘/Ctrl+Enter 排队'
                : 'Enter 发送 · Shift+Enter 换行'}
            </span>
          </div>
          {busyId ? (
            <button className="send send--stop" onClick={stopCurrent} title="停止">
              <StopIcon size={18} />
            </button>
          ) : autoRunning || autoPaused ? (
            <div className="send-group">
              <button
                type="button"
                className="send send--stop"
                onClick={stopAgent}
                title="停止当前任务"
                aria-label="停止当前任务"
              >
                <StopIcon size={16} />
              </button>
              <button
                type="button"
                className="send send--guide"
                disabled={!input.trim() || Boolean(image) || composerRefs.length > 0}
                onClick={() => void sendTyped()}
                title={
                  image || composerRefs.length > 0
                    ? '执行中只能追加文字；图片和参考资料请等任务结束再发'
                    : busyFollow
                      ? '排队发送：当前任务结束后执行'
                      : '插话发送：下个安全点生效'
                }
                aria-label={busyFollow ? '排队发送' : '插话发送'}
              >
                <SendIcon size={16} />
              </button>
            </div>
          ) : (
            <button
              className="send"
              disabled={!canSend}
              onClick={() => {
                if (image) sendWithImage()
                else void sendTyped()
              }}
              title="发送"
            >
              <SendIcon size={18} />
            </button>
          )}
        </div>
      </footer>
        </>
      )}
      {!windowMaximized &&
        !skydiveActive &&
        (['n', 's', 'e', 'w', 'ne', 'nw', 'sw'] as const).map((edge) => (
          <div
            key={edge}
            className={`panel-resize-edge panel-resize-edge--${edge}`}
            title="拖拽调整窗口大小"
            aria-hidden="true"
            onPointerDown={(e) => onPanelResizeDown(e, edge)}
          />
        ))}
      {!windowMaximized && !skydiveActive && (
        <div
          className="panel-resize"
          title="拖拽调整窗口大小"
          aria-label="拖拽调整窗口大小"
          onPointerDown={(e) => onPanelResizeDown(e, 'se')}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M11 5L5 11M11 9L9 11"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </div>
      )}
    </div>
  )

  /* ---------------- 历史对话 ---------------- */

  const renderHistory = () => (
    <div className="history-layer">
      <div className="history-head">
        <span className="history-title-bar">历史对话</span>
        <div className="history-head-actions">
          <button className="icon-btn" title="清空全部" onClick={() => void clearAllSessions()}>
            <TrashIcon />
          </button>
          <button className="icon-btn" title="关闭" onClick={() => setHistoryOpen(false)}>
            <CloseIcon />
          </button>
        </div>
      </div>
      <div className="history-list">
        {sessions.map((item) => (
          <div
            className={`history-row ${item.id === sessionId ? 'history-row--on' : ''}`}
            key={item.id}
          >
            <button className="history-main" onClick={() => void loadSession(item.id)}>
              <span className="history-name">{item.title || '未命名'}</span>
              <span className="history-meta">
                {formatWhen(item.updatedAt)} · {item.count} 条
              </span>
            </button>
            <button
              className="history-del"
              title="删除"
              onClick={() => void removeSession(item.id)}
            >
              <TrashIcon size={14} />
            </button>
          </div>
        ))}
        {!sessions.length && <div className="history-empty">还没有历史对话</div>}
      </div>
    </div>
  )

  /* ---------------- 通话层 ---------------- */

  const renderCallTranscript = (): ReactElement => {
    if (!realtimeActive) {
      return (
        <div className="call-transcript">
          {callHint ||
            (skydiveActive
              ? '把你想让我做的说出来，我会边做边说。'
              : '说点什么，比如「解释一下边际成本」')}
        </div>
      )
    }
    if (callPhase === 'connecting' && !realtimeLive && !realtimeTurns.length) {
      return <div className="call-transcript">正在接通千问实时语音…</div>
    }
    const lines: Array<{ key: string; role: 'user' | 'assistant'; text: string }> = []
    for (const turn of realtimeTurns) {
      if (turn.user) lines.push({ key: `${turn.id}-u`, role: 'user', text: turn.user })
      if (turn.assistant) {
        lines.push({ key: `${turn.id}-a`, role: 'assistant', text: turn.assistant })
      }
    }
    if (realtimeLive) {
      if (realtimeLive.user) {
        lines.push({ key: `${realtimeLive.id}-lu`, role: 'user', text: realtimeLive.user })
      }
      if (realtimeLive.assistant) {
        lines.push({
          key: `${realtimeLive.id}-la`,
          role: 'assistant',
          text: realtimeLive.assistant
        })
      }
    }
    const shown = lines.slice(-4)
    return (
      <div className="call-transcript call-transcript--rich">
        {shown.length ? (
          shown.map((line) => (
            <div key={line.key} className={`call-line call-line--${line.role}`}>
              <b>{line.role === 'user' ? '你' : agent?.name ?? '知了'}</b>
              {line.text}
            </div>
          ))
        ) : (
          <div className="call-line">直接说就行</div>
        )}
      </div>
    )
  }

  const onSkyballPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    skyballDragRef.current = {
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
      moved: false
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 个别环境不支持 pointer capture，窗口级事件仍能完成拖拽 */
    }
  }

  const onSkyballPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = skyballDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    if (!d.moved) {
      if (Math.hypot(e.screenX - d.startX, e.screenY - d.startY) < 4) return
      d.moved = true
      window.zhiliao.callCompactDragStart(d.startX, d.startY)
    }
    window.zhiliao.callCompactDragMove(e.screenX, e.screenY)
  }

  const onSkyballPointerEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = skyballDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    skyballDragRef.current = null
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* 指针已释放 */
    }
    if (d.moved) {
      window.zhiliao.callCompactDragEnd()
      return
    }
    if (e.type === 'pointerup') expandSkydive()
  }

  const onCallPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!skydiveActive || e.button !== 0 || windowMaximized) return
    const target = e.target as Element | null
    const interactive = target?.closest(
      'button, a, input, textarea, select, [contenteditable="true"]'
    )
    callDragRef.current = {
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
      moved: false
    }
    // 非按钮区域按下即视为拖动，先阻止文字选中；按钮保留正常点击
    if (!interactive) e.preventDefault()
  }

  const onCallPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = callDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    if (!d.moved) {
      if (Math.hypot(e.screenX - d.startX, e.screenY - d.startY) < 4) return
      d.moved = true
      callDragSuppressRef.current = true
      setCallDragging(true)
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* 个别环境不支持 pointer capture，窗口级事件仍能完成拖拽 */
      }
      window.zhiliao.callDragStart(d.startX, d.startY)
    }
    window.zhiliao.callDragMove(e.screenX, e.screenY)
  }

  const onCallPointerEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = callDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    callDragRef.current = null
    if (!d.moved) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* 指针已释放 */
    }
    window.zhiliao.callDragEnd()
    setCallDragging(false)
    window.setTimeout(() => {
      callDragSuppressRef.current = false
    }, 80)
  }

  const actCall = (fn: () => void) => () => {
    if (callDragSuppressRef.current) return
    fn()
  }

  const renderSkyball = () => (
    <div
      className={`skyball skyball--${callPhase}`}
      role="button"
      tabIndex={0}
      aria-label="展开 Skydive 对话（按住可拖动）"
      title="点击展开 · 按住拖动"
      onPointerDown={onSkyballPointerDown}
      onPointerMove={onSkyballPointerMove}
      onPointerUp={onSkyballPointerEnd}
      onPointerCancel={onSkyballPointerEnd}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          expandSkydive()
        }
      }}
    >
      <span className="skyball-pulse" aria-hidden="true" />
      <span className="skyball-face">
        <PetAvatar avatar={agent?.avatar ?? 'zhiliao'} size={68} animate={false} />
      </span>
    </div>
  )

  const renderCall = () => (
    <div
      className={`call-layer${skydiveActive && !windowMaximized ? ' call-layer--draggable' : ''}${
        callDragging ? ' call-layer--dragging' : ''
      }`}
      onPointerDown={skydiveActive ? onCallPointerDown : undefined}
      onPointerMove={skydiveActive ? onCallPointerMove : undefined}
      onPointerUp={skydiveActive ? onCallPointerEnd : undefined}
      onPointerCancel={skydiveActive ? onCallPointerEnd : undefined}
    >
      <div className={`call-halo call-halo--${callPhase}`} />
      <div className="call-art">
        <PetAvatar avatar={agent?.avatar ?? 'zhiliao'} size={84} animate={false} />
      </div>
      <div className="call-phase">
        {skydiveActive ? `Skydive · ${PHASE_LABEL[callPhase]}` : PHASE_LABEL[callPhase]}
      </div>
      {renderCallTranscript()}
      <div className="call-actions">
        {skydiveActive && (
          <button
            className="btn btn--ghost"
            title="查看对话和任务过程，Skydive 继续运行"
            onClick={actCall(() => {
              skydivePeekRef.current = true
              setSkydivePeek(true)
            })}
          >
            看界面
          </button>
        )}
        {skydiveActive && (
          <button
            className="btn btn--ghost"
            title="收成一个小圆点，不挡桌面"
            onClick={actCall(collapseSkydive)}
          >
            收起
          </button>
        )}
        {(callPhase === 'speaking' || callPhase === 'thinking') && (
          <button className="btn btn--ghost" onClick={actCall(interruptCall)}>
            打断
          </button>
        )}
        <button className="btn btn--danger" onClick={actCall(endCall)}>
          挂断
        </button>
      </div>
      <div className="call-hint">
        {skydiveActive
          ? '说完就做、边做边说；点「收起」缩成小圆点，再点小圆点展开；再点肚子或按 Esc 结束'
          : realtimeActive
            ? '千问实时语音 · 直接开口就能打断'
            : '随时开口就能打断，正在想的时候也可以'}
      </div>
    </div>
  )

  const renderSkydiveBar = () => (
    <div className="skydive-bar" role="region" aria-label="Skydive 控制">
      <span className={`skydive-bar-dot skydive-bar-dot--${callPhase}`} aria-hidden="true" />
      <span className="skydive-bar-label">Skydive · {PHASE_LABEL[callPhase]}</span>
      <div className="skydive-bar-actions">
        {(callPhase === 'speaking' || callPhase === 'thinking') && (
          <button className="btn btn--ghost btn--sm" onClick={interruptCall}>
            打断
          </button>
        )}
        <button
          className="btn btn--ghost btn--sm"
          title="回到 Skydive 通话层"
          onClick={() => {
            skydivePeekRef.current = false
            setSkydivePeek(false)
          }}
        >
          回到 Skydive
        </button>
        <button
          className="btn btn--ghost btn--sm"
          title="收成一个小圆点，不挡桌面"
          onClick={collapseSkydive}
        >
          收起
        </button>
        <button className="btn btn--danger btn--sm" onClick={endCall}>
          挂断
        </button>
      </div>
    </div>
  )

  // 给 memo 消息行的稳定回调；行内状态（speaking / planRunning）仍作为显式 prop。
  const onSpeakOrStop = useLatestCallback(speakOrStop)
  const onRetry = useLatestCallback(retry)
  const onRunPlan = useLatestCallback(runPlan)
  const onHistoryTask = useCallback(
    (v: { taskId: string; evidenceId?: string }) => setHistoryTask(v),
    []
  )
  const rowActions = useMemo<TurnRowActions>(
    () => ({
      showToast,
      openImage,
      openAttachment,
      loadEvidenceImage,
      speakOrStop: onSpeakOrStop,
      retry: onRetry,
      runPlan: onRunPlan,
      dropPlan,
      setHistoryTask: onHistoryTask,
      ackTask: ackInboxTask
    }),
    [
      showToast,
      openImage,
      openAttachment,
      loadEvidenceImage,
      onSpeakOrStop,
      onRetry,
      onRunPlan,
      dropPlan,
      onHistoryTask,
      ackInboxTask
    ]
  )

  // Skydive 收起后整个窗口只剩一个小圆球：不带输入框和红点，不挡桌面
  const skydive = skydiveView(skydiveActive, skydiveCompact, skydivePeek)

  if (skydive === 'ball') {
    return <div className="chat chat--skyball">{renderSkyball()}</div>
  }

  return (
    <div
      className={`chat chat--${mode}${windowMaximized ? ' chat--maximized' : ''}${
        skydive === 'call' ? ' chat--skydive' : ''
      }`}
    >
      {mode === 'panel' ? renderPanel() : renderBubble()}
      {isCall && skydive !== 'chat' && renderCall()}
      {historyOpen && renderHistory()}
      {historyTask && (
        <EvidenceHistory
          taskId={historyTask.taskId}
          initialEvidenceId={historyTask.evidenceId}
          onClose={() => setHistoryTask(null)}
        />
      )}
      {toast && (
        <div className="toast" data-kind={toast.kind}>
          {toast.text}
        </div>
      )}
      {previewImage
        ? createPortal(
            <div
              className="img-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label="图片放大预览"
              onClick={() => setPreviewImage(null)}
            >
              <img src={previewImage.src} alt={previewImage.alt} draggable={false} />
              <div className="img-lightbox-hint">点击图片或按 Esc 收起</div>
              <button
                type="button"
                className="img-lightbox-close"
                aria-label="收起预览"
                onClick={() => setPreviewImage(null)}
              >
                ×
              </button>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
