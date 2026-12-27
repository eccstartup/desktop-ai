import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  AppNotification,
  BriefingItem,
  DailyBriefing
} from '../../../shared/agent'
import type { ProactiveSettings } from '../../../shared/types'
import {
  describeDigestRule,
  describeDigestRuleForEmpty,
  nextDigestRun
} from '../../../shared/digest'
import {
  askTypeOf,
  inboxSourceName,
  notificationStatus
} from '../../../shared/inbox'
import { BriefingIcon, CloseIcon, RefreshIcon } from './Icons'

interface BriefingViewProps {
  /** 从入口指定要打开的简报；为空时显示最新一份 */
  selectedId: string | null
  onSelect: (id: string | null) => void
  onClose: () => void
}

const GUIDE_KEY = 'zhiliao.briefing.guide.v1'

const STATUS_LABEL: Record<string, string> = {
  new: '待处理',
  seen: '待处理',
  done: '已完成',
  dismissed: '已忽略',
  snoozed: '稍后提醒',
  candidate: '观察候选'
}

function guideInitiallyOpen(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) !== '0'
  } catch {
    return true
  }
}

function parseDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map((x) => Number(x))
  return new Date(y || 1970, (m || 1) - 1, d || 1)
}

function dayLabel(dateKey: string): string {
  const date = parseDateKey(dateKey)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const diff = Math.round((today.getTime() - target.getTime()) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function groupHint(items: BriefingItem[]): string {
  if (items.some((i) => i.kind === 'notification')) {
    return ' · 点下面的按钮直接处理，结果会同步到收件箱'
  }
  if (items.some((i) => i.kind === 'commitment')) return ' · 承诺确认后也会出现在收件箱'
  if (items.some((i) => i.kind === 'deadline')) return ' · 快到截止时间的目标'
  return ''
}

interface BriefItemProps {
  item: BriefingItem
  notification?: AppNotification
  onChanged: () => void | Promise<void>
}

function BriefItem({ item, notification, onChanged }: BriefItemProps): ReactElement {
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const n = notification
  const status = n ? notificationStatus(n) : item.status
  const closed = status === 'done' || status === 'dismissed'
  const askKind = n ? askTypeOf(n) : undefined
  const actions = (n?.actions ?? []).filter(
    (a) => a.kind !== 'complete' && a.kind !== 'dismiss' && a.kind !== 'snooze'
  )
  const sourceName = n ? inboxSourceName(n) : item.sourceName ?? item.source
  const meta = [
    item.watchName ? `来自「${item.watchName}」` : sourceName ? `来自 ${sourceName}` : '',
    item.ts ? timeLabel(item.ts) : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const run = async (
    fn: () => Promise<unknown>,
    okNote?: string
  ): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const r = (await fn()) as { ok?: boolean; error?: string } | null
      if (r && r.ok === false) setError(r.error || '操作失败')
      else if (okNote) setNote(okNote)
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const answerQuestion = (text: string): void => {
    if (!n) return
    const value = text.trim()
    if (!value) return
    void run(() => window.zhiliao.notificationAnswer(n.id, value), '已回答，原任务继续').then(
      () => setAnswer('')
    )
  }

  return (
    <div className={`brief-item ${closed ? 'brief-item--closed' : ''}`}>
      <div className="brief-item-main">
        <div className="brief-item-title">
          <span>{item.title}</span>
          {item.priority === 'high' && !askKind && (
            <span className="brief-pill brief-pill--warn">重要</span>
          )}
          {item.kind === 'commitment' && <span className="brief-pill">承诺</span>}
          {item.kind === 'deadline' && <span className="brief-pill">截止</span>}
          {askKind && (
            <span className="brief-pill brief-pill--warn">
              {askKind === 'confirm' ? '等你确认' : '等你回答'}
            </span>
          )}
          {status && (
            <span className="brief-status">{STATUS_LABEL[status] ?? status}</span>
          )}
          {n?.feedback && (
            <span className="brief-status">
              {n.feedback === 'useful' ? '已标有用' : '已标没用'}
            </span>
          )}
        </div>
        {meta ? <div className="brief-item-meta">{meta}</div> : null}
        {n?.question || item.question ? (
          <div className="brief-question">
            {askKind === 'confirm'
              ? '要你确认：'
              : askKind === 'question'
                ? '要你回答：'
                : '要你决定：'}
            {n?.question ?? item.question}
          </div>
        ) : null}
        {item.summary ? <div className="brief-item-summary">{item.summary}</div> : null}
        {item.reason ? <div className="brief-item-reason">为什么：{item.reason}</div> : null}
        {item.kind === 'notification' && !n ? (
          <div className="brief-item-meta">这条提醒已不在收件箱（可能已被删除）</div>
        ) : null}

        {n && askKind === 'question' && !closed ? (
          <div className="brief-answer">
            {(n.options ?? []).map((option) => (
              <button
                key={option}
                className="btn btn--ghost btn--sm"
                disabled={busy}
                onClick={() => answerQuestion(option)}
              >
                {option}
              </button>
            ))}
            {n.allowFreeText !== false ? (
              <>
                <input
                  className="input input--mini"
                  placeholder="自己写回答…"
                  value={answer}
                  disabled={busy}
                  onChange={(e) => setAnswer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      answerQuestion(answer)
                    }
                  }}
                />
                <button
                  className="btn btn--primary btn--sm"
                  disabled={busy || !answer.trim()}
                  onClick={() => answerQuestion(answer)}
                >
                  回答
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {n && askKind === 'confirm' && !closed ? (
          <div className="brief-answer">
            <span className="brief-answer-hint">允许后，知了会接着执行这一步；拒绝则不会执行。</span>
            <button
              className="btn btn--primary btn--sm"
              disabled={busy}
              onClick={() =>
                void run(() => window.zhiliao.notificationConfirm(n.id, true), '已允许，原任务继续')
              }
            >
              允许
            </button>
            <button
              className="btn btn--ghost btn--sm"
              disabled={busy}
              onClick={() =>
                void run(() => window.zhiliao.notificationConfirm(n.id, false), '已拒绝')
              }
            >
              拒绝
            </button>
          </div>
        ) : null}
        {error ? <div className="brief-error">{error}</div> : null}
        {note ? <div className="brief-note">{note}</div> : null}
      </div>

      {n && !closed ? (
        <div className="brief-item-actions">
          {actions.map((a) => (
            <button
              key={a.id}
              className={`btn btn--sm ${a.kind === 'act' || a.kind === 'confirm-commitment' ? 'btn--primary' : 'btn--ghost'}`}
              disabled={busy}
              title={a.kind === 'act' ? '带着这条提醒的依据和来源，直接开始处理' : undefined}
              onClick={() =>
                void run(
                  () => window.zhiliao.notificationAct(n.id, a.id),
                  a.kind === 'act'
                    ? '已交给知了处理'
                    : a.kind === 'open'
                      ? `已打开：${a.label}`
                      : `已执行：${a.label}`
                )
              }
            >
              {a.label}
            </button>
          ))}
          {askKind ? (
            <button
              className="btn btn--ghost btn--sm"
              disabled={busy}
              title="现在不回答，先把这条提问收起来；原任务超时后会自己继续"
              onClick={() =>
                void run(
                  () => window.zhiliao.notificationStatus(n.id, 'dismissed'),
                  '已忽略这条提问'
                )
              }
            >
              忽略
            </button>
          ) : (
            <>
              {!(n.actions ?? []).some((a) => a.kind === 'complete') ? (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(() => window.zhiliao.notificationStatus(n.id, 'done'), '已完成')
                  }
                >
                  完成
                </button>
              ) : null}
              {status !== 'snoozed' &&
              !(n.actions ?? []).some((a) => a.kind === 'snooze') ? (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => window.zhiliao.notificationSnooze(n.id, 4 * 3600_000),
                      '已稍后，4 小时后再提醒'
                    )
                  }
                >
                  稍后
                </button>
              ) : null}
              {status === 'snoozed' ? (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(() => window.zhiliao.notificationStatus(n.id, 'new'), '已取消稍后')
                  }
                >
                  取消稍后
                </button>
              ) : null}
              {!(n.actions ?? []).some((a) => a.kind === 'dismiss') ? (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(() => window.zhiliao.notificationStatus(n.id, 'dismissed'), '已忽略')
                  }
                >
                  忽略
                </button>
              ) : null}
              <button
                className="brief-feedback"
                title="这条提醒有用"
                disabled={busy}
                onClick={() =>
                  void run(() => window.zhiliao.notificationFeedback(n.id!, 'useful'), '已记为有用')
                }
              >
                👍
              </button>
              <button
                className="brief-feedback"
                title="这条提醒没用"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => window.zhiliao.notificationFeedback(n.id!, 'not-useful'),
                    '已记为没用'
                  )
                }
              >
                👎
              </button>
            </>
          )}
        </div>
      ) : null}
      {item.kind === 'commitment' || item.kind === 'deadline' ? (
        <div className="brief-item-actions">
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (item.kind === 'commitment') void window.zhiliao.openInbox()
              else {
                void window.zhiliao.openSettings({
                  group: 'proactive',
                  section: 'proactive/goals'
                })
              }
            }}
          >
            {item.kind === 'commitment' ? '在收件箱查看' : '在目标里查看'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function BriefingView({
  selectedId,
  onSelect,
  onClose
}: BriefingViewProps): ReactElement {
  const [briefings, setBriefings] = useState<DailyBriefing[]>([])
  const [items, setItems] = useState<AppNotification[]>([])
  const [loading, setLoading] = useState(true)
  const [itemLoading, setItemLoading] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [proactive, setProactive] = useState<ProactiveSettings | null>(null)
  const [guideOpen, setGuideOpen] = useState(guideInitiallyOpen)
  const selected = useMemo(() => {
    if (!briefings.length) return null
    return briefings.find((b) => b.id === selectedId) ?? briefings[0]
  }, [briefings, selectedId])
  const effectiveId = selected?.id ?? null

  const toggleGuide = (open: boolean): void => {
    setGuideOpen(open)
    try {
      localStorage.setItem(GUIDE_KEY, open ? '1' : '0')
    } catch {
      /* localStorage 不可用时只在本次生效 */
    }
  }

  const loadList = useCallback(async (): Promise<DailyBriefing[]> => {
    const list = await window.zhiliao.briefingsList(60)
    setBriefings(list)
    return list
  }, [])

  const loadItems = useCallback(async (id: string | null): Promise<void> => {
    if (!id) {
      setItems([])
      return
    }
    setItemLoading(true)
    try {
      const list = await window.zhiliao.briefingItems(id)
      setItems(list)
    } finally {
      setItemLoading(false)
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    setError('')
    try {
      const list = await loadList()
      const id = selectedId ?? list[0]?.id ?? null
      await loadItems(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载简报失败')
    } finally {
      setRefreshing(false)
      setLoading(false)
    }
  }, [loadItems, loadList, selectedId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .getSettings()
      .then((s) => {
        if (alive) setProactive(s.proactive)
      })
      .catch(() => undefined)
    const onFocus = (): void => {
      void window.zhiliao
        .getSettings()
        .then((s) => {
          if (alive) setProactive(s.proactive)
        })
        .catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  useEffect(() => {
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'briefing:new' || evt.type === 'briefing:updated') {
        void loadList()
          .then((list) => {
            const id = selectedId ?? list[0]?.id ?? null
            return loadItems(id)
          })
          .catch(() => undefined)
      }
      if (evt.type === 'notification:new') {
        void loadItems(effectiveId).catch(() => undefined)
      }
    })
    return off
  }, [effectiveId, loadItems, loadList, selectedId])

  // 打开简报即已读；徽标由事件同步到宠物和面板
  useEffect(() => {
    if (!effectiveId || !selected || selected.read) return
    let alive = true
    void window.zhiliao
      .briefingRead(effectiveId)
      .then((record) => {
        if (!alive || !record) return
        setBriefings((list) => list.map((b) => (b.id === record.id ? record : b)))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [effectiveId, selected])

  const byId = useMemo(() => new Map(items.map((n) => [n.id, n])), [items])

  const stats = useMemo(() => {
    if (!selected) return { total: 0, remaining: 0 }
    const seen = new Set<string>()
    let total = 0
    let remaining = 0
    for (const group of selected.groups) {
      for (const item of group.items) {
        if (item.kind !== 'notification') continue
        const key = item.notificationId ?? item.id
        if (seen.has(key)) continue
        seen.add(key)
        total += 1
        const live = item.notificationId ? byId.get(item.notificationId) : undefined
        const status = live ? notificationStatus(live) : item.status
        if (status !== 'done' && status !== 'dismissed') remaining += 1
      }
    }
    return { total, remaining }
  }, [selected, byId])

  const nextRun = proactive ? nextDigestRun(proactive) : undefined
  const ruleText = proactive ? describeDigestRule(proactive) : ''
  const proactiveOff = proactive ? !proactive.enabled : false

  const openDigestSettings = (): void => {
    void window.zhiliao.openSettings({
      group: 'proactive',
      section: proactiveOff ? 'proactive/reminders' : 'proactive/digest',
      ...(proactiveOff ? {} : { highlight: 'digest-time' })
    })
  }

  return (
    <div className="briefing">
      <div className="briefing-top">
        <div className="briefing-heading">
          <BriefingIcon size={18} />
          <span>每日简报</span>
        </div>
        <div className="briefing-top-actions">
          <button
            type="button"
            className="briefing-help"
            title="每日简报怎么用"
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

      {proactive && briefings.length > 0 ? (
        <div className="briefing-meta">
          <span>{ruleText}</span>
          {nextRun ? (
            <span>
              · 下次 {nextRun.atLabel}（{nextRun.label}）
            </span>
          ) : null}
          <button className="link" onClick={openDigestSettings}>
            调整
          </button>
        </div>
      ) : null}

      {briefings.length > 1 ? (
        <div className="briefing-history">
          <span className="briefing-history-label">往期</span>
          {briefings.slice(0, 14).map((b) => (
            <button
              key={b.id}
              className={`briefing-tab ${b.id === effectiveId ? 'briefing-tab--on' : ''}`}
              onClick={() => onSelect(b.id)}
              title={`${b.dateKey} · ${b.windowLabel}`}
            >
              <span>{dayLabel(b.dateKey)}</span>
              <span className="briefing-tab-label">
                {b.windowLabel}
                {!b.read && !b.quiet ? <i className="briefing-dot" /> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="briefing-body">
        {guideOpen ? (
          <section className="use-guide" aria-label="每日简报使用说明">
            <div className="use-guide-head">
              <span className="use-guide-title">每日简报怎么用</span>
              <button className="link" onClick={() => toggleGuide(false)}>
                知道了
              </button>
            </div>
            <ol className="use-guide-steps">
              <li>
                <b>按设定时间自动汇总</b>：还没处理的提醒、即将到期的承诺和目标截止会按目标 / 任务分组出现在这里。
              </li>
              <li>
                <b>直接处理</b>：回答、允许、完成、稍后、忽略或「让他去做」都会同步到收件箱；也可以去收件箱一起处理。
              </li>
              <li>
                <b>看完不等于做完</b>：没处理完的事项会继续出现在下一份简报里；上面「往期」可回看历史。
              </li>
            </ol>
          </section>
        ) : null}

        {error ? <div className="brief-error">{error}</div> : null}
        {loading ? (
          <div className="briefing-empty">正在加载每日简报…</div>
        ) : !selected ? (
          <div className="briefing-empty">
            <div className="briefing-empty-title">还没有每日简报</div>
            {proactive ? (
              <>
                <div>{describeDigestRuleForEmpty(proactive)}</div>
                {nextRun ? (
                  <div>
                    下一次计划发送：{nextRun.atLabel}（{nextRun.label}）
                  </div>
                ) : null}
              </>
            ) : (
              <div>正在读取简报设置…</div>
            )}
            <div className="briefing-empty-line">
              每份简报汇总还没处理的提醒、即将到期的承诺和目标截止。
            </div>
            <div className="briefing-empty-actions">
              <button className="btn btn--primary btn--sm" onClick={openDigestSettings}>
                {proactiveOff ? '开启主动智能体' : '设置简报时间'}
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.openInbox()}
              >
                去收件箱看看
              </button>
            </div>
          </div>
        ) : (
          <div className={`brief-card ${selected.quiet ? 'brief-card--quiet' : ''}`}>
            <div className="brief-card-head">
              <div>
                <div className="brief-kicker">
                  {parseDateKey(selected.dateKey).toLocaleDateString('zh-CN', {
                    month: 'long',
                    day: 'numeric',
                    weekday: 'short'
                  })}
                  {' · '}
                  {selected.windowLabel}
                  {selected.catchUp ? ' · 补发' : ''}
                </div>
                <h2 className="brief-title">{selected.title}</h2>
              </div>
              <div className="brief-count">{selected.count} 项</div>
            </div>

            {!selected.quiet && stats.total > 0 ? (
              <div className="brief-progress">
                <span
                  className={`brief-progress-text ${stats.remaining === 0 ? 'brief-progress-text--ok' : ''}`}
                >
                  {stats.remaining === 0
                    ? '这份简报里的提醒都处理完了'
                    : `还有 ${stats.remaining} 条提醒没处理`}
                </span>
                {stats.remaining > 0 ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void window.zhiliao.openInbox()}
                  >
                    去收件箱统一处理
                  </button>
                ) : null}
              </div>
            ) : null}

            {selected.quiet ? (
              <div className="brief-quiet">{selected.summary}</div>
            ) : selected.groups.length ? (
              selected.groups.map((group) => (
                <section className="brief-group" key={group.heading}>
                  <div className="brief-group-title">
                    <span>{group.heading}</span>
                    <span className="brief-group-hint">
                      {group.items.length} 项{groupHint(group.items)}
                    </span>
                  </div>
                  {group.items.map((item) => (
                    <BriefItem
                      key={`${item.kind}:${item.id}`}
                      item={item}
                      notification={
                        item.notificationId ? byId.get(item.notificationId) : undefined
                      }
                      onChanged={refresh}
                    />
                  ))}
                  {!group.items.length ? (
                    <div className="briefing-empty-line">这一组没有可操作的事项。</div>
                  ) : null}
                </section>
              ))
            ) : (
              <pre className="brief-fallback">{selected.summary}</pre>
            )}

            {itemLoading && !selected.quiet ? (
              <div className="briefing-loading">正在同步事项状态…</div>
            ) : null}
            {!selected.quiet && !itemLoading ? (
              <div className="brief-foot">
                <span>
                  没处理完的事项会继续出现在下一份简报里
                  {nextRun ? `（下次 ${nextRun.atLabel}）` : ''}
                </span>
                <div className="brief-foot-actions">
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void window.zhiliao.openInbox()}
                  >
                    打开收件箱
                  </button>
                  <button className="btn btn--ghost btn--sm" onClick={openDigestSettings}>
                    调整简报
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
