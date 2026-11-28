import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ProgressInfo, UpdateInfo } from 'electron-updater'
import type { UpdateCheckResult, UpdateStatus } from '../shared/updates'
import { normalizeReleaseNotes } from '../shared/releaseNotes'
import { savePendingReleaseNotes } from './releaseNotesStore'

let initialized = false
let checkPromise: Promise<UpdateCheckResult> | null = null
let downloadedInfo: UpdateInfo | null = null
let installRequested = false

function sendStatus(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('update:status', status)
    }
  }
}

// 0.3.4-beta：下载完成后不再弹原生对话框，唯一交互入口是渲染层 UpdateNotifier 卡片。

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
      installRequested = false
      try {
        savePendingReleaseNotes(info.version, normalizeReleaseNotes(info.releaseNotes))
      } catch (error) {
        // 缓存失败不能阻断重启安装；新版本启动时会走通用兜底文案。
        console.error('[updater] save release notes failed:', error)
      }
      // 只广播一次 downloaded 状态；渲染层负责唯一卡片和语音，主进程不再弹原生框。
      sendStatus({ phase: 'downloaded', version: info.version })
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
      if (installRequested) {
        return { ok: true, reason: 'install-already-requested' }
      }
      if (!downloadedInfo) {
        return { ok: false, reason: 'no-downloaded-update' }
      }

      installRequested = true
      try {
        // isSilent=true：不显示 NSIS 向导；isForceRunAfter=true：安装完成后自动启动应用。
        autoUpdater.quitAndInstall(true, true)
        return { ok: true }
      } catch (error) {
        installRequested = false
        console.error('[updater] quitAndInstall failed:', error)
        return {
          ok: false,
          reason: error instanceof Error ? error.message : String(error)
        }
      }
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
