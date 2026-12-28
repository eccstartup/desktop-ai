import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { AgentTask } from '../../../shared/agent'

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  waiting: '等你处理',
  paused: '已暂停',
  done: '已完成',
  failed: '失败',
  stopped: '已停止'
}

const WAIT_LABEL: Record<string, string> = {
  answer: '等你回答',
  approval: '等你确认',
  budget: '预算到达上限',
  context: '上下文需要你决定',
  ui: '等你回到桌面',
  peer: '等待其他智能体',
  operation: '等待外部操作',
  user: '已暂停',
  unknown_effect: '副作用结果未知',
  review: '等待独立复核',
  user_confirm: '等你确认交付'
}

function statusLabel(task: AgentTask): string {
  if (task.waitingReason && task.status !== 'done' && task.status !== 'failed' && task.status !== 'stopped') {
    return WAIT_LABEL[task.waitingReason] ?? STATUS_LABEL[task.status] ?? task.status
  }
  return STATUS_LABEL[task.status] ?? task.status
}

/**
 * 任务卡从持久任务状态读取，不依赖窗口是否曾收到流式事件。
 * 关窗后任务继续；重新打开时这里能看到在等什么、交付物和检查结果。
 */
export function TaskCard({ taskId }: { taskId: string }): ReactElement | null {
  const [task, setTask] = useState<AgentTask | null>(null)
  const refresh = useCallback(() => {
    void window.zhiliao
      .agentTaskGet(taskId)
      .then((next) => setTask(next))
      .catch(() => undefined)
  }, [taskId])

  useEffect(() => {
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (
        'taskId' in evt &&
        evt.taskId === taskId &&
        [
          'agent:task',
          'agent:brief',
          'agent:plan',
          'agent:done',
          'agent:paused',
          'agent:resumed',
          'agent:stopped',
          'agent:ask',
          'agent:confirm-request',
          'agent:budget-exceeded'
        ].includes(
          evt.type
        )
      ) {
        refresh()
      }
    })
    return off
  }, [refresh, taskId])

  if (!task || (!task.brief && !task.waitingReason && !task.recovery)) {
    return null
  }

  const brief = task.brief
  const report = task.completionReport
  const verification = task.verification
  const acceptanceById = new Map((task.acceptanceResults ?? []).map((r) => [r.id, r]))
  const active = ['queued', 'running', 'waiting', 'paused'].includes(task.status)
  const externalWait = ['budget', 'context', 'ui', 'peer', 'operation'].includes(
    task.waitingReason ?? ''
  )
  const canResume = task.status === 'paused' && !externalWait
  const pause = (): void => {
    void window.zhiliao.agentPause(taskId).finally(refresh)
  }
  const resume = (): void => {
    void window.zhiliao.agentResume(taskId).finally(refresh)
  }
  const stop = (): void => {
    void window.zhiliao.agentStop(taskId).finally(refresh)
  }

  return (
    <div className="plan-card task-card">
      <div className="plan-head task-card-head">
        <span>
          任务卡{brief ? ` · 契约 v${brief.version}` : ''}
          {verification ? ` · ${verification.status === 'verified' ? '已验证' : verification.status === 'failed' ? '验收失败' : '未验证'}` : ''}
        </span>
        <span className={`task-status task-status--${task.status}`}>{statusLabel(task)}</span>
      </div>

      {brief && (
        <>
          <div className="task-card-title">{brief.title}</div>
          <div className="task-card-goal">{brief.goal}</div>
          {brief.deliverables.length > 0 && (
            <div className="task-card-section">
              <div className="task-card-label">交付物</div>
              <ul>
                {brief.deliverables.map((item) => (
                  <li key={item.id}>
                    {item.required ? '必需' : '可选'} · {item.name}
                    {item.path ? (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="link"
                          onClick={() => void window.zhiliao.openDocumentReader(item.path, task.agentId)}
                        >
                          {item.path}
                        </button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.acceptance.length > 0 && (
            <div className="task-card-section">
              <div className="task-card-label">验收与证据</div>
              <ul>
                {brief.acceptance.map((item) => {
                  const result = acceptanceById.get(item.id)
                  const mark =
                    result?.status === 'passed' || result?.status === 'accepted_by_user'
                      ? '✓'
                      : result?.status === 'failed'
                        ? '✗'
                        : '·'
                  return (
                    <li key={item.id}>
                      {mark} {item.required ? '必需' : '可选'} · {item.description}
                      {result?.detail ? `（${result.detail.slice(0, 160)}）` : ''}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
          {brief.assumptions.length > 0 && (
            <div className="task-card-section task-card-muted">
              假设（未验证）：{brief.assumptions.join('；')}
            </div>
          )}
        </>
      )}

      {task.waitingMessage && active && (
        <div className="task-card-waiting">
          {WAIT_LABEL[task.waitingReason ?? ''] ?? '正在等待'}：{task.waitingMessage}
        </div>
      )}

      {task.grant && active && (
        <div className="task-card-section task-card-muted">
          本次任务授权（结束即失效）：可写 {task.grant.writeRoots.join('、')}
          {task.grant.allowExec
            ? `；命令 ${task.grant.allowedCommands.join(' ; ') || '（未列明）'}`
            : '；未授权命令自动执行'}
        </div>
      )}
      {!task.grant && (task.grantHistory?.length ?? 0) > 0 && (
        <div className="task-card-section task-card-muted">
          上次任务授权已失效（{task.grantHistory?.at(-1)?.revokeReason === 'task-ended' ? '任务结束' : '已被替换'}），
          不会沿用到后续任务：{(task.grantHistory?.at(-1)?.writeRoots ?? []).join('、')}
        </div>
      )}

      {task.plan.some((step) => step.outputs?.length || step.doneWhen || step.evidenceIds?.length) && (
        <details className="task-card-details">
          <summary>计划与步骤证据</summary>
          <ol className="plan-steps">
            {task.plan.map((step) => (
              <li
                key={step.id}
                className={
                  step.status === 'done' ? 'plan-ok' : step.status === 'failed' ? 'plan-fail' : ''
                }
              >
                {step.title}
                {step.doneWhen ? <span className="task-card-muted"> · 完成条件：{step.doneWhen}</span> : null}
                {step.outputs?.length ? <div className="task-card-muted">产出：{step.outputs.join('、')}</div> : null}
                {step.evidenceIds?.length ? (
                  <div className="task-card-muted">证据：{step.evidenceIds.join('、')}</div>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      )}

      {(task.decisions?.length ?? 0) > 0 && (
        <details className="task-card-details">
          <summary>关键决定与被否方案</summary>
          <ul>
            {(task.decisions ?? []).map((decision) => (
              <li key={decision.id}>
                {decision.choice}：{decision.reason}
                {decision.alternatives.length ? `（否决：${decision.alternatives.join('、')}）` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      {task.recovery && task.recovery.action !== 'skip' && (
        <div className="task-card-section task-card-muted">
          恢复状态：{task.recovery.action}
          {task.recovery.reason ? ` · ${task.recovery.reason}` : ''}
        </div>
      )}

      {report && (
        <div className="task-card-report">
          <div className="task-card-label">交付报告</div>
          {report.status !== 'complete' && (
            <div className="task-card-waiting">
              交付状态：{report.status === 'partial' ? '部分交付 / 未完全验证' : report.status === 'failed' ? '失败' : '已停止'}
            </div>
          )}
          {report.missing.length > 0 && (
            <div>
              <strong>缺少或未通过：</strong>
              {report.missing.join('；')}
            </div>
          )}
          {report.verified.length > 0 && <div><strong>已验证：</strong>{report.verified.join('；')}</div>}
          {report.unverified.length > 0 && <div><strong>未验证：</strong>{report.unverified.join('；')}</div>}
          {report.unresolved.length > 0 && <div><strong>未决项：</strong>{report.unresolved.join('；')}</div>}
          {report.assumptions.length > 0 && <div><strong>假设：</strong>{report.assumptions.join('；')}</div>}
          {report.nextSteps.length > 0 && <div><strong>下一步：</strong>{report.nextSteps.join('；')}</div>}
        </div>
      )}

      {active && (
        <div className="plan-actions task-card-actions">
          {task.status === 'paused' ? (
            canResume ? (
            <button type="button" className="btn btn--primary btn--sm" onClick={resume}>
              继续
            </button>
            ) : null
          ) : task.status === 'waiting' ? null : (
            <button type="button" className="btn btn--sm" onClick={pause}>
              暂停
            </button>
          )}
          <button type="button" className="btn btn--danger btn--sm" onClick={stop}>
            停止
          </button>
        </div>
      )}
    </div>
  )
}
