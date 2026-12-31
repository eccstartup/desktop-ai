import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  Automation,
  CommitmentCandidate,
  ProactiveGoal,
  ProactiveMetrics,
  ProactivePolicyRule,
  Watch,
  WatchAutonomy,
  WatchTrigger
} from '../../../../shared/agent'
import {
  describeDigestRule,
  nextDigestRun,
  type DigestNextRun
} from '../../../../shared/digest'
import type { SettingsSectionId } from '../../../../shared/settings-registry'
import type { InboxFeedInfo } from '../../../../shared/api'
import { inboxPendingCount } from '../../../../shared/inbox'
import { RecordsDrawer } from './RecordsDrawer'
import { DrawerSearch, Num, Toggle } from './controls'

interface ProactiveProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
  onNavigate?: (section: SettingsSectionId) => void
}

const DIGEST_GROUP_LABEL: Record<'goal' | 'watch' | 'flat', string> = {
  goal: '按目标分组',
  watch: '按任务分组',
  flat: '平铺'
}

/** 每日简报设置：从关注任务里独立出来，是主动分类的第一页。 */
export function DigestSettings({ settings, patch }: ProactiveProps) {
  const setProactive = (p: Partial<Settings['proactive']>): void => {
    void patch({ proactive: { ...settings.proactive, ...p } })
  }
  const digestWindows = settings.proactive.digestWindows ?? []
  const rule = describeDigestRule(settings.proactive)
  const next = nextDigestRun(settings.proactive)
  const addDigestWindow = (): void => {
    setProactive({
      digestWindows: [
        ...digestWindows,
        { at: '18:00', label: digestWindows.length ? '晚报' : '晨报', groupBy: 'goal' }
      ]
    })
  }

  return (
    <>
      <section className="sec digest-current">
        <h2>当前生效规则</h2>
        <div className="digest-current-text">{rule}</div>
        <div className="row-desc">
          {settings.proactive.enabled
            ? next
              ? `下一次计划发送：${next.atLabel}（${next.label}）`
              : '还没有可以计算的发送时间'
            : '主动智能体总开关已关闭；开启后才会按计划生成简报。'}
        </div>
        {settings.proactive.enabled ? null : (
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => setProactive({ enabled: true })}
          >
            开启主动智能体
          </button>
        )}
      </section>

      <section className="sec">
        <h2>发送时间</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">默认每日时间</div>
            <div className="row-desc">
              没有配置晨报 / 晚报窗口时，每天按这个时间发送一次。配置了窗口后，默认时间不再生效。
            </div>
          </div>
          <input
            className="input input--mini digest-time-input"
            data-highlight="digest-time"
            type="time"
            placeholder="09:00"
            value={settings.proactive.digestAt}
            onChange={(e) => setProactive({ digestAt: e.target.value })}
          />
        </div>
        <div className="row-actions">
          <span className="row-label">
            晨报 / 晚报窗口 · {digestWindows.length}
            {digestWindows.length ? '（覆盖默认时间）' : ''}
          </span>
          <button className="btn btn--ghost btn--sm" onClick={addDigestWindow}>
            添加窗口
          </button>
        </div>
        {digestWindows.length === 0 ? (
          <div className="row-desc">
            还没有窗口；当前使用上面的默认每日时间。添加窗口后可以分别发送晨报和晚报。
          </div>
        ) : null}
        {digestWindows.map((w, index) => (
          <div className="digest-window" key={index}>
            <div className="digest-window-head">
              <span className="row-label">窗口 {index + 1}</span>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  setProactive({ digestWindows: digestWindows.filter((_, i) => i !== index) })
                }
              >
                移除
              </button>
            </div>
            <div className="key-row">
              <label className="digest-field">
                <span>时间</span>
                <input
                  className="input input--mini"
                  type="time"
                  placeholder="08:00"
                  value={w.at}
                  onChange={(e) => {
                    const nextWindows = [...digestWindows]
                    nextWindows[index] = { ...w, at: e.target.value }
                    setProactive({ digestWindows: nextWindows })
                  }}
                />
              </label>
              <label className="digest-field">
                <span>名称</span>
                <input
                  className="input"
                  placeholder="如 晨报"
                  value={w.label ?? ''}
                  onChange={(e) => {
                    const nextWindows = [...digestWindows]
                    nextWindows[index] = { ...w, label: e.target.value }
                    setProactive({ digestWindows: nextWindows })
                  }}
                />
              </label>
              <label className="digest-field">
                <span>分组</span>
                <select
                  className="select"
                  value={w.groupBy ?? 'goal'}
                  onChange={(e) => {
                    const nextWindows = [...digestWindows]
                    nextWindows[index] = {
                      ...w,
                      groupBy: e.target.value as 'goal' | 'watch' | 'flat'
                    }
                    setProactive({ digestWindows: nextWindows })
                  }}
                >
                  <option value="goal">按目标</option>
                  <option value="watch">按任务</option>
                  <option value="flat">平铺</option>
                </select>
              </label>
            </div>
          </div>
        ))}
        {digestWindows.length > 0 ? (
          <div className="row-desc">
            已配置 {digestWindows.length} 个窗口，默认每日时间 {settings.proactive.digestAt} 当前不生效。
          </div>
        ) : null}
      </section>

      <section className="sec">
        <h2>内容</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">默认分组方式</div>
            <div className="row-desc">按目标、按任务或平铺；单个窗口可以在上面覆盖</div>
          </div>
          <select
            className="select"
            value={settings.proactive.digestGroupBy ?? 'goal'}
            onChange={(e) =>
              setProactive({
                digestGroupBy: e.target.value as 'goal' | 'watch' | 'flat'
              })
            }
          >
            <option value="goal">按目标分组</option>
            <option value="watch">按任务分组</option>
            <option value="flat">平铺</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">没有内容时</div>
            <div className="row-desc">
              「跳过」时不生成简报；「发送安静摘要」时仍生成一份不打扰的简报。今日页会显示同样规则。
            </div>
          </div>
          <select
            className="select"
            value={settings.proactive.digestWhenEmpty ?? 'skip'}
            onChange={(e) =>
              setProactive({
                digestWhenEmpty: e.target.value as 'skip' | 'quiet'
              })
            }
          >
            <option value="skip">没有事项时跳过</option>
            <option value="quiet">没有事项时发安静摘要</option>
          </select>
        </div>
      </section>

      <section className="sec">
        <h2>预览</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">下一次计划发送</div>
            <div className="row-desc">
              {settings.proactive.enabled && next
                ? `${next.atLabel} · ${next.label}`
                : '主动智能体已关闭，不会自动发送'}
            </div>
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">今日页</div>
            <div className="row-desc">
              今日页会按当前规则显示空态说明；发送时间到了以后，简报会出现在「每日简报」里。
            </div>
          </div>
        </div>
      </section>
    </>
  )
}

/** 收件箱消息接口：给活动完成、抓到新闻这类外部事件一个写进收件箱的入口。 */
function InboxFeedPanel() {
  const [info, setInfo] = useState<InboxFeedInfo | null>(null)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)

  useEffect(() => {
    void window.zhiliao
      .inboxFeedInfo()
      .then(setInfo)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(''), 2600)
    return () => window.clearTimeout(t)
  }, [note])

  const copy = (text: string, label: string): void => {
    void window.zhiliao
      .copy(text)
      .then((r) => setNote(r.ok ? `已复制${label}` : '复制失败'))
      .catch(() => setNote('复制失败'))
  }

  const example =
    info?.running
      ? [
          `curl -X POST '${info.url}/v1/inbox' \\`,
          `  -H 'Authorization: Bearer ${info.token}' \\`,
          `  -H 'Content-Type: application/json' \\`,
          `  -d '{"to":"shared","title":"晨跑完成","summary":"5.2 公里 · 31 分钟","source":"activity","sourceName":"健身记录"}'`
        ].join('\n')
      : ''

  const sendTest = (): void => {
    setSending(true)
    void window.zhiliao
      .inboxFeedTest()
      .then((r) => setNote(r.ok ? '已向收件箱发送一条测试消息' : r.error ?? '发送失败'))
      .catch(() => setNote('发送失败'))
      .finally(() => setSending(false))
  }

  return (
    <details className="set-advanced" data-highlight="inbox-feed">
      <summary>收件箱消息接口（活动完成 / 新闻邮件 / 插件与智能体投递）</summary>
      <div className="row-desc">
        本机的脚本、插件、自动化、智能体和资讯抓取都可以往这个接口投消息。知了只有你自己的一个收件箱，不按智能体分开；条目可以完成、稍后、忽略或「让他去做」，界面显示的「来自 …」就是 sourceName。插件（stdio MCP、Skill 脚本、hooks）还能直接读取注入的 ZHILIAO_INBOX_URL / ZHILIAO_INBOX_TOKEN。接口只监听本机 127.0.0.1，并需要下面的令牌。
      </div>
      {info?.running ? (
        <>
          <div className="key-row">
            <input
              className="input"
              readOnly
              value={`${info.url}/v1/inbox`}
              aria-label="收件箱消息接口地址"
            />
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => copy(`${info.url}/v1/inbox`, '接口地址')}
            >
              复制地址
            </button>
          </div>
          <div className="key-row">
            <input className="input" readOnly value={info.token} aria-label="收件箱消息接口令牌" />
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => copy(info.token, '令牌')}
            >
              复制令牌
            </button>
          </div>
          <pre className="inbox-feed-example">{example}</pre>
          <div className="row-actions">
            <button
              className="btn btn--primary btn--sm"
              disabled={sending}
              onClick={sendTest}
            >
              发送一条测试消息
            </button>
          </div>
          <div className="row-desc">
            也可以一次投多条：{'{ "items": [ { "title": "…" }, { "title": "…" } ] }'}，每次最多 50 条。字段：title（必填）、summary、source、sourceName、url、priority、dedupeKey。智能体在对话里完成任务（完成或失败）时，结果会自动写入收件箱；后台任务仍按原提醒规则进收件箱。
          </div>
        </>
      ) : (
        <div className="row-desc">接口正在启动…如果一直没有地址，可能是端口被占用了。</div>
      )}
      {note ? <div className="row-desc">{note}</div> : null}
    </details>
  )
}

export function RemindersSettings({ settings, patch, onNote }: ProactiveProps) {
  const [pendingCount, setPendingCount] = useState<number | null>(null)
  const proactiveRemote = settings.proactive.remote ?? {
    enabled: false,
    endpoint: '',
    token: '',
    notifyViaIm: false,
    leaseMs: 10 * 60_000
  }
  const setProactive = (p: Partial<Settings['proactive']>): void => {
    void patch({ proactive: { ...settings.proactive, ...p } })
  }

  useEffect(() => {
    void Promise.all([
      window.zhiliao.notificationsList(1000),
      window.zhiliao.commitmentsList()
    ])
      .then(([notifications, commitments]) => {
        setPendingCount(inboxPendingCount(notifications, commitments))
      })
      .catch(() => setPendingCount(null))
  }, [settings])

  return (
    <section className="sec">
      <h2>提醒与安静</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">主动智能体总开关</div>
          <div className="row-desc">关闭后不再触发关注任务与摘要；注意力收件箱保留</div>
        </div>
        <Toggle
          value={settings.proactive.enabled}
          onChange={(v) => setProactive({ enabled: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">安静时段</div>
          <div className="row-desc">安静时段内的提醒进入摘要队列；时间窗外的规则 / 学习约束同样进入摘要</div>
        </div>
        <div className="row-actions">
          <input
            className="input input--mini"
            type="time"
            placeholder="22:00"
            value={settings.proactive.quietHours.from}
            onChange={(e) =>
              setProactive({
                quietHours: { ...settings.proactive.quietHours, from: e.target.value }
              })
            }
          />
          <span>—</span>
          <input
            className="input input--mini"
            type="time"
            placeholder="08:00"
            value={settings.proactive.quietHours.to}
            onChange={(e) =>
              setProactive({
                quietHours: { ...settings.proactive.quietHours, to: e.target.value }
              })
            }
          />
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">每日总提醒上限</div>
          <div className="row-desc">
            所有关注任务与自动化合计；超出进摘要队列。提问、确认、系统提示与每日简报不计入；0 表示不限制
          </div>
        </div>
        <Num
          value={settings.proactive.dailyLimit}
          min={0}
          max={100}
          onChange={(v) => setProactive({ dailyLimit: Math.min(100, Math.max(0, v)) })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">收件箱</div>
          <div className="row-desc">
            这里是你的收件箱：需要你回答、确认或处理的事都在这里，包括关注任务、自动化、后台任务完成后的提醒、智能体在对话里完成任务的结果，以及下面「收件箱消息接口」和插件投递的活动 / 新闻 / 邮件 / 订阅。没有按智能体分开的收件箱。每日简报另有独立入口。
          </div>
        </div>
        <button
          className="btn btn--primary btn--sm"
          onClick={() => void window.zhiliao.openInbox().then((r) => r.ok && onNote('已打开收件箱'))}
        >
          {pendingCount === null ? '打开收件箱' : `打开收件箱（${pendingCount}）`}
        </button>
      </div>
      <InboxFeedPanel />
      <div className="row">
        <div className="row-main">
          <div className="row-label">跨设备接管</div>
          <div className="row-desc">
            休眠 / 锁屏前把关注任务快照交给云端执行器，恢复时回收结果。端点接收 JSON 指令（takeover /
            reclaim）；本地状态始终是权威。
          </div>
        </div>
        <Toggle
          value={proactiveRemote.enabled}
          onChange={(v) => setProactive({ remote: { ...proactiveRemote, enabled: v } })}
        />
      </div>
      {proactiveRemote.enabled ? (
        <details className="set-advanced" open>
          <summary>云端执行器</summary>
          <div className="key-row">
            <input
              className="input"
              placeholder="云端执行器端点 https://…"
              value={proactiveRemote.endpoint ?? ''}
              onChange={(e) =>
                setProactive({ remote: { ...proactiveRemote, endpoint: e.target.value } })
              }
            />
            <input
              className="input input--mini"
              type="password"
              placeholder="Bearer Token（可选）"
              value={proactiveRemote.token ?? ''}
              onChange={(e) =>
                setProactive({ remote: { ...proactiveRemote, token: e.target.value } })
              }
            />
            <label className="row-desc">
              <input
                type="checkbox"
                checked={proactiveRemote.notifyViaIm === true}
                onChange={(e) =>
                  setProactive({
                    remote: { ...proactiveRemote, notifyViaIm: e.target.checked }
                  })
                }
              />{' '}
              通过 IM 通告
            </label>
          </div>
        </details>
      ) : null}
    </section>
  )
}

const TRIGGER_TYPES: Array<{ value: WatchTrigger['type']; label: string }> = [
  { value: 'schedule', label: '定时' },
  { value: 'interval', label: '间隔' },
  { value: 'app', label: '应用激活' },
  { value: 'file', label: '文件变更' },
  { value: 'web', label: '网页变化' },
  { value: 'mcp', label: 'MCP 工具输出' },
  { value: 'calendar', label: '日历变化' },
  { value: 'mail', label: '邮件到达' },
  { value: 'clipboard', label: '剪贴板变化' },
  { value: 'window', label: '窗口标题变化' },
  { value: 'im', label: 'IM 消息' },
  { value: 'once', label: '一次时间点' },
  { value: 'manual', label: '手动' }
]

function triggerLabel(t: WatchTrigger): string {
  if (t.type === 'schedule') return `定时 ${t.cron}`
  if (t.type === 'interval') return `每 ${Math.round(t.everyMs / 60_000)} 分钟`
  if (t.type === 'app') return `打开 ${t.app} 时`
  if (t.type === 'file') return `文件变更 ${t.path}`
  if (t.type === 'web') return `网页变化 ${t.url}`
  if (t.type === 'mcp')
    return `MCP ${t.tool}（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
  if (t.type === 'calendar')
    return `日历${t.calendar ? ` ${t.calendar}` : ''}变化（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
  if (t.type === 'mail')
    return `邮件${t.mailbox ? ` ${t.mailbox}` : ''}到达（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
  if (t.type === 'clipboard')
    return `剪贴板变化（每 ${Math.max(1, Math.round((t.everyMs ?? 10_000) / 60_000))} 分钟）`
  if (t.type === 'window')
    return `窗口变化 ${t.app ?? ''}${t.titleContains ? `「${t.titleContains}」` : ''}`
  if (t.type === 'im')
    return `IM ${t.chatType === 'private' ? '私聊' : '群聊'}${t.contains ? ` 含「${t.contains}」` : ''}`
  if (t.type === 'once') return `一次 ${new Date(t.at).toLocaleString()}`
  return '手动'
}

const AUTONOMY_LABEL: Record<WatchAutonomy, string> = {
  observe: '观察',
  notify: '通知',
  act: '执行'
}

function runOutcomeLabel(outcome: string): string {
  return outcome === 'observed'
    ? '记录候选'
    : outcome === 'notified'
      ? '已提醒'
      : outcome === 'baseline'
        ? '建立基线'
        : outcome === 'quiet'
          ? '无需提醒'
          : outcome === 'paused'
            ? '被暂停'
            : '失败'
}

export function WatchesSettings({ settings, patch, onNote }: ProactiveProps) {
  const [watches, setWatches] = useState<Watch[]>([])
  const [goals, setGoals] = useState<ProactiveGoal[]>([])
  const [pausedAll, setPausedAll] = useState(false)
  const [runDrawerOpen, setRunDrawerOpen] = useState(false)
  const [runQuery, setRunQuery] = useState('')
  const [watchName, setWatchName] = useState('')
  const [watchGoal, setWatchGoal] = useState('')
  const [watchCron, setWatchCron] = useState('0 9 * * *')
  const [watchTriggerType, setWatchTriggerType] = useState<WatchTrigger['type']>('schedule')
  const [watchEveryMin, setWatchEveryMin] = useState('60')
  const [watchApp, setWatchApp] = useState('')
  const [watchFile, setWatchFile] = useState('')
  const [watchWebUrl, setWatchWebUrl] = useState('')
  const [watchMcpTool, setWatchMcpTool] = useState('')
  const [watchMcpArgs, setWatchMcpArgs] = useState('')
  const [watchImChannel, setWatchImChannel] = useState('')
  const [watchImChatId, setWatchImChatId] = useState('')
  const [watchImContains, setWatchImContains] = useState('')
  const [watchImChatType, setWatchImChatType] = useState<'group' | 'private'>('group')
  const [watchAutonomy, setWatchAutonomy] = useState<WatchAutonomy>('notify')
  const [watchGoalId, setWatchGoalId] = useState('')
  const [watchMaxPerDay, setWatchMaxPerDay] = useState('')
  const [watchOnceAt, setWatchOnceAt] = useState(() => {
    const d = new Date(Date.now() + 24 * 3600_000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  })
  const [watchCalendarName, setWatchCalendarName] = useState('')
  const [watchMailMailbox, setWatchMailMailbox] = useState('')
  const [watchMailFrom, setWatchMailFrom] = useState('')
  const [watchMailSubject, setWatchMailSubject] = useState('')
  const [watchClipboardContains, setWatchClipboardContains] = useState('')
  const [watchWindowApp, setWatchWindowApp] = useState('')
  const [watchWindowTitle, setWatchWindowTitle] = useState('')

  const refresh = useCallback(() => {
    void window.zhiliao.watchesList().then(setWatches).catch(() => undefined)
    void window.zhiliao.goalsList().then(setGoals).catch(() => undefined)
    void window.zhiliao.watchesPaused().then(setPausedAll).catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'notification:new') refresh()
    })
    return off
  }, [refresh])

  const goalNameOf = (id?: string): string => goals.find((g) => g.id === id)?.name ?? ''

  const buildWatchTrigger = (): WatchTrigger => {
    if (watchTriggerType === 'interval') {
      return {
        type: 'interval',
        everyMs: Math.max(60_000, Number(watchEveryMin) * 60_000 || 3_600_000)
      }
    }
    if (watchTriggerType === 'app') return { type: 'app', app: watchApp.trim(), event: 'activate' }
    if (watchTriggerType === 'file') return { type: 'file', path: watchFile.trim() }
    if (watchTriggerType === 'web') {
      return {
        type: 'web',
        url: watchWebUrl.trim(),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'mcp') {
      const raw = watchMcpArgs.trim()
      let args: Record<string, unknown> | undefined
      if (raw) {
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new Error('MCP 参数不是合法 JSON')
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('MCP 参数必须是 JSON 对象')
        }
        args = parsed as Record<string, unknown>
      }
      return {
        type: 'mcp',
        tool: watchMcpTool.trim(),
        ...(args ? { args } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'calendar') {
      return {
        type: 'calendar',
        ...(watchCalendarName.trim() ? { calendar: watchCalendarName.trim() } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'mail') {
      return {
        type: 'mail',
        ...(watchMailMailbox.trim() ? { mailbox: watchMailMailbox.trim() } : {}),
        ...(watchMailFrom.trim() ? { fromContains: watchMailFrom.trim() } : {}),
        ...(watchMailSubject.trim() ? { subjectContains: watchMailSubject.trim() } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'clipboard') {
      return {
        type: 'clipboard',
        ...(watchClipboardContains.trim() ? { contains: watchClipboardContains.trim() } : {}),
        everyMs: Math.max(1, Number(watchEveryMin) || 1) * 60_000
      }
    }
    if (watchTriggerType === 'window') {
      return {
        type: 'window',
        ...(watchWindowApp.trim() ? { app: watchWindowApp.trim() } : {}),
        ...(watchWindowTitle.trim() ? { titleContains: watchWindowTitle.trim() } : {}),
        everyMs: Math.max(1, Number(watchEveryMin) || 1) * 60_000
      }
    }
    if (watchTriggerType === 'once') {
      const at = Date.parse(watchOnceAt)
      if (!Number.isFinite(at)) throw new Error('一次性时间格式不正确')
      return { type: 'once', at }
    }
    if (watchTriggerType === 'manual') return { type: 'manual' }
    if (watchTriggerType === 'im') {
      return {
        type: 'im',
        chatType: watchImChatType,
        channelId: watchImChannel.trim() || undefined,
        chatId: watchImChatId.trim() || undefined,
        contains: watchImContains.trim() || undefined
      } as WatchTrigger
    }
    return { type: 'schedule', cron: watchCron }
  }

  const allRuns = useMemo(() => {
    const rows: Array<{
      watchName: string
      ts: number
      outcome: string
      summary?: string
      catchUp?: boolean
    }> = []
    for (const w of watches) {
      for (const r of w.runs ?? []) {
        rows.push({
          watchName: w.name,
          ts: r.ts,
          outcome: r.outcome,
          summary: r.summary,
          catchUp: r.catchUp
        })
      }
    }
    rows.sort((a, b) => b.ts - a.ts)
    const q = runQuery.trim().toLowerCase()
    return q
      ? rows.filter((r) =>
          `${r.watchName} ${r.outcome} ${r.summary ?? ''}`.toLowerCase().includes(q)
        )
      : rows
  }, [watches, runQuery])

  return (
    <>
      <section className="sec">
        <h2>关注任务 · {watches.length}</h2>
        <div className="row-desc">
          观察只记录候选、不打扰；通知只读并在有需要时提醒；执行可以动手，但每个有副作用的动作都会先问你。
          任务可由定时、间隔、应用激活、文件变化、网页变化、MCP 只读工具输出、日历、邮件、剪贴板、当前窗口标题、IM
          消息或一次性时间触发；重启或睡眠错过的计划只补跑一次。关注任务和从对话里记下的承诺可以挂到长期目标下。
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">暂停全部关注任务</div>
            <div className="row-desc">暂停后不再触发；恢复时错过的计划会合并成一次补跑</div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.watchesPauseAll(!pausedAll).then((r) => {
                setPausedAll(!pausedAll)
                onNote(r.ok ? '已切换暂停状态' : '失败')
              })
            }
          >
            {pausedAll ? '恢复全部' : '暂停全部'}
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">运行记录</div>
            <div className="row-desc">
              最近运行明细收进抽屉：按任务汇总每次结果、摘要、补跑与失败
            </div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => setRunDrawerOpen(true)}>
            查看运行记录
          </button>
        </div>
      </section>

      <RecordsDrawer
        open={runDrawerOpen}
        title="关注任务运行记录"
        subtitle={`${allRuns.length} 条运行记录`}
        onClose={() => setRunDrawerOpen(false)}
      >
        <div className="records-toolbar">
          <DrawerSearch value={runQuery} onChange={setRunQuery} placeholder="搜索任务、结果或摘要…" />
        </div>
        {allRuns.length === 0 ? (
          <div className="records-empty">还没有运行记录。</div>
        ) : (
          allRuns.slice(0, 200).map((r, i) => (
            <div className="row" key={`${r.watchName}-${r.ts}-${i}`}>
              <div className="row-main">
                <div className="row-label">
                  {r.watchName} <span className="pill">{runOutcomeLabel(r.outcome)}</span>
                  {r.catchUp ? <span className="pill pill--warn">补跑</span> : null}
                </div>
                <div className="row-desc">
                  {new Date(r.ts).toLocaleString()}
                  {r.summary ? ` · ${r.summary.slice(0, 200)}` : ''}
                </div>
              </div>
            </div>
          ))
        )}
      </RecordsDrawer>

      <section className="sec">
        <h2>关注任务列表</h2>
        {watches.map((w) => {
          const autonomy: WatchAutonomy = w.autonomy ?? 'notify'
          const last = w.runs?.[w.runs.length - 1]
          return (
            <div className="row" key={w.id}>
              <div className="row-main">
                <div className="row-label">
                  {w.name}{' '}
                  <span className={`pill ${w.enabled ? 'pill--ok' : ''}`}>
                    {w.enabled ? '启用' : '暂停'}
                  </span>{' '}
                  <span className={`pill ${autonomy === 'act' ? 'pill--warn' : ''}`}>
                    {AUTONOMY_LABEL[autonomy]}
                  </span>
                  {w.kind === 'commitment' ? <span className="pill pill--warn">承诺</span> : null}
                  {w.goalId && goalNameOf(w.goalId) ? (
                    <span className="pill">{goalNameOf(w.goalId)}</span>
                  ) : null}
                  {w.health?.autoPausedAt ? (
                    <span className="pill pill--warn">反馈自动暂停</span>
                  ) : null}
                </div>
                <div className="row-desc">
                  {w.goal.slice(0, 80)} · {triggerLabel(w.trigger)}
                  {w.nextRunAt ? ` · 下次 ${new Date(w.nextRunAt).toLocaleString()}` : ''}
                  {w.lastRun ? ` · 上次 ${new Date(w.lastRun.ts).toLocaleString()}` : ''}
                </div>
                {last && (
                  <div className="row-desc">
                    最近结果：{runOutcomeLabel(last.outcome)}
                    {last.summary ? ` · ${last.summary.slice(0, 80)}` : ''}
                    {w.stats ? ` · 反馈：有用 ${w.stats.useful} / 没用 ${w.stats.notUseful}` : ''}
                    {w.health?.consecutiveFailures
                      ? ` · 连续失败 ${w.health.consecutiveFailures} 次`
                      : ''}
                  </div>
                )}
                {w.learned ? (
                  <div className="row-desc">
                    反馈学习：
                    {w.learned.minConfidence !== undefined
                      ? ` 置信度≥${w.learned.minConfidence}；`
                      : ''}
                    {w.learned.allowedHours
                      ? ` 时间窗 ${w.learned.allowedHours.from}-${w.learned.allowedHours.to}；`
                      : ''}
                    {w.learned.allowedDays ? ` 周 ${w.learned.allowedDays.join('、')}；` : ''}
                    {w.learned.maxPerDay ? ` 每日上限 ${w.learned.maxPerDay}` : ''}
                  </div>
                ) : null}
              </div>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.watchRun(w.id).then((r) => {
                    onNote(r.ok ? `运行完成：${(r.summary ?? '').slice(0, 80)}` : r.error ?? '失败')
                    refresh()
                  })
                }
              >
                立即运行
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.watchPreview(w.id).then((r) =>
                    onNote(r.ok ? `试运行：${(r.summary ?? '').slice(0, 80)}` : r.error ?? '失败')
                  )
                }
              >
                试运行
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.watchToggle(w.id, !w.enabled).then(refresh)}
              >
                {w.enabled ? '暂停' : '启用'}
              </button>
              <button
                className="btn btn--danger btn--sm"
                onClick={() => void window.zhiliao.watchDelete(w.id).then(refresh)}
              >
                删除
              </button>
            </div>
          )
        })}
      </section>

      <details className="set-advanced">
        <summary>新建关注任务</summary>
        <div className="key-row">
          <input
            className="input input--mini"
            placeholder="名称"
            value={watchName}
            onChange={(e) => setWatchName(e.target.value)}
          />
          <input
            className="input"
            placeholder="目标：每次运行要检查什么、什么情况才提醒"
            value={watchGoal}
            onChange={(e) => setWatchGoal(e.target.value)}
          />
          <select
            className="select"
            value={watchTriggerType}
            onChange={(e) => {
              const next = e.target.value as WatchTrigger['type']
              setWatchTriggerType(next)
              if (next === 'clipboard' || next === 'window') setWatchEveryMin('1')
              else if (next === 'web' || next === 'mcp' || next === 'calendar' || next === 'mail') {
                setWatchEveryMin('15')
              }
            }}
          >
            {TRIGGER_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          {watchTriggerType === 'schedule' && (
            <input
              className="input input--mini"
              placeholder="0 9 * * *"
              value={watchCron}
              onChange={(e) => setWatchCron(e.target.value)}
            />
          )}
          {watchTriggerType === 'interval' && (
            <input
              className="input input--mini"
              placeholder="分钟"
              value={watchEveryMin}
              onChange={(e) => setWatchEveryMin(e.target.value)}
            />
          )}
          {watchTriggerType === 'app' && (
            <input
              className="input input--mini"
              placeholder="应用名，如 Mail"
              value={watchApp}
              onChange={(e) => setWatchApp(e.target.value)}
            />
          )}
          {watchTriggerType === 'file' && (
            <input
              className="input"
              placeholder="/路径/到/文件"
              value={watchFile}
              onChange={(e) => setWatchFile(e.target.value)}
            />
          )}
          {watchTriggerType === 'web' && (
            <>
              <input
                className="input"
                placeholder="https://example.com/page"
                value={watchWebUrl}
                onChange={(e) => setWatchWebUrl(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'mcp' && (
            <>
              <input
                className="input"
                placeholder="mcp__server__tool（只读工具）"
                value={watchMcpTool}
                onChange={(e) => setWatchMcpTool(e.target.value)}
              />
              <input
                className="input"
                placeholder='参数 JSON，如 {"limit":5}'
                value={watchMcpArgs}
                onChange={(e) => setWatchMcpArgs(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'calendar' && (
            <>
              <input
                className="input input--mini"
                placeholder="日历名称（可空=全部）"
                value={watchCalendarName}
                onChange={(e) => setWatchCalendarName(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'mail' && (
            <>
              <input
                className="input input--mini"
                placeholder="邮箱文件夹（可空=全部）"
                value={watchMailMailbox}
                onChange={(e) => setWatchMailMailbox(e.target.value)}
              />
              <input
                className="input"
                placeholder="发件人包含（可空）"
                value={watchMailFrom}
                onChange={(e) => setWatchMailFrom(e.target.value)}
              />
              <input
                className="input"
                placeholder="主题包含（可空）"
                value={watchMailSubject}
                onChange={(e) => setWatchMailSubject(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'clipboard' && (
            <>
              <input
                className="input"
                placeholder="包含文字（可空）"
                value={watchClipboardContains}
                onChange={(e) => setWatchClipboardContains(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'window' && (
            <>
              <input
                className="input input--mini"
                placeholder="应用名（可空）"
                value={watchWindowApp}
                onChange={(e) => setWatchWindowApp(e.target.value)}
              />
              <input
                className="input"
                placeholder="标题包含（可空）"
                value={watchWindowTitle}
                onChange={(e) => setWatchWindowTitle(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="分钟"
                value={watchEveryMin}
                onChange={(e) => setWatchEveryMin(e.target.value)}
              />
            </>
          )}
          {watchTriggerType === 'once' && (
            <input
              className="input"
              type="datetime-local"
              value={watchOnceAt}
              onChange={(e) => setWatchOnceAt(e.target.value)}
            />
          )}
          {watchTriggerType === 'manual' && (
            <span className="row-desc">只在「立即运行」时运行</span>
          )}
          {watchTriggerType === 'im' && (
            <>
              <select
                className="select"
                value={watchImChatType}
                onChange={(e) => setWatchImChatType(e.target.value as 'group' | 'private')}
              >
                <option value="group">群聊</option>
                <option value="private">私聊</option>
              </select>
              <input
                className="input input--mini"
                placeholder="渠道 telegram / feishu"
                value={watchImChannel}
                onChange={(e) => setWatchImChannel(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="会话 id（可空）"
                value={watchImChatId}
                onChange={(e) => setWatchImChatId(e.target.value)}
              />
              <input
                className="input input--mini"
                placeholder="包含文字（可空）"
                value={watchImContains}
                onChange={(e) => setWatchImContains(e.target.value)}
              />
            </>
          )}
          <select
            className="select"
            value={watchGoalId}
            onChange={(e) => setWatchGoalId(e.target.value)}
          >
            <option value="">不归属目标</option>
            {goals
              .filter((g) => g.status === 'active' || g.status === 'waiting')
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </select>
          <select
            className="select"
            value={watchAutonomy}
            onChange={(e) => setWatchAutonomy(e.target.value as WatchAutonomy)}
          >
            <option value="observe">观察</option>
            <option value="notify">通知</option>
            <option value="act">执行</option>
          </select>
          <input
            className="input input--mini"
            placeholder="每天上限"
            value={watchMaxPerDay}
            onChange={(e) => setWatchMaxPerDay(e.target.value)}
          />
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              let trigger: WatchTrigger
              try {
                trigger = buildWatchTrigger()
              } catch (err) {
                onNote(err instanceof Error ? err.message : '触发方式不正确')
                return
              }
              void window.zhiliao
                .watchSave({
                  name: watchName,
                  goal: watchGoal,
                  trigger,
                  autonomy: watchAutonomy,
                  goalId: watchGoalId || undefined,
                  maxPerDay: watchMaxPerDay ? Number(watchMaxPerDay) : undefined
                })
                .then((r) => {
                  onNote(r.ok ? '已保存关注任务' : r.error ?? '失败')
                  if (r.ok) {
                    setWatchName('')
                    setWatchGoal('')
                    refresh()
                  }
                })
            }}
          >
            新建
          </button>
        </div>
      </details>
    </>
  )
}

export function GoalsSettings({ settings, onNote, onNavigate }: ProactiveProps) {
  const [goals, setGoals] = useState<ProactiveGoal[]>([])
  const [pendingCommitments, setPendingCommitments] = useState(0)
  const [goalName, setGoalName] = useState('')
  const [goalDesc, setGoalDesc] = useState('')
  const [goalDeadline, setGoalDeadline] = useState('')
  const [goalReviewId, setGoalReviewId] = useState<string | null>(null)
  const [goalReviewText, setGoalReviewText] = useState('')
  const [goalReviewProgress, setGoalReviewProgress] = useState('')

  const refresh = useCallback(() => {
    void window.zhiliao.goalsList().then(setGoals).catch(() => undefined)
    void window.zhiliao
      .commitmentsList()
      .then((list) => setPendingCommitments(list.filter((c) => c.status === 'pending').length))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const goalStatusLabel: Record<ProactiveGoal['status'], string> = {
    active: '进行中',
    paused: '已暂停',
    waiting: '等待中',
    done: '已完成',
    abandoned: '已放弃'
  }

  return (
    <section className="sec">
      <h2>目标与承诺</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">待确认承诺</div>
          <div className="row-desc">
            对话里推断出的承诺先进入收件箱候选，确认后才创建一次性关注任务；忽略不会在后台跟踪。
          </div>
        </div>
        <button
          className="btn btn--primary btn--sm"
          onClick={() => void window.zhiliao.openInbox().then((r) => r.ok && onNote('已打开收件箱'))}
        >
          {pendingCommitments > 0 ? `打开收件箱（${pendingCommitments}）` : '打开收件箱'}
        </button>
      </div>
      <div className="row-actions">
        <span className="row-label">长期目标 · {goals.length}</span>
      </div>
      <div className="key-row">
        <input
          className="input input--mini"
          placeholder="目标名称"
          value={goalName}
          onChange={(e) => setGoalName(e.target.value)}
        />
        <input
          className="input"
          placeholder="目标说明（可选）"
          value={goalDesc}
          onChange={(e) => setGoalDesc(e.target.value)}
        />
        <input
          className="input input--mini"
          placeholder="截止时间，如 2026-12-31 18:00"
          value={goalDeadline}
          onChange={(e) => setGoalDeadline(e.target.value)}
        />
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            const trimmed = goalDeadline.trim()
            const deadline = trimmed ? Date.parse(trimmed) : undefined
            if (trimmed && !Number.isFinite(deadline)) {
              onNote('截止时间格式不正确')
              return
            }
            void window.zhiliao
              .goalSave({
                name: goalName,
                description: goalDesc,
                deadline
              })
              .then((r) => {
                onNote(r.ok ? '已保存目标' : r.error ?? '失败')
                if (r.ok) {
                  setGoalName('')
                  setGoalDesc('')
                  setGoalDeadline('')
                  refresh()
                }
              })
          }}
        >
          新建目标
        </button>
      </div>
      {goals.map((g) => (
        <div className="row" key={g.id}>
          <div className="row-main">
            <div className="row-label">
              {g.name}{' '}
              <span
                className={`pill ${g.status === 'done' ? 'pill--ok' : g.status === 'paused' || g.status === 'abandoned' || g.status === 'waiting' ? 'pill--warn' : ''}`}
              >
                {goalStatusLabel[g.status]}
              </span>
              {g.progress !== undefined ? <span className="pill">{g.progress}%</span> : null}
            </div>
            <div className="row-desc">
              {g.description ? `${g.description.slice(0, 140)} · ` : ''}
              {g.deadline ? `截止 ${new Date(g.deadline).toLocaleString()}` : '无截止时间'}
            </div>
            {(g.reviews ?? []).length ? (
              <div className="row-desc">
                最近复盘：
                {(g.reviews ?? [])
                  .slice(-2)
                  .map((r) => `${new Date(r.ts).toLocaleDateString()} ${r.summary}`)
                  .join('；')}
              </div>
            ) : null}
            {goalReviewId === g.id ? (
              <div className="key-row">
                <input
                  className="input"
                  placeholder="复盘：进展、阻碍、下一步"
                  value={goalReviewText}
                  onChange={(e) => setGoalReviewText(e.target.value)}
                />
                <input
                  className="input input--mini"
                  type="number"
                  min={0}
                  max={100}
                  placeholder="进度 0~100"
                  value={goalReviewProgress}
                  onChange={(e) => setGoalReviewProgress(e.target.value)}
                />
                <button
                  className="btn btn--primary btn--sm"
                  onClick={() => {
                    const text = goalReviewText.trim()
                    if (!text) {
                      onNote('复盘内容不能为空')
                      return
                    }
                    const progress = goalReviewProgress.trim()
                      ? Number(goalReviewProgress)
                      : undefined
                    void window.zhiliao
                      .goalReview(
                        g.id,
                        text,
                        progress !== undefined && Number.isFinite(progress) ? progress : undefined
                      )
                      .then((r) => {
                        onNote(r.ok ? '已记录复盘' : r.error ?? '失败')
                        if (r.ok) {
                          setGoalReviewId(null)
                          setGoalReviewText('')
                          setGoalReviewProgress('')
                        }
                        refresh()
                      })
                  }}
                >
                  保存复盘
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setGoalReviewId(null)
                    setGoalReviewText('')
                    setGoalReviewProgress('')
                  }}
                >
                  取消
                </button>
              </div>
            ) : null}
          </div>
          {g.status === 'paused' || g.status === 'waiting' ? (
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.goalSetStatus(g.id, 'active').then(refresh)}
            >
              恢复
            </button>
          ) : null}
          {g.status === 'active' ? (
            <>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.goalSetStatus(g.id, 'waiting').then(refresh)}
              >
                等待
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.goalSetStatus(g.id, 'paused').then(refresh)}
              >
                暂停
              </button>
            </>
          ) : null}
          {g.status !== 'done' && g.status !== 'abandoned' ? (
            <>
              <button
                className="btn btn--primary btn--sm"
                onClick={() =>
                  void window.zhiliao.goalSetStatus(g.id, 'done').then((r) => {
                    onNote(r.ok ? '目标已完成，相关关注任务已暂停' : '失败')
                    refresh()
                  })
                }
              >
                完成
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.goalSetStatus(g.id, 'abandoned').then((r) => {
                    onNote(r.ok ? '目标已放弃，相关关注任务已暂停' : '失败')
                    refresh()
                  })
                }
              >
                放弃
              </button>
            </>
          ) : (
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.goalSetStatus(g.id, 'active').then(refresh)}
            >
              重新开始
            </button>
          )}
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              setGoalReviewId(g.id)
              setGoalReviewText('')
              setGoalReviewProgress('')
            }}
          >
            复盘
          </button>
          <button
            className="btn btn--danger btn--sm"
            onClick={() =>
              void window.zhiliao.goalDelete(g.id).then(() => {
                refresh()
              })
            }
          >
            删除
          </button>
        </div>
      ))}
      <div className="row">
        <div className="row-main">
          <div className="row-desc">
            关注任务列表与运行记录在「关注任务」页；待确认承诺在收件箱统一处理。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => onNavigate?.('proactive/watches')}
        >
          去关注任务
        </button>
      </div>
    </section>
  )
}

function AutomationPolicySelect({ label, value, onChange }: {
  label: string
  value: Automation['confirmPolicy']
  onChange: (value: Automation['confirmPolicy']) => void
}) {
  return (
    <select
      aria-label={label}
      className="select"
      value={value}
      onChange={(e) => onChange(e.target.value as Automation['confirmPolicy'])}
    >
      <option value="preapproved">按现有授权执行</option>
      <option value="notify">有副作用时请求确认</option>
      <option value="block">仅允许只读工具</option>
    </select>
  )
}

export function AutomationsSettings({ onNote }: ProactiveProps) {
  const [automations, setAutomations] = useState<Automation[]>([])
  const [autoName, setAutoName] = useState('')
  const [autoGoal, setAutoGoal] = useState('')
  const [autoCron, setAutoCron] = useState('0 9 * * *')
  const [autoTools, setAutoTools] = useState('fs_search, web_search')
  const [autoDryRun, setAutoDryRun] = useState(false)
  const [autoPolicy, setAutoPolicy] = useState<Automation['confirmPolicy']>('preapproved')
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState<Record<string, 'run' | 'preview'>>({})

  const refresh = useCallback(() => {
    void window.zhiliao.automationsList().then(setAutomations).catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const run = async (id: string, mode: 'run' | 'preview') => {
    setRunning((current) => ({ ...current, [id]: mode }))
    try {
      const result = await (mode === 'preview'
        ? window.zhiliao.automationPreview(id)
        : window.zhiliao.automationRun(id))
      onNote(result.ok ? `${mode === 'preview' ? '试运行' : '运行'}已结束，结果见任务记录` : result.error ?? '运行失败')
      refresh()
    } catch (err) {
      onNote(err instanceof Error ? err.message : '运行失败')
    } finally {
      setRunning((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const result = await window.zhiliao.automationSave({
        name: autoName,
        goal: autoGoal,
        trigger: { type: 'schedule', cron: autoCron },
        allowTools: autoTools.split(',').map((tool) => tool.trim()).filter(Boolean),
        dryRun: autoDryRun,
        confirmPolicy: autoPolicy
      })
      if (!result.ok) {
        onNote(result.error ?? '自动化保存失败')
        return
      }
      onNote('已保存自动化')
      setAutoName((current) => current === autoName ? '' : current)
      setAutoGoal((current) => current === autoGoal ? '' : current)
      refresh()
    } catch (err) {
      onNote(err instanceof Error ? err.message : '自动化保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="sec">
      <h2>自动化 · {automations.length}</h2>
      <div className="row-desc">普通自动化任务：到点按目标启动 Agent；结果看收件箱 / 任务摘要。</div>
      {automations.map((a) => (
        <div className="row" key={a.id}>
          <div className="row-main">
            <div className="row-label">
              {a.name}{' '}
              <span className={`pill ${a.enabled ? 'pill--ok' : ''}`}>
                {a.enabled ? '启用' : '暂停'}
              </span>
            </div>
            <div className="row-desc">
              {a.goal.slice(0, 80)} · 触发 {a.trigger.type}
              {a.trigger.type === 'schedule' ? ` ${a.trigger.cron}` : ''}
              {a.dryRun ? ' · 试运行模式' : ''}
            </div>
          </div>
          <AutomationPolicySelect
            label={`${a.name}的确认策略`}
            value={a.confirmPolicy ?? 'preapproved'}
            onChange={(confirmPolicy) => {
              void window.zhiliao.automationSave({ ...a, confirmPolicy }).then((r) => {
                if (!r.ok) onNote(r.error ?? '确认策略保存失败')
                refresh()
              })
            }}
          />
          <button
            className="btn btn--ghost btn--sm"
            disabled={!a.enabled || Boolean(running[a.id])}
            onClick={() => void run(a.id, 'run')}
          >
            {running[a.id] === 'run' ? '运行中…' : '立即运行'}
          </button>
          <button
            className="btn btn--ghost btn--sm"
            disabled={!a.enabled || Boolean(running[a.id])}
            onClick={() => void run(a.id, 'preview')}
          >
            {running[a.id] === 'preview' ? '试运行中…' : '试运行'}
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.automationToggle(a.id, !a.enabled).then(refresh)}
          >
            {a.enabled ? '暂停' : '启用'}
          </button>
          <button
            className="btn btn--danger btn--sm"
            onClick={() => void window.zhiliao.automationDelete(a.id).then(refresh)}
          >
            删除
          </button>
        </div>
      ))}
      <details className="set-advanced">
        <summary>新建自动化</summary>
        <div className="key-row">
          <input
            className="input input--mini"
            placeholder="名称"
            aria-label="自动化名称"
            value={autoName}
            onChange={(e) => setAutoName(e.target.value)}
          />
          <input
            className="input"
            placeholder="自动化目标，例如：每天整理下载目录里的发票"
            aria-label="自动化目标"
            value={autoGoal}
            onChange={(e) => setAutoGoal(e.target.value)}
          />
          <input
            className="input input--mini"
            placeholder="分 时 日 月 周"
            aria-label="定时表达式，分、时、日、月、周"
            value={autoCron}
            onChange={(e) => setAutoCron(e.target.value)}
          />
          <input
            className="input input--mini"
            placeholder="允许工具（逗号分隔，留空禁用）"
            aria-label="允许工具，逗号分隔"
            value={autoTools}
            onChange={(e) => setAutoTools(e.target.value)}
          />
          <AutomationPolicySelect label="新自动化的确认策略" value={autoPolicy} onChange={setAutoPolicy} />
          <label className="row-desc">
            <input
              type="checkbox"
              checked={autoDryRun}
              onChange={(e) => setAutoDryRun(e.target.checked)}
            />{' '}
            试运行
          </label>
          <button
            className="btn btn--primary btn--sm"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? '保存中…' : '新建自动化'}
          </button>
        </div>
      </details>
    </section>
  )
}

const POLICY_TEMPLATE = {
  name: '新规则',
  enabled: true,
  priority: 10,
  match: {},
  action: { autonomy: 'notify' }
}

export function PoliciesSettings({ onNote }: ProactiveProps) {
  const [policies, setPolicies] = useState<ProactivePolicyRule[]>([])
  const [policyEditingId, setPolicyEditingId] = useState<string | null>(null)
  const [policyDraft, setPolicyDraft] = useState('')

  const refresh = useCallback(() => {
    void window.zhiliao.policyList().then(setPolicies).catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const newPolicyDraft = (): void => {
    setPolicyEditingId(null)
    setPolicyDraft(JSON.stringify(POLICY_TEMPLATE, null, 2))
  }
  const editPolicyDraft = (rule: ProactivePolicyRule): void => {
    setPolicyEditingId(rule.id)
    setPolicyDraft(
      JSON.stringify(
        {
          name: rule.name,
          enabled: rule.enabled,
          priority: rule.priority,
          match: rule.match,
          action: rule.action
        },
        null,
        2
      )
    )
  }
  const savePolicyDraft = (): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(policyDraft)
    } catch {
      onNote('规则 JSON 格式不正确')
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      onNote('规则必须是一个 JSON 对象')
      return
    }
    const input = parsed as Record<string, unknown>
    if (policyEditingId) input['id'] = policyEditingId
    void window.zhiliao.policySave(input).then((r) => {
      onNote(r.ok ? '已保存主动规则' : r.error ?? '保存失败')
      if (r.ok) {
        setPolicyEditingId(null)
        setPolicyDraft('')
        refresh()
      }
    })
  }

  return (
    <section className="sec">
      <h2>主动规则 · {policies.length}</h2>
      <div className="row-desc">
        规则按优先级从高到低匹配任务 / 触发方式 / 来源 / 身份，可禁止触发、自动接受推断承诺、设置自治级别、提醒方式、每日上限、可打扰时间窗和审批要求；规则变更会通知受影响的任务。
      </div>
      <div className="row-actions">
        <button className="btn btn--ghost btn--sm" onClick={newPolicyDraft}>
          新建规则
        </button>
        {policyDraft ? (
          <>
            <button className="btn btn--primary btn--sm" onClick={savePolicyDraft}>
              {policyEditingId ? '保存修改' : '保存规则'}
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => {
                setPolicyEditingId(null)
                setPolicyDraft('')
              }}
            >
              取消
            </button>
          </>
        ) : null}
      </div>
      {policyDraft ? (
        <textarea
          className="input"
          rows={9}
          value={policyDraft}
          onChange={(e) => setPolicyDraft(e.target.value)}
          placeholder='{"name":"周末不打扰","enabled":true,"priority":10,"match":{"triggerType":"interval"},"action":{"disturbHours":{"from":"09:00","to":"18:00","days":[1,2,3,4,5]}}}'
        />
      ) : null}
      {policies.length === 0 ? (
        <div className="row-desc">还没有规则。没有规则时所有任务按自身配置运行。</div>
      ) : (
        policies.map((r) => (
          <div className="row" key={r.id}>
            <div className="row-main">
              <div className="row-label">
                {r.name}{' '}
                <span className={`pill ${r.enabled ? 'pill--ok' : ''}`}>
                  {r.enabled ? '启用' : '停用'}
                </span>
                <span className="pill">优先级 {r.priority}</span>
              </div>
              <div className="row-desc">
                匹配 {JSON.stringify(r.match)} · 动作 {JSON.stringify(r.action)}
              </div>
            </div>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.policyToggle(r.id, !r.enabled).then(refresh)}
            >
              {r.enabled ? '停用' : '启用'}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => editPolicyDraft(r)}>
              编辑
            </button>
            <button
              className="btn btn--danger btn--sm"
              onClick={() =>
                void window.zhiliao.policyDelete(r.id).then((res) => {
                  onNote(res.ok ? '已删除规则' : res.error ?? '失败')
                  refresh()
                })
              }
            >
              删除
            </button>
          </div>
        ))
      )}
    </section>
  )
}

export function MetricsSettings({ onNavigate }: ProactiveProps) {
  const [metrics, setMetrics] = useState<ProactiveMetrics | null>(null)
  const [metricsDays, setMetricsDays] = useState(7)

  useEffect(() => {
    void window.zhiliao.proactiveMetrics(metricsDays).then(setMetrics).catch(() => undefined)
  }, [metricsDays])

  return (
    <section className="sec">
      <h2>主动指标</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">统计范围</div>
          <div className="row-desc">
            有用率、忽略率、自动暂停率、补跑成功率、提醒到处理的时长与每个任务的每日打扰次数
          </div>
        </div>
        <select
          className="select"
          value={metricsDays}
          onChange={(e) => setMetricsDays(Number(e.target.value))}
        >
          <option value={7}>最近 7 天</option>
          <option value={30}>最近 30 天</option>
          <option value={90}>最近 90 天</option>
        </select>
      </div>
      {metrics ? (
        <>
          <div className="row-desc">
            提醒 {metrics.notifications} 条（立即 {metrics.immediate} / 摘要 {metrics.queued} / 候选{' '}
            {metrics.candidates}）· 有用 {metrics.useful} / 没用 {metrics.notUseful}（有用率{' '}
            {Math.round(metrics.usefulRate * 100)}%）· 忽略 {metrics.dismissed}（忽略率{' '}
            {Math.round(metrics.ignoreRate * 100)}%）· 自动暂停 {metrics.autoPaused}/
            {metrics.watched}（{Math.round(metrics.autoPauseRate * 100)}%）· 补跑{' '}
            {metrics.catchUpSuccess}/{metrics.catchUpRuns}（
            {Math.round(metrics.catchUpSuccessRate * 100)}%）
            {metrics.avgResponseMs !== undefined
              ? ` · 平均处理 ${Math.round(metrics.avgResponseMs / 1000)} 秒`
              : ''}
          </div>
          {metrics.perWatch.map((m) => (
            <div className="row-desc" key={m.watchId}>
              {m.name}：有用 {m.useful} / 没用 {m.notUseful} · 平均每日立即提醒{' '}
              {m.immediatePerDay} 次 · 进摘要 {m.queued} · {m.autoPaused ? '已自动暂停' : '运行中'}
            </div>
          ))}
        </>
      ) : (
        <div className="row-desc">正在汇总指标…</div>
      )}
      <div className="row">
        <div className="row-main">
          <div className="row-label">任务运行记录</div>
          <div className="row-desc">任务状态、摘要、产物、回滚与导出统一在「任务记录与回滚」里查看。</div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => onNavigate?.('system/tasks')}
        >
          查看任务记录
        </button>
      </div>
    </section>
  )
}
