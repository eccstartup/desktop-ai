import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Permissions, Settings, Stats } from '../../../../shared/types'
import type { AgentTask, PreferenceRule, ReviewCandidate } from '../../../../shared/agent'
import type {
  SupervisorStatusView,
  UpdateCheckResult,
  UpdateDownloadResult,
  UpdateProgressEvent
} from '../../../../shared/update'
import { EvidenceHistory } from '../EvidenceHistory'
import { RecordsDrawer } from './RecordsDrawer'
import { DrawerPager, DrawerSearch } from './controls'

interface SystemProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

export function PermissionsSettings({ onNote, guided = false }: SystemProps & { guided?: boolean }) {
  const [perms, setPerms] = useState<Permissions | null>(null)
  const [diag, setDiag] = useState<{ trusted: boolean; via: string; length: number } | null>(null)
  const [screenDiag, setScreenDiag] = useState<{
    status: string
    ok: boolean
    size: string
    method: string
  } | null>(null)
  const [autoDiag, setAutoDiag] = useState<{ ok: boolean; error?: string } | null>(null)

  const refresh = useCallback(() => {
    void window.zhiliao.permissions().then(setPerms).catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const runDiag = useCallback(async () => {
    const r = await window.zhiliao.diagnoseSelection()
    setDiag(r)
    const map: Record<string, string> = {
      ax: '辅助功能直读',
      cgevent: '⌘C（CGEvent）',
      applescript: '⌘C（System Events）',
      clipboard: '剪贴板里的旧内容',
      none: '什么都没读到'
    }
    onNote(
      `${r.trusted ? '辅助功能已授权' : '辅助功能未授权'} · ${map[r.via] ?? r.via} · ${r.length} 字`
    )
  }, [onNote])

  const runScreenDiag = useCallback(async () => {
    const r = await window.zhiliao.diagnoseScreen()
    setScreenDiag(r)
    onNote(
      r.ok
        ? `屏幕录制已可用：${r.method} 抓到 ${r.size} 的画面`
        : `暂时抓不到画面（${r.method}）。请检查系统设置里「知了」的屏幕录制权限，再回来试一次。`
    )
  }, [onNote])

  const runAutomationTest = useCallback(async () => {
    const r = await window.zhiliao.agentAutomation()
    setAutoDiag(r)
    onNote(r.ok ? '自动化已可用，可以执行操作计划了' : `自动化还不可用：${r.error ?? '未知原因'}`)
  }, [onNote])

  const permRow = (
    label: string,
    ok: boolean,
    detail: string,
    action: () => void,
    actionLabel = '去设置'
  ) => (
    <div className="row">
      <div className="row-main">
        <div className="row-label">
          {label}
          <span className={`pill ${ok ? 'pill--ok' : 'pill--warn'}`}>
            {ok ? '已授权' : '未授权'}
          </span>
        </div>
        <div className="row-desc">{detail}</div>
      </div>
      <button className="btn btn--ghost btn--sm" onClick={action}>
        {actionLabel}
      </button>
    </div>
  )

  return (
    <section className={guided ? 'setup-permissions' : 'sec'}>
      {!guided && <h2>权限</h2>}
      {!perms && <p className="row-desc" role="status">正在读取授权状态…</p>}
      {perms &&
        permRow(
          '辅助功能',
          perms.accessibility,
          '划词提问、读取界面和代你点击时使用。打开系统设置后，为「知了」开启权限。',
          () => {
            if (perms.accessibility) {
              void window.zhiliao.openPermission('accessibility')
              return
            }
            void window.zhiliao.requestAccessibility().then((granted) => {
              if (granted) refresh()
              else void window.zhiliao.openPermission('accessibility')
            }).catch(() => onNote('无法请求辅助功能权限，请在系统设置里检查'))
          },
          perms.accessibility ? '系统设置' : '去授权'
        )}
      {perms &&
        permRow(
          '屏幕录制',
          screenDiag ? screenDiag.ok : perms.screen === 'granted',
          '在截图提问或让知了看屏幕时使用。系统状态不确定时，可以展开下方自检。',
          () => void window.zhiliao.openPermission('screen'),
          '打开系统设置'
        )}
      {perms &&
        permRow(
          '麦克风',
          perms.microphone === 'granted',
          '在语音提问或通话时使用。',
          () => {
            if (perms.microphone === 'granted') {
              void window.zhiliao.openPermission('microphone')
              return
            }
            void window.zhiliao.requestMic().then((granted) => {
              if (granted) refresh()
              else void window.zhiliao.openPermission('microphone')
            }).catch(() => onNote('无法请求麦克风权限，请在系统设置里检查'))
          },
          perms.microphone === 'granted' ? '系统设置' : '请求授权'
        )}
      <details className="set-advanced">
        <summary>权限自检与重启</summary>
      <div className="row">
        <div className="row-main">
          <div className="row-label">
            屏幕录制自检
            {screenDiag && (
              <span className={`pill ${screenDiag.ok ? 'pill--ok' : 'pill--warn'}`}>
                {screenDiag.ok ? `能抓到 ${screenDiag.size}` : `抓不到 · ${screenDiag.method}`}
              </span>
            )}
          </div>
          <div className="row-desc">它真的去抓一张小图，抓得到才算能用</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void runScreenDiag()}>
          抓一张试试
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">
            选词自检
            {diag && (
              <span className={`pill ${diag.length > 0 ? 'pill--ok' : 'pill--warn'}`}>
                {diag.length > 0 ? `${diag.length} 字` : '没读到'}
              </span>
            )}
          </div>
          <div className="row-desc">先在任何应用里选中一段字，再点这里，看走的是哪条通道</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void runDiag()}>
          测一下
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">
            自动化（控制其他应用）
            {autoDiag && (
              <span className={`pill ${autoDiag.ok ? 'pill--ok' : 'pill--warn'}`}>
                {autoDiag.ok ? '已可用' : '未授权'}
              </span>
            )}
          </div>
          <div className="row-desc">执行「操作计划」时要用；第一次执行会弹「知了 想要控制 System Events」</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void runAutomationTest()}>
          测一下
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">重新读取授权</div>
          <div className="row-desc">授权后若仍无法使用辅助功能或截图，可重启知了再试。</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.relaunch()}>
          重启知了
        </button>
      </div>
      </details>
    </section>
  )
}

const TASK_PAGE_SIZE = 12
const REVIEW_PAGE_SIZE = 12

export function TasksSettings({ onNote }: SystemProps) {
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [preferences, setPreferences] = useState<PreferenceRule[]>([])
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'tasks' | 'reviews'>('tasks')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [taskHistory, setTaskHistory] = useState<{ taskId: string; evidenceId?: string } | null>(
    null
  )

  const refresh = useCallback(() => {
    void Promise.all([
      window.zhiliao.agentStoredTasks(),
      window.zhiliao.reviewCandidates(),
      window.zhiliao.preferenceRules()
    ])
      .then(([list, candidates, rules]) => {
        setTasks(list)
        setReviews(candidates)
        setPreferences(rules)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const q = query.trim().toLowerCase()
  const filteredTasks = useMemo(
    () =>
      q
        ? tasks.filter((t) =>
            `${t.goal} ${t.status} ${t.summary ?? ''}`.toLowerCase().includes(q)
          )
        : tasks,
    [tasks, q]
  )
  const filteredReviews = useMemo(
    () =>
      q ? reviews.filter((r) => `${r.goal} ${r.lesson}`.toLowerCase().includes(q)) : reviews,
    [reviews, q]
  )
  useEffect(() => {
    setPage(0)
  }, [query, tab])
  const list = tab === 'tasks' ? filteredTasks : filteredReviews
  const pageSize = tab === 'tasks' ? TASK_PAGE_SIZE : REVIEW_PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(list.length / pageSize))

  const inlineTasks = useMemo(() => {
    const byId = new Map<string, AgentTask>()
    for (const t of tasks) {
      if (t.status !== 'done') byId.set(t.id, t)
    }
    for (const t of tasks.slice(0, 3)) byId.set(t.id, t)
    return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }, [tasks])

  const taskActions = (t: AgentTask, inDrawer = false) => (
    <>
      {t.status !== 'done' && (
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            void window.zhiliao.agentResume(t.id).then((r) => {
              onNote(r.taskId ? '已从检查点恢复任务' : r.error ?? '恢复失败')
              refresh()
            })
          }
        >
          恢复
        </button>
      )}
      {t.lastEvidenceId && (
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => setTaskHistory({ taskId: t.id, evidenceId: t.lastEvidenceId })}
        >
          视觉历史
        </button>
      )}
      {(t.artifacts?.length ?? 0) > 0 && (
        <button
          className={`btn ${inDrawer ? 'btn--ghost' : 'btn--ghost'} btn--sm`}
          onClick={() =>
            void window.zhiliao.agentRollback(t.id).then((r) => {
              onNote(r.ok ? `已回滚 ${r.restored} 项文件改动` : r.error ?? '回滚失败')
              refresh()
            })
          }
        >
          回滚文件
        </button>
      )}
      <button
        className="btn btn--ghost btn--sm"
        onClick={() =>
          void window.zhiliao.agentExportTask(t.id).then((r) => {
            if (r.ok && r.json) {
              void window.zhiliao.copy(r.json).then(() => onNote('任务诊断 JSON 已复制到剪贴板'))
            } else onNote(r.error ?? '导出失败')
          })
        }
      >
        导出 JSON
      </button>
      <button
        className="btn btn--ghost btn--sm"
        onClick={() =>
          void window.zhiliao.agentExportTask(t.id).then((r) => {
            if (r.ok && r.markdown) {
              void window.zhiliao.copy(r.markdown).then(() => onNote('任务 Markdown 已复制到剪贴板'))
            } else onNote(r.error ?? '导出失败')
          })
        }
      >
        导出 MD
      </button>
    </>
  )

  return (
    <>
      <section className="sec">
        <h2>任务记录与回滚</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">最近任务 · {tasks.length}</div>
            <div className="row-desc">
              每次任务的状态、摘要与产物；未完成的可恢复，文件改动可回滚。这里只显示未结束任务和最近 3 条，完整列表在抽屉里。
            </div>
          </div>
          <button
            className="btn btn--danger btn--sm"
            onClick={() =>
              void window.zhiliao.agentStopAll().then((r) => {
                onNote(`已停止 ${r.stopped.length} 个任务`)
                refresh()
              })
            }
          >
            全部停止
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)}>
            查看全部任务
          </button>
        </div>
        {!loaded ? (
          <div className="row-desc">正在读取任务记录…</div>
        ) : inlineTasks.length === 0 ? (
          <div className="row-desc">还没有任务记录。</div>
        ) : (
          inlineTasks.map((t) => (
            <div className="row" key={t.id}>
              <div className="row-main">
                <div className="row-label">
                  {t.goal.slice(0, 60)}{' '}
                  <span
                    className={`pill ${t.status === 'done' ? 'pill--ok' : t.status === 'failed' ? 'pill--warn' : ''}`}
                  >
                    {t.status}
                  </span>
                </div>
                <div className="row-desc">
                  {new Date(t.updatedAt).toLocaleString()} · {t.usage.toolCalls} 次工具 ·{' '}
                  {(t.summary ?? '').slice(0, 90)}
                </div>
              </div>
              {taskActions(t)}
            </div>
          ))
        )}
        <div className="row">
          <div className="row-main">
            <div className="row-label">复盘候选 · {reviews.length}</div>
            <div className="row-desc">
              待确认的经验教训；采纳后写入教训记忆，忽略后不再提示。在抽屉里处理。
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              setTab('reviews')
              setOpen(true)
            }}
          >
            查看复盘候选
          </button>
        </div>
      </section>

      <RecordsDrawer
        open={open}
        title="任务记录与复盘"
        subtitle={`任务 ${tasks.length} 条 · 复盘候选 ${reviews.length} 条`}
        onClose={() => setOpen(false)}
        tabs={
          <>
            <button
              className={`records-tab ${tab === 'tasks' ? 'records-tab--on' : ''}`}
              onClick={() => setTab('tasks')}
            >
              任务记录 · {tasks.length}
            </button>
            <button
              className={`records-tab ${tab === 'reviews' ? 'records-tab--on' : ''}`}
              onClick={() => setTab('reviews')}
            >
              复盘候选 · {reviews.length}
            </button>
          </>
        }
      >
        <div className="records-toolbar">
          <DrawerSearch value={query} onChange={setQuery} placeholder="搜索目标、状态或摘要…" />
        </div>
        {!loaded ? (
          <div className="records-empty">正在读取记录…</div>
        ) : list.length === 0 ? (
          <div className="records-empty">
            {tab === 'tasks'
              ? tasks.length
                ? '没有匹配的任务。'
                : '还没有任务记录。'
              : reviews.length
                ? '没有匹配的复盘候选。'
                : '还没有复盘候选。'}
          </div>
        ) : (
          <>
            <DrawerPager page={page} pageCount={pageCount} total={list.length} onPage={setPage} />
            {tab === 'tasks'
              ? filteredTasks
                  .slice(page * TASK_PAGE_SIZE, (page + 1) * TASK_PAGE_SIZE)
                  .map((t) => (
                    <div className="row" key={t.id}>
                      <div className="row-main">
                        <div className="row-label">
                          {t.goal.slice(0, 60)}{' '}
                          <span
                            className={`pill ${t.status === 'done' ? 'pill--ok' : t.status === 'failed' ? 'pill--warn' : ''}`}
                          >
                            {t.status}
                          </span>
                        </div>
                        <div className="row-desc">
                          {new Date(t.updatedAt).toLocaleString()} · {t.usage.toolCalls} 次工具 ·{' '}
                          {(t.summary ?? '').slice(0, 120)}
                          {(t.artifacts?.length ?? 0) > 0
                            ? ` · 产物：${(t.artifacts ?? []).join(', ')}`
                            : ''}
                        </div>
                      </div>
                      {taskActions(t, true)}
                    </div>
                  ))
              : filteredReviews
                  .slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE)
                  .map((r) => (
                    <div className="row" key={r.id}>
                      <div className="row-main">
                        <div className="row-label">
                          复盘候选：{r.goal.slice(0, 60)}{' '}
                          <span className="pill pill--warn">{r.kind === 'preference' ? '偏好候选' : '待确认'}</span>
                        </div>
                        <div className="row-desc">{r.lesson.slice(0, 240)}</div>
                      </div>
                      <button
                        className="btn btn--primary btn--sm"
                        onClick={() =>
                          void window.zhiliao.reviewAcceptCandidate(r.id).then((res) => {
                            onNote(
                              res.ok
                                ? r.kind === 'preference'
                                  ? '已确认并写入可撤销的长期规则'
                                  : '已写入教训记忆'
                                : res.error ?? '保存失败'
                            )
                            refresh()
                          })
                        }
                      >
                        采纳
                      </button>
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() =>
                          void window.zhiliao.reviewDismissCandidate(r.id).then(refresh)
                        }
                      >
                        忽略
                      </button>
                    </div>
                  ))}
          </>
        )}
        {tab === 'reviews' && preferences.length > 0 ? (
          <div className="records-section">
            <div className="row-label">已确认的长期规则 · {preferences.length}</div>
            <div className="row-desc">
              只来自用户确认的偏好候选；当前生效，可撤销，旧版本与来源保留在规则历史中。
            </div>
            {preferences.map((rule) => (
              <div className="row" key={rule.id}>
                <div className="row-main">
                  <div className="row-label">{rule.text.slice(0, 160)}</div>
                  <div className="row-desc">
                    v{rule.version} · {rule.scope === 'global' ? '全局' : '仅该身份'} · 来源任务：
                    {rule.sourceTaskIds.join('、') || '未记录'} · 历史 {rule.history.length} 版
                  </div>
                </div>
                <button
                  className="btn btn--danger btn--sm"
                  onClick={() =>
                    void window.zhiliao.preferenceRevoke(rule.id).then((res) => {
                      onNote(res.ok ? '已撤销该规则，旧版本保留' : res.error ?? '撤销失败')
                      refresh()
                    })
                  }
                >
                  撤销
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div className="row-actions records-footer-actions">
          <button
            className="btn btn--danger btn--sm"
            onClick={() =>
              void window.zhiliao.agentStopAll().then((r) => {
                onNote(`已停止 ${r.stopped.length} 个任务`)
                refresh()
              })
            }
          >
            全部停止
          </button>
        </div>
      </RecordsDrawer>

      {taskHistory && (
        <EvidenceHistory
          taskId={taskHistory.taskId}
          initialEvidenceId={taskHistory.evidenceId}
          onClose={() => setTaskHistory(null)}
        />
      )}
    </>
  )
}

function money(usd: number): string {
  return `¥${(usd * 7.2).toFixed(usd * 7.2 < 1 ? 3 : 2)}`
}

export function UsageSettings() {
  const [stats, setStats] = useState<Stats | null>(null)

  useEffect(() => {
    void window.zhiliao.stats().then(setStats).catch(() => undefined)
    const onFocus = (): void => {
      void window.zhiliao.stats().then(setStats).catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  return (
    <section className="sec">
      <h2>用量与花费</h2>
      <div className="stat-grid">
        <div className="stat">
          <span>今天</span>
          <strong>{stats ? money(stats.today.costUsd) : '—'}</strong>
          <em>{stats?.today.count ?? 0} 次</em>
        </div>
        <div className="stat">
          <span>本月</span>
          <strong>{stats ? money(stats.month.costUsd) : '—'}</strong>
          <em>{stats?.month.count ?? 0} 次</em>
        </div>
        <div className="stat">
          <span>累计</span>
          <strong>{stats ? money(stats.total.costUsd) : '—'}</strong>
          <em>{stats?.total.count ?? 0} 次</em>
        </div>
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-desc">
            按模型配置里的价格估算；默认 deepseek-flash 高峰时段（UTC 01–04、06–10 工作日）价格翻倍。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.openExternal('https://platform.deepseek.com/')}
        >
          去控制台
        </button>
      </div>
    </section>
  )
}

export function DataSettings({ onNote }: SystemProps) {
  return (
    <section className="sec sec--danger">
      <h2>数据</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">清空追问历史</div>
          <div className="row-desc">只删除本机记录，不影响 DeepSeek 账户</div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={async () => {
            if (!window.confirm('确定清空追问历史？此操作无法恢复。')) return
            await window.zhiliao.clearHistory()
            onNote('历史已清空')
          }}
        >
          清空
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">退出知了</div>
          <div className="row-desc">退出后快捷键和常驻小球都会消失</div>
        </div>
        <button className="btn btn--danger btn--sm" onClick={() => void window.zhiliao.quit()}>
          退出
        </button>
      </div>
    </section>
  )
}

export function UpdateSettings({ onNote }: SystemProps) {
  const [version, setVersion] = useState(__APP_VERSION__)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<UpdateCheckResult | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null)
  const [downloaded, setDownloaded] = useState<UpdateDownloadResult | null>(null)
  const [supervisor, setSupervisor] = useState<SupervisorStatusView | null>(null)

  useEffect(() => {
    void window.zhiliao.appVersion().then(setVersion).catch(() => undefined)
    const loadSupervisor = (): void => {
      void window.zhiliao
        .supervisorStatus()
        .then(setSupervisor)
        .catch(() => undefined)
    }
    loadSupervisor()
    const timer = window.setInterval(loadSupervisor, 10_000)
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'update:progress') setProgress(evt.progress)
    })
    return () => {
      window.clearInterval(timer)
      off()
    }
  }, [])

  const check = async (): Promise<UpdateCheckResult> => {
    setChecking(true)
    setProgress(null)
    try {
      const r = await window.zhiliao.checkForUpdates()
      setResult(r)
      if (!r.ok) onNote(r.error ?? '检查更新失败')
      else if (r.hasUpdate) onNote(`发现新版本 ${r.latestVersion}`)
      else onNote('已是最新版本')
      return r
    } finally {
      setChecking(false)
    }
  }

  const download = async (): Promise<UpdateDownloadResult | null> => {
    setDownloading(true)
    setDownloaded(null)
    setProgress(null)
    try {
      const r = await window.zhiliao.downloadUpdate()
      if (!r.ok) {
        onNote(r.error ?? '下载失败')
        return null
      }
      setDownloaded(r)
      onNote(`安装包已下载：${r.name ?? ''}`)
      return r
    } finally {
      setDownloading(false)
    }
  }

  const upgrade = async (): Promise<void> => {
    let current = result
    if (!current || !current.hasUpdate) current = await check()
    if (!current?.ok || !current.hasUpdate) return
    if (!current.asset) {
      if (current.releaseUrl) await window.zhiliao.openExternal(current.releaseUrl)
      return
    }
    const info = await download()
    if (!info?.ok) return
    const opened = await window.zhiliao.installUpdate()
    if (!opened.ok) {
      onNote(opened.error ?? (opened.delegated ? '独立更新器没有完成安装' : '打开安装包失败'))
      return
    }
    if (opened.delegated) {
      onNote(opened.message ?? '已交给独立更新器安装；监督者验证并切换版本后会重新启动知了')
      return
    }
    onNote('安装包已打开，把知了拖进「应用程序」覆盖后重启即可')
  }

  const pct = progress?.percent
  const progressText =
    progress?.phase === 'download'
      ? pct !== undefined
        ? `正在下载 ${progress.name ?? ''} · ${pct}%`
        : `正在下载 ${progress.name ?? ''}…`
      : progress?.phase === 'verify'
        ? '正在校验安装包…'
        : progress?.phase === 'done'
          ? '下载完成'
          : progress?.phase === 'error'
            ? `下载失败：${progress.error ?? ''}`
            : ''

  return (
    <section className="sec">
      <h2>软件更新</h2>
      {supervisor && supervisor.installed ? (
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              外部版本监督者
              <span className="pill">已启用</span>
            </div>
            <div className="row-desc">
              {supervisor.current
                ? `当前运行版本槽：v${supervisor.current.version}（${supervisor.current.id}）`
                : '当前版本尚未登记到监督者'}
              {supervisor.stable
                ? `；上一稳定版本：v${supervisor.stable.version}`
                : '；还没有上一稳定版本'}
              {supervisor.candidate
                ? `；候选：v${supervisor.candidate.version}（${supervisor.candidate.status ?? '待确认'}）`
                : '；没有候选更新'}
              {supervisor.lastRollbackReason
                ? `；最近回退原因：${supervisor.lastRollbackReason}`
                : ''}
              {supervisor.quarantined.length
                ? `；已隔离候选：${supervisor.quarantined.map((item) => `v${item.version}`).join('、')}`
                : ''}
            </div>
            <div className="row-desc">
              更新由独立更新器下载、校验签名并安装到单独版本槽；新版本完成启动握手与观察期后由监督者激活，失败时回到上一稳定版本。界面不能决定激活或回滚。
            </div>
          </div>
        </div>
      ) : null}
      <div className="row">
        <div className="row-main">
          <div className="row-label">
            当前版本
            <span className="pill">v{version}</span>
          </div>
          <div className="row-desc">
            从 GitHub Releases 检查最新版本；升级会下载安装包并在 Finder 中打开 DMG，覆盖后重启知了即可。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          disabled={checking || downloading}
          onClick={() => void check()}
        >
          {checking ? '检查中…' : '检查更新'}
        </button>
      </div>
      {result ? (
        <div className="update-result">
          {!result.ok ? (
            <div className="config-error">{result.error ?? '检查更新失败'}</div>
          ) : result.hasUpdate ? (
            <>
              <div className="row-label">
                <span className="pill pill--warn">发现新版本</span>
                v{result.latestVersion}
              </div>
              <div className="row-desc">
                {result.publishedAt
                  ? `发布于 ${new Date(result.publishedAt).toLocaleString('zh-CN')}`
                  : ''}
                {result.asset ? ` · 安装包 ${result.asset.name}` : ' · 没有可下载的安装包'}
              </div>
              {result.notes ? (
                <details className="set-advanced">
                  <summary>查看更新说明</summary>
                  <pre className="update-notes">{result.notes}</pre>
                </details>
              ) : null}
              <div className="row-actions">
                <button
                  className="btn btn--primary btn--sm"
                  disabled={downloading}
                  onClick={() => void upgrade()}
                >
                  {downloading ? '下载中…' : '下载并升级'}
                </button>
                {result.asset ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={downloading}
                    onClick={() => void download()}
                  >
                    只下载安装包
                  </button>
                ) : null}
                {result.releaseUrl ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void window.zhiliao.openExternal(result.releaseUrl!)}
                  >
                    打开发布页
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <div className="row-desc">
              已是最新版本（v{result.currentVersion}）。如果刚发布，GitHub 的更新可能有几分钟延迟。
            </div>
          )}
        </div>
      ) : null}
      {progressText ? (
        <div className="update-progress">
          <div className="row-desc">{progressText}</div>
          {progress?.phase === 'download' && pct !== undefined ? (
            <div className="update-progress-bar">
              <span style={{ width: `${pct}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      {downloaded?.ok && downloaded.path ? (
        <div className="row-desc">
          已下载到：{downloaded.path}
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.installUpdate()}
          >
            打开安装包
          </button>
        </div>
      ) : null}
    </section>
  )
}
