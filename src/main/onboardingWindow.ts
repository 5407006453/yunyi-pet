import path from 'node:path'
import { app, BrowserWindow, screen } from 'electron'
import { cancelHotkeyTest } from './hotkey'

let onboardingWindow: BrowserWindow | null = null
let completed = false
let resolveClosed: (() => void) | null = null

function preferredSize(): { width: number; height: number } {
  const area = screen.getPrimaryDisplay().workAreaSize
  return {
    width: Math.max(720, Math.min(820, area.width - 80)),
    height: Math.max(560, Math.min(640, area.height - 48))
  }
}

/** 首次启动引导窗：独立模态风格窗口，未完成前不允许直接关闭。 */
export function openOnboardingWindow(): Promise<void> {
  if (onboardingWindow && !onboardingWindow.isDestroyed()) {
    if (onboardingWindow.isMinimized()) onboardingWindow.restore()
    onboardingWindow.show()
    onboardingWindow.focus()
    return Promise.resolve()
  }

  completed = false
  return new Promise((resolve) => {
    resolveClosed = resolve
    onboardingWindow = new BrowserWindow({
      ...preferredSize(),
      minWidth: 720,
      minHeight: 560,
      show: false,
      title: '云驿灵宠 · 首次使用引导',
      backgroundColor: '#0f1b20',
      autoHideMenuBar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    onboardingWindow.on('ready-to-show', () => {
      onboardingWindow?.show()
      onboardingWindow?.focus()
    })

    onboardingWindow.on('close', (event) => {
      // 引导未完成时禁止点 X / Alt+F4 绕过第 1 步；应用退出除外。
      if (!completed && !app.isQuitting) event.preventDefault()
    })

    onboardingWindow.on('closed', () => {
      try {
        cancelHotkeyTest()
      } catch {
        // 窗口关闭阶段热键模块不可用也不能影响退出
      }
      onboardingWindow = null
      const resolve = resolveClosed
      resolveClosed = null
      resolve?.()
    })

    const hash = '#/onboarding'
    if (process.env.ELECTRON_RENDERER_URL) {
      void onboardingWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hash}`)
    } else {
      void onboardingWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
        hash: '/onboarding'
      })
    }
  })
}

export function completeOnboardingWindow(): void {
  completed = true
  if (onboardingWindow && !onboardingWindow.isDestroyed()) {
    onboardingWindow.close()
  }
}

export function getOnboardingWindow(): BrowserWindow | null {
  return onboardingWindow && !onboardingWindow.isDestroyed() ? onboardingWindow : null
}

export function isOnboardingWindowOpen(): boolean {
  return Boolean(onboardingWindow && !onboardingWindow.isDestroyed())
}
