import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 开发期截图钩子：设置 ZHILIAO_SHOT_DIR 后，把窗口内容渲染成 PNG。
 * 仅用于本地看界面效果，打包后不会触发。
 */
export function devShot(win: BrowserWindow, label: string, delayMs = 1600): void {
  const dir = process.env['ZHILIAO_SHOT_DIR']
  if (!dir) return
  setTimeout(async () => {
    try {
      const image = await win.webContents.capturePage()
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `${label}.png`), image.toPNG())
      if (process.env['ZHILIAO_SHOT_QUIT'] === '1') app.quit()
    } catch {
      /* ignore */
    }
  }, delayMs)
}
