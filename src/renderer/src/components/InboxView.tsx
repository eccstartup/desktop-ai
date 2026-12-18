import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppNotification, CommitmentCandidate } from '../../../shared/agent'
import { CloseIcon, RefreshIcon } from './Icons'

function notificationRank(n: AppNotification): number {
  if (n.status === 'candidate') return 2
  if (n.status === 'done' || n.status === 'dismissed') return 3
  if (n.status === 'snoozed') return 1
  return 0
}

function statusLabel(n: AppNotification): string {
  if (n.status === 'candidate') return '观察候选'
  if (n.status === 'snoozed') return '稍后'
  if (n.status === 'done') return '已完成'
  if (n.status === 'dismissed') return '已忽略'
  if (n.status === 'seen') return '已读'
  return n.priority === 'high' ? '需要你' : '新'
}

function askType(n: AppNotification): 'confirm' | 'question' | undefined {
  return n.askType ?? (n.callId ? 'confirm' : n.questionId ? 'question' : undefined)
}

/**
 * 收件箱：通知收件箱与待确认承诺统一在这里处理。
 * 设置页只保留打开入口与数量，不再把待处理内容铺在设置里。
 */
export function InboxView({ onClose }: { onClose: () => void }) {
  const [notifications, setNotifications] = useState<AppNotification[]>([])
  const [commitments, setCommitments] = useState<CommitmentCandidate[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [showObserved, setShowObserved] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [askDrafts, setAskDrafts] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    setError('')
    try {
      const [list, commits] = await Promise.all([
        window.zhiliao.notificationsList(),
        window.zhiliao.commitmentsList()
      ])
      setNotifications(list)
      setCommitments(commits)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取收件箱失败')
    } finally {
      setRefreshing(false)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'notification:new') void refresh()
    })
    return off
  }, [refresh])

  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(''), 3200)
    return () => window.clearTimeout(t)
  }, [note])

  const flash = (text: string): void => setNote(text)

  const pendingCommitments = commitments.filter((c) => c.status === 'pending')
  const activeNotifications = useMemo(
    () =>
      notifications
        .filter(
          (n) =>
            n.status !== 'candidate' &&
            n.status !== 'done' &&
            n.status !== 'dismissed'
        )
        .sort((a, b) => {
          const rank = notificationRank(a) - notificationRank(b)
          if (rank) return rank
          const priority = (b.priority === 'high' ? 1 : 0) - (a.priority === 'high' ? 1 : 0)
          if (priority) return priority
          return b.ts - a.ts
        }),
    [notifications]
  )
  const observed = notifications.filter((n) => n.status === 'candidate')
  const archived = notifications
    .filter((n) => n.status === 'done' || n.status === 'dismissed')
    .sort((a, b) => b.ts - a.ts)

  const answerNotice = (n: AppNotification, text: string): void => {
    const answer = text.trim()
    if (!answer) return
    void window.zhiliao.notificationAnswer(n.id, answer).then((r) => {
      void refresh()
      if (!r.ok) flash(r.error ?? '回答失败')
      else if (r.queued) flash('原任务已结束，已交给关注任务继续处理')
      else flash('已回答，原任务继续')
    })
  }

  const renderNotification = (n: AppNotification) => (
    <div className="brief-item" key={n.id}>
      <div className="brief-item-main">
        <div className="brief-item-title">
          <span>{n.title}</span>
          <span
            className={`pill ${n.priority === 'high' ? 'pill--warn' : n.status === 'candidate' ? '' : 'pill--ok'}`}
          >
            {statusLabel(n)}
          </span>
          {n.feedback ? (
            <span className="pill">{n.feedback === 'useful' ? '已标记有用' : '已标记没用'}</span>
          ) : null}
        </div>
        {n.question ? (
          <div className="brief-question">需要你：{n.question}</div>
        ) : null}
        {n.summary ? <div className="brief-item-summary">{n.summary.slice(0, 240)}</div> : null}
        {n.reason ? (
          <div className="brief-item-reason">
            为什么：{n.reason.slice(0, 180)}
            {n.evidence ? ` · 依据：${n.evidence.slice(0, 140)}` : ''}
          </div>
        ) : null}
        <div className="brief-item-meta">
          {new Date(n.ts).toLocaleString()}
          {n.watchId ? ' · 来自关注任务' : n.source ? ` · ${n.source}` : ''}
        </div>
        {n.kind === 'ask' &&
        n.status !== 'done' &&
        n.status !== 'dismissed' &&
        askType(n) === 'question' ? (
          <div className="brief-answer">
            {(n.options ?? []).map((option) => (
              <button
                key={option}
                className="btn btn--ghost btn--sm"
                onClick={() => answerNotice(n, option)}
              >
                {option}
              </button>
            ))}
            {n.allowFreeText !== false ? (
              <>
                <input
                  className="input input--mini"
                  placeholder="回答…"
                  value={askDrafts[n.id] ?? ''}
                  onChange={(e) => setAskDrafts({ ...askDrafts, [n.id]: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      answerNotice(n, askDrafts[n.id] ?? '')
                      setAskDrafts({ ...askDrafts, [n.id]: '' })
                    }
                  }}
                />
                <button
                  className="btn btn--primary btn--sm"
                  disabled={!(askDrafts[n.id] ?? '').trim()}
                  onClick={() => {
                    answerNotice(n, askDrafts[n.id] ?? '')
                    setAskDrafts({ ...askDrafts, [n.id]: '' })
                  }}
                >
                  回答
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {n.kind === 'ask' &&
        askType(n) === 'confirm' &&
        n.callId &&
        n.status !== 'done' &&
        n.status !== 'dismissed' ? (
          <div className="brief-answer">
            <button
              className="btn btn--primary btn--sm"
              onClick={() =>
                void window.zhiliao.notificationConfirm(n.id, true).then((r) => {
                  void refresh()
                  flash(r.ok ? '已允许，原任务继续' : r.error ?? '原任务已结束')
                })
              }
            >
              允许
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.notificationConfirm(n.id, false).then((r) => {
                  void refresh()
                  flash(r.ok ? '已拒绝' : r.error ?? '原任务已结束')
                })
              }
            >
              拒绝
            </button>
          </div>
        ) : null}
      </div>
      <div className="brief-item-actions">
        {n.status === 'candidate' ? (
          <>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.notificationStatus(n.id, 'new').then(() => {
                  void refresh()
                  flash('已转为提醒')
                })
              }
            >
              现在提醒
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.notificationFeedback(n.id, 'useful').then(() => {
                  void refresh()
                  flash('已记为有用')
                })
              }
            >
              值得提醒
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.notificationFeedback(n.id, 'not-useful').then((r) => {
                  void refresh()
                  flash(r.autoPaused ? '连续没用，已自动暂停该任务' : '已记为没用')
                })
              }
            >
              不必要
            </button>
          </>
        ) : (
          <>
            {n.source === 'digest' && n.briefingId ? (
              <button
                className="btn btn--primary btn--sm"
                onClick={() => void window.zhiliao.briefingOpen(n.briefingId)}
              >
                查看简报
              </button>
            ) : null}
            {n.status === 'snoozed' ? (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.notificationStatus(n.id, 'new').then(refresh)
                }
              >
                取消稍后
              </button>
            ) : null}
            {n.kind === 'ask' &&
            n.status !== 'done' &&
            n.status !== 'dismissed' &&
            askType(n) === 'question' &&
            !n.options?.length ? (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.showPanel()}
              >
                在面板回答
              </button>
            ) : null}
            {n.kind !== 'ask' &&
            n.status !== 'done' &&
            n.status !== 'dismissed' &&
            n.status !== 'snoozed' ? (
              <>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationFeedback(n.id, 'useful').then(() => {
                      void refresh()
                      flash('已记为有用')
                    })
                  }
                >
                  有用
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationFeedback(n.id, 'not-useful').then((r) => {
                      void refresh()
                      flash(r.autoPaused ? '连续没用，已自动暂停该任务' : '已记为没用')
                    })
                  }
                >
                  没用
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationStatus(n.id, 'done').then(refresh)
                  }
                >
                  完成
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationSnooze(n.id, 4 * 3600_000).then(refresh)
                  }
                >
                  稍后
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationStatus(n.id, 'dismissed').then(refresh)
                  }
                >
                  忽略
                </button>
              </>
            ) : null}
            {(n.actions ?? []).map((a) => (
              <button
                key={a.id}
                className="btn btn--primary btn--sm"
                onClick={() =>
                  void window.zhiliao.notificationAct(n.id, a.id).then((r) => {
                    flash(r.ok ? `已执行：${a.label}` : r.error ?? '失败')
                    void refresh()
                  })
                }
              >
                {a.label}
              </button>
            ))}
          </>
        )}
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.notificationDelete(n.id).then(refresh)}
        >
          删除
        </button>
      </div>
    </div>
  )

  const totalPending = activeNotifications.length + pendingCommitments.length

  return (
    <div className="briefing inbox">
      <div className="briefing-top">
        <div className="briefing-heading">
          <span>收件箱</span>
          {totalPending > 0 ? <span className="pill pill--warn">{totalPending} 条待处理</span> : null}
        </div>
        <div className="briefing-top-actions">
          <button
            className="icon-btn"
            title="刷新"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            <RefreshIcon />
          </button>
          <button className="icon-btn" title="返回对话" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </div>

      <div className="briefing-body">
        {error ? <div className="brief-error">{error}</div> : null}
        {loading ? (
          <div className="briefing-empty">正在读取收件箱…</div>
        ) : (
          <>
            <section className="brief-group">
              <div className="brief-group-title">需要你处理 · {activeNotifications.length}</div>
              {activeNotifications.length === 0 ? (
                <div className="briefing-empty-line">没有待处理的提醒。</div>
              ) : (
                activeNotifications.map(renderNotification)
              )}
            </section>

            <section className="brief-group">
              <div className="brief-group-title">
                待确认承诺 · {pendingCommitments.length}
              </div>
              {pendingCommitments.length === 0 ? (
                <div className="briefing-empty-line">
                  没有待确认的承诺。用户说「我回头再看」「下周给你答复」时会出现。
                </div>
              ) : (
                pendingCommitments.map((c) => (
                  <div className="brief-item" key={c.id}>
                    <div className="brief-item-main">
                      <div className="brief-item-title">
                        <span>{c.what}</span>
                        <span className="pill pill--warn">需要你</span>
                      </div>
                      <div className="brief-item-meta">
                        {c.promisedTo ? `对 ${c.promisedTo} · ` : ''}
                        检查 {new Date(c.checkAt).toLocaleString()} · 截止{' '}
                        {new Date(c.dueAt).toLocaleString()} ·{' '}
                        {c.autonomy === 'notify' ? '到点提醒' : '到点先记录候选'}
                      </div>
                    </div>
                    <div className="brief-item-actions">
                      <button
                        className="btn btn--primary btn--sm"
                        onClick={() =>
                          void window.zhiliao.commitmentConfirm(c.id).then((r) => {
                            flash(r.ok ? '已确认承诺并创建关注任务' : r.error ?? '确认失败')
                            void refresh()
                          })
                        }
                      >
                        确认转为关注
                      </button>
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() =>
                          void window.zhiliao.commitmentReject(c.id).then((r) => {
                            flash(r.ok ? '已忽略承诺候选' : r.error ?? '失败')
                            void refresh()
                          })
                        }
                      >
                        忽略
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>

            <section className="brief-group">
              <div className="brief-group-title">
                观察候选 · {observed.length}
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => setShowObserved(!showObserved)}
                >
                  {showObserved ? '隐藏' : '展开'}
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void window.zhiliao.notificationsClear().then(refresh)}
                >
                  清空收件箱
                </button>
              </div>
              {showObserved ? (
                observed.length ? (
                  observed.map(renderNotification)
                ) : (
                  <div className="briefing-empty-line">没有观察候选。</div>
                )
              ) : (
                <div className="briefing-empty-line">
                  观察模式的任务只记录候选；需要时展开查看。
                </div>
              )}
            </section>

            <section className="brief-group">
              <div className="brief-group-title">
                已处理 · {archived.length}
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => setShowArchived(!showArchived)}
                >
                  {showArchived ? '隐藏' : '展开'}
                </button>
              </div>
              {showArchived ? (
                archived.length ? (
                  archived.slice(0, 100).map(renderNotification)
                ) : (
                  <div className="briefing-empty-line">还没有已处理记录。</div>
                )
              ) : (
                <div className="briefing-empty-line">已完成和已忽略的提醒归档在这里。</div>
              )}
            </section>
          </>
        )}
      </div>
      {note && <div className="toast toast--settings">{note}</div>}
    </div>
  )
}
