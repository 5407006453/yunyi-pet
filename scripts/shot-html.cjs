/**
 * 把一个本地 HTML 渲染成 PNG（用于把终端输出做成可交付证据图）。
 * 用法：electron.exe scripts\shot-html.cjs <html路径> <png输出路径> [宽] [高]
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')

const [htmlPath, outPath, w, h] = process.argv.slice(2)
const width = Number(w || 1160)
const height = Number(h || 760)

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    backgroundColor: '#0d1117',
    webPreferences: { offscreen: true }
  })
  await win.loadFile(htmlPath)
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage()
  fs.writeFileSync(outPath, img.toPNG())
  console.log(`saved = ${outPath} (${img.getSize().width}x${img.getSize().height})`)
  app.quit()
})
