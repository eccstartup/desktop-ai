import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  AppNotification,
  BriefingItem,
  DailyBriefing
} from '../../../shared/agent'
import type { ProactiveSettings } from '../../../shared/types'
import {
  describeDigestRuleForEmpty,
  nextDigestRun
} from '../../../shared/digest'
import { BriefingIcon, CloseIcon, RefreshIcon } from './Icons'

interface BriefingViewProps {
  /** 从入口指定要打开的简报；为空时显示最新一份 */
  selectedId: string | null
  onSelect: (id: string | null) => void
  onClose: () => void
}

const STATUS_LABEL: Record<string, string> = {
  new: '新事项',
  seen: '已查看',
  done: '已完成',
  dismissed: '已忽略',
  snoozed: '稍后提醒',
  candidate: '观察候选'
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
  const status = n?.status ?? item.status
  const closed = status === 'done' || status === 'dismissed'
  const askKind =
    n?.kind === 'ask'
      ? n.askType === 'confirm' || n.callId
        ? 'confirm'
        : 'question'
      : null
  const actions = (n?.actions ?? []).filter(
    (a) => a.kind !== 'complete' && a.kind !== 'dismiss' && a.kind !== 'snooze'
  )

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
          {item.priority === 'high' && <span className="brief-pill brief-pill--warn">需要你</span>}
          {item.kind === 'commitment' && <span className="brief-pill">承诺</span>}
          {item.kind === 'deadline' && <span className="brief-pill">截止</span>}
          {status && (
            <span className="brief-status">{STATUS_LABEL[status] ?? status}</span>
          )}
        </div>
        {(item.watchName || n?.watchId || n?.source) && (
          <div className="brief-item-meta">
            {item.watchName ? `来自「${item.watchName}」` : ''}
            {n?.source && n.source !== 'digest' ? ` · ${n.source}` : ''}
            {item.ts ? ` · ${timeLabel(item.ts)}` : ''}
          </div>
        )}
        {n?.question || item.question ? (
          <div className="brief-question">需要你决定：{n?.question ?? item.question}</div>
        ) : null}
        {item.summary ? <div className="brief-item-summary">{item.summary}</div> : null}
        {item.reason ? <div className="brief-item-reason">为什么：{item.reason}</div> : null}
        {item.kind === 'notification' && !n ? (
          <div className="brief-item-meta">这条提醒已不在收件箱（可能已被清理或归档）</div>
        ) : null}

        {n && askKind === 'question' && !closed && n.kind === 'ask' ? (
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
                  placeholder="回答…"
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
        {n && askKind === 'confirm' && !closed && n.kind === 'ask' ? (
          <div className="brief-answer">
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
              className={`btn btn--sm ${a.kind === 'act' ? 'btn--primary' : 'btn--ghost'}`}
              disabled={busy}
              onClick={() =>
                void run(
                  () => window.zhiliao.notificationAct(n.id, a.id),
                  a.kind === 'act' ? '已交给知了处理' : undefined
                )
              }
            >
              {a.label}
            </button>
          ))}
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
          {status !== 'snoozed' && !(n.actions ?? []).some((a) => a.kind === 'snooze') ? (
            <button
              className="btn btn--ghost btn--sm"
              disabled={busy}
              onClick={() =>
                void run(
                  () => window.zhiliao.notificationSnooze(n.id, 4 * 3600_000),
                  '4 小时后再提醒'
                )
              }
            >
              稍后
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
  const selected = useMemo(() => {
    if (!briefings.length) return null
    return briefings.find((b) => b.id === selectedId) ?? briefings[0]
  }, [briefings, selectedId])
  const effectiveId = selected?.id ?? null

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

  return (
    <div className="briefing">
      <div className="briefing-top">
        <div className="briefing-heading">
          <BriefingIcon size={18} />
          <span>每日简报</span>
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

      {briefings.length > 0 && (
        <div className="briefing-history">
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
      )}

      <div className="briefing-body">
        {error ? <div className="brief-error">{error}</div> : null}
        {loading ? (
          <div className="briefing-empty">正在加载每日简报…</div>
        ) : !selected ? (
          <div className="briefing-empty">
            <div className="briefing-empty-title">还没有每日简报</div>
            {proactive ? (
              <>
                <div>{describeDigestRuleForEmpty(proactive)}</div>
                {nextDigestRun(proactive) ? (
                  <div>
                    下一次计划发送：{nextDigestRun(proactive)!.atLabel}（
                    {nextDigestRun(proactive)!.label}）
                  </div>
                ) : null}
              </>
            ) : (
              <div>设置里的晨报 / 晚报时间到了以后，简报会出现在这里。</div>
            )}
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.openSettings({
                  group: 'proactive',
                  section: 'proactive/digest',
                  highlight: 'digest-time'
                })
              }
            >
              去设置简报时间
            </button>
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

            {selected.quiet ? (
              <div className="brief-quiet">{selected.summary}</div>
            ) : selected.groups.length ? (
              selected.groups.map((group) => (
                <section className="brief-group" key={group.heading}>
                  <div className="brief-group-title">{group.heading}</div>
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
                <span>未处理的事项会带到明天的简报里</span>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.openSettings({
                      group: 'proactive',
                      section: 'proactive/digest',
                      highlight: 'digest-time'
                    })
                  }
                >
                  调整简报
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
