import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppNotification, CommitmentCandidate, Watch } from '../../../shared/agent'
import {
  askTypeOf,
  inboxBuckets,
  inboxSourceName,
  notificationStatus
} from '../../../shared/inbox'
import { CloseIcon, RefreshIcon } from './Icons'

const GUIDE_KEY = 'zhiliao.inbox.guide.v2'
const SNOOZE_MS = 4 * 3600_000

function guideInitiallyOpen(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) !== '0'
  } catch {
    return true
  }
}

function sourceLabel(n: AppNotification, watchName?: string): string {
  if (watchName) return `来自关注任务「${watchName}」`
  const name = inboxSourceName(n)
  return name ? `来自 ${name}` : ''
}

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function snoozeLabel(until?: number): string {
  if (!until) return '到时间后会自动回到待处理'
  return `${timeLabel(until)} 自动回到待处理`
}

/**
 * 收件箱：需要你回答 / 确认 / 处理的事都在这里。
 *
 * 页面按「等你回答 → 提醒 → 待确认承诺 → 稍后提醒 → 观察候选 → 已处理」排，
 * 顶部有可以直接照着做的使用说明；数量口径与面板徽标、设置页、托盘一致。
 */
export function InboxView({ onClose }: { onClose: () => void }) {
  const [notifications, setNotifications] = useState<AppNotification[]>([])
  const [commitments, setCommitments] = useState<CommitmentCandidate[]>([])
  const [watches, setWatches] = useState<Watch[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [showObserved, setShowObserved] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [completing, setCompleting] = useState(false)
  const [askDrafts, setAskDrafts] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [guideOpen, setGuideOpen] = useState(guideInitiallyOpen)

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    setError('')
    try {
      const [list, commits, watchList] = await Promise.all([
        window.zhiliao.notificationsList(1000),
        window.zhiliao.commitmentsList(),
        window.zhiliao.watchesList().catch(() => [] as Watch[])
      ])
      setNotifications(list)
      setCommitments(commits)
      setWatches(watchList)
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
      // 打开简报会把对应的「简报已生成」提醒标为已处理，不要留在收件箱里
      if (
        evt.type === 'notification:new' ||
        evt.type === 'notification:changed' ||
        evt.type === 'briefing:updated'
      ) {
        void refresh()
      }
    })
    return off
  }, [refresh])

  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(''), 3200)
    return () => window.clearTimeout(t)
  }, [note])

  const flash = (text: string): void => setNote(text)

  const toggleGuide = (open: boolean): void => {
    setGuideOpen(open)
    try {
      localStorage.setItem(GUIDE_KEY, open ? '1' : '0')
    } catch {
      /* localStorage 不可用时只在本次生效 */
    }
  }

  const buckets = useMemo(
    () => inboxBuckets(notifications, commitments),
    [notifications, commitments]
  )
  const watchNames = useMemo(
    () => new Map(watches.map((w) => [w.id, w.name])),
    [watches]
  )
  const totalPending =
    buckets.asks.length + buckets.reminders.length + buckets.pendingCommitments.length

  /** 一键清空红色角标：待处理提醒完成，待确认承诺按忽略收尾（不创建新任务） */
  const completeAll = (): void => {
    if (totalPending === 0 || completing) return
    setCompleting(true)
    void window.zhiliao
      .notificationsCompleteAll()
      .then((r) => {
        if (r.ok === false) {
          flash('全部完成失败')
        } else {
          const commitText = r.commitments
            ? `，忽略 ${r.commitments} 条待确认承诺`
            : ''
          flash(`已完成 ${r.completed} 条提醒${commitText}`)
        }
        return refresh()
      })
      .catch((err) => flash(err instanceof Error ? err.message : '全部完成失败'))
      .finally(() => setCompleting(false))
  }

  /** 统一跑一个会改状态的接口：失败时把后端原因提示出来，成功后刷新整个列表。 */
  const perform = (
    fn: () => Promise<{ ok?: boolean; error?: string } | null | undefined>,
    okNote: string
  ): void => {
    void fn()
      .then((r) => {
        if (r && r.ok === false) flash(r.error ?? '操作失败')
        else flash(okNote)
        return refresh()
      })
      .catch((err) => flash(err instanceof Error ? err.message : '操作失败'))
  }

  const answerNotice = (n: AppNotification, text: string): void => {
    const answer = text.trim()
    if (!answer) return
    void window.zhiliao
      .notificationAnswer(n.id, answer)
      .then((r) => {
        if (!r.ok) flash(r.error ?? '回答失败')
        else if (r.queued) flash('原任务已结束，已交给关注任务继续处理')
        else flash('已回答，原任务继续')
        return refresh()
      })
      .catch((err) => flash(err instanceof Error ? err.message : '回答失败'))
  }

  const confirmNotice = (n: AppNotification, allow: boolean): void => {
    void window.zhiliao
      .notificationConfirm(n.id, allow)
      .then((r) => {
        if (!r.ok) flash(r.error ?? '原任务已结束')
        else flash(allow ? '已允许，原任务继续' : '已拒绝')
        return refresh()
      })
      .catch((err) => flash(err instanceof Error ? err.message : '确认失败'))
  }

  const feedbackNotice = (
    n: AppNotification,
    value: 'useful' | 'not-useful'
  ): void => {
    void window.zhiliao
      .notificationFeedback(n.id, value)
      .then((r) => {
        if (r.ok === false) flash(r.error ?? '操作失败')
        else if (r.autoPaused) flash('连续没用，已自动暂停该任务')
        else flash(value === 'useful' ? '已记为有用' : '已记为没用')
        return refresh()
      })
      .catch((err) => flash(err instanceof Error ? err.message : '操作失败'))
  }

  const renderNotification = (n: AppNotification, archived = false) => {
    const ask = askTypeOf(n)
    const status = notificationStatus(n)
    const snoozed = status === 'snoozed'
    // 「完成 / 忽略 / 稍后」统一由下面的按钮处理，智能体附带的同义动作就不重复展示了。
    const extraActions = (n.actions ?? []).filter(
      (a) => a.kind !== 'complete' && a.kind !== 'dismiss' && a.kind !== 'snooze'
    )
    const meta = [
      timeLabel(n.ts),
      sourceLabel(n, n.watchId ? watchNames.get(n.watchId) : undefined),
      snoozed ? snoozeLabel(n.snoozedUntil) : '',
      archived && n.resolvedAt ? `处理于 ${timeLabel(n.resolvedAt)}` : ''
    ]
      .filter(Boolean)
      .join(' · ')

    return (
      <div className={`brief-item ${archived ? 'brief-item--closed' : ''}`} key={n.id}>
        <div className="brief-item-main">
          <div className="brief-item-title">
            <span>{n.title}</span>
            {archived ? (
              <span className={`pill ${status === 'done' ? 'pill--ok' : ''}`}>
                {status === 'done' ? '已完成' : '已忽略'}
              </span>
            ) : ask ? (
              <span className="pill pill--warn">
                {ask === 'confirm' ? '等你确认' : '等你回答'}
              </span>
            ) : snoozed ? (
              <span className="pill">稍后提醒</span>
            ) : n.priority === 'high' ? (
              <span className="pill pill--warn">重要</span>
            ) : null}
            {n.feedback ? (
              <span className="pill">{n.feedback === 'useful' ? '已标有用' : '已标没用'}</span>
            ) : null}
          </div>
          <div className="brief-item-meta">{meta}</div>
          {n.question ? (
            <div className="brief-question">
              {ask
                ? ask === 'confirm'
                  ? '要你确认：'
                  : '要你回答：'
                : '要你决定：'}
              {n.question}
            </div>
          ) : null}
          {n.summary ? <div className="brief-item-summary">{n.summary.slice(0, 320)}</div> : null}
          {n.reason || n.evidence ? (
            <div className="brief-item-reason">
              {n.reason ? `为什么：${n.reason.slice(0, 180)}` : ''}
              {n.reason && n.evidence ? ' · ' : ''}
              {n.evidence ? `依据：${n.evidence.slice(0, 160)}` : ''}
            </div>
          ) : null}

          {!archived && ask === 'question' ? (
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
                    placeholder="自己写回答…"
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

          {!archived && ask === 'confirm' ? (
            <div className="brief-answer">
              <span className="brief-answer-hint">
                允许后，知了会接着执行这一步；拒绝则不会执行。
              </span>
              <button
                className="btn btn--primary btn--sm"
                onClick={() => confirmNotice(n, true)}
              >
                允许
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => confirmNotice(n, false)}
              >
                拒绝
              </button>
            </div>
          ) : null}
        </div>

        <div className="brief-item-actions">
          {archived ? (
            <>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  perform(() => window.zhiliao.notificationStatus(n.id, 'new'), '已恢复为待处理')
                }
              >
                恢复
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  perform(() => window.zhiliao.notificationDelete(n.id), '已删除')
                }
              >
                删除
              </button>
            </>
          ) : ask ? (
            <>
              <button
                className="btn btn--ghost btn--sm"
                title="现在不回答，先把这条提问收起来；原任务超时后会自己继续"
                onClick={() =>
                  perform(
                    () => window.zhiliao.notificationStatus(n.id, 'dismissed'),
                    '已忽略这条提问'
                  )
                }
              >
                忽略
              </button>
              <button
                className="btn btn--ghost btn--sm"
                title="只删掉这条提醒，不回答原任务"
                onClick={() =>
                  perform(() => window.zhiliao.notificationDelete(n.id), '已删除提醒')
                }
              >
                删除
              </button>
            </>
          ) : (
            <>
              {extraActions.map((a) => (
                <button
                  key={a.id}
                  className={`btn btn--sm ${
                    a.kind === 'act' || a.kind === 'confirm-commitment'
                      ? 'btn--primary'
                      : 'btn--ghost'
                  }`}
                  title={
                    a.kind === 'act'
                      ? '带着这条提醒的依据和来源，直接开始处理'
                      : undefined
                  }
                  onClick={() =>
                    perform(
                      () => window.zhiliao.notificationAct(n.id, a.id),
                      a.kind === 'act' ? '已交给知了处理' : `已执行：${a.label}`
                    )
                  }
                >
                  {a.label}
                </button>
              ))}
              {!snoozed ? (
                <>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      perform(() => window.zhiliao.notificationStatus(n.id, 'done'), '已完成')
                    }
                  >
                    完成
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    title="4 小时后再回到收件箱"
                    onClick={() =>
                      perform(
                        () => window.zhiliao.notificationSnooze(n.id, SNOOZE_MS),
                        '已稍后，4 小时后再提醒'
                      )
                    }
                  >
                    稍后
                  </button>
                </>
              ) : (
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    perform(() => window.zhiliao.notificationStatus(n.id, 'new'), '已取消稍后')
                  }
                >
                  取消稍后
                </button>
              )}
              {!snoozed ? (
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    perform(
                      () => window.zhiliao.notificationStatus(n.id, 'dismissed'),
                      '已忽略'
                    )
                  }
                >
                  忽略
                </button>
              ) : null}
              <button
                className="btn btn--ghost btn--sm"
                title="告诉知了这条提醒有用，会调整以后提醒的门槛"
                onClick={() => feedbackNotice(n, 'useful')}
              >
                有用
              </button>
              <button
                className="btn btn--ghost btn--sm"
                title="告诉知了这条提醒没用；连续 3 次会暂停这个关注任务"
                onClick={() => feedbackNotice(n, 'not-useful')}
              >
                没用
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => perform(() => window.zhiliao.notificationDelete(n.id), '已删除')}
              >
                删除
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  const renderCommitment = (c: CommitmentCandidate) => (
    <div className="brief-item" key={c.id}>
      <div className="brief-item-main">
        <div className="brief-item-title">
          <span>{c.what}</span>
          <span className="pill pill--warn">待确认</span>
        </div>
        <div className="brief-item-meta">
          {c.promisedTo ? `答应 ${c.promisedTo} · ` : ''}
          截止 {timeLabel(c.dueAt)} ·{' '}
          {c.autonomy === 'notify' ? '到点会提醒你' : '到点只记录候选'}
        </div>
        <div className="brief-item-reason">
          检查时间 {timeLabel(c.checkAt)}。确认后才会创建关注任务、按这个时间提醒你；忽略后不再跟踪。
        </div>
      </div>
      <div className="brief-item-actions">
        <button
          className="btn btn--primary btn--sm"
          onClick={() =>
            perform(() => window.zhiliao.commitmentConfirm(c.id), '已确认并开始跟踪这项承诺')
          }
        >
          确认并开始跟踪
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            perform(() => window.zhiliao.commitmentReject(c.id), '已忽略这条承诺候选')
          }
        >
          忽略
        </button>
      </div>
    </div>
  )

  const groupTitle = (title: string, count: number, hint: string) => (
    <div className="brief-group-title">
      <span>
        {title} · {count}
      </span>
      <span className="brief-group-hint">{hint}</span>
    </div>
  )

  return (
    <div className="briefing inbox">
      <div className="briefing-top">
        <div className="briefing-heading">
          <span>收件箱</span>
          {totalPending > 0 ? <span className="pill pill--warn">{totalPending} 条待处理</span> : null}
        </div>
        <div className="briefing-top-actions">
          {totalPending > 0 ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              title="一键完成所有待处理提醒；待确认承诺按忽略处理"
              disabled={completing}
              onClick={completeAll}
            >
              {completing ? '正在完成…' : '全部完成'}
            </button>
          ) : null}
          <button
            type="button"
            className="briefing-help"
            title="收件箱怎么用"
            onClick={() => toggleGuide(!guideOpen)}
          >
            {guideOpen ? '收起说明' : '怎么用？'}
          </button>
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
            {guideOpen ? (
              <section className="use-guide" aria-label="收件箱使用说明">
                <div className="use-guide-head">
                  <span className="use-guide-title">收件箱怎么用</span>
                  <button className="link" onClick={() => toggleGuide(false)}>
                    知道了
                  </button>
                </div>
                <ol className="use-guide-steps">
                  <li>
                    <b>等你回答</b>：点选项或写回答，再点「回答 / 允许 / 拒绝」。之后原任务会自己继续。
                  </li>
                  <li>
                    <b>提醒</b>：先看「为什么」和「依据」；想让它接着办点「让他去做」，处理完点「完成」，暂时不想看点「稍后」（4 小时后回来）或「忽略」。
                  </li>
                  <li>
                    <b>有用 / 没用</b>只在告诉知了以后多提醒还是少提醒，不会完成这件事。
                  </li>
                  <li>
                    <b>每日简报</b>是按时间汇总同一批事项；在哪边处理，另一边都会同步。
                  </li>
                  <li>
                    <b>消息从哪来</b>：这里是你的收件箱。关注任务、自动化、后台任务完成会自动写进来；智能体在对话里完成任务（完成或失败）时，结果也会自动写进来，活动完成、新闻、邮件、订阅可以通过「收件箱消息接口」或插件投递。（设置 → 主动与自动化 → 提醒与安静）
                  </li>
                </ol>
              </section>
            ) : null}

            {totalPending === 0 && buckets.snoozed.length === 0 ? (
              <div className="inbox-zero">
                <div className="briefing-empty-title">现在没有需要你处理的事</div>
                <div>
                  知了发现值得你知道的，或后台任务要你回答、确认时，会出现在这里。
                </div>
                <div className="briefing-empty-line">
                  消息来自关注任务、自动化、后台任务完成，也可以通过「收件箱消息接口」或插件投递活动 / 新闻 / 邮件 / 订阅（设置 → 主动与自动化 → 提醒与安静）。
                </div>
                <div className="inbox-zero-actions">
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      void window.zhiliao.openSettings({
                        group: 'proactive',
                        section: 'proactive/watches'
                      })
                    }
                  >
                    管理关注任务
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void window.zhiliao.briefingOpen()}
                  >
                    看每日简报
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      void window.zhiliao.openSettings({
                        group: 'proactive',
                        section: 'proactive/reminders',
                        highlight: 'inbox-feed'
                      })
                    }
                  >
                    接入消息源
                  </button>
                </div>
              </div>
            ) : null}

            {buckets.asks.length > 0 ? (
              <section className="brief-group">
                {groupTitle(
                  '等你回答',
                  buckets.asks.length,
                  '回答或确认后，原来的任务会自动继续'
                )}
                {buckets.asks.map((n) => renderNotification(n))}
              </section>
            ) : null}

            {buckets.reminders.length > 0 ? (
              <section className="brief-group">
                {groupTitle(
                  '提醒',
                  buckets.reminders.length,
                  '想让它接着办就点「让他去做」；处理完点「完成」，现在不想管就「稍后」或「忽略」'
                )}
                {buckets.reminders.map((n) => renderNotification(n))}
              </section>
            ) : null}

            {buckets.pendingCommitments.length > 0 ? (
              <section className="brief-group">
                {groupTitle(
                  '待确认承诺',
                  buckets.pendingCommitments.length,
                  '你在对话里答应要跟进的事；确认后才会创建关注任务并开始提醒'
                )}
                {buckets.pendingCommitments.map(renderCommitment)}
              </section>
            ) : null}

            {buckets.snoozed.length > 0 ? (
              <section className="brief-group">
                {groupTitle(
                  '稍后提醒',
                  buckets.snoozed.length,
                  '到点会自动回到「提醒」；现在想处理可以「取消稍后」'
                )}
                {buckets.snoozed.map((n) => renderNotification(n))}
              </section>
            ) : null}

            {buckets.observed.length > 0 ? (
              <section className="brief-group">
                <div className="brief-group-title">
                  <span>观察候选 · {buckets.observed.length}</span>
                  <span className="brief-group-hint">
                    只记录、不提醒；值得看就点「转为提醒」
                  </span>
                  <button
                    className="btn btn--ghost btn--sm brief-group-action"
                    onClick={() => setShowObserved(!showObserved)}
                  >
                    {showObserved ? '收起' : '展开'}
                  </button>
                </div>
                {showObserved ? (
                  buckets.observed.map((n) => (
                    <div className="brief-item" key={n.id}>
                      <div className="brief-item-main">
                        <div className="brief-item-title">
                          <span>{n.title}</span>
                          <span className="pill">观察候选</span>
                          {n.priority === 'high' ? (
                            <span className="pill pill--warn">重要</span>
                          ) : null}
                        </div>
                        <div className="brief-item-meta">
                          {timeLabel(n.ts)} ·{' '}
                          {sourceLabel(n, n.watchId ? watchNames.get(n.watchId) : undefined)}
                        </div>
                        {n.summary ? (
                          <div className="brief-item-summary">{n.summary.slice(0, 240)}</div>
                        ) : null}
                        {n.reason ? (
                          <div className="brief-item-reason">
                            为什么：{n.reason.slice(0, 180)}
                          </div>
                        ) : null}
                      </div>
                      <div className="brief-item-actions">
                        <button
                          className="btn btn--primary btn--sm"
                          title="把这条候选变成收件箱里的提醒"
                          onClick={() =>
                            perform(
                              () => window.zhiliao.notificationStatus(n.id, 'new'),
                              '已转为提醒'
                            )
                          }
                        >
                          转为提醒
                        </button>
                        <button
                          className="btn btn--ghost btn--sm"
                          onClick={() => feedbackNotice(n, 'useful')}
                        >
                          值得提醒
                        </button>
                        <button
                          className="btn btn--ghost btn--sm"
                          onClick={() => feedbackNotice(n, 'not-useful')}
                        >
                          不必要
                        </button>
                        <button
                          className="btn btn--ghost btn--sm"
                          onClick={() =>
                            perform(() => window.zhiliao.notificationDelete(n.id), '已删除')
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))
                ) : null}
              </section>
            ) : null}

            {buckets.archived.length > 0 ? (
              <section className="brief-group">
                <div className="brief-group-title">
                  <span>已处理 · {buckets.archived.length}</span>
                  <span className="brief-group-hint">
                    完成 / 忽略的记录；可「恢复」为待处理
                  </span>
                  <button
                    className="btn btn--ghost btn--sm brief-group-action"
                    onClick={() => setShowArchived(!showArchived)}
                  >
                    {showArchived ? '收起' : '展开'}
                  </button>
                </div>
                {showArchived
                  ? buckets.archived.slice(0, 100).map((n) => renderNotification(n, true))
                  : null}
              </section>
            ) : null}
          </>
        )}
      </div>
      {note && <div className="toast toast--settings">{note}</div>}
    </div>
  )
}
