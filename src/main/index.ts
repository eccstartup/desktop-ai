import { app } from 'electron'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { startForegroundTracker } from './agent'
import { registerIpc } from './ipc'
import { agentRuntime } from './agent/runtime'
import { registerShortcuts, unregisterShortcuts } from './shortcuts'
import { getSettings } from './store'
import { createTray, destroyTray } from './tray'
import { createChat, createPet, openSettings, showChat, togglePanel } from './windows'
import { mcpManager } from './mcp/manager'
import { automationManager } from './automation/manager'
import { watchManager } from './proactive/watches'
import { channelManager } from './channels/manager'
import { stageHandleEvent } from './stage'

app.setName('知了')

const locked = app.requestSingleInstanceLock()
if (!locked) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showChat('panel')
  })

  void app.whenReady().then(() => {
    app.setActivationPolicy('accessory')

    createPet()
    createChat()
    startForegroundTracker()
    registerIpc()

    const settings = getSettings()
    if (settings.showTray) createTray()

    const registered = registerShortcuts({
      ask: () => void askFromSelection(),
      vision: () => void askFromScreen(),
      voice: () => toggleVoice(),
      panel: () => togglePanel(),
      screen: () => triggerLookAtScreen()
    })
    const failed = Object.entries(registered).filter(([, ok]) => !ok)
    if (failed.length) console.warn('[知了] 这些快捷键被别的应用占用了：', failed.map(([k]) => k).join(', '))

    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })

    // 后台能力：MCP 懒连接、自动化 / 关注任务调度、IM 渠道
    void mcpManager.startAll().catch(() => undefined)
    automationManager.start()
    watchManager.start()
    void channelManager.start().catch(() => undefined)
    agentRuntime.onEvent((evt) => stageHandleEvent(evt))

    app.on('activate', () => showChat('panel'))

    if (process.env['ZHILIAO_SHOT_EXPAND'] === '1') {
      setTimeout(() => showChat('panel'), 900)
    }

    if (process.env['ZHILIAO_SHOT_SETTINGS'] === '1') {
      setTimeout(() => openSettings(), 900)
    }
  })

  app.on('window-all-closed', () => {
    // 常驻应用：关掉设置窗口不退出
  })

  app.on('before-quit', () => {
    unregisterShortcuts()
    destroyTray()
    automationManager.stop()
    watchManager.stop()
    void channelManager.stop()
  })
}
