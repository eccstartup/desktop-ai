import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { systemPreferences } from 'electron'
import { getSettings } from './store'
import { IS_MAC, PLATFORM_INFO } from './platform'
import { resolveModelRole } from './config/models'
import { accessibilityTrusted, readSelection } from './selection'
import { ScreenPermissionError, captureRegion } from './screenshot'
import {
  emitChat,
  getChatMode,
  hideAllFloatingForCapture,
  hideChat,
  isChatVisible,
  openSettings,
  showChat
} from './windows'


function requireKey(): boolean {
  try {
    const model = resolveModelRole('chat')
    if (!model.requiresApiKey || model.apiKey.trim()) return true
  } catch (err) {
    showChat('bubble')
    emitChat({
      type: 'toast',
      text: `模型配置有问题：${err instanceof Error ? err.message : String(err)}`,
      kind: 'error'
    })
    openSettings({ group: 'models', section: 'models/keys', highlight: 'api-key' })
    return false
  }
  showChat('bubble')
  emitChat({ type: 'toast', text: '先填一个模型 API Key，才能开始问', kind: 'warn' })
  emitChat({ type: 'need-key' })
  openSettings({ group: 'models', section: 'models/keys', highlight: 'api-key' })
  return false
}

/** 已经开着的对话窗就沿用，没开就弹气泡 */
function ensureChatVisible(): void {
  if (!isChatVisible()) showChat('bubble')
}

/** ⌥Space：划词（或剪贴板）提问 */
export async function askFromSelection(): Promise<void> {
  if (!requireKey()) return

  const selection = await readSelection()
  const appName = selection.appName

  const trusted = accessibilityTrusted(false)
  if (!trusted) accessibilityTrusted(true)

  if (!selection.text) {
    showChat('bubble')
    emitChat({
      type: 'toast',
      text: `没读到选中的文字。先选中一段再按 ${IS_MAC ? '⌥Space' : PLATFORM_INFO.shortcuts.ask}，或者把内容复制到剪贴板`,
      kind: 'warn'
    })
    return
  }

  ensureChatVisible()
  emitChat({
    type: 'ask',
    payload: {
      text: selection.text,
      mode: getSettings().mode,
      appName,
      source: 'selection',
      via: selection.via
    }
  })

  if (IS_MAC && (selection.via === 'clipboard' || !trusted)) {
    emitChat({
      type: 'toast',
      text: '这次读的是剪贴板。想「选中即问」，去 系统设置 → 隐私与安全性 → 辅助功能 勾上知了',
      kind: 'warn',
      timeout: 6000
    })
  }
}

/** 左耳：框选一块屏幕来问 */
export async function askFromScreen(): Promise<void> {
  if (!requireKey()) return

  const chatWasVisible = isChatVisible()
  const chatWasPanel = chatWasVisible && getChatMode() === 'panel'

  const restoreFloating = hideAllFloatingForCapture()

  const restore = (): void => {
    restoreFloating()
    if (chatWasPanel) showChat('panel')
  }

  try {
    const shot = await captureRegion()
    if (!shot) {
      restore()
      return
    }
    // 截图成功后一定要把宠物窗放回来，否则它会一直藏着
    restoreFloating()
    showChat(chatWasPanel ? 'panel' : 'bubble')
    emitChat({ type: 'shot', payload: shot })
  } catch (err) {
    restore()
    if (err instanceof ScreenPermissionError) {
      const status = IS_MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
      try {
        fs.appendFileSync(
          path.join(app.getPath('userData'), 'screen-diag.log'),
          `${new Date().toISOString()} capture failed · detail=${err.detail} · status=${status}\n`
        )
      } catch {
        /* ignore */
      }
      showChat('bubble')
      emitChat({
        type: 'toast',
        text: IS_MAC
          ? `抓屏失败（${err.detail}，系统状态 ${status}）。去 系统设置 → 隐私与安全性 → 屏幕录制，把「知了」用 − 删掉，再把 ~/Applications/知了.app 拖进去加回来，然后重启知了`
          : `抓屏失败（${err.detail}）。确认屏幕未锁定后重试；如果仍然失败，可以在设置里运行「屏幕自检」查看详情`,
        kind: 'warn',
        timeout: 14000
      })
    } else {
      emitChat({
        type: 'toast',
        text: `截屏失败：${(err as Error).message}`,
        kind: 'error'
      })
    }
  }
}

/** ⌥A：看当前屏幕，给建议或操作计划 */
export function triggerLookAtScreen(): void {
  if (!requireKey()) return
  emitChat({ type: 'screen:look' })
}

/** 右耳 / ⌥V：语音通话 */
export function toggleVoice(): void {
  if (!requireKey()) return
  if (!isChatVisible()) showChat('bubble')
  emitChat({ type: 'call:toggle' })
}

/** 肚子 / 菜单：Skydive 边做边说 —— 语音控制自动模式 */
export function toggleSkydive(): void {
  if (!requireKey()) return
  if (!isChatVisible()) showChat('bubble')
  emitChat({ type: 'skydive:toggle' })
}

/** 头：点一下展开面板，再点收起 */
export function toggleChatPanel(): void {
  if (isChatVisible() && getChatMode() === 'panel') hideChat()
  else showChat('panel')
}
