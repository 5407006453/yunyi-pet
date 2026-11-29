import { app, BrowserWindow, ipcMain, Notification } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ProgressInfo, UpdateInfo } from 'electron-updater'
import {
  resolveManualUpdateCheckResult,
  shouldSkipPeriodicUpdateCheck,
  type UpdateCheckResult,
  type UpdateStatus
} from '../shared/updates'
import { normalizeReleaseNotes, type ReleaseNotesSource } from '../shared/releaseNotes'
import { savePendingReleaseNotes } from './releaseNotesStore'
import { fetchCloudUpdateNotes } from './updateNotes'
import { showTrayBalloon } from './tray'

const PERIODIC_CHECK_MS = 30 * 60 * 1000

let initialized = false
let checkPromise: Promise<UpdateCheckResult> | null = null
let downloadedInfo: UpdateInfo | null = null
let installRequested = false
let lastStatus: UpdateStatus | null = null
let periodicTimer: NodeJS.Timeout | null = null
let petWindowVisibleGetter: (() => boolean) | null = null

function sendStatus(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('update:status', status)
    }
  }
}

function cacheAndSendStatus(status: UpdateStatus): void {
  lastStatus = status
  sendStatus(status)
}

function isPetWindowVisible(): boolean {
  try {
    return Boolean(petWindowVisibleGetter?.())
  } catch {
    return false
  }
}

/**
 * 桌宠主窗隐藏到托盘时，更新卡片不可见；用托盘气泡 + 系统通知兜底。
 * 主窗可见时不重复打扰，渲染层卡片已经是主交互入口。
 */
function notifyUpdateFallback(title: string, body: string): void {
  if (isPetWindowVisible()) return

  try {
    showTrayBalloon(title, body)
  } catch (error) {
    console.error('[updater] tray balloon failed:', error)
  }

  try {
    new Notification({ title, body }).show()
  } catch (error) {
    console.error('[updater] notification failed:', error)
  }
}

// 0.3.4-beta：下载完成后不再弹原生对话框，唯一交互入口是渲染层 UpdateNotifier 卡片。

export function initAutoUpdater(options: { getPetWindowVisible?: () => boolean } = {}): void {
  if (initialized) return
  initialized = true
  petWindowVisibleGetter = options.getPetWindowVisible ?? null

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
      cacheAndSendStatus({ phase: 'checking' })
    })

    autoUpdater.on('update-available', (info) => {
      downloadedInfo = null
      // 提前预热云端日志缓存；下载完成时通常可直接命中。
      void fetchCloudUpdateNotes(info.version, feedUrl)
      cacheAndSendStatus({
        phase: 'available',
        version: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes)
      })
      notifyUpdateFallback(
        `发现新版本 v${info.version}`,
        '小驿正在后台下载，完成后会在托盘提醒你。'
      )
    })

    autoUpdater.on('update-not-available', (info) => {
      cacheAndSendStatus({ phase: 'not-available', version: info?.version })
    })

    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      cacheAndSendStatus({
        phase: 'downloading',
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond
      })
    })

    autoUpdater.on('update-downloaded', async (info) => {
      downloadedInfo = info
      installRequested = false

      const cloudNotes = await fetchCloudUpdateNotes(info.version, feedUrl)
      const githubNotes = normalizeReleaseNotes(info.releaseNotes)
      const notes = cloudNotes ?? githubNotes
      const source: ReleaseNotesSource = cloudNotes
        ? 'cloud'
        : githubNotes
          ? 'github'
          : 'fallback'

      try {
        savePendingReleaseNotes(info.version, notes, source)
      } catch (error) {
        // 缓存失败不能阻断重启安装；新版本启动时会走通用兜底文案。
        console.error('[updater] save release notes failed:', error)
      }

      // 只广播一次 downloaded 状态；渲染层负责唯一卡片和语音，主进程不再弹原生框。
      cacheAndSendStatus({ phase: 'downloaded', version: info.version })
      notifyUpdateFallback(
        `新版本 v${info.version} 已下载完成`,
        '点击托盘“显示小驿”，在更新卡片中选择“立即重启升级”。'
      )
    })

    autoUpdater.on('error', (error: Error) => {
      // 断网、GitHub 访问失败、feed 解析失败都只记录和下发状态，不抛到主进程。
      console.error('[updater] error:', error?.message ?? error)
      cacheAndSendStatus({
        phase: 'error',
        message: error?.message ?? String(error)
      })
    })

    ipcMain.handle('update:get-status', () => lastStatus)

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

    // 桌宠长期常驻时，启动检查之后还要周期性复查；已有下载/安装流程时不重复发起。
    if (!periodicTimer) {
      periodicTimer = setInterval(() => {
        if (shouldSkipPeriodicUpdateCheck(lastStatus, installRequested)) return
        void checkForUpdatesManual().catch((error) => {
          console.error('[updater] periodic check failed:', error)
        })
      }, PERIODIC_CHECK_MS)
      periodicTimer.unref?.()
    }
  } catch (error) {
    console.error('[updater] init failed:', error)
    cacheAndSendStatus({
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
      return resolveManualUpdateCheckResult(result)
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

/**
 * 托盘 / 桌宠右键菜单共用的手动检查入口。
 * 发现新版本时交给更新卡片和已有的托盘兜底，不重复弹两次；
 * “已是最新”或检查失败必须给一次可见反馈，否则菜单点击像没反应。
 */
export async function checkForUpdatesWithFeedback(): Promise<UpdateCheckResult> {
  const result = await checkForUpdatesManual()
  if (!result.ok) {
    showTrayBalloon('检查更新失败', result.reason || '请稍后重试')
  } else if (!result.available) {
    showTrayBalloon('当前已是最新版本', `云驿灵宠 v${app.getVersion()}`)
  }
  return result
}
