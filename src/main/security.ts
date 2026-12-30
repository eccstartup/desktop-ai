import { shell } from 'electron'
import { installEditingContextMenu, installEditingShortcuts } from './editing'
import { isAppUrl } from './util'

export function isSafeExternalUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 统一准备所有应用窗口：
 * - 禁止跳到应用外的页面（否则远程页面会继承 preload 的全部能力）
 * - 新窗口只允许用系统浏览器打开 http/https
 * - 补上 macOS 非激活面板缺失的编辑快捷键与右键菜单
 */
export function hardenWebContents(wc: Electron.WebContents): void {
  const guard = (event: Electron.Event, url: string): void => {
    if (!isAppUrl(url)) event.preventDefault()
  }
  wc.on('will-navigate', guard)
  wc.on('will-redirect', guard)
  wc.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  installEditingShortcuts(wc)
  installEditingContextMenu(wc)
}
