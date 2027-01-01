/**
 * 代码工作台 IPC：把桌面代码服务接到窗口与任务循环。
 *
 * 所有入口都在主进程校验：窗口打开（写代码）与真正授权编辑分开；
 * 发送代码任务前必须通过就绪检查，不把「窗口打开」当成已授权。
 */

import { app, BrowserWindow, dialog, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { agentRuntime } from '../agent/runtime'
import { emitAll } from '../windows'
import { consumePendingCodeOpen, showCodeWindow } from '../windows'
import { getSettings } from '../store'
import { getAgentOrMain } from '../agents/identity-registry'
import type {
  CodeAskInput,
  CodeDiffInput,
  CodeGitActionInput,
  CodeOpenInput,
  CodePrepareInput,
  CodeRunInput,
  CodeSaveInput
} from '../../shared/code'
import { codeWorkspace } from './service'
import { setRepoTrusted } from './trust'
import {
  forgetCodeProject,
  listCodeProjectsView,
  setCodeProjectPinned,
  setCurrentCodeProject
} from './projects'

type Handler = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void

let registered = false

export function registerCodeIpc(handle: Handler): void {
  if (registered) return
  registered = true

  // 代码服务事件（状态 / 就绪 / 运行 / 文件变化）广播到所有窗口；代码窗口按 root 过滤。
  codeWorkspace.onEvent((event) => {
    emitAll({ type: 'code:event', event })
  })

  // 任务结束时把最终结果写进代码会话，窗口刷新后仍能看到最后结果。
  agentRuntime.onEvent((evt) => {
    const taskId = typeof evt['taskId'] === 'string' ? evt['taskId'] : ''
    if (!taskId) return
    const type = String(evt['type'] ?? '')
    if (type === 'agent:start') {
      const session = codeWorkspace.sessionForTask(taskId)
      if (!session) return
      // 排队任务轮到执行：把会话状态从 queued 切到 running，重新打开窗口也不会继续显示「排队中」。
      codeWorkspace.setSessionTask(session.sessionId, taskId, 'running')
      emitAll({
        type: 'code:event',
        event: { type: 'code:task-started', root: session.root, sessionId: session.sessionId, detail: taskId }
      })
      return
    }
    if (type === 'agent:done') {
      const session = codeWorkspace.sessionForTask(taskId)
      if (!session) return
      const summary = typeof evt['summary'] === 'string' ? evt['summary'] : ''
      const error = typeof evt['error'] === 'string' ? evt['error'] : ''
      const status = typeof evt['status'] === 'string' ? evt['status'] : ''
      if (summary || error) {
        codeWorkspace.appendSessionMessage(session.sessionId, {
          role: 'assistant',
          text: summary || error,
          ...(error ? { error } : {})
        })
      }
      codeWorkspace.setSessionTask(session.sessionId, undefined, status || 'done')
    } else if (type === 'agent:stopped') {
      const session = codeWorkspace.sessionForTask(taskId)
      if (!session) return
      codeWorkspace.appendSessionMessage(session.sessionId, { role: 'system', text: '任务已停止' })
      codeWorkspace.setSessionTask(session.sessionId, undefined, 'stopped')
    }
  })

  handle('code:open', async (_event, input: CodeOpenInput) => {
    const next: CodeOpenInput = input && typeof input === 'object' ? { ...input } : {}
    if (next.userAction) {
      // 用户明确点击“写代码”/由改代码目标进入：记录权限确认，但信任与真实环境仍须通过就绪检查。
      try {
        const root = codeWorkspace.resolveRoot(next.root)
        next.root = root
        setCurrentCodeProject(root)
        codeWorkspace.authorize(root, next.mode ?? 'user')
        await codeWorkspace.assess(root, {
          mode: next.mode ?? 'user',
          ...(next.goal ? { goal: next.goal } : {})
        })
      } catch {
        // 没有指定项目时窗口内再选择；此时不授权任何目录。
      }
    }
    const ok = showCodeWindow(next, next.focus !== false)
    return { ok, ...(ok ? {} : { error: '无法打开代码窗口' }) }
  })

  handle('code:takeOpen', () => consumePendingCodeOpen() ?? null)

  handle('code:state', async (_event, root?: string, sessionId?: string) => {
    return codeWorkspace.state(root, sessionId)
  })

  handle('code:projects', async () => {
    try {
      return { ok: true, ...listCodeProjectsView() }
    } catch (err) {
      return {
        ok: false,
        projects: [],
        trustedRepos: [],
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  handle('code:openProject', async (_event, root: string) => {
    try {
      const resolved = setCurrentCodeProject(codeWorkspace.resolveRoot(root))
      await codeWorkspace.assess(resolved)
      return { ok: true, root: resolved }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:forgetProject', async (_event, root: string) => {
    try {
      return { ok: forgetCodeProject(root) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:pinProject', async (_event, root: string, pinned: boolean) => {
    try {
      return { ok: setCodeProjectPinned(root, pinned === true) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:revealProject', async (_event, root: string) => {
    try {
      const resolved = codeWorkspace.resolveRoot(root)
      const error = await shell.openPath(resolved)
      return error ? { ok: false, error } : { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:trust', async (_event, root: string, trusted: boolean) => {
    try {
      const resolved = codeWorkspace.resolveRoot(root)
      const result = setRepoTrusted(resolved, trusted === true, 'desktop')
      await codeWorkspace.assess(resolved)
      if (result.changed) {
        emitAll({
          type: 'code:event',
          event: {
            type: 'code:trust-changed',
            root: resolved,
            detail: trusted ? '已登记为受信任仓库' : '已取消受信任登记'
          }
        })
      }
      return { ok: true, state: await codeWorkspace.state(resolved) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:prepare', async (_event, input: CodePrepareInput) => {
    try {
      const result = await codeWorkspace.prepare(input)
      emitAll({
        type: 'code:event',
        event: {
          type: 'code:readiness-changed',
          root: input.root,
          detail: result.readiness.reason ?? result.readiness.state
        }
      })
      return { ok: result.readiness.environmentReady, readiness: result.readiness }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:read', async (_event, root: string, path: string) => {
    try {
      return { ok: true, file: await codeWorkspace.read(root, path) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:save', async (_event, input: CodeSaveInput) => {
    try {
      return await codeWorkspace.save(input)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:diff', async (_event, input: CodeDiffInput) => {
    try {
      return await codeWorkspace.diff(input)
    } catch (err) {
      return {
        ok: false,
        root: input?.root ?? '',
        text: '',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  handle('code:gitAction', async (_event, input: CodeGitActionInput) => {
    try {
      return await codeWorkspace.gitAction(input)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:run', async (_event, input: CodeRunInput) => {
    try {
      return await codeWorkspace.run(input)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:cancelRun', (_event, runId: string) => {
    return { ok: codeWorkspace.cancelRun(runId) }
  })

  handle('code:ask', async (event, input: CodeAskInput) => {
    try {
      const root = codeWorkspace.resolveRoot(input.root)
      setCurrentCodeProject(root)
      const goal = (input.goal ?? '').trim()
      if (!goal) return { ok: false, error: '请输入想改的代码或想了解的内容' }
      const agentId = input.agentId || getAgentOrMain(undefined).id
      const mode = input.mode ?? 'user'
      const { sessionId } = codeWorkspace.askSessionInput({ ...input, root })
      codeWorkspace.ensureSession(root, sessionId, mode)
      codeWorkspace.setSessionGoal(sessionId, goal)
      codeWorkspace.appendSessionMessage(sessionId, { role: 'user', text: goal })
      // 用户在代码窗口提出改代码目标 = 表达任务意图与权限确认；信任/环境仍由就绪检查决定。
      codeWorkspace.authorize(root, mode)
      const readiness = await codeWorkspace.assess(root, {
        mode,
        goal,
        authorized: true,
        agentId
      })
      if (!readiness.allowsEditing) {
        const error = readiness.reason ?? '代码环境尚未就绪，不能开始修改'
        codeWorkspace.appendSessionMessage(sessionId, { role: 'system', text: `已阻断：${error}`, error })
        return { ok: false, sessionId, error }
      }
      const started = await agentRuntime.startTask(goal, {
        source: 'code',
        agentId,
        sessionId,
        observe: false,
        silentDone: true,
        // 代码任务按真实工作区排队：不同工作区 / 不同聊天会话可以同时执行，
        // 同一个仓库的重复提交排到当前任务之后，避免两个任务同时改同一份文件。
        delivery: 'queue',
        codeWorkspace: { root, mode, authorized: true }
      })
      if (started.error) {
        codeWorkspace.appendSessionMessage(sessionId, { role: 'system', text: `无法开始任务：${started.error}`, error: started.error })
        return { ok: false, sessionId, error: started.error }
      }
      const queued = started.queued === true
      if (queued) {
        codeWorkspace.appendSessionMessage(sessionId, {
          role: 'system',
          text: '知了正在执行其他任务，这条代码任务已排队，当前任务结束后会自动开始。'
        })
      }
      codeWorkspace.setSessionTask(sessionId, started.taskId, queued ? 'queued' : 'running')
      emitAll({
        type: 'code:event',
        event: {
          type: queued ? 'code:task-queued' : 'code:task-started',
          root,
          sessionId,
          detail: started.taskId
        }
      })
      return { ok: true, taskId: started.taskId, sessionId, ...(queued ? { queued: true } : {}) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:stopTask', async (_event, taskId: string) => {
    try {
      const result = await agentRuntime.stopTask(taskId)
      const session = codeWorkspace.sessionForTask(taskId)
      if (session && result.ok) {
        codeWorkspace.setSessionTask(session.sessionId, undefined, 'stopped')
      }
      return result
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  handle('code:pickRoot', async (event) => {
    try {
      const settings = getSettings()
      const parent = BrowserWindow.fromWebContents(event.sender)
      const usableParent = parent && !parent.isDestroyed() ? parent : null
      // 代码窗口打开后会临时浮到同级最前，原生选择框在它下面会被盖住。
      // 代码窗口在 macOS 上是非激活的 NSPanel，把选择框作为它的 sheet 会“可见但不能操作”；
      // 先恢复普通层级并激活应用，再弹独立的选择框，关闭后把焦点交还代码窗口。
      if (usableParent) {
        usableParent.setAlwaysOnTop(false)
        if (process.platform === 'darwin') {
          try {
            app.focus({ steal: true })
          } catch {
            /* 激活失败时仍尝试用父窗口把选择框带到前面 */
          }
          usableParent.show()
          usableParent.focus()
          usableParent.moveTop()
        }
      }
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        title: '选择要写代码的项目目录',
        defaultPath: settings.project.root || undefined
      }
      const result = usableParent && process.platform !== 'darwin'
        ? await dialog.showOpenDialog(usableParent, options)
        : await dialog.showOpenDialog(options)
      if (usableParent && !usableParent.isDestroyed()) usableParent.focus()
      if (result.canceled || !result.filePaths.length) return { canceled: true }
      const root = codeWorkspace.resolveRoot(result.filePaths[0])
      setCurrentCodeProject(root)
      return { root }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })
}
