import { BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'

/**
 * 知了 的窗口都是 accessory 应用里的非激活面板（BrowserWindow type: 'panel'）。
 * macOS 不会给这种面板走应用菜单的按键等价路径，⌘C / ⌘V / ⌘X 因此到不了
 * 页面：选中回复文字后复制不了，输入框里也粘贴不了，只剩每条消息自带的
 * 「复制」按钮能复制全文。这里在按键送到页面前直接执行浏览器编辑命令。
 */
export function installEditingShortcuts(
  wc: Electron.WebContents,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'darwin') return
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.meta || input.control || input.alt || input.shift) return
    const key = input.key.toLowerCase()
    if (key === 'c') {
      event.preventDefault()
      wc.copy()
    } else if (key === 'x') {
      event.preventDefault()
      wc.cut()
    } else if (key === 'v') {
      event.preventDefault()
      wc.paste()
    }
  })
}

/**
 * 给面板里的文字补一个右键菜单：有选区时可以复制所选内容或全选，
 * 输入框 / 编辑器里还提供剪切、粘贴。没有菜单栏的应用同样没有系统右键菜单。
 */
export function installEditingContextMenu(
  wc: Electron.WebContents,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'darwin') return
  wc.on('context-menu', (_event, params) => {
    const template: MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      template.push(
        { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText) {
      template.push(
        { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      )
    }
    if (params.linkURL && /^https?:/i.test(params.linkURL)) {
      if (template.length) template.push({ type: 'separator' })
      template.push({ label: '在浏览器中打开链接', click: () => void shell.openExternal(params.linkURL) })
    }
    if (!template.length) return
    const win = BrowserWindow.fromWebContents(wc)
    Menu.buildFromTemplate(template).popup(win ? { window: win } : undefined)
  })
}
