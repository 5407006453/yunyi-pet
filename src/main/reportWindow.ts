/**
 * 今日战报窗口（P2）
 *
 * 一个独立的无边框小窗，卡片式排版（透明底 + CSS 圆角），置顶但不占任务栏。
 * 数据全部来自本地 SQLite（`trades:day-report`），不发网络、不写 outbox。
 */

import path from 'node:path'
import { BrowserWindow, screen } from 'electron'

const WIDTH = 420
const HEIGHT = 508

let reportWindow: BrowserWindow | null = null

export function getReportWindow(): BrowserWindow | null {
  return reportWindow
}

export function isReportOpen(): boolean {
  return Boolean(reportWindow && !reportWindow.isDestroyed())
}

export function openReportWindow(): BrowserWindow {
  if (reportWindow && !reportWindow.isDestroyed()) {
    reportWindow.show()
    reportWindow.moveTop()
    reportWindow.focus()
    reportWindow.webContents.send('report:refresh')
    return reportWindow
  }

  const cursor = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(cursor).workArea
  const x = Math.round(area.x + (area.width - WIDTH) / 2)
  const y = Math.round(area.y + (area.height - HEIGHT) / 2)

  reportWindow = new BrowserWindow({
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
    title: '小驿 · 今日战报',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  reportWindow.setAlwaysOnTop(true, 'screen-saver')
  const win = reportWindow
  win.on('page-title-updated', (e) => {
    e.preventDefault()
    win.setTitle('小驿 · 今日战报')
  })
  win.on('ready-to-show', () => {
    win.show()
    win.moveTop()
    win.focus()
  })
  win.on('closed', () => {
    // 只清理当前这一代窗口；关闭异步完成前若已打开新战报，不能把新窗口引用误清空。
    if (reportWindow === win) reportWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void reportWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/report`)
  } else {
    void reportWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
      hash: '/report'
    })
  }

  console.log(`[report] open at ${x},${y} ${WIDTH}x${HEIGHT}`)
  return reportWindow
}

export function closeReportWindow(): void {
  const win = reportWindow
  if (!win || win.isDestroyed()) {
    reportWindow = null
    return
  }
  if (reportWindow === win) reportWindow = null
  win.close()
}
