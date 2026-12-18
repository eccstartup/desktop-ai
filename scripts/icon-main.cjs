// 用 Electron 自带的 Chromium 把图标 SVG 渲染成 PNG（不需要 Xcode / 额外依赖）
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..')
  const jobs = [
    { svg: 'build/icon.svg', out: 'build/icon-1024.png', size: 1024 },
    {
      svg: 'build/tray-icon.svg',
      out: 'build/tray-icon.png',
      size: 36,
      data: 'src/main/tray-icon-data.ts',
      exportName: 'TRAY_ICON_PNG_BASE64',
      comment: '状态栏图标 = 小美（三花猫），36px = 18pt @2x'
    },
    {
      svg: 'build/icon.svg',
      out: 'build/about-icon.png',
      size: 256,
      data: 'src/main/about-icon-data.ts',
      exportName: 'ABOUT_ICON_PNG_BASE64',
      comment: '关于页面图标 = 小美（三花猫），256px'
    }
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
    const html = `<!doctype html><html><head><style>
      svg { width: ${job.size}px !important; height: ${job.size}px !important; display: block; }
    </style></head><body style="margin:0;background:transparent">
      <div style="width:${job.size}px;height:${job.size}px">${svg}</div></body></html>`

    win.setSize(job.size, job.size)
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 600))
    const image = await win.webContents.capturePage()
    const png = image.toPNG()
    fs.writeFileSync(path.join(root, job.out), png)
    console.log(job.out, 'written', image.getSize())
    if (job.data) {
      const dataFile = path.join(root, job.data)
      fs.writeFileSync(
        dataFile,
        `// 自动生成：npm run icon（${job.svg} → ${job.size}px PNG）\n` +
          `// ${job.comment}\n` +
          `export const ${job.exportName} = '${png.toString('base64')}'\n`
      )
      console.log('icon data written', dataFile)
    }
  }
  win.destroy()
  app.quit()
})
