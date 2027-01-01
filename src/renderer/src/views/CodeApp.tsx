import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import type { AppEvent } from '../../../shared/api'
import type {
  CodeFileStatus,
  CodeGitActionResult,
  CodeIntentMode,
  CodeOpenInput,
  CodeProjectSummary,
  CodeRunView,
  CodeSessionView,
  CodeStateView,
  TrustedRepoRecord
} from '../../../shared/code'
import { CodeBlocker } from '../components/code/CodeBlocker'
import { CodeBottomPanel } from '../components/code/CodeBottomPanel'
import { CodeChat } from '../components/code/CodeChat'
import { CodeEditor, type EditorTab } from '../components/code/CodeEditor'
import { CodeFileTree } from '../components/code/CodeFileTree'
import { CodeGitPanel, type GitActionPayload } from '../components/code/CodeGitPanel'
import { CodeProjectManager } from '../components/code/CodeProjectManager'
import { CodeQuickOpen } from '../components/code/CodeQuickOpen'
import { CodeTopBar } from '../components/code/CodeTopBar'
import {
  basename,
  errorText,
  fileStatusInState,
  isTerminalTaskStatus,
  upsertRun
} from '../components/code/helpers'

const EMPTY_MESSAGES: CodeSessionView['messages'] = []
const EMPTY_RUNS: CodeRunView[] = []

/**
 * codeTakeOpen 是一次性消费：StrictMode 下 effect 会执行两遍，
 * 用模块级 promise 缓存保证窗口只取一次打开参数。
 */
let openInputPromise: Promise<CodeOpenInput | null> | null = null
function takeOpenOnce(): Promise<CodeOpenInput | null> {
  if (!openInputPromise) {
    openInputPromise = window.zhiliao.codeTakeOpen().catch(() => null)
  }
  return openInputPromise
}

export function CodeApp() {
  const [state, setState] = useState<CodeStateView | null>(null)
  const [loading, setLoading] = useState(true)
  const [root, setRoot] = useState<string | undefined>(undefined)
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [goal, setGoal] = useState<string | undefined>(undefined)
  const [mode, setMode] = useState<CodeIntentMode | undefined>(undefined)
  const [agentId, setAgentId] = useState<string | undefined>(undefined)
  const [centerTab, setCenterTab] = useState<'files' | 'git'>('files')
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [projectKey, setProjectKey] = useState(0)
  const [chatCollapsed, setChatCollapsed] = useState(false)
  const [windowMaximized, setWindowMaximized] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; kind: 'info' | 'error' } | null>(null)
  const [projects, setProjects] = useState<CodeProjectSummary[]>([])
  const [trustedRepos, setTrustedRepos] = useState<TrustedRepoRecord[]>([])
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [projectManagerOpen, setProjectManagerOpen] = useState(false)
  const [managerBusy, setManagerBusy] = useState<string | null>(null)
  const [quickOpen, setQuickOpen] = useState(false)
  const [explorerCollapsed, setExplorerCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('zhiliao.code.explorerCollapsed') === '1'
    } catch {
      return false
    }
  })
  const [treeWidth, setTreeWidth] = useState(() => {
    try {
      const stored = Number(window.localStorage.getItem('zhiliao.code.treeWidth'))
      return stored >= 200 && stored <= 440 ? stored : 264
    } catch {
      return 264
    }
  })

  const rootRef = useRef(root)
  rootRef.current = root
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const goalRef = useRef(goal)
  goalRef.current = goal
  const modeRef = useRef(mode)
  modeRef.current = mode
  const agentIdRef = useRef(agentId)
  agentIdRef.current = agentId
  const stateRef = useRef(state)
  stateRef.current = state
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activePathRef = useRef(activePath)
  activePathRef.current = activePath

  const seqRef = useRef(0)
  const refreshTimerRef = useRef<number | null>(null)
  const syncPendingRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)
  const treeWidthRef = useRef(treeWidth)
  treeWidthRef.current = treeWidth
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null)

  const notify = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setNotice({ text, kind })
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(
      () => setNotice(null),
      kind === 'error' ? 6500 : 3500
    )
  }, [])

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true)
    try {
      const view = await window.zhiliao.codeProjects()
      if (view.ok) {
        setProjects(view.projects)
        setTrustedRepos(view.trustedRepos)
      } else if (view.error) {
        notify(`读取项目列表失败：${view.error}`, 'error')
      }
    } catch (err) {
      notify(`读取项目列表失败：${errorText(err)}`, 'error')
    } finally {
      setProjectsLoading(false)
    }
  }, [notify])

  const openProjectManager = useCallback(() => {
    setProjectManagerOpen(true)
    void loadProjects()
  }, [loadProjects])

  const applyRun = useCallback((run: CodeRunView) => {
    setState((prev) => (prev ? { ...prev, runs: upsertRun(prev.runs, run) } : prev))
  }, [])

  const refreshDiffForTab = useCallback(
    async (targetRoot: string, path: string, status?: CodeFileStatus) => {
      setTabs((prev) => prev.map((tab) => (tab.path === path ? { ...tab, diff: { loading: true } } : tab)))
      try {
        const view = await window.zhiliao.codeDiff({
          root: targetRoot,
          path,
          untracked: status === 'untracked' ? true : undefined
        })
        setTabs((prev) =>
          prev.map((tab) =>
            tab.path === path
              ? {
                  ...tab,
                  diff: {
                    loading: false,
                    text: view.text,
                    truncated: view.truncated,
                    error: view.ok ? view.error : view.error ?? '无法生成差异'
                  }
                }
              : tab
          )
        )
      } catch (err) {
        setTabs((prev) =>
          prev.map((tab) =>
            tab.path === path ? { ...tab, diff: { loading: false, error: errorText(err) } } : tab
          )
        )
      }
    },
    []
  )

  /**
   * 智能体/磁盘变了以后：未修改的已打开文件自动更新内容；
   * 有未保存修改的标签绝不被静默覆盖；diff 视图重新取差异。
   */
  const syncOpenTabs = useCallback(
    async (targetRoot: string, stateView: CodeStateView) => {
      for (const tab of tabsRef.current) {
        if (tab.loading || tab.saving) continue
        if (tab.view === 'diff') {
          void refreshDiffForTab(targetRoot, tab.path, fileStatusInState(stateView, tab.path))
          continue
        }
        if (tab.conflict) continue
        try {
          const res = await window.zhiliao.codeRead(targetRoot, tab.path)
          if (!res.ok || !res.file) continue
          const file = res.file
          setTabs((prev) =>
            prev.map((item) => {
              if (
                item.path !== tab.path ||
                item.conflict ||
                item.loading ||
                item.saving ||
                item.sha256 !== tab.sha256
              ) {
                return item
              }
              if (file.sha256 === item.sha256) return item
              if (item.content !== item.savedContent) {
                // 本地有未保存修改：只标记磁盘已变，绝不覆盖草稿。
                return { ...item, conflict: true }
              }
              return {
                ...item,
                content: file.content,
                savedContent: file.content,
                sha256: file.sha256,
                truncated: file.truncated,
                loading: false,
                error: undefined
              }
            })
          )
        } catch {
          /* 单个文件同步失败时保留本地内容，等用户手动重新载入 */
        }
      }
    },
    [refreshDiffForTab]
  )

  const loadState = useCallback(
    async (syncTabs = false, override?: { root?: string; sessionId?: string }) => {
      const targetRoot = override && 'root' in override ? override.root : rootRef.current
      const targetSession =
        override && 'sessionId' in override ? override.sessionId : sessionIdRef.current
      const seq = ++seqRef.current
      try {
        const next = await window.zhiliao.codeState(targetRoot, targetSession)
        if (seq !== seqRef.current) return
        setState(next)
        setLoading(false)

        const nextRoot = next.root ?? targetRoot
        if (nextRoot && nextRoot !== rootRef.current) {
          // 宿主切换了项目：清掉上一个项目的文件标签、会话与聊天。
          rootRef.current = nextRoot
          setRoot(nextRoot)
          const nextSessionId = next.session?.sessionId
          sessionIdRef.current = nextSessionId
          setSessionId(nextSessionId)
          goalRef.current = next.session?.goal
          setGoal(next.session?.goal)
          setMode(next.session?.mode ?? modeRef.current)
          tabsRef.current = []
          setTabs([])
          activePathRef.current = null
          setActivePath(null)
          setCenterTab('files')
          setProjectKey((key) => key + 1)
        } else if (next.session?.sessionId && !sessionIdRef.current) {
          sessionIdRef.current = next.session.sessionId
          setSessionId(next.session.sessionId)
        }

        if (syncTabs && nextRoot) await syncOpenTabs(nextRoot, next)
      } catch (err) {
        if (seq !== seqRef.current) return
        setLoading(false)
        setState((prev) => ({
          ...(prev ?? { runs: [], trustedRepos: [] }),
          error: errorText(err)
        }))
      }
    },
    [syncOpenTabs]
  )

  const scheduleRefresh = useCallback(
    (syncTabs = false) => {
      if (syncTabs) syncPendingRef.current = true
      if (refreshTimerRef.current !== null) return
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null
        const sync = syncPendingRef.current
        syncPendingRef.current = false
        void loadState(sync)
      }, 140)
    },
    [loadState]
  )

  const adoptRoot = useCallback(
    (
      nextRoot: string,
      open: { sessionId?: string; goal?: string; mode?: CodeIntentMode; agentId?: string }
    ) => {
      rootRef.current = nextRoot
      setRoot(nextRoot)
      sessionIdRef.current = open.sessionId
      setSessionId(open.sessionId)
      goalRef.current = open.goal
      setGoal(open.goal)
      setMode(open.mode)
      setAgentId(open.agentId)
      tabsRef.current = []
      setTabs([])
      activePathRef.current = null
      setActivePath(null)
      setCenterTab('files')
      setProjectKey((key) => key + 1)
    },
    []
  )

  const handleSessionId = useCallback(
    (id: string) => {
      sessionIdRef.current = id
      setSessionId((prev) => (prev === id ? prev : id))
      scheduleRefresh(false)
    },
    [scheduleRefresh]
  )

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .windowState()
      .then((stateValue) => {
        if (alive) setWindowMaximized(Boolean(stateValue?.maximized || stateValue?.fullscreen))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const toggleWindowMaximize = useCallback(() => {
    void window.zhiliao
      .windowToggleMaximize()
      .then((result) => {
        if (result.state) {
          setWindowMaximized(result.state.maximized || result.state.fullscreen)
        }
      })
      .catch(() => undefined)
  }, [])

  // 事件订阅：code:* 由这里处理；agent:* 由右侧 CodeChat 自己按 taskId 订阅。
  useEffect(() => {
    const off = window.zhiliao.onEvent((event: AppEvent) => {
      if (event.type === 'window:state') {
        setWindowMaximized(event.state.maximized || event.state.fullscreen)
        return
      }
      if (event.type === 'agent:done' || event.type === 'agent:stopped') {
        // 宿主会把任务最终结果写进代码会话；这里刷新一次让 session.taskId / taskStatus 跟上。
        scheduleRefresh(false)
        return
      }
      if (event.type !== 'code:event') return
      const codeEvent = event.event
      const eventRoot = codeEvent.root ?? codeEvent.input?.root

      if (codeEvent.type === 'code:open') {
        const input: CodeOpenInput = codeEvent.input ?? {
          root: codeEvent.root,
          sessionId: codeEvent.sessionId
        }
        const nextRoot = input.root ?? codeEvent.root ?? rootRef.current
        if (nextRoot && nextRoot !== rootRef.current) {
          adoptRoot(nextRoot, input)
        } else {
          if (input.sessionId && input.sessionId !== sessionIdRef.current) {
            sessionIdRef.current = input.sessionId
            setSessionId(input.sessionId)
            goalRef.current = input.goal
            setGoal(input.goal)
            tabsRef.current = []
            setTabs([])
            activePathRef.current = null
            setActivePath(null)
            setProjectKey((key) => key + 1)
          } else if (input.goal !== undefined) {
            goalRef.current = input.goal
            setGoal(input.goal)
          }
          if (input.mode) {
            modeRef.current = input.mode
            setMode(input.mode)
          }
          if (input.agentId !== undefined) setAgentId(input.agentId)
        }
        scheduleRefresh(true)
        return
      }

      if (eventRoot && rootRef.current && eventRoot !== rootRef.current) return

      switch (codeEvent.type) {
        case 'code:run-output':
          if (codeEvent.run) applyRun(codeEvent.run)
          else scheduleRefresh(false)
          return
        case 'code:runs-changed':
          if (codeEvent.run) applyRun(codeEvent.run)
          scheduleRefresh(false)
          return
        case 'code:state-changed':
        case 'code:readiness-changed':
          scheduleRefresh(true)
          return
        case 'code:trust-changed':
          scheduleRefresh(true)
          void loadProjects()
          return
        default:
          // code:task-started / code:task-event 等：刷新会话与运行状态，不动文件
          scheduleRefresh(false)
      }
    })
    return off
  }, [adoptRoot, applyRun, loadProjects, scheduleRefresh])

  // 初次加载：先取打开参数，再读状态。
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const open = await takeOpenOnce()
        if (!alive) return
        if (open) {
          if (open.root) {
            rootRef.current = open.root
            setRoot(open.root)
          }
          if (open.sessionId) {
            sessionIdRef.current = open.sessionId
            setSessionId(open.sessionId)
          }
          if (open.goal !== undefined) {
            goalRef.current = open.goal
            setGoal(open.goal)
          }
          if (open.mode) setMode(open.mode)
          if (open.agentId !== undefined) setAgentId(open.agentId)
        }
        const next = await window.zhiliao.codeState(open?.root, open?.sessionId)
        if (!alive) return
        setState(next)
        setLoading(false)
        const nextRoot = next.root ?? open?.root
        if (nextRoot && nextRoot !== rootRef.current) {
          rootRef.current = nextRoot
          setRoot(nextRoot)
          setProjectKey((key) => key + 1)
        }
        if (next.session?.sessionId && !sessionIdRef.current) {
          sessionIdRef.current = next.session.sessionId
          setSessionId(next.session.sessionId)
        }
        setMode((prev) => prev ?? next.session?.mode)
        setGoal((prev) => prev ?? next.session?.goal)
      } catch (err) {
        if (!alive) return
        setLoading(false)
        setState({ runs: [], trustedRepos: [], error: errorText(err) })
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    void loadProjects()
  }, [loadProjects])

  // 有命令在运行时轮询真实运行记录，拿到流式 stdout/stderr（事件里的 run 也会实时更新）。
  const hasRunningRun = useMemo(
    () => (state?.runs ?? []).some((run) => run.running),
    [state?.runs]
  )
  useEffect(() => {
    if (!hasRunningRun) return
    const timer = window.setInterval(() => {
      void loadState(false)
    }, 800)
    return () => window.clearInterval(timer)
  }, [hasRunningRun, loadState])

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current)
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  /* ------------------------------ 文件标签与编辑 ------------------------------ */

  const selectTab = useCallback((path: string) => {
    activePathRef.current = path
    setActivePath(path)
  }, [])

  const openFile = useCallback(async (path: string) => {
    const targetRoot = rootRef.current
    if (!targetRoot) return
    setCenterTab('files')
    if (tabsRef.current.some((tab) => tab.path === path)) {
      activePathRef.current = path
      setActivePath(path)
      return
    }
    const tab: EditorTab = {
      path,
      name: basename(path),
      content: '',
      savedContent: '',
      sha256: '',
      loading: true,
      view: 'edit'
    }
    tabsRef.current = [...tabsRef.current, tab]
    activePathRef.current = path
    setTabs((prev) => [...prev, tab])
    setActivePath(path)
    try {
      const res = await window.zhiliao.codeRead(targetRoot, path)
      setTabs((prev) =>
        prev.map((item) =>
          item.path !== path
            ? item
            : res.ok && res.file
              ? {
                  ...item,
                  content: res.file.content,
                  savedContent: res.file.content,
                  sha256: res.file.sha256,
                  truncated: res.file.truncated,
                  loading: false,
                  error: undefined,
                  saving: false
                }
              : { ...item, loading: false, error: res.error ?? '读取文件失败' }
        )
      )
    } catch (err) {
      setTabs((prev) =>
        prev.map((item) =>
          item.path === path ? { ...item, loading: false, error: errorText(err) } : item
        )
      )
    }
  }, [])

  const closeTab = useCallback((path: string) => {
    const target = tabsRef.current.find((tab) => tab.path === path)
    if (!target) return
    const dirty = target.content !== target.savedContent || !!target.conflict
    if (dirty && !window.confirm(`「${target.name}」有未保存的修改，关闭后这些修改会丢失。继续关闭？`)) {
      return
    }
    const previous = tabsRef.current
    const index = previous.findIndex((tab) => tab.path === path)
    const next = previous.filter((tab) => tab.path !== path)
    tabsRef.current = next
    setTabs(next)
    if (activePathRef.current === path) {
      const fallback = next[Math.min(index, next.length - 1)]?.path ?? null
      activePathRef.current = fallback
      setActivePath(fallback)
    }
  }, [])

  const updateContent = useCallback((path: string, content: string) => {
    setTabs((prev) => prev.map((tab) => (tab.path === path ? { ...tab, content } : tab)))
  }, [])

  const saveTab = useCallback(
    async (path: string) => {
      const targetRoot = rootRef.current
      const tab = tabsRef.current.find((item) => item.path === path)
      if (!targetRoot || !tab || tab.loading || tab.saving) return
      const readiness = stateRef.current?.readiness
      if (!readiness?.allowsEditing) {
        notify('当前就绪状态不允许保存，请先通过就绪检查。', 'error')
        return
      }
      if (tab.conflict) {
        notify('磁盘已被修改，请先重新载入该文件。', 'error')
        return
      }
      if (tab.content === tab.savedContent) return
      setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, saving: true } : item)))
      try {
        const res = await window.zhiliao.codeSave({
          root: targetRoot,
          path,
          content: tab.content,
          expectedSha256: tab.sha256,
          mode: readiness.mode
        })
        if (res.ok) {
          setTabs((prev) =>
            prev.map((item) => {
              if (item.path !== path) return item
              const savedContent = res.file?.content ?? tab.content
              const unchangedSinceRequest = item.content === tab.content
              return {
                ...item,
                content: unchangedSinceRequest ? savedContent : item.content,
                savedContent,
                sha256: res.file?.sha256 ?? item.sha256,
                truncated: res.file?.truncated ?? item.truncated,
                conflict: false,
                error: undefined,
                saving: false
              }
            })
          )
          if (res.readiness) {
            setState((prev) => (prev ? { ...prev, readiness: res.readiness } : prev))
          }
          notify(`已保存 ${basename(path)}`, 'info')
          scheduleRefresh(true)
        } else if (res.conflict) {
          setTabs((prev) =>
            prev.map((item) =>
              item.path === path ? { ...item, saving: false, conflict: true } : item
            )
          )
          notify('磁盘已被修改，保存未写入。请重新载入后再编辑。', 'error')
          scheduleRefresh(false)
        } else {
          setTabs((prev) =>
            prev.map((item) =>
              item.path === path ? { ...item, saving: false, error: undefined } : item
            )
          )
          notify(res.error ?? '保存失败', 'error')
          if (res.readiness) {
            setState((prev) => (prev ? { ...prev, readiness: res.readiness } : prev))
          }
        }
      } catch (err) {
        setTabs((prev) =>
          prev.map((item) =>
            item.path === path ? { ...item, saving: false } : item
          )
        )
        notify(errorText(err), 'error')
      }
    },
    [notify, scheduleRefresh]
  )

  const reloadTab = useCallback(async (path: string) => {
    const targetRoot = rootRef.current
    if (!targetRoot) return
    const current = tabsRef.current.find((item) => item.path === path)
    if (
      current &&
      !current.conflict &&
      current.content !== current.savedContent &&
      !window.confirm(`「${current.name}」有未保存的修改，重新载入会放弃这些修改。继续？`)
    ) {
      return
    }
    setTabs((prev) =>
      prev.map((item) => (item.path === path ? { ...item, loading: true, saving: false } : item))
    )
    try {
      const res = await window.zhiliao.codeRead(targetRoot, path)
      setTabs((prev) =>
        prev.map((item) => {
          if (item.path !== path) return item
          if (res.ok && res.file) {
            return {
              ...item,
              content: res.file.content,
              savedContent: res.file.content,
              sha256: res.file.sha256,
              truncated: res.file.truncated,
              loading: false,
              conflict: false,
              error: undefined,
              saving: false
            }
          }
          return { ...item, loading: false, error: res.error ?? '读取文件失败' }
        })
      )
    } catch (err) {
      setTabs((prev) =>
        prev.map((item) =>
          item.path === path ? { ...item, loading: false, error: errorText(err) } : item
        )
      )
    }
  }, [])

  const toggleDiff = useCallback(
    (path: string) => {
      const targetRoot = rootRef.current
      if (!targetRoot) return
      const tab = tabsRef.current.find((item) => item.path === path)
      if (!tab) return
      if (tab.view === 'diff') {
        setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, view: 'edit' } : item)))
        return
      }
      setTabs((prev) =>
        prev.map((item) =>
          item.path === path ? { ...item, view: 'diff', diff: { loading: true } } : item
        )
      )
      void refreshDiffForTab(targetRoot, path, fileStatusInState(stateRef.current, path))
    },
    [refreshDiffForTab]
  )

  const refreshDiff = useCallback(
    (path: string) => {
      const targetRoot = rootRef.current
      if (!targetRoot) return
      void refreshDiffForTab(targetRoot, path, fileStatusInState(stateRef.current, path))
    },
    [refreshDiffForTab]
  )

  /* ------------------------------ Git / 终端 / 信任 / 准备 ------------------------------ */

  const runGitAction = useCallback(
    async (input: GitActionPayload): Promise<CodeGitActionResult> => {
      const targetRoot = rootRef.current
      if (!targetRoot) return { ok: false, error: '还没有打开项目' }
      try {
        const res = await window.zhiliao.codeGitAction({ root: targetRoot, ...input })
        if (res.git) setState((prev) => (prev ? { ...prev, git: res.git } : prev))
        scheduleRefresh(false)
        return res
      } catch (err) {
        return { ok: false, error: errorText(err) }
      }
    },
    [scheduleRefresh]
  )

  const cancelRun = useCallback(
    async (runId: string) => {
      try {
        const res = await window.zhiliao.codeCancelRun(runId)
        if (!res.ok) notify('取消运行失败', 'error')
        scheduleRefresh(false)
      } catch (err) {
        notify(errorText(err), 'error')
      }
    },
    [notify, scheduleRefresh]
  )

  const refreshNow = useCallback(() => {
    void loadState(false)
  }, [loadState])

  const recheck = useCallback(async () => {
    const targetRoot = rootRef.current
    if (!targetRoot) {
      notify('请先选择项目目录', 'error')
      return
    }
    setBusyAction('recheck')
    try {
      const prep = await window.zhiliao.codePrepare({
        root: targetRoot,
        goal: goalRef.current,
        mode: stateRef.current?.readiness?.mode ?? modeRef.current ?? 'user',
        authorized: true,
        agentId: agentIdRef.current
      })
      const nextReadiness = prep.readiness
      if (nextReadiness) {
        setState((prev) => (prev ? { ...prev, readiness: nextReadiness } : prev))
      }
      if (!prep.ok && (prep.error || !nextReadiness)) {
        notify(prep.error ?? '就绪检查失败', 'error')
      }
      await loadState(true, { root: targetRoot })
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      setBusyAction(null)
    }
  }, [loadState, notify])

  const applyTrust = useCallback(
    async (targetRoot: string, trusted: boolean) => {
      const res = await window.zhiliao.codeTrust(targetRoot, trusted)
      if (!res.ok) {
        notify(res.error ?? '信任设置失败', 'error')
        return
      }
      if (targetRoot === rootRef.current) {
        if (res.state) setState(res.state)
        if (trusted) {
          const prep = await window.zhiliao.codePrepare({
            root: targetRoot,
            goal: goalRef.current,
            mode: stateRef.current?.readiness?.mode ?? modeRef.current ?? 'user',
            authorized: true,
            agentId: agentIdRef.current
          })
          const nextReadiness = prep.readiness
          if (nextReadiness) {
            setState((prev) => (prev ? { ...prev, readiness: nextReadiness } : prev))
          }
          if (!prep.ok && (prep.error || !nextReadiness)) {
            notify(prep.error ?? '就绪检查失败', 'error')
          }
        }
        await loadState(true, { root: targetRoot })
      }
      void loadProjects()
    },
    [loadProjects, loadState, notify]
  )

  const setTrust = useCallback(
    async (trusted: boolean) => {
      const targetRoot = rootRef.current
      if (!targetRoot) return
      setBusyAction('trust')
      try {
        await applyTrust(targetRoot, trusted)
      } catch (err) {
        notify(errorText(err), 'error')
      } finally {
        setBusyAction(null)
      }
    },
    [applyTrust, notify]
  )

  const setProjectTrust = useCallback(
    async (targetRoot: string, trusted: boolean) => {
      setManagerBusy(`trust:${targetRoot}`)
      try {
        await applyTrust(targetRoot, trusted)
      } catch (err) {
        notify(errorText(err), 'error')
      } finally {
        setManagerBusy(null)
      }
    },
    [applyTrust, notify]
  )

  const activateProject = useCallback(
    async (nextRoot: string) => {
      adoptRoot(nextRoot, {})
      try {
        // 用户在代码窗口里显式选择 / 打开项目，属于开工意图：授权并先做一次就绪检查。
        const prep = await window.zhiliao.codePrepare({
          root: nextRoot,
          mode: 'user',
          authorized: true,
          agentId: agentIdRef.current
        })
        if (!prep.ok && prep.error) notify(prep.error, 'error')
      } catch {
        /* 就绪检查失败会在 codeState 的结果/阻断卡片里体现 */
      }
      await loadState(true, { root: nextRoot, sessionId: undefined })
      void loadProjects()
    },
    [adoptRoot, loadProjects, loadState, notify]
  )

  const openRecentProject = useCallback(
    async (targetRoot: string) => {
      setManagerBusy(`project:${targetRoot}`)
      try {
        const res = await window.zhiliao.codeOpenProject(targetRoot)
        if (!res.ok || !res.root) {
          notify(res.error ?? '无法打开这个项目', 'error')
          void loadProjects()
          return
        }
        await activateProject(res.root)
        setProjectManagerOpen(false)
      } catch (err) {
        notify(errorText(err), 'error')
      } finally {
        setManagerBusy(null)
      }
    },
    [activateProject, loadProjects, notify]
  )

  const forgetProject = useCallback(
    async (targetRoot: string) => {
      setManagerBusy(`project:${targetRoot}`)
      try {
        const res = await window.zhiliao.codeForgetProject(targetRoot)
        if (!res.ok) notify(res.error ?? '移除项目失败', 'error')
        await loadProjects()
      } catch (err) {
        notify(errorText(err), 'error')
      } finally {
        setManagerBusy(null)
      }
    },
    [loadProjects, notify]
  )

  const pinProject = useCallback(
    async (targetRoot: string, pinned: boolean) => {
      try {
        const res = await window.zhiliao.codePinProject(targetRoot, pinned)
        if (!res.ok) notify(res.error ?? '固定项目失败', 'error')
        await loadProjects()
      } catch (err) {
        notify(errorText(err), 'error')
      }
    },
    [loadProjects, notify]
  )

  const revealProject = useCallback(
    async (targetRoot: string) => {
      try {
        const res = await window.zhiliao.codeRevealProject(targetRoot)
        if (!res.ok) notify(res.error ?? '无法打开项目目录', 'error')
      } catch (err) {
        notify(errorText(err), 'error')
      }
    },
    [notify]
  )

  const pickRoot = useCallback(async () => {
    setBusyAction('pick')
    try {
      const res = await window.zhiliao.codePickRoot()
      if (res.canceled) return
      if (res.error) {
        notify(res.error, 'error')
        return
      }
      const nextRoot = res.root?.trim()
      if (!nextRoot) return
      await activateProject(nextRoot)
      setProjectManagerOpen(false)
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      setBusyAction(null)
    }
  }, [activateProject, notify])

  /* ------------------------------ 派生状态与渲染 ------------------------------ */

  const readiness = state?.readiness
  const project = state?.project ?? readiness?.workspace
  const trusted = project?.trusted ?? false
  const allowsEditing = !!readiness?.allowsEditing
  const showBlocker =
    !root ||
    !project ||
    !trusted ||
    !readiness ||
    readiness.state === 'blocked' ||
    readiness.state === 'preparing'

  const lockReason = !trusted
    ? '仓库未登记为受信任，编辑已锁定。'
    : readiness?.state === 'blocked'
      ? readiness.reason ?? '就绪检查被阻塞，编辑已锁定。'
      : readiness && !readiness.allowsEditing
        ? readiness.reason ?? '当前就绪状态不允许编辑。'
        : undefined

  const chatDisabledReason = !root
    ? '还没有打开项目。'
    : !trusted
      ? '仓库未登记为受信任，不能发送代码任务。'
      : !readiness
        ? '还没有完成就绪检查。'
        : readiness.state === 'blocked'
          ? readiness.reason ?? '就绪检查未通过，暂不能发送代码任务。'
          : readiness.state === 'preparing'
            ? readiness.reason ?? '环境还在准备中，暂不能发送代码任务。'
            : !readiness.allowsEditing
              ? readiness.reason ?? '当前就绪状态不允许发送代码任务。'
              : undefined
  const canSend = !chatDisabledReason

  const session =
    state?.session &&
    (!state.root || state.root === root) &&
    (!sessionId || state.session.sessionId === sessionId)
      ? state.session
      : undefined
  const agentRunning = !!session?.taskId && !isTerminalTaskStatus(session?.taskStatus)

  const gitStatus = state?.git?.status
  const gitChanges = gitStatus
    ? gitStatus.staged.length +
      gitStatus.unstaged.length +
      gitStatus.untracked.length +
      gitStatus.conflicted.length
    : 0

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'zhiliao.code.explorerCollapsed',
        explorerCollapsed ? '1' : '0'
      )
    } catch {
      /* 本地存储不可用时只保留本次会话状态 */
    }
  }, [explorerCollapsed])

  // 编辑器快捷键：⌘P 快速打开、⌘B 显示 / 隐藏资源管理器。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey
      if (!mod || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key === 'p') {
        if (!root || showBlocker) return
        event.preventDefault()
        setQuickOpen(true)
        return
      }
      if (key === 'b') {
        event.preventDefault()
        setExplorerCollapsed((value) => !value)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [root, showBlocker])

  const persistTreeWidth = useCallback((width: number) => {
    try {
      window.localStorage.setItem('zhiliao.code.treeWidth', String(width))
    } catch {
      /* 本地存储不可用时只保留本次会话宽度 */
    }
  }, [])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    resizeRef.current = { startX: event.clientX, startWidth: treeWidthRef.current }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!resizeRef.current) return
    const next = Math.min(
      440,
      Math.max(200, resizeRef.current.startWidth + event.clientX - resizeRef.current.startX)
    )
    treeWidthRef.current = next
    setTreeWidth(next)
  }

  const endResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!resizeRef.current) return
    resizeRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针捕获已释放 */
    }
    persistTreeWidth(treeWidthRef.current)
  }

  const resetTreeWidth = (): void => {
    treeWidthRef.current = 264
    setTreeWidth(264)
    persistTreeWidth(264)
  }

  return (
    <div className="code-app" style={{ '--code-tree-width': `${treeWidth}px` } as CSSProperties}>
      <CodeTopBar
        root={root}
        project={project}
        readiness={readiness}
        busyAction={busyAction}
        agentRunning={agentRunning}
        chatCollapsed={chatCollapsed}
        explorerCollapsed={explorerCollapsed}
        windowMaximized={windowMaximized}
        onToggleChat={() => setChatCollapsed((value) => !value)}
        onToggleExplorer={() => setExplorerCollapsed((value) => !value)}
        onToggleWindowMaximize={toggleWindowMaximize}
        onRecheck={() => void recheck()}
        onTrust={(nextTrusted) => void setTrust(nextTrusted)}
        onManageProjects={openProjectManager}
        onQuickOpen={() => {
          if (root && !showBlocker) setQuickOpen(true)
        }}
      />

      {notice && (
        <div
          className={`code-notice code-notice--${notice.kind}`}
          role="status"
          title="点击关闭"
          onClick={() => setNotice(null)}
        >
          {notice.text}
        </div>
      )}

      <div className="code-body">
        {!explorerCollapsed && (
          <>
            <CodeFileTree
              root={root}
              tree={state?.tree}
              activePath={activePath}
              loading={loading}
              disabled={showBlocker}
              onOpen={(path) => void openFile(path)}
              onRefresh={refreshNow}
              onManageProjects={openProjectManager}
            />
            <div
              className="code-tree-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整资源管理器宽度"
              title="拖动调整宽度，双击恢复默认"
              onPointerDown={startResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={resetTreeWidth}
            />
          </>
        )}

        <div className="code-main">
          <div className="code-workspace">
            <div className="code-center">
              {!state && loading ? (
                <div className="code-loading">
                  <span className="code-spinner" aria-hidden="true" />
                  正在读取项目状态…
                </div>
              ) : showBlocker ? (
                <CodeBlocker
                  root={root}
                  project={project}
                  readiness={readiness}
                  stateError={state?.error}
                  loading={loading}
                  busyAction={busyAction}
                  projects={projects}
                  busyProject={managerBusy}
                  onPickRoot={() => void pickRoot()}
                  onRecheck={() => void recheck()}
                  onTrust={(nextTrusted) => void setTrust(nextTrusted)}
                  onOpenProject={(targetRoot) => void openRecentProject(targetRoot)}
                  onManageProjects={openProjectManager}
                />
              ) : (
                <>
                  <div className="code-center-tabs" role="tablist" aria-label="工作区视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={centerTab === 'files'}
                      className={`code-center-tab${centerTab === 'files' ? ' is-active' : ''}`}
                      onClick={() => setCenterTab('files')}
                    >
                      文件
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={centerTab === 'git'}
                      className={`code-center-tab${centerTab === 'git' ? ' is-active' : ''}`}
                      onClick={() => setCenterTab('git')}
                    >
                      Git
                      {gitChanges > 0 && <span className="code-center-count">{gitChanges}</span>}
                    </button>
                  </div>

                  {state?.error && (
                    <div className="code-editor-banner is-error">刷新状态失败：{state.error}</div>
                  )}

                  {readiness?.state === 'degraded' && (
                    <div className="code-degraded">
                      降级运行：
                      {readiness.reason ||
                        readiness.degradations
                          .map((item) => item.reason || item.description)
                          .filter(Boolean)
                          .join('；') ||
                        '部分条件未满足'}
                    </div>
                  )}

                  {centerTab === 'git' ? (
                    <CodeGitPanel
                      root={root}
                      git={state?.git}
                      canMutate={allowsEditing}
                      lockReason={lockReason}
                      onRefresh={refreshNow}
                      onAction={runGitAction}
                    />
                  ) : (
                    <CodeEditor
                      tabs={tabs}
                      activePath={activePath}
                      allowsEditing={allowsEditing}
                      lockReason={lockReason}
                      onSelectTab={selectTab}
                      onCloseTab={closeTab}
                      onChange={updateContent}
                      onSave={(path) => void saveTab(path)}
                      onReload={(path) => void reloadTab(path)}
                      onToggleDiff={toggleDiff}
                      onRefreshDiff={refreshDiff}
                    />
                  )}
                </>
              )}
            </div>

            <CodeChat
              key={`${root ?? 'none'}:${projectKey}`}
              root={root}
              sessionId={sessionId}
              agentId={agentId}
              mode={mode}
              initialMessages={session?.messages ?? EMPTY_MESSAGES}
              initialTaskId={session?.taskId}
              initialTaskStatus={session?.taskStatus}
              canSend={canSend}
              disabledReason={chatDisabledReason}
              collapsed={chatCollapsed}
              onToggle={() => setChatCollapsed((value) => !value)}
              onSessionId={handleSessionId}
            />
          </div>

          <CodeBottomPanel
            key={root ?? 'none'}
            root={root}
            runs={state?.runs ?? EMPTY_RUNS}
            onCancelRun={(runId) => void cancelRun(runId)}
            onRefresh={refreshNow}
          />
        </div>
      </div>

      <CodeProjectManager
        open={projectManagerOpen}
        loading={projectsLoading}
        projects={projects}
        trustedRepos={trustedRepos}
        currentRoot={root}
        busy={managerBusy ?? (busyAction === 'pick' ? 'pick' : null)}
        onClose={() => setProjectManagerOpen(false)}
        onRefresh={() => void loadProjects()}
        onOpenProject={(targetRoot) => void openRecentProject(targetRoot)}
        onOpenOther={() => void pickRoot()}
        onForget={(targetRoot) => void forgetProject(targetRoot)}
        onPin={(targetRoot, pinned) => void pinProject(targetRoot, pinned)}
        onReveal={(targetRoot) => void revealProject(targetRoot)}
        onTrust={(targetRoot, trusted) => void setProjectTrust(targetRoot, trusted)}
      />

      <CodeQuickOpen
        open={quickOpen}
        files={state?.tree?.entries ?? []}
        onOpen={(path) => void openFile(path)}
        onClose={() => setQuickOpen(false)}
      />
    </div>
  )
}
