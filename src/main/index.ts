import { app, nativeTheme, session } from 'electron'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { startForegroundTracker } from './agent'
import { registerIpc } from './ipc'
import { agentRuntime } from './agent/runtime'
import { startShortcuts, unregisterShortcuts } from './shortcuts'
import { dataPath, getSettings } from './store'
import { createTray, destroyTray, popupAgentMenu, refreshTray } from './tray'
import {
  applyTheme,
  emitAll,
  openSettings,
  showChat,
  showMessagesWindow,
  syncThemeBackgrounds,
  togglePanel
} from './windows'
import { normalizeSettingsTarget } from '../shared/settings-registry'
import { mcpManager } from './mcp/manager'
import { automationManager } from './automation/manager'
import { watchManager } from './proactive/watches'
import { notificationManager } from './proactive/notify'
import { inboxFeedServer } from './proactive/inbox-feed'
import { remoteTakeover } from './proactive/remote'
import { channelManager } from './channels/manager'
import { stageHandleEvent } from './stage'
import { isAppUrl } from './util'
import { ensureConfigFile } from './config'
import { initializeAgentCoordination, onAgentStateChange, stopCurrentDesktop } from './agents/coordinator'
import { missionManager } from './missions/manager'
import { stopSpaceMonitor } from './agents/desktop-space'
import { scheduleLinesUpdate, startLinesManager, stopLinesManager } from './lines'
import { scriptManager } from './processes'
import { greetingManager } from './proactive/greeting'
import { pruneSpeechBubbles } from './speech'
import { pruneScreenTexts } from './screenText'
import { stopSpeaking } from './tts'
import { stopRealtimeVoice } from './voiceRealtime'
import { listPeerThreads } from './agents/peer'
import { getMainAgent } from './agents/identity-registry'
import { KernelService } from '../../vendor/zhiliao-core/src/self/service'
import { recoverDesktopUpdate } from './self/update-handoff'
import { runDesktopStartupSelfCheck } from './self/startup-check'
import { startSupervisorBridge, stopSupervisorBridge } from './self/supervisor-bridge'
import { selfReflectionScheduler } from './self/reflection-scheduler'
import {
  closeDesktopExtensions,
  initializeDesktopExtensions,
  refreshDesktopExtensionUpdates
} from './extensions/service'
import { kernelManager } from './kernel/manager'

app.setName('知了')
let quitCleanupStarted = false
let kernelService: KernelService | undefined
let kernelHeartbeat: NodeJS.Timeout | undefined

function hardenPermissions(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!isAppUrl(wc.getURL())) return callback(false)
    if (permission !== 'media') return callback(false)
    const types = (details as { mediaTypes?: string[] }).mediaTypes
    // 只允许麦克风，不允许摄像头
    return callback(!types?.length || types.every((t: string) => t === 'audio'))
  })
  ses.setPermissionCheckHandler((wc, permission) => {
    if (!wc || !isAppUrl(wc.getURL())) return false
    return permission === 'media'
  })
}

const locked = app.requestSingleInstanceLock()
if (!locked) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showChat('panel')
  })

  void app.whenReady().then(() => {
    app.setActivationPolicy('accessory')
    hardenPermissions()
    applyTheme()
    nativeTheme.on('updated', () => syncThemeBackgrounds())
    try {
      ensureConfigFile()
    } catch (err) {
      console.warn('[知了] 初始化 config.json 失败：', err)
    }

    initializeAgentCoordination()
    // 更新后的连续自我恢复：只核对未知副作用，不自动重放外部动作。
    void recoverDesktopUpdate()
      .then((result) => {
        if (result.errors.length) {
          console.warn('[知了] 更新恢复发现问题：', result.errors.join('；'))
        }
      })
      .catch((err) => console.warn('[知了] 更新恢复失败：', err))
    // 内核服务独立于窗口持有单执行者租约；窗口只是可重连的客户端。
    try {
      kernelService = new KernelService({
        root: dataPath('kernel-service'),
        identityId: getMainAgent().id,
        kernelVersion: app.getVersion(),
        hostType: 'desktop'
      })
      const serviceStarted = kernelService.start()
      if (!serviceStarted.ok) {
        console.warn('[知了] 内核服务已由其他进程执行：', serviceStarted.reason)
      } else {
        const selfCheck = runDesktopStartupSelfCheck()
        kernelService.heartbeat({
          lastSelfCheck: { verdict: selfCheck.verdict, detail: selfCheck.detail }
        })
        if (selfCheck.verdict !== 'healthy') {
          console.warn('[知了] 启动自检：', selfCheck.detail)
        }
        // 内核版本槽：候选版本自检通过后进入观察期，失败则回滚并重启到稳定版本。
        try {
          const kernel = kernelManager().onStartup({
            healthy: selfCheck.verdict !== 'failed',
            detail: selfCheck.detail
          })
          if (kernel.message) console.warn('[知了] 内核版本：', kernel.message)
          if (!kernel.ok && kernel.reason) console.warn('[知了] 内核版本：', kernel.reason)
        } catch (err) {
          console.warn('[知了] 内核版本启动检查失败：', err)
        }
        kernelHeartbeat = setInterval(() => {
          if (kernelService && !kernelService.heartbeat()) {
            console.warn('[知了] 内核服务租约丢失；本进程不再写身份状态')
          }
        }, 10_000)
      }
    } catch (err) {
      console.warn('[知了] 内核服务启动失败：', err)
    }
    // 自动启动握手：由外部监督者启动时写启动自检与心跳；没有监督者环境时安全 no-op。
    startSupervisorBridge({
      logger: (message) => console.warn('[知了] 监督者握手：', message)
    })
    // 可执行扩展：启动时恢复各身份启用的扩展，任务开始时作为普通工具挂载。
    void initializeDesktopExtensions().catch((err) => {
      console.warn('[知了] 可执行扩展初始化失败：', err)
    }).then(() =>
      refreshDesktopExtensionUpdates().then((result) => {
        if (result.errors.length) {
          console.warn('[知了] 远程扩展更新检查：', result.errors.join('；'))
        }
      })
    ).catch((err) => {
      console.warn('[知了] 远程扩展更新检查失败：', err)
    })
    // 空闲时由宿主自动发起有边界的模型反思；设置关闭时不调用模型。
    selfReflectionScheduler.start()
    // 协作任务：重启后只恢复可确认的暂停态，不自动重放中断的子任务。
    missionManager.initialize()
    missionManager.onEvent(() => {
      refreshTray()
    })
    startLinesManager()
    onAgentStateChange(() => {
      refreshTray()
      scheduleLinesUpdate()
      pruneSpeechBubbles()
      pruneScreenTexts()
    })
    startForegroundTracker()
    registerIpc()
    scriptManager.onChange((scripts) => {
      emitAll({ type: 'scripts:changed', scripts })
      refreshTray()
    })

    const settings = getSettings()
    if (settings.showTray) createTray()

    const registered = startShortcuts({
      ask: () => void askFromSelection(),
      vision: () => void askFromScreen(),
      voice: () => toggleVoice(),
      panel: () => togglePanel(),
      screen: () => triggerLookAtScreen(),
      stop: () => {
        selfReflectionScheduler.userStopped()
        void stopCurrentDesktop()
      },
      menu: () => popupAgentMenu()
    })
    const failed = Object.entries(registered).filter(([, ok]) => !ok)
    if (failed.length) console.warn('[知了] 这些快捷键被别的应用占用了：', failed.map(([k]) => k).join(', '))
    refreshTray()

    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })

    // 后台能力：收件箱接口先就绪，插件 MCP 进程才能拿到 ZHILIAO_INBOX_URL / TOKEN。
    automationManager.start()
    watchManager.start()
    remoteTakeover.start()
    notificationManager.start()
    void inboxFeedServer
      .start()
      .catch(() => undefined)
      .finally(() => {
        void mcpManager.startAll().catch(() => undefined)
      })
    greetingManager.start()
    void channelManager.start().catch(() => undefined)
    // 启动时已经在的 session 不自动弹窗；之后新建的 session（包括智能体拉的新群聊）
    // 会在后台打开唯一的消息中心并定位过去。新消息只更新未读角标，不反复弹窗。
    const knownPeerThreads = new Set(listPeerThreads().map((thread) => thread.id))
    agentRuntime.onEvent((evt) => {
      stageHandleEvent(evt)
      if (String(evt['type'] ?? '').startsWith('peer:')) scheduleLinesUpdate()
      if (evt['type'] === 'peer:thread') {
        const thread = evt['thread'] as { id?: unknown } | undefined
        if (typeof thread?.id === 'string') {
          if (!knownPeerThreads.has(thread.id)) {
            knownPeerThreads.add(thread.id)
            showMessagesWindow({ threadId: thread.id }, false)
          }
        }
        refreshTray()
      }
      if (
        (evt['type'] === 'agent:ask' || evt['type'] === 'agent:confirm-request') &&
        typeof evt['threadId'] === 'string'
      ) {
        showMessagesWindow({ threadId: evt['threadId'] }, false)
      }
    })
    // 重启恢复：安全任务自动续跑、待回答/审批恢复原卡片；未知副作用保持待处理。
    void agentRuntime.autoResumeInterruptedTasks()

    app.on('activate', () => showChat('panel'))

    if (process.env['ZHILIAO_SHOT_EXPAND'] === '1') {
      setTimeout(() => showChat('panel'), 900)
    }

    if (process.env['ZHILIAO_SHOT_SETTINGS'] === '1') {
      const raw = process.env['ZHILIAO_SHOT_SETTINGS_TARGET']
      let target: ReturnType<typeof normalizeSettingsTarget>
      if (raw) {
        try {
          target = normalizeSettingsTarget(JSON.parse(raw))
        } catch {
          target = undefined
        }
      }
      setTimeout(() => openSettings(target), 900)
    }
  })

  app.on('window-all-closed', () => {
    // 常驻应用：关掉设置窗口不退出
  })

  app.on('before-quit', (e) => {
    // 退出原因先写给监督者：默认 shutdown；更新 / 内核版本槽切换会预先声明原因。
    stopSupervisorBridge()
    unregisterShortcuts()
    destroyTray()
    automationManager.stop()
    watchManager.stop()
    remoteTakeover.stop()
    notificationManager.stop()
    greetingManager.stop()
    stopSpaceMonitor()
    stopLinesManager()
    stopSpeaking()
    stopRealtimeVoice()
    missionManager.shutdown()
    selfReflectionScheduler.stop()
    kernelManager().stop()
    if (quitCleanupStarted) return
    quitCleanupStarted = true
    // 脚本、MCP stdio 子进程、IM 长连接都不在 Electron 的进程树清理范围内，等它们结束再退出，
    // 否则「退出知了」之后这些子进程会留下来继续跑。
    e.preventDefault()
    const cleanup = Promise.allSettled([
      scriptManager.shutdown(),
      mcpManager.stopAll(),
      channelManager.stop(),
      inboxFeedServer.stop(),
      closeDesktopExtensions()
    ])
    // 最多等 3 秒，任何一个渠道/子进程卡住都不能让「退出」变成关不掉。
    const deadline = new Promise((resolve) => setTimeout(resolve, 3000))
    void Promise.race([cleanup, deadline]).finally(() => {
      if (kernelHeartbeat) clearInterval(kernelHeartbeat)
      kernelService?.stop('shutdown')
      app.quit()
    })
  })
}
