import { app } from 'electron'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { registerIpc } from './ipc'
import { registerShortcuts, unregisterShortcuts } from './shortcuts'
import { getSettings } from './store'
import { createTray, destroyTray } from './tray'
import { createChat, createPet, openSettings, showChat, togglePanel } from './windows'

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
  })
}
