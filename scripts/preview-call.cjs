// 预览「打电话」界面：#/chat?call=1
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 400,
    height: 364,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'out', 'preload', 'index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  await win.loadFile(path.join(__dirname, '..', 'out', 'renderer', 'index.html'), {
    hash: '/chat?call=1'
  })
  await new Promise((r) => setTimeout(r, 1000))
  const img = await win.webContents.capturePage()
  fs.writeFileSync(path.join(__dirname, '..', '.cache', 'call.png'), img.toPNG())
  console.log('call preview saved')
  app.quit()
})
