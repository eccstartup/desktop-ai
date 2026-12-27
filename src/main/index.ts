import { app, nativeTheme, session } from 'electron'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { startForegroundTracker } from './agent'
import { registerIpc } from './ipc'
import { agentRuntime } from './agent/runtime'
import { startShortcuts, unregisterShortcuts } from './shortcuts'
import { getSettings } from './store'
import { createTray, destroyTray, popupAgentMenu, refreshTray } from './tray'
import {
  applyTheme,
  emitAll,
  openSettings,
  showChat,
  showMessagesWindow,
  showMissionsWindow,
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
import { getMission, listMissions } from './missions/store'
import { stopSpaceMonitor } from './agents/desktop-space'
import { scheduleLinesUpdate, startLinesManager, stopLinesManager } from './lines'
import { scriptManager } from './processes'
import { greetingManager } from './proactive/greeting'
import { pruneSpeechBubbles } from './speech'
import { pruneScreenTexts } from './screenText'
import { stopSpeaking } from './tts'
import { stopRealtimeVoice } from './voiceRealtime'
import { listPeerThreads } from './agents/peer'

app.setName('知了')
let quitCleanupStarted = false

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
    // 协作任务：重启后只恢复可确认的暂停态，不自动重放中断的子任务。
    missionManager.initialize()
    const knownMissionIds = new Set(listMissions().map((mission) => mission.id))
    missionManager.onEvent((evt) => {
      refreshTray()
      if (evt.type === 'mission:changed' && !knownMissionIds.has(evt.missionId)) {
        knownMissionIds.add(evt.missionId)
        if (getMission(evt.missionId)) showMissionsWindow({ missionId: evt.missionId }, false)
      }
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
      stop: () => void stopCurrentDesktop(),
      menu: () => popupAgentMenu()
    })
    const failed = Object.entries(registered).filter(([, ok]) => !ok)
    if (failed.length) console.warn('[知了] 这些快捷键被别的应用占用了：', failed.map(([k]) => k).join(', '))
    refreshTray()

    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })

    // 后台能力：MCP 懒连接、自动化 / 关注任务调度、IM 渠道
    void mcpManager.startAll().catch(() => undefined)
    automationManager.start()
    watchManager.start()
    remoteTakeover.start()
    notificationManager.start()
    void inboxFeedServer.start()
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
    if (quitCleanupStarted) return
    quitCleanupStarted = true
    // 脚本、MCP stdio 子进程、IM 长连接都不在 Electron 的进程树清理范围内，等它们结束再退出，
    // 否则「退出知了」之后这些子进程会留下来继续跑。
    e.preventDefault()
    const cleanup = Promise.allSettled([
      scriptManager.shutdown(),
      mcpManager.stopAll(),
      channelManager.stop(),
      inboxFeedServer.stop()
    ])
    // 最多等 3 秒，任何一个渠道/子进程卡住都不能让「退出」变成关不掉。
    const deadline = new Promise((resolve) => setTimeout(resolve, 3000))
    void Promise.race([cleanup, deadline]).finally(() => app.quit())
  })
}
