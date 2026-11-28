import path from 'node:path'
import { BrowserWindow, screen } from 'electron'

const WIDTH = 560
const HEIGHT = 680

let releaseNotesWindow: BrowserWindow | null = null

export function getReleaseNotesWindow(): BrowserWindow | null {
  return releaseNotesWindow
}

export function isReleaseNotesOpen(): boolean {
  return Boolean(releaseNotesWindow && !releaseNotesWindow.isDestroyed())
}

export function openReleaseNotesWindow(): BrowserWindow {
  if (releaseNotesWindow && !releaseNotesWindow.isDestroyed()) {
    if (releaseNotesWindow.isMinimized()) releaseNotesWindow.restore()
    releaseNotesWindow.show()
    releaseNotesWindow.moveTop()
    releaseNotesWindow.focus()
    return releaseNotesWindow
  }

  const area = screen.getPrimaryDisplay().workArea
  const x = Math.round(area.x + (area.width - WIDTH) / 2)
  const y = Math.round(area.y + (area.height - HEIGHT) / 2)

  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    x,
    y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    title: '云驿灵宠 · 更新说明',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  releaseNotesWindow = win
  win.setAlwaysOnTop(true, 'screen-saver')

  win.on('page-title-updated', (event) => {
    event.preventDefault()
    win.setTitle('云驿灵宠 · 更新说明')
  })

  win.on('ready-to-show', () => {
    win.show()
    win.moveTop()
    win.focus()
  })

  win.on('closed', () => {
    // 只清理当前这一代窗口，避免旧窗口关闭事件清空新窗口引用。
    if (releaseNotesWindow === win) releaseNotesWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/release-notes`)
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
      hash: '/release-notes'
    })
  }

  console.log(`[release-notes] window open at ${x},${y} ${WIDTH}x${HEIGHT}`)
  return win
}

export function closeReleaseNotesWindow(): void {
  const win = releaseNotesWindow
  if (!win || win.isDestroyed()) {
    releaseNotesWindow = null
    return
  }

  releaseNotesWindow = null
  win.close()
}
