import { app } from 'electron'
import { IS_WINDOWS } from './index'

/** 登录后自启。Windows 上显式给出当前可执行文件，避免被注册到错误的目标。 */
export function setAutoLaunch(openAtLogin: boolean): void {
  if (IS_WINDOWS) {
    // 开发态 process.execPath 是 Electron 本身，写进注册表会启动成错误入口
    if (!app.isPackaged) return
    app.setLoginItemSettings({ openAtLogin, path: process.execPath, args: [] })
    return
  }
  app.setLoginItemSettings({ openAtLogin })
}
