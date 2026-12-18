// 用 Electron 自带的 Chromium 把图标 SVG 渲染成 PNG / ICO（不需要 Xcode / 额外依赖）
const { app, BrowserWindow, nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.disableHardwareAcceleration()

/** 把多张 PNG 放进一个 ICO 容器（Vista+ 支持 PNG 帧）。宽高 0 表示 256。 */
function buildIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  const images = []
  const dirs = []
  let offset = 6 + entries.length * 16
  for (const entry of entries) {
    const dir = Buffer.alloc(16)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 0)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 1)
    dir.writeUInt8(0, 2)
    dir.writeUInt8(0, 3)
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(entry.png.length, 8)
    dir.writeUInt32LE(offset, 12)
    dirs.push(dir)
    images.push(entry.png)
    offset += entry.png.length
  }
  return Buffer.concat([header, ...dirs, ...images])
}

function writeIco(file, image, sizes) {
  const entries = sizes.map((size) => ({
    size,
    png: image.resize({ width: size, height: size, quality: 'best' }).toPNG()
  }))
  fs.writeFileSync(file, buildIco(entries))
  console.log(file, 'written', sizes.join(','))
}

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..')
  const jobs = [
    {
      svg: 'build/icon.svg',
      out: 'build/icon-1024.png',
      size: 1024,
      ico: {
        out: 'build/icon.ico',
        sizes: [16, 20, 24, 32, 40, 48, 64, 128, 256]
      }
    },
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
    },
    {
      svg: 'build/tray-icon.svg',
      out: null,
      size: 256,
      ico: {
        out: 'build/tray-icon.ico',
        sizes: [16, 20, 24, 32, 40, 48]
      }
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
    if (job.out) {
      fs.writeFileSync(path.join(root, job.out), png)
      console.log(job.out, 'written', image.getSize())
    }
    if (job.ico) {
      writeIco(path.join(root, job.ico.out), nativeImage.createFromBuffer(png), job.ico.sizes)
    }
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
