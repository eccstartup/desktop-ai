import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AgentIdentity } from '../../../shared/agents'
import type {
  MissionArtifact,
  MissionBudget,
  MissionCheck,
  MissionCheckType,
  MissionCreateInput,
  MissionSubtask,
  MissionSubtaskInput,
  MissionSubtaskUpdateInput,
  MissionSummary,
  MissionUpdateInput,
  MissionView
} from '../../../shared/mission'
import {
  isMissionTerminal,
  MISSION_STATUS_LABELS,
  MISSION_SUBTASK_STATUS_LABELS
} from '../../../shared/mission'
import { PetAvatar } from '../components/Avatar'
import { Markdown } from '../components/Markdown'
import { CloseIcon, RefreshIcon, StopIcon, TrashIcon } from '../components/Icons'

type Tab = 'subtasks' | 'artifacts' | 'report' | 'timeline'

const CHECK_TYPES: Array<{ id: MissionCheckType; label: string; arg: 'path' | 'artifact'; contains: boolean }> = [
  { id: 'file_exists', label: '共享文件存在', arg: 'path', contains: false },
  { id: 'file_not_exists', label: '共享文件不存在', arg: 'path', contains: false },
  { id: 'file_contains', label: '共享文件包含', arg: 'path', contains: true },
  { id: 'file_not_contains', label: '共享文件不包含', arg: 'path', contains: true },
  { id: 'artifact_exists', label: '共享产物存在', arg: 'artifact', contains: false },
  { id: 'artifact_contains', label: '共享产物包含', arg: 'artifact', contains: true }
]

interface DraftCheck {
  key: string
  type: MissionCheckType
  path: string
  artifactName: string
  text: string
  ignoreCase: boolean
}

function draftCheck(check?: MissionCheck): DraftCheck {
  return {
    key: check?.id ?? `draft_${Math.random().toString(36).slice(2)}`,
    type: check?.type ?? 'file_exists',
    path: check?.path ?? '',
    artifactName: check?.artifactName ?? '',
    text: check?.text ?? '',
    ignoreCase: check?.ignoreCase === true
  }
}

function toFormChecks(checks: MissionCheck[]): DraftCheck[] {
  return checks.map((check) => draftCheck(check))
}

function cleanChecks(checks: DraftCheck[]): Array<Omit<MissionCheck, 'id'> & { id?: string }> {
  return checks.map((check) => {
    const type = check.type
    const descriptor = CHECK_TYPES.find((item) => item.id === type)
    const out: Omit<MissionCheck, 'id'> & { id?: string } = {
      id: check.key.startsWith('mc_') ? check.key : undefined,
      type
    }
    if (descriptor?.arg === 'path') out.path = check.path.trim()
    if (descriptor?.arg === 'artifact') out.artifactName = check.artifactName.trim()
    if (descriptor?.contains) out.text = check.text
    if (check.ignoreCase) out.ignoreCase = true
    return out
  })
}

function formBudget(input: {
  maxParallel: string
  maxAgentRuns: string
  maxAttempts: string
  maxWallMinutes: string
  maxCostUsd: string
  deadline: string
}): MissionBudget {
  const deadlineAt = input.deadline ? new Date(input.deadline).getTime() : 0
  const wallMinutes = Number(input.maxWallMinutes)
  return {
    maxParallel: Number(input.maxParallel) || 2,
    maxAgentRuns: Number(input.maxAgentRuns) || 0,
    maxAttemptsPerSubtask: Number(input.maxAttempts) || 2,
    maxWallMs: Number.isFinite(wallMinutes) && wallMinutes > 0 ? wallMinutes * 60_000 : 0,
    maxCostUsd: Number(input.maxCostUsd) || 0,
    deadlineAt: Number.isFinite(deadlineAt) && deadlineAt > 0 ? deadlineAt : 0
  }
}

function localDateTime(value: number | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function nameOf(agents: AgentIdentity[], id: string): string {
  if (id === 'user') return '你'
  if (id === 'system') return '系统'
  return agents.find((agent) => agent.id === id)?.name ?? id
}

function agentOf(agents: AgentIdentity[], id: string): AgentIdentity | undefined {
  return agents.find((agent) => agent.id === id)
}

function fmtTime(ts: number): string {
  const date = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fmtDuration(ms: number): string {
  if (ms <= 0) return '0 秒'
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时 ${min % 60} 分`
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
}

function statusClass(status: string): string {
  return `mission-badge mission-badge--${status.replace(/_/g, '-')}`
}

function progress(summary: MissionSummary): { done: number; total: number; percent: number } {
  const total = Math.max(0, summary.subtaskTotal)
  const done = summary.subtaskDone
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 }
}

function activeDuration(mission: MissionView): number {
  if (!mission.startedAt) return 0
  const end = mission.finishedAt ?? Date.now()
  let elapsed = end - mission.startedAt - mission.pausedAccumMs
  if (!mission.finishedAt && mission.pausedAt) {
    elapsed -= Math.max(0, Date.now() - mission.pausedAt)
  }
  return Math.max(0, elapsed)
}

function StatusBadge({ status }: { status: string }) {
  const label =
    (MISSION_STATUS_LABELS as Record<string, string>)[status] ??
    (MISSION_SUBTASK_STATUS_LABELS as Record<string, string>)[status] ??
    status
  return <span className={statusClass(status)}>{label}</span>
}

function Section({
  title,
  children,
  extra
}: {
  title: string
  children: ReactNode
  extra?: ReactNode
}) {
  return (
    <section className="mission-section">
      <div className="mission-section-head">
        <h3>{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  )
}

/* ------------------------------ 验收检查编辑器 ------------------------------ */

function ChecksEditor({
  checks,
  onChange
}: {
  checks: DraftCheck[]
  onChange: (next: DraftCheck[]) => void
}) {
  const update = (key: string, patch: Partial<DraftCheck>): void => {
    onChange(checks.map((check) => (check.key === key ? { ...check, ...patch } : check)))
  }
  return (
    <div className="mission-check-editor">
      {checks.map((check) => {
        const descriptor = CHECK_TYPES.find((item) => item.id === check.type)
        return (
          <div className="mission-check-row" key={check.key}>
            <select
              value={check.type}
              onChange={(event) =>
                update(check.key, { type: event.target.value as MissionCheckType })
              }
              aria-label="检查类型"
            >
              {CHECK_TYPES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            {descriptor?.arg === 'path' ? (
              <input
                value={check.path}
                placeholder="相对共享目录，例如 final-report.md"
                onChange={(event) => update(check.key, { path: event.target.value })}
                aria-label="检查路径"
              />
            ) : (
              <input
                value={check.artifactName}
                placeholder="共享产物名称"
                onChange={(event) => update(check.key, { artifactName: event.target.value })}
                aria-label="检查产物"
              />
            )}
            {descriptor?.contains ? (
              <input
                value={check.text}
                placeholder="需要包含 / 不包含的文本"
                onChange={(event) => update(check.key, { text: event.target.value })}
                aria-label="检查文本"
              />
            ) : null}
            {descriptor?.contains ? (
              <label className="mission-check-inline">
                <input
                  type="checkbox"
                  checked={check.ignoreCase}
                  onChange={(event) => update(check.key, { ignoreCase: event.target.checked })}
                />
                忽略大小写
              </label>
            ) : null}
            <button
              type="button"
              className="mission-icon-btn"
              title="移除检查"
              onClick={() => onChange(checks.filter((item) => item.key !== check.key))}
            >
              <TrashIcon size={14} />
            </button>
          </div>
        )
      })}
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        onClick={() => onChange([...checks, draftCheck()])}
      >
        ＋ 添加检查
      </button>
    </div>
  )
}

/* ------------------------------ 创建 / 设置弹窗 ------------------------------ */

interface MissionFormProps {
  mode: 'create' | 'edit'
  agents: AgentIdentity[]
  mission?: MissionView
  busy: boolean
  error: string
  onClose: () => void
  onCreate?: (input: MissionCreateInput, startImmediately: boolean) => void
  onUpdate?: (input: MissionUpdateInput) => void
}

function MissionForm({
  mode,
  agents,
  mission,
  busy,
  error,
  onClose,
  onCreate,
  onUpdate
}: MissionFormProps) {
  const structureEditable =
    mode === 'create' ||
    Boolean(
      mission &&
        ['pending', 'paused', 'needs_user'].includes(mission.status) &&
        !mission.finalizerSubtaskId
    )
  const [title, setTitle] = useState(mission?.title ?? '')
  const [goal, setGoal] = useState(mission?.goal ?? '')
  const [ownerAgentId, setOwnerAgentId] = useState(
    mission?.ownerAgentId ?? agents[0]?.id ?? ''
  )
  const [acceptanceText, setAcceptanceText] = useState(
    (mission?.acceptanceCriteria ?? []).join('\n')
  )
  const [checks, setChecks] = useState<DraftCheck[]>(
    mission ? toFormChecks(mission.checks) : []
  )
  const [maxParallel, setMaxParallel] = useState(String(mission?.budget.maxParallel ?? 2))
  const [maxAgentRuns, setMaxAgentRuns] = useState(String(mission?.budget.maxAgentRuns ?? 0))
  const [maxAttempts, setMaxAttempts] = useState(
    String(mission?.budget.maxAttemptsPerSubtask ?? 2)
  )
  const [maxWallMinutes, setMaxWallMinutes] = useState(
    mission?.budget.maxWallMs ? String(Math.round(mission.budget.maxWallMs / 60_000)) : ''
  )
  const [maxCostUsd, setMaxCostUsd] = useState(
    mission?.budget.maxCostUsd ? String(mission.budget.maxCostUsd) : ''
  )
  const [deadline, setDeadline] = useState(localDateTime(mission?.budget.deadlineAt))
  const [advancedOpen, setAdvancedOpen] = useState(mode === 'edit')
  const ownerAgent = agents.find((agent) => agent.id === ownerAgentId) ?? null

  const submit = (startImmediately: boolean): void => {
    const criteria = acceptanceText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const budget = formBudget({
      maxParallel,
      maxAgentRuns,
      maxAttempts,
      maxWallMinutes,
      maxCostUsd,
      deadline
    })
    if (mode === 'create') {
      onCreate?.(
        {
          title,
          goal,
          ownerAgentId,
          acceptanceCriteria: criteria,
          checks: cleanChecks(checks),
          // 委派任务由宿主保证收口：全部子任务完成后必须汇总验收，不把“是否再验收”交给用户配置。
          autoFinalize: true,
          requireUserApproval: false,
          budget,
          startImmediately
        },
        startImmediately
      )
      return
    }
    const update: MissionUpdateInput = {
      title,
      acceptanceCriteria: criteria,
      checks: cleanChecks(checks),
      budget
    }
    if (structureEditable) {
      update.goal = goal
      update.ownerAgentId = ownerAgentId
    }
    onUpdate?.(update)
  }

  return (
    <div className="mission-modal-backdrop" role="dialog" aria-modal="true">
      <div className="mission-modal">
        <div className="mission-modal-head">
          <div>
            <div className="mission-modal-title">
              {mode === 'create' ? '委派协作任务' : '协作任务设置'}
            </div>
            <div className="mission-modal-sub">
              {mode === 'create'
                ? '你只需要把目标交给一位负责人。它会自行拆解、按需召集其他智能体并分配任务；全部工作验收通过才算完成。'
                : '负责人统筹团队；完成后仍要汇总验收，通过才会进入“已完成”。'}
            </div>
          </div>
          <button className="mission-icon-btn" onClick={onClose} title="关闭" aria-label="关闭">
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="mission-modal-body">
          {mode === 'create' ? (
            <div className="mission-delegation-flow" aria-label="任务如何完成">
              <div><b>1</b><span>委派给一位负责人</span></div>
              <i>→</i>
              <div><b>2</b><span>负责人自行组队与分配</span></div>
              <i>→</i>
              <div><b>3</b><span>宿主调度并汇总验收</span></div>
            </div>
          ) : null}
          <label className="mission-field">
            <span>任务名称</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：做一份 Q4 竞品报告" />
          </label>
          <label className="mission-field">
            <span>任务目标 / 最终交付物</span>
            <textarea
              rows={3}
              value={goal}
              disabled={!structureEditable}
              onChange={(event) => setGoal(event.target.value)}
              placeholder="说清楚最终要交付什么、给谁看、哪些内容必须有证据。"
            />
            {!structureEditable ? (
              <small>任务已开始执行，目标和负责人不能再改；可以继续修改验收条件和预算。</small>
            ) : null}
          </label>
          <div className="mission-field">
            <span>委派给</span>
            <div className="mission-owner-card">
              <span className="mission-owner-avatar">
                {ownerAgent ? (
                  <PetAvatar avatar={ownerAgent.avatar} size={42} animate={false} />
                ) : (
                  <span className="mission-owner-avatar-empty">?</span>
                )}
              </span>
              <span className="mission-owner-main">
                <select
                  value={ownerAgentId}
                  disabled={!structureEditable}
                  aria-label="任务负责人"
                  onChange={(event) => setOwnerAgentId(event.target.value)}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <small>{ownerAgent?.description || '这位负责人会自行规划、按需组队并完成汇总验收。'}</small>
              </span>
            </div>
            <div className="mission-owner-note">
              <b>负责人自主组队</b>
              <span>不需要你现在挑成员或拆子任务。负责人会决定找谁、如何分工与安排依赖；简单任务也可以自己完成。</span>
            </div>
          </div>
          <label className="mission-field">
            <span>验收标准（可选，每行一条）</span>
            <textarea
              rows={2}
              value={acceptanceText}
              onChange={(event) => setAcceptanceText(event.target.value)}
              placeholder={'- 报告包含 5 家竞品的价格与来源\n- 所有结论都有可追溯证据'}
            />
            <small>负责人会逐条汇总验收，宿主保证全部子任务完成后必须验收；没有通过就不会结束。不填时按任务目标核对。</small>
          </label>
          <details
            className="mission-advanced"
            open={advancedOpen}
            onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          >
            <summary>
              <span>高级设置</span>
              <small>机器检查、预算与截止时间（可选）</small>
            </summary>
            <div className="mission-advanced-body">
              <div className="mission-field">
                <span>机器验收检查（可自动验证共享目录 / 共享产物）</span>
                <ChecksEditor checks={checks} onChange={setChecks} />
              </div>
              <div className="mission-form-grid mission-form-grid--budget">
                <label className="mission-field">
                  <span>同时执行子任务数</span>
                  <input type="number" min={1} max={32} value={maxParallel} onChange={(event) => setMaxParallel(event.target.value)} />
                </label>
                <label className="mission-field">
                  <span>每子任务最多尝试</span>
                  <input type="number" min={1} max={20} value={maxAttempts} onChange={(event) => setMaxAttempts(event.target.value)} />
                </label>
                <label className="mission-field">
                  <span>最多派发次数（0 = 不限）</span>
                  <input type="number" min={0} value={maxAgentRuns} onChange={(event) => setMaxAgentRuns(event.target.value)} />
                </label>
                <label className="mission-field">
                  <span>最长执行时间（分钟，空 = 不限）</span>
                  <input type="number" min={0} value={maxWallMinutes} onChange={(event) => setMaxWallMinutes(event.target.value)} />
                </label>
                <label className="mission-field">
                  <span>费用上限 USD（0 = 不限）</span>
                  <input type="number" min={0} step="0.01" value={maxCostUsd} onChange={(event) => setMaxCostUsd(event.target.value)} />
                </label>
                <label className="mission-field">
                  <span>截止时间（可选）</span>
                  <input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} />
                </label>
              </div>
              <div className="mission-hint">
                修改验收条件或预算不会重置已完成子任务；预算耗尽 / 截止时间到达后会停在“需要你处理”，不会假装完成。
              </div>
            </div>
          </details>
          {error ? <div className="mission-error">{error}</div> : null}
        </div>
        <div className="mission-modal-foot">
          <button className="btn btn--ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          {mode === 'create' ? (
            <>
              <button className="btn" onClick={() => submit(false)} disabled={busy}>
                仅创建
              </button>
              <button className="btn btn--primary" onClick={() => submit(true)} disabled={busy}>
                {busy ? '正在委派…' : '委派并启动'}
              </button>
            </>
          ) : (
            <button className="btn btn--primary" onClick={() => submit(false)} disabled={busy}>
              {busy ? '保存中…' : '保存设置'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------ 子任务编辑器 ------------------------------ */

function SubtaskEditor({
  mission,
  agents,
  subtask,
  busy,
  onCancel,
  onSubmit
}: {
  mission: MissionView
  agents: AgentIdentity[]
  subtask?: MissionSubtask
  busy: boolean
  onCancel: () => void
  onSubmit: (input: MissionSubtaskUpdateInput | MissionSubtaskInput) => void
}) {
  const [title, setTitle] = useState(subtask?.title ?? '')
  const [instructions, setInstructions] = useState(subtask?.instructions ?? '')
  const [assignee, setAssignee] = useState(subtask?.assigneeAgentId ?? mission.ownerAgentId)
  const [dependencies, setDependencies] = useState<string[]>(subtask?.dependencyIds ?? [])
  const [maxAttempts, setMaxAttempts] = useState(
    subtask?.maxAttempts !== undefined ? String(subtask.maxAttempts) : ''
  )
  const candidates = mission.subtasks.filter(
    (item) => item.role !== 'finalizer' && item.id !== subtask?.id
  )
  const submit = (): void => {
    const input: MissionSubtaskInput | MissionSubtaskUpdateInput = {
      title,
      instructions,
      assigneeAgentId: assignee,
      dependencyIds: dependencies,
      ...(maxAttempts.trim() && Number(maxAttempts) > 0
        ? { maxAttempts: Number(maxAttempts) }
        : {})
    }
    onSubmit(input)
  }
  return (
    <div className="mission-subtask-editor">
      <div className="mission-form-grid">
        <label className="mission-field">
          <span>子任务名称</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：调研竞品价格" />
        </label>
        <label className="mission-field">
          <span>负责人</span>
          <select value={assignee} onChange={(event) => setAssignee(event.target.value)}>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="mission-field">
        <span>子任务说明（自包含，说明要做什么、输入输出、验收重点）</span>
        <textarea rows={3} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
      </label>
      {candidates.length ? (
        <div className="mission-field">
          <span>依赖（这些子任务全部完成后才会派发）</span>
          <div className="mission-participant-list">
            {candidates.map((item) => (
              <label key={item.id} className="mission-participant">
                <input
                  type="checkbox"
                  checked={dependencies.includes(item.id)}
                  onChange={(event) =>
                    setDependencies((ids) =>
                      event.target.checked
                        ? [...ids.filter((id) => id !== item.id), item.id]
                        : ids.filter((id) => id !== item.id)
                    )
                  }
                />
                <span>
                  {item.title} · {MISSION_SUBTASK_STATUS_LABELS[item.status]}
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <div className="mission-form-grid">
        <label className="mission-field">
          <span>最大尝试次数（空 = 使用任务默认值）</span>
          <input type="number" min={1} max={20} value={maxAttempts} onChange={(event) => setMaxAttempts(event.target.value)} />
        </label>
      </div>
      <div className="mission-editor-actions">
        <button className="btn btn--ghost" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button className="btn btn--primary" onClick={submit} disabled={busy || !title.trim()}>
          {subtask ? '保存子任务' : '添加子任务'}
        </button>
      </div>
    </div>
  )
}

/* ------------------------------ 弹窗：确认 / 输入 ------------------------------ */

function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  busy,
  removeFiles,
  onRemoveFilesChange,
  onCancel,
  onConfirm
}: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  busy: boolean
  removeFiles?: boolean
  onRemoveFilesChange?: (value: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <div className="mission-modal-backdrop" role="dialog" aria-modal="true">
      <div className="mission-modal mission-modal--small">
        <div className="mission-modal-head">
          <div className="mission-modal-title">{title}</div>
        </div>
        <div className="mission-modal-body">
          <p className="mission-confirm-text">{message}</p>
          {onRemoveFilesChange ? (
            <label className="mission-toggle">
              <input
                type="checkbox"
                checked={removeFiles === true}
                onChange={(event) => onRemoveFilesChange(event.target.checked)}
              />
              <span>同时删除任务共享目录中的文件（不可恢复）</span>
            </label>
          ) : null}
        </div>
        <div className="mission-modal-foot">
          <button className="btn btn--ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`} onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

function TextDialog({
  title,
  description,
  placeholder,
  confirmLabel,
  busy,
  value,
  onChange,
  onCancel,
  onConfirm
}: {
  title: string
  description: string
  placeholder: string
  confirmLabel: string
  busy: boolean
  value: string
  onChange: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <div className="mission-modal-backdrop" role="dialog" aria-modal="true">
      <div className="mission-modal mission-modal--small">
        <div className="mission-modal-head">
          <div>
            <div className="mission-modal-title">{title}</div>
            <div className="mission-modal-sub">{description}</div>
          </div>
        </div>
        <div className="mission-modal-body">
          <textarea
            rows={5}
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
        <div className="mission-modal-foot">
          <button className="btn btn--ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button className="btn btn--primary" onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------ 主界面 ------------------------------ */

interface MissionsAppProps {
  /** 嵌在消息中心的任务标签里时，不显示独立窗口标题栏。 */
  embedded?: boolean
  /** 从托盘 / 对话打开时定位到某个任务。 */
  initialMissionId?: string
  onMissionSelect?: (id: string) => void
  onBackToChats?: () => void
}

export function MissionsApp({
  embedded = false,
  initialMissionId,
  onMissionSelect,
  onBackToChats
}: MissionsAppProps = {}) {
  const [summaries, setSummaries] = useState<MissionSummary[]>([])
  const [agents, setAgents] = useState<AgentIdentity[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(initialMissionId ?? null)
  const [mission, setMission] = useState<MissionView | null>(null)
  const [tab, setTab] = useState<Tab>('subtasks')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [createError, setCreateError] = useState('')
  const [editError, setEditError] = useState('')
  const [artifactText, setArtifactText] = useState<{ title: string; text: string } | null>(null)
  const [confirm, setConfirm] = useState<
    | { kind: 'stop' }
    | { kind: 'delete' }
    | { kind: 'removeSubtask'; subtaskId: string; title: string }
    | null
  >(null)
  const [removeFiles, setRemoveFiles] = useState(false)
  const [textDialog, setTextDialog] = useState<{ kind: 'revision' | 'retry'; title: string } | null>(null)
  const [dialogText, setDialogText] = useState('')
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null)
  const [addingSubtask, setAddingSubtask] = useState(false)
  const [noteText, setNoteText] = useState('')
  const selectedRef = useRef<string | null>(initialMissionId ?? null)
  const initialTargetRef = useRef(initialMissionId)
  const onMissionSelectRef = useRef(onMissionSelect)
  onMissionSelectRef.current = onMissionSelect
  const listSeq = useRef(0)
  const missionSeq = useRef(0)

  const selectMission = useCallback((id: string | null): void => {
    selectedRef.current = id
    setSelectedId(id)
    if (id) onMissionSelectRef.current?.(id)
    missionSeq.current += 1
    setMission(null)
    setTab('subtasks')
    setEditingSubtaskId(null)
    setAddingSubtask(false)
  }, [])

  const loadMission = useCallback(async (id: string): Promise<void> => {
    const seq = ++missionSeq.current
    const data = await window.zhiliao.missionGet(id)
    if (seq !== missionSeq.current || selectedRef.current !== id) return
    setMission(data)
  }, [])

  const refreshAll = useCallback(async (): Promise<void> => {
    const seq = ++listSeq.current
    const [snapshot, identityList] = await Promise.all([
      window.zhiliao.missionSnapshot(),
      window.zhiliao.agentsList()
    ])
    if (seq !== listSeq.current) return
    setSummaries(snapshot.missions)
    setAgents(identityList)
    const selected = selectedRef.current
    if (selected) {
      if (snapshot.missions.some((item) => item.id === selected)) {
        await loadMission(selected)
      } else {
        selectedRef.current = null
        setSelectedId(null)
        missionSeq.current += 1
        setMission(null)
      }
    }
  }, [loadMission])

  useEffect(() => {
    let alive = true
    const off = window.zhiliao.onEvent((event) => {
      if (event.type === 'mission:changed') {
        void refreshAll()
      }
    })
    void (async () => {
      const [snapshot, identityList] = await Promise.all([
        window.zhiliao.missionSnapshot(),
        window.zhiliao.agentsList()
      ])
      if (!alive) return
      setSummaries(snapshot.missions)
      setAgents(identityList)
      const requested = initialTargetRef.current
      const target =
        requested && snapshot.missions.some((item) => item.id === requested)
          ? requested
          : snapshot.missions[0]?.id
      if (target) {
        selectMission(target)
        await loadMission(target)
      }
    })()
    return () => {
      alive = false
      off()
    }
  }, [loadMission, refreshAll, selectMission])

  /* 窗口已经打开时，托盘 / 智能体再次定位另一个任务也能切换过去。 */
  useEffect(() => {
    if (!initialMissionId) return
    if (selectedRef.current === initialMissionId) return
    if (!summaries.some((item) => item.id === initialMissionId)) return
    selectMission(initialMissionId)
    void loadMission(initialMissionId)
  }, [initialMissionId, loadMission, selectMission, summaries])

  const runAction = async (
    action: () => Promise<{ ok: boolean; error?: string }>
  ): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await action()
      if (!result.ok) setError(result.error ?? '操作失败')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      await refreshAll()
    }
  }

  const createMission = async (input: MissionCreateInput): Promise<void> => {
    setBusy(true)
    setCreateError('')
    try {
      const result = await window.zhiliao.missionCreate(input)
      if (!result.ok || !result.mission) {
        setCreateError(result.error ?? '创建协作任务失败')
        return
      }
      setCreateOpen(false)
      selectedRef.current = result.mission.id
      setSelectedId(result.mission.id)
      await refreshAll()
      await loadMission(result.mission.id)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const updateMission = async (input: MissionUpdateInput): Promise<void> => {
    if (!mission) return
    setBusy(true)
    setEditError('')
    try {
      const result = await window.zhiliao.missionUpdate(mission.id, input)
      if (!result.ok) {
        setEditError(result.error ?? '保存失败')
        return
      }
      setEditOpen(false)
      await refreshAll()
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const addOrUpdateSubtask = async (
    input: MissionSubtaskUpdateInput | MissionSubtaskInput
  ): Promise<void> => {
    if (!mission) return
    if (editingSubtaskId) {
      await runAction(() =>
        window.zhiliao.missionUpdateSubtask(
          mission.id,
          editingSubtaskId,
          input as MissionSubtaskUpdateInput
        )
      )
      setEditingSubtaskId(null)
      return
    }
    await runAction(() =>
      window.zhiliao.missionAddSubtask(mission.id, input as MissionSubtaskInput)
    )
    setAddingSubtask(false)
  }

  const readArtifact = async (artifact: MissionArtifact): Promise<void> => {
    if (!mission) return
    try {
      const result = await window.zhiliao.missionReadArtifact(mission.id, artifact.id)
      setArtifactText({
        title: `${artifact.name} v${artifact.version}`,
        text: result.ok
          ? result.binary
            ? '这是二进制或较大的文件，请用“在访达中显示”打开。'
            : result.text ?? ''
          : result.error ?? '读取失败'
      })
    } catch (err) {
      setArtifactText({
        title: `${artifact.name} v${artifact.version}`,
        text: err instanceof Error ? err.message : String(err)
      })
    }
  }

  const sortedArtifacts = useMemo(
    () =>
      (mission?.artifacts ?? [])
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt || b.version - a.version),
    [mission?.artifacts]
  )

  const canAddSubtask = Boolean(
    mission && !isMissionTerminal(mission.status) && !mission.finalizerSubtaskId
  )
  const canApprove = mission?.status === 'awaiting_approval'
  const canRetry = mission?.status === 'failed'
  const canResume = mission?.status === 'paused' || mission?.status === 'needs_user'
  const canPause = mission ? ['pending', 'running', 'verifying'].includes(mission.status) : false
  const canStart = mission?.status === 'pending'
  const canStop = Boolean(mission && !isMissionTerminal(mission.status))
  const canDelete = Boolean(mission && isMissionTerminal(mission.status))
  const canAttach = Boolean(mission && !isMissionTerminal(mission.status))

  return (
    <div className={`missions-app${embedded ? ' missions-app--embedded' : ''}`}>
      {embedded ? null : (
        <div className="missions-titlebar" aria-hidden="true">
          知了 · 协作任务
        </div>
      )}
      <div className="missions-body">
        <aside className="missions-sidebar">
          <div className="missions-side-head">
            <div>
              <div className="missions-side-title">任务</div>
              <div className="missions-side-sub">只指定负责人，其余交给它和宿主</div>
            </div>
            <button
              className="btn btn--primary btn--sm"
              onClick={() => {
                setCreateError('')
                setCreateOpen(true)
              }}
              disabled={busy}
            >
              ＋ 委派
            </button>
          </div>
          <div className="missions-list">
            {summaries.length === 0 ? (
              <div className="missions-list-empty">
                <div className="missions-list-empty-title">还没有协作任务</div>
                <p>只指定一位负责人和最终目标；它会自行拆解、按需组队和分配任务，宿主负责调度到验收结束。</p>
              </div>
            ) : (
              summaries.map((item) => {
                const itemProgress = progress(item)
                return (
                  <button
                    key={item.id}
                    className={`mission-list-item${item.id === selectedId ? ' mission-list-item--on' : ''}`}
                    onClick={() => {
                      selectMission(item.id)
                      void loadMission(item.id)
                    }}
                  >
                    <div className="mission-list-item-top">
                      <span className="mission-list-item-title">{item.title}</span>
                      <StatusBadge status={item.status} />
                    </div>
                    <div className="mission-list-item-meta">
                      <span>{nameOf(agents, item.ownerAgentId)} 负责</span>
                      <span>{item.subtaskDone}/{item.subtaskTotal} 子任务</span>
                      <span>{fmtTime(item.updatedAt)}</span>
                    </div>
                    <div className="mission-progress-bar" aria-hidden="true">
                      <i style={{ width: `${itemProgress.percent}%` }} />
                    </div>
                    {item.needsUserReason ? (
                      <div className="mission-list-item-reason">{item.needsUserReason}</div>
                    ) : null}
                  </button>
                )
              })
            )}
          </div>
          <div className="missions-side-foot">
            <button className="btn btn--ghost btn--sm" onClick={() => void refreshAll()} disabled={busy}>
              <RefreshIcon size={14} /> 刷新
            </button>
            {embedded && onBackToChats ? (
              <button className="btn btn--ghost btn--sm" onClick={onBackToChats} disabled={busy}>
                返回会话
              </button>
            ) : (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.openMessages()}
                disabled={busy}
              >
                打开消息中心
              </button>
            )}
          </div>
        </aside>

        <main className="missions-main">
          {error ? (
            <div className="mission-error mission-error--top">
              <span>{error}</span>
              <button className="mission-icon-btn" onClick={() => setError('')} aria-label="关闭错误提示">
                <CloseIcon size={13} />
              </button>
            </div>
          ) : null}
          {!mission ? (
            <div className="missions-empty">
              <div className="missions-empty-mark">◎</div>
              <h2>交给一位负责人，直到任务真正完成</h2>
              <p>
                你只需要选择负责人并写清目标。负责人会自行拆解任务、按需召集其他智能体并分配工作；
                宿主按依赖持续派发，全部完成并汇总验收通过后才结束，任何迟到结果都不会重新打开已关闭的任务。
              </p>
              <button
                className="btn btn--primary"
                onClick={() => {
                  setCreateError('')
                  setCreateOpen(true)
                }}
              >
                委派新任务
              </button>
            </div>
          ) : (
            <div className="mission-detail">
              <header className="mission-detail-head">
                <div className="mission-detail-title-row">
                  <div>
                    <div className="mission-detail-kicker">协作任务</div>
                    <h1>{mission.title}</h1>
                  </div>
                  <div className="mission-detail-status">
                    <StatusBadge status={mission.status} />
                    {busy ? <span className="mission-busy">处理中…</span> : null}
                  </div>
                </div>
                <div className="mission-detail-meta">
                  <span>负责人：{nameOf(agents, mission.ownerAgentId)}</span>
                  <span>团队：{mission.participantAgentIds.map((id) => nameOf(agents, id)).join('、')}</span>
                  <span>创建：{fmtTime(mission.createdAt)}</span>
                </div>
                <div className="mission-detail-actions">
                  {canStart ? (
                    <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void runAction(() => window.zhiliao.missionStart(mission.id))}>
                      启动任务
                    </button>
                  ) : null}
                  {canPause ? (
                    <button className="btn btn--sm" disabled={busy} onClick={() => void runAction(() => window.zhiliao.missionPause(mission.id))}>
                      暂停
                    </button>
                  ) : null}
                  {canResume ? (
                    <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void runAction(() => window.zhiliao.missionResume(mission.id))}>
                      继续
                    </button>
                  ) : null}
                  {canApprove ? (
                    <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void runAction(() => window.zhiliao.missionApprove(mission.id))}>
                      确认验收通过
                    </button>
                  ) : null}
                  {canApprove ? (
                    <button className="btn btn--sm" disabled={busy} onClick={() => { setDialogText(''); setTextDialog({ kind: 'revision', title: '退回修改' }) }}>
                      退回修改
                    </button>
                  ) : null}
                  {canRetry ? (
                    <button className="btn btn--sm" disabled={busy} onClick={() => { setDialogText(''); setTextDialog({ kind: 'retry', title: '重试协作任务' }) }}>
                      重试
                    </button>
                  ) : null}
                  {['pending', 'running', 'paused', 'needs_user'].includes(mission.status) ? (
                    <button className="btn btn--sm" disabled={busy} onClick={() => { setEditError(''); setEditOpen(true) }}>
                      设置
                    </button>
                  ) : null}
                  <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void runAction(() => window.zhiliao.missionReveal(mission.id))}>
                    共享目录
                  </button>
                  {canStop ? (
                    <button className="btn btn--danger btn--sm" disabled={busy} onClick={() => { setRemoveFiles(false); setConfirm({ kind: 'stop' }) }}>
                      <StopIcon size={14} /> 停止
                    </button>
                  ) : null}
                  {canDelete ? (
                    <button className="btn btn--danger btn--sm" disabled={busy} onClick={() => { setRemoveFiles(false); setConfirm({ kind: 'delete' }) }}>
                      <TrashIcon size={14} /> 删除
                    </button>
                  ) : null}
                </div>
                {mission.needsUserReason ? <div className="mission-alert mission-alert--warn">{mission.needsUserReason}</div> : null}
                {mission.failureReason ? <div className="mission-alert mission-alert--danger">{mission.failureReason}</div> : null}
                {mission.stopReason ? <div className="mission-alert">{mission.stopReason}</div> : null}
                {mission.approvedAt && mission.status === 'completed' ? <div className="mission-alert mission-alert--ok">验收通过 · {fmtTime(mission.approvedAt)}</div> : null}
              </header>

              <div className="mission-stat-grid">
                <div className="mission-stat">
                  <span>子任务进度</span>
                  <strong>{mission.subtasks.filter((s) => s.status === 'done').length}/{mission.subtasks.length}</strong>
                  <small>失败 {mission.subtasks.filter((s) => s.status === 'failed').length} · 执行中 {mission.subtasks.filter((s) => s.status === 'running').length}</small>
                </div>
                <div className="mission-stat">
                  <span>智能体运行</span>
                  <strong>{mission.usage.agentRuns}{mission.budget.maxAgentRuns > 0 ? ` / ${mission.budget.maxAgentRuns}` : ''}</strong>
                  <small>轮次 {mission.usage.rounds} · 工具 {mission.usage.toolCalls}</small>
                </div>
                <div className="mission-stat">
                  <span>累计费用</span>
                  <strong>${mission.usage.costUsd.toFixed(4)}</strong>
                  <small>{mission.budget.maxCostUsd > 0 ? `上限 $${mission.budget.maxCostUsd}` : '未设置费用上限'}</small>
                </div>
                <div className="mission-stat">
                  <span>活跃执行时间</span>
                  <strong>{mission.startedAt ? fmtDuration(activeDuration(mission)) : '尚未开始'}</strong>
                  <small>{mission.budget.maxWallMs > 0 ? `上限 ${fmtDuration(mission.budget.maxWallMs)}` : '未设置时间上限'}</small>
                </div>
              </div>

              <Section title="目标与验收">
                <div className="mission-goal">{mission.goal}</div>
                {mission.acceptanceCriteria.length ? (
                  <ul className="mission-criteria">
                    {mission.acceptanceCriteria.map((criterion, index) => (
                      <li key={index}>{criterion}</li>
                    ))}
                  </ul>
                ) : (
                  <div className="mission-muted">没有额外的文本验收条件。</div>
                )}
                {mission.checks.length ? (
                  <div className="mission-check-list">
                    {mission.checks.map((check) => {
                      const result = mission.checkResults?.find((item) => item.checkId === check.id)
                      return (
                        <div className="mission-check-status" key={check.id}>
                          <span className={result ? (result.ok ? 'mission-ok' : 'mission-fail') : 'mission-muted'}>
                            {result ? (result.ok ? '通过' : '未通过') : '尚未验收'}
                          </span>
                          <code>
                            {check.type}
                            {check.path ? ` · ${check.path}` : ''}
                            {check.artifactName ? ` · ${check.artifactName}` : ''}
                            {check.text !== undefined ? ` · ${JSON.stringify(check.text)}` : ''}
                          </code>
                          {result ? <span className="mission-muted">{result.detail}</span> : null}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </Section>

              <div className="mission-tabs">
                {(
                  [
                    ['subtasks', `子任务 ${mission.subtasks.length}`],
                    ['artifacts', `共享产物 ${mission.artifacts.length}`],
                    ['report', '最终报告'],
                    ['timeline', '时间线']
                  ] as Array<[Tab, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    className={`mission-tab${tab === id ? ' mission-tab--on' : ''}`}
                    onClick={() => setTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === 'subtasks' ? (
                <div className="mission-tab-panel">
                  {canAddSubtask ? (
                    <div className="mission-add-subtask">
                      {addingSubtask ? (
                        <SubtaskEditor
                          mission={mission}
                          agents={agents}
                          busy={busy}
                          onCancel={() => setAddingSubtask(false)}
                          onSubmit={(input) => void addOrUpdateSubtask(input)}
                        />
                      ) : (
                        <button className="btn btn--ghost btn--sm" onClick={() => setAddingSubtask(true)} disabled={busy}>
                          ＋ 添加子任务
                        </button>
                      )}
                    </div>
                  ) : null}
                  {mission.subtasks.length === 0 ? (
                    <div className="mission-empty-inline">还没有子任务。启动时会先创建“负责人统筹”步骤，由负责人自行拆解、组队与分配。</div>
                  ) : (
                    mission.subtasks.map((subtask) => (
                      <div key={subtask.id} className="mission-subtask-card">
                        <div className="mission-subtask-head">
                          <div className="mission-subtask-title">
                            <span className={`mission-dot mission-dot--${subtask.status}`} />
                            <strong>{subtask.title}</strong>
                            {subtask.role === 'finalizer' ? (
                              <span className="chip">汇总验收</span>
                            ) : subtask.role === 'orchestrator' ? (
                              <span className="chip">负责人统筹</span>
                            ) : null}
                          </div>
                          <div className="mission-subtask-actions">
                            <StatusBadge status={subtask.status} />
                            {subtask.status === 'pending' && !subtask.role && canAddSubtask ? (
                              <>
                                <button className="mission-icon-btn" title="编辑子任务" onClick={() => setEditingSubtaskId(subtask.id)} disabled={busy}>
                                  ✎
                                </button>
                                <button
                                  className="mission-icon-btn"
                                  title="删除子任务"
                                  onClick={() => setConfirm({ kind: 'removeSubtask', subtaskId: subtask.id, title: subtask.title })}
                                  disabled={busy}
                                >
                                  <TrashIcon size={13} />
                                </button>
                              </>
                            ) : null}
                          </div>
                        </div>
                        {editingSubtaskId === subtask.id ? (
                          <SubtaskEditor
                            key={subtask.id}
                            mission={mission}
                            agents={agents}
                            subtask={subtask}
                            busy={busy}
                            onCancel={() => setEditingSubtaskId(null)}
                            onSubmit={(input) => void addOrUpdateSubtask(input)}
                          />
                        ) : (
                          <>
                            <div className="mission-subtask-meta">
                              <span>负责人：{nameOf(agents, subtask.assigneeAgentId)}</span>
                              <span>尝试：{subtask.attempt}/{subtask.maxAttempts ?? mission.budget.maxAttemptsPerSubtask}</span>
                              {subtask.dependencyIds.length ? (
                                <span>
                                  依赖：{subtask.dependencyIds.map((id) => mission.subtasks.find((s) => s.id === id)?.title ?? id).join('、')}
                                </span>
                              ) : null}
                            </div>
                            <div className="mission-subtask-instructions">{subtask.instructions}</div>
                            {subtask.feedback ? (
                              <div className="mission-subtask-feedback">处理反馈：{subtask.feedback}</div>
                            ) : null}
                            {subtask.summary ? (
                              <div className="mission-subtask-summary">
                                <span>结果</span>
                                <p>{subtask.summary}</p>
                              </div>
                            ) : null}
                            {subtask.error ? <div className="mission-subtask-error">错误：{subtask.error}</div> : null}
                            {subtask.artifactIds.length ? (
                              <div className="mission-subtask-artifacts">
                                发布产物：{subtask.artifactIds.map((id) => mission.artifacts.find((a) => a.id === id)).filter(Boolean).map((a) => `${a?.name} v${a?.version}`).join('、')}
                              </div>
                            ) : null}
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === 'artifacts' ? (
                <div className="mission-tab-panel">
                  <div className="mission-tab-toolbar">
                    <span className="mission-muted">共享目录：{mission.sharedDir}</span>
                    <span>
                      {canAttach ? (
                        <button
                          className="btn btn--ghost btn--sm"
                          disabled={busy}
                          onClick={() => void runAction(() => window.zhiliao.missionAttachFiles(mission.id))}
                        >
                          ＋ 添加文件
                        </button>
                      ) : null}
                      <button
                        className="btn btn--ghost btn--sm"
                        disabled={busy}
                        onClick={() => void runAction(() => window.zhiliao.missionReveal(mission.id))}
                      >
                        打开共享目录
                      </button>
                    </span>
                  </div>
                  {sortedArtifacts.length === 0 ? (
                    <div className="mission-empty-inline">还没有共享产物。智能体用 mission_publish_artifact 交接文件；你也可以添加参考文件。</div>
                  ) : (
                    sortedArtifacts.map((artifact) => (
                      <div className="mission-artifact-row" key={artifact.id}>
                        <div className="mission-artifact-main">
                          <div className="mission-artifact-name">
                            <strong>{artifact.name}</strong>
                            <span className="chip">v{artifact.version}</span>
                            {artifact.kind === 'report' ? <span className="chip">报告</span> : null}
                          </div>
                          <div className="mission-artifact-meta">
                            <span>{nameOf(agents, artifact.publisher)}</span>
                            <span>{fmtBytes(artifact.bytes)}</span>
                            <span>{fmtTime(artifact.createdAt)}</span>
                            <span>sha256 {artifact.sha256.slice(0, 12)}…</span>
                          </div>
                          {artifact.note ? <div className="mission-artifact-note">{artifact.note}</div> : null}
                        </div>
                        <div className="mission-artifact-actions">
                          <button className="btn btn--ghost btn--sm" onClick={() => void readArtifact(artifact)}>
                            查看
                          </button>
                          <button
                            className="btn btn--ghost btn--sm"
                            onClick={() => void runAction(() => window.zhiliao.missionReveal(mission.id, artifact.id))}
                            disabled={busy}
                          >
                            在访达中显示
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === 'report' ? (
                <div className="mission-tab-panel">
                  {mission.finalReport ? (
                    <>
                      <div className="mission-tab-toolbar">
                        <span className="mission-muted">{mission.finalReportPath ?? 'final-report.md'}</span>
                        <button
                          className="btn btn--ghost btn--sm"
                          onClick={() => void runAction(() => window.zhiliao.missionReveal(mission.id))}
                          disabled={busy}
                        >
                          在共享目录中查看
                        </button>
                      </div>
                      <div className="mission-report">
                        <Markdown text={mission.finalReport} />
                      </div>
                    </>
                  ) : (
                    <div className="mission-empty-inline">
                      尚未生成最终报告。全部子任务完成、汇总验收后，宿主会生成并保存 final-report.md。
                    </div>
                  )}
                </div>
              ) : null}

              {tab === 'timeline' ? (
                <div className="mission-tab-panel">
                  <div className="mission-note-box">
                    <textarea
                      rows={2}
                      value={noteText}
                      placeholder="写一条给团队 / 自己的协作备注（后续子任务会看到）"
                      onChange={(event) => setNoteText(event.target.value)}
                    />
                    <button
                      className="btn btn--primary btn--sm"
                      disabled={busy || !noteText.trim() || isMissionTerminal(mission.status)}
                      onClick={() => {
                        const text = noteText
                        setNoteText('')
                        void runAction(() => window.zhiliao.missionAddNote(mission.id, text))
                      }}
                    >
                      添加备注
                    </button>
                  </div>
                  <div className="mission-timeline">
                    {mission.events
                      .slice()
                      .reverse()
                      .map((event) => (
                        <div className={`mission-event mission-event--${event.type.replace(/_/g, '-')}`} key={event.id}>
                          <span className="mission-event-time">{fmtTime(event.ts)}</span>
                          <span className="mission-event-dot" />
                          <span className="mission-event-message">{event.message}</span>
                        </div>
                      ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </main>
      </div>

      {createOpen ? (
        <MissionForm
          mode="create"
          agents={agents}
          busy={busy}
          error={createError}
          onClose={() => setCreateOpen(false)}
          onCreate={(input) => void createMission(input)}
        />
      ) : null}
      {editOpen && mission ? (
        <MissionForm
          mode="edit"
          agents={agents}
          mission={mission}
          busy={busy}
          error={editError}
          onClose={() => setEditOpen(false)}
          onUpdate={(input) => void updateMission(input)}
        />
      ) : null}
      {artifactText ? (
        <div className="mission-modal-backdrop" role="dialog" aria-modal="true">
          <div className="mission-modal mission-modal--reader">
            <div className="mission-modal-head">
              <div className="mission-modal-title">{artifactText.title}</div>
              <button className="mission-icon-btn" onClick={() => setArtifactText(null)} aria-label="关闭">
                <CloseIcon size={16} />
              </button>
            </div>
            <div className="mission-modal-body">
              <pre className="mission-artifact-text">{artifactText.text}</pre>
            </div>
          </div>
        </div>
      ) : null}
      {confirm && mission ? (
        <ConfirmDialog
          title={
            confirm.kind === 'stop'
              ? '停止协作任务'
              : confirm.kind === 'delete'
                ? '删除协作任务'
                : `删除子任务「${confirm.title}」`
          }
          message={
            confirm.kind === 'stop'
              ? '会停止所有正在执行的子任务和它们的后代任务；已完成的结果和共享文件会保留。停止不会伪装成完成。'
              : confirm.kind === 'delete'
                ? '删除后任务记录、时间线、产物索引都将消失。'
                : '只会删除尚未开始执行的子任务；如果还有子任务依赖它，删除会被拒绝。'
          }
          confirmLabel={confirm.kind === 'stop' ? '停止任务' : '删除'}
          danger
          busy={busy}
          {...(confirm.kind === 'delete'
            ? { removeFiles, onRemoveFilesChange: setRemoveFiles }
            : {})}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const current = confirm
            setConfirm(null)
            if (current.kind === 'stop') {
              void runAction(() => window.zhiliao.missionStop(mission.id))
            } else if (current.kind === 'delete') {
              void runAction(() => window.zhiliao.missionDelete(mission.id, removeFiles))
            } else {
              void runAction(() => window.zhiliao.missionRemoveSubtask(mission.id, current.subtaskId))
            }
          }}
        />
      ) : null}
      {textDialog && mission ? (
        <TextDialog
          title={textDialog.title}
          description={
            textDialog.kind === 'revision'
              ? '说明哪些地方没有达到验收要求，负责人会先修订再重新汇总。'
              : '可选：告诉负责人上一次失败时需要注意什么。'
          }
          placeholder={textDialog.kind === 'revision' ? '例如：缺少数据来源，请补充…' : '可选备注'}
          confirmLabel={textDialog.kind === 'revision' ? '退回并重新规划' : '开始重试'}
          busy={busy}
          value={dialogText}
          onChange={setDialogText}
          onCancel={() => setTextDialog(null)}
          onConfirm={() => {
            const kind = textDialog.kind
            const text = dialogText
            setTextDialog(null)
            setDialogText('')
            if (kind === 'revision') {
              void runAction(() => window.zhiliao.missionRequestRevision(mission.id, text))
            } else {
              void runAction(() =>
                window.zhiliao.missionRetry(mission.id, text.trim() ? { note: text } : {})
              )
            }
          }}
        />
      ) : null}
    </div>
  )
}
