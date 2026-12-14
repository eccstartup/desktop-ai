const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'out', 'preload', 'index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  await win.loadFile(path.join(__dirname, '..', 'out', 'renderer', 'index.html'), {
    hash: '/overlay?preview=1'
  })
  await new Promise((r) => setTimeout(r, 1200))
  const img = await win.webContents.capturePage()
  fs.writeFileSync(path.join(__dirname, '..', '.cache', 'overlay.png'), img.toPNG())
  console.log('overlay preview saved')
  app.quit()
})
