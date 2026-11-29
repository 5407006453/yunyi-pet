import path from 'node:path'
import { BrowserWindow, screen } from 'electron'

let settingsWindow: BrowserWindow | null = null
let syncRevealTimer: ReturnType<typeof setTimeout> | null = null

/** 按当前显示器工作区收敛设置窗尺寸，避免 1080p 125% 被任务栏裁到底部 */
function preferredSettingsSize(): { width: number; height: number } {
  const area = screen.getPrimaryDisplay().workAreaSize
  return {
    width: Math.max(680, Math.min(880, area.width - 80)),
    height: Math.max(600, Math.min(820, area.height - 48))
  }
}

/** 小驿窗口的置顶开关：设置页打开时先让位，关掉再回到最上层 */
function petAlwaysOnTop(on: boolean): void {
  try {
    const pet = petRef()
    if (pet && !pet.isDestroyed()) pet.setAlwaysOnTop(on)
  } catch {
    /* 窗口还没建好，忽略 */
  }
}

/** 设置页打开时让小驿先躲起来，免得压住设置内容；关掉设置页她就回来 */
function petVisibility(show: boolean): void {
  try {
    const pet = petRef()
    if (!pet || pet.isDestroyed()) return
    if (show) {
      pet.showInactive()
    } else {
      pet.hide()
    }
  } catch {
    /* 忽略 */
  }
}

/** 延迟取 pet 窗口，避免和 window.ts 形成加载顺序问题 */
let petRef: () => BrowserWindow | null = () => null

export function bindPetWindow(getter: () => BrowserWindow | null): void {
  petRef = getter
}

/** 独立的设置窗口：正常的窗口边框 + 正常字号，跟小屏面板不是一个东西 */
export function openSettingsWindow(): BrowserWindow {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.show()
    settingsWindow.focus()
    return settingsWindow
  }

  settingsWindow = new BrowserWindow({
    ...preferredSettingsSize(),
    minWidth: 680,
    minHeight: 600,
    show: false,
    title: '云驿灵宠 · 设置',
    backgroundColor: '#0f1b20',
    autoHideMenuBar: true,
    maximizable: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  settingsWindow.on('ready-to-show', () => {
    settingsWindow?.show()
    const b = settingsWindow?.getBounds()
    console.log(`[settings] ready at ${b?.x},${b?.y} ${b?.width}x${b?.height}`)
    // 设置窗口打开时，小驿先躲开，否则会挡住设置页
    petVisibility(false)
  })
  settingsWindow.on('closed', () => {
    settingsWindow = null
    if (syncRevealTimer) {
      clearTimeout(syncRevealTimer)
      syncRevealTimer = null
    }
    petAlwaysOnTop(true)
    petVisibility(true)
  })

  const hash = '#/settings'
  if (process.env.ELECTRON_RENDERER_URL) {
    void settingsWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hash}`)
  } else {
    void settingsWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
      hash: '/settings'
    })
  }

  return settingsWindow
}

export function getSettingsWindow(): BrowserWindow | null {
  return settingsWindow
}

/** 设置窗口里改了什么，通知所有渲染窗（桌宠 / 速记 / 设置页自身）刷新 */
export function notifySettingsChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('settings:changed')
  }
}

export function isSettingsWindowOpen(): boolean {
  return Boolean(settingsWindow && !settingsWindow.isDestroyed())
}

/**
 * 同步反馈专用：设置页打开时桌宠本来被隐藏，这里临时让她露个面显示气泡，
 * 9 秒后如果设置页还开着就再躲回去；设置页已关闭则保持显示，不误伤正常桌宠。
 */
export function showPetForSync(ms = 9000): void {
  if (!isSettingsWindowOpen()) return
  petVisibility(true)
  if (syncRevealTimer) clearTimeout(syncRevealTimer)
  syncRevealTimer = setTimeout(() => {
    syncRevealTimer = null
    if (isSettingsWindowOpen()) petVisibility(false)
  }, Math.max(1000, ms))
}
