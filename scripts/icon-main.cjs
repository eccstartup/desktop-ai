// 用 Electron 自带的 Chromium 把图标 SVG 渲染成 PNG（不需要 Xcode / 额外依赖）
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..')
  const jobs = [
    { svg: 'build/icon.svg', out: 'build/icon-1024.png', size: 1024 },
    { svg: 'build/tray-icon.svg', out: 'build/tray-icon.png', size: 36, tray: true }
  ]

  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true }
  })

  for (const job of jobs) {
    const svg = fs.readFileSync(path.join(root, job.svg), 'utf8')
    const html = `<!doctype html><html><body style="margin:0;background:transparent">
      <div style="width:${job.size}px;height:${job.size}px">${svg}</div></body></html>`

    win.setSize(job.size, job.size)
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 600))
    const image = await win.webContents.capturePage()
    const png = image.toPNG()
    fs.writeFileSync(path.join(root, job.out), png)
    console.log(job.out, 'written', image.getSize())
    if (job.tray) {
      const dataFile = path.join(root, 'src', 'main', 'tray-icon-data.ts')
      fs.writeFileSync(
        dataFile,
        `// 自动生成：npm run icon（build/tray-icon.svg → 36px PNG）\n` +
          `// 状态栏图标 = 小美（三花猫），36px = 18pt @2x\n` +
          `export const TRAY_ICON_PNG_BASE64 = '${png.toString('base64')}'\n`
      )
      console.log('tray icon data written', dataFile)
    }
  }
  win.destroy()
  app.quit()
})
