import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ProgressInfo, UpdateInfo } from 'electron-updater'
import type { UpdateCheckResult, UpdateStatus } from '../shared/updates'
import { normalizeReleaseNotes } from '../shared/releaseNotes'
import { savePendingReleaseNotes } from './releaseNotesStore'

let initialized = false
let checkPromise: Promise<UpdateCheckResult> | null = null
let downloadedInfo: UpdateInfo | null = null

function sendStatus(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('update:status', status)
    }
  }
}

function pickDialogParent(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed() && focused.isVisible()) {
    return focused
  }

  return (
    BrowserWindow.getAllWindows().find(
      (win) => !win.isDestroyed() && win.isVisible() && !win.isMinimized()
    ) ?? null
  )
}

async function promptInstall(info: UpdateInfo): Promise<void> {
  const parent = pickDialogParent()
  const wasAlwaysOnTop = parent?.isAlwaysOnTop() ?? false

  const options = {
    type: 'info' as const,
    title: '新版本已就绪',
    message: `云驿灵宠 ${info.version} 已下载完成`,
    detail:
      '点击“确定重启”后会关闭当前应用并完成安装；选择“稍后”可稍后在设置页手动安装。',
    buttons: ['确定重启', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  }

  if (parent) {
    if (parent.isMinimized()) parent.restore()
    parent.setAlwaysOnTop(true)
    parent.focus()
  }

  try {
    const result = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)

    if (result.response === 0) {
      autoUpdater.quitAndInstall(false, true)
    }
  } finally {
    if (parent && !parent.isDestroyed()) {
      parent.setAlwaysOnTop(wasAlwaysOnTop)
    }
  }
}

export function initAutoUpdater(): void {
  if (initialized) return
  initialized = true

  const feedUrl = process.env.YUNYI_UPDATE_FEED_URL?.trim()
  const devEnabled =
    app.isPackaged || Boolean(feedUrl || process.env.YUNYI_UPDATE_DEV === '1')

  // 普通 npm run dev 不自动检查，避免缺少 dev-app-update.yml 时刷错误日志。
  if (!devEnabled) {
    console.log(
      '[updater] dev mode: skip startup check; set YUNYI_UPDATE_DEV=1 or YUNYI_UPDATE_FEED_URL to test'
    )
    return
  }

  try {
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = true

    autoUpdater.logger = {
      info: (...args: unknown[]) => console.log('[updater]', ...args),
      warn: (...args: unknown[]) => console.warn('[updater]', ...args),
      error: (...args: unknown[]) => console.error('[updater]', ...args),
      debug: (...args: unknown[]) => console.debug('[updater]', ...args)
    }

    // 开发态允许读取项目根目录 dev-app-update.yml；打包态使用 electron-builder 生成的 app-update.yml。
    if (!app.isPackaged) {
      autoUpdater.forceDevUpdateConfig = true
    }

    // 仅测试用：允许通过环境变量指向本地 generic feed；正式用户不设置该变量。
    if (feedUrl) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl })
    }

    autoUpdater.on('checking-for-update', () => {
      sendStatus({ phase: 'checking' })
    })

    autoUpdater.on('update-available', (info) => {
      downloadedInfo = null
      sendStatus({
        phase: 'available',
        version: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes)
      })
    })

    autoUpdater.on('update-not-available', (info) => {
      sendStatus({ phase: 'not-available', version: info?.version })
    })

    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      sendStatus({
        phase: 'downloading',
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      downloadedInfo = info
      try {
        savePendingReleaseNotes(info.version, normalizeReleaseNotes(info.releaseNotes))
      } catch (error) {
        // 缓存失败不能阻断重启安装；新版本启动时会走通用兜底文案。
        console.error('[updater] save release notes failed:', error)
      }
      sendStatus({ phase: 'downloaded', version: info.version })
      void promptInstall(info)
    })

    autoUpdater.on('error', (error: Error) => {
      // 断网、GitHub 访问失败、feed 解析失败都只记录和下发状态，不抛到主进程。
      console.error('[updater] error:', error?.message ?? error)
      sendStatus({
        phase: 'error',
        message: error?.message ?? String(error)
      })
    })

    ipcMain.handle('update:check', () => checkForUpdatesManual())

    ipcMain.handle('update:install', () => {
      if (!downloadedInfo) {
        return { ok: false, reason: 'no-downloaded-update' }
      }
      autoUpdater.quitAndInstall(false, true)
      return { ok: true }
    })
  } catch (error) {
    console.error('[updater] init failed:', error)
    sendStatus({
      phase: 'error',
      message: error instanceof Error ? error.message : String(error)
    })
  }
}

export function checkForUpdatesManual(): Promise<UpdateCheckResult> {
  if (checkPromise) return checkPromise

  checkPromise = (async () => {
    try {
      const result = await autoUpdater.checkForUpdates()
      return {
        ok: true,
        available: Boolean(result?.updateInfo),
        version: result?.updateInfo?.version
      }
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error)
      }
    } finally {
      checkPromise = null
    }
  })()

  return checkPromise
}
