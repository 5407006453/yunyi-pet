import { app, Notification } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { openDatabase, closeDatabase, isAvailable, getSetting } from './store/wasmSqlite'
import { probeNodeSqlite } from './store/probe'
import { createPetWindow, showPetWindow, getPetWindow, startCursorWatch, stopCursorWatch } from './window'
import { createTray, destroyTray, showTrayBalloon } from './tray'
import { openSettingsWindow, bindPetWindow } from './settingsWindow'
import { openOnboardingWindow } from './onboardingWindow'
import { shouldShowOnboarding } from './onboarding'
import { installDiagnosticLogger } from './diagnostics'
import { notifyDatabaseError } from './dbGuard'
import { registerIpc } from './ipc'
import { startOutboxScheduler, stopOutboxScheduler } from './sync/outboxScheduler'
import { cleanupAuthTmp } from './auth'
import { notifySettingsChanged } from './settingsWindow'
import { registerHotkey, stopHotkey, onHotkeyStatus } from './hotkey'
import { toggleQuickEntry, createQuickEntryWindow } from './quickEntryWindow'
import { startReminderScheduler, stopReminderScheduler, type FirePayload } from './reminders'
import { startOnlineTracker, stopOnlineTracker, getOnlineStats } from './online'
import { openReportWindow } from './reportWindow'
import { initOcr, shutdownOcr } from './ocr'
import { initAutoUpdater, checkForUpdatesManual, checkForUpdatesWithFeedback } from './updater'
import { registerReleaseNotesIpc } from './releaseNotesIpc'
import { openReleaseNotesWindow } from './releaseNotesWindow'
import { evaluateStartupReleaseNotes } from './releaseNotesStore'

/**
 * 诊断 IPC 总开关：只在开发环境（未打包）打开。
 * preload 依赖同一个环境变量决定是否把 diag API 挂到 window.petApi；
 * 打包后的生产构建 = '0'，主进程不注册、渲染层也拿不到。
 */
process.env.PET_DIAG = app.isPackaged ? '0' : '1'

/** 往渲染层推事件（窗口还没建好时静默丢弃） */
function sendToPet(channel: string, payload: unknown): void {
  const win = getPetWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

// 主进程兜底：异常只写日志，不弹系统报错框，避免打断使用
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err?.stack ?? String(err))
})
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason)
})

/**
 * 固定正式 userData 目录为 %APPDATA%/yunyi-pet。
 * 打包后 productName 变成中文“云驿灵宠”，Electron 默认会新建一个“云驿灵宠”目录，
 * 导致旧账本、staging.env、加密 Token 全部“消失”。先显式锁定旧路径，再做测试隔离。
 */
if (!process.env.YUNYI_USER_DATA?.trim()) {
  try {
    app.setPath('userData', path.join(app.getPath('appData'), 'yunyi-pet'))
  } catch (err) {
    console.error('[userData] pin failed:', (err as Error).message)
  }
}

/**
 * 演示/自动化测试专用的数据目录隔离。
 * 只有显式设置 YUNYI_USER_DATA 才生效；正常启动完全不碰默认账本。
 * 这样录屏里点“确认入库”写的是临时 userData，不会污染站长真实数据。
 */
const demoUserData = process.env.YUNYI_USER_DATA
if (demoUserData && demoUserData.trim()) {
  try {
    const resolved = path.resolve(demoUserData.trim())
    fs.mkdirSync(resolved, { recursive: true })
    app.setPath('userData', resolved)
    console.log(`[demo] userData isolated: ${resolved}`)
  } catch (err) {
    console.error('[demo] userData isolation failed:', err)
  }
}

/**
 * Web 配置加载：只允许 URL / publishable key / 生产模式开关三个键。
 * 查找顺序（2026-11-27 修：干净机器装完云同步静默失效）：
 *   1. process.resourcesPath/staging.env —— 打包后由 extraResources 放进 resources/
 *   2. app.getAppPath()/.env.staging     —— 本地开发
 *   3. userData/staging.env              —— 开发机临时覆盖
 * 已存在的系统环境变量优先，不覆盖。绝不加载测试账号密码到主进程。
 */
function loadStagingEnv(): void {
  const allowed = new Set([
    'YUNYI_WEB_SUPABASE_URL',
    'YUNYI_WEB_SUPABASE_ANON_KEY',
    'YUNYI_ALLOW_PRODUCTION'
  ])
  const candidates = [
    path.join(process.resourcesPath, 'staging.env'),
    path.join(app.getAppPath(), '.env.staging'),
    path.join(app.getPath('userData'), 'staging.env')
  ]
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    try {
      const text = fs.readFileSync(file, 'utf8')
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        if (eq <= 0) continue
        const key = line.slice(0, eq).trim()
        if (!allowed.has(key)) continue
        let value = line.slice(eq + 1).trim()
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1)
        }
        if (value && !process.env[key]) process.env[key] = value
      }
      const urlSet = Boolean(process.env.YUNYI_WEB_SUPABASE_URL)
      const keySet = Boolean(process.env.YUNYI_WEB_SUPABASE_ANON_KEY)
      const production = process.env.YUNYI_ALLOW_PRODUCTION === '1' ? 'yes' : 'no'
      console.log(`[web-config] loaded ${file} (url=${urlSet ? 'yes' : 'no'}, key=${keySet ? 'yes' : 'no'}, allowProduction=${production})`)
      return
    } catch (err) {
      console.error(`[web-config] read ${file} failed:`, (err as Error).message)
    }
  }
}

// 单实例锁：第二次启动只唤出已有窗口（验收 V1 第 2 条）
const gotLock = app.requestSingleInstanceLock()

// 内存对照实验开关：PET_DISABLE_GPU=1 时关硬件加速，用于测 GPU 进程占用
if (process.env.PET_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration()
}
if (!gotLock) {
  // 已有实例在跑：不弹“已在运行”的错误框，直接把请求转给现有实例去打开设置。
  // second-instance 会收到这次启动事件。
  app.quit()
} else {
  app.on('second-instance', () => {
    showPetWindow()
    openSettingsWindow()
  })

  void app.whenReady().then(async () => {
    app.setAppUserModelId('net.myzxqy.yunyi.pet')
    installDiagnosticLogger()
    loadStagingEnv()
    // 清掉上次被杀进程留下的 web-auth.bin.*.tmp，避免每次启动堆积
    cleanupAuthTmp()

    const dbResult = await openDatabase()
    if (dbResult.ok) {
      console.log(`sqlite wasm: available (${dbResult.wasmPath})`)
      // D1 持久化自检：把上一次写入的测试键读出来，落在日志里
      console.log(`d1_test_key: ${getSetting('d1_test_key') ?? '(none)'}`)
    } else {
      console.log(`sqlite wasm: unavailable — ${dbResult.reason ?? 'unknown'}`)
      notifyDatabaseError(new Error(dbResult.reason ?? '本地数据库打开失败'), 'openDatabase')
    }

    const nodeProbe = await probeNodeSqlite()
    console.log(`node:sqlite: ${nodeProbe.available ? 'available' : 'unavailable'} (${nodeProbe.detail})`)

    registerIpc()
    registerReleaseNotesIpc()

    // 更新说明：新版本首次启动时读取下载完成时缓存的 Release Notes。
    const startupReleaseNotes = evaluateStartupReleaseNotes()
    if (startupReleaseNotes) {
      openReleaseNotesWindow()
    }

    // 自动更新：启动 4 秒后静默检查；断网/GitHub 失败只记日志，不影响主功能。
    initAutoUpdater({
      getPetWindowVisible: () => {
        const win = getPetWindow()
        return Boolean(win && !win.isDestroyed() && win.isVisible())
      }
    })
    setTimeout(() => {
      void checkForUpdatesManual().catch((error) => {
        console.error('[updater] startup check failed:', error)
      })
    }, 4000)

    // P0-D7：首次启动先完成 3 步引导；未完成前不创建桌宠主窗，避免引导被遮挡。
    if (shouldShowOnboarding()) {
      await openOnboardingWindow()
      if (app.isQuitting) return
    }

    // P0-D4：发件箱调度器（默认 NETWORK_SEND_ENABLED=false，只扫本地、不发网）
    startOutboxScheduler(() => notifySettingsChanged())
    bindPetWindow(() => getPetWindow())
    initOcr()

    createTray({
      onShow: () => showPetWindow(),
      onOpen: () => openSettingsWindow(),
      onReport: () => openReportWindow(),
      onCheckUpdate: () => {
        void checkForUpdatesWithFeedback().catch((error) => {
          console.error('[updater] tray check failed:', error)
        })
      },
      onQuit: () => {
        app.isQuitting = true
        app.quit()
      }
    })

    createPetWindow()
    startCursorWatch()
    if (process.env.PET_OPEN_SETTINGS === '1') {
      setTimeout(() => openSettingsWindow(), 900)
    }

    // 速记（P0-D2）：先建好隐藏的输入框窗口，再挂全局热键。
    // 热键注册失败必须看得见：托盘气泡 + 系统通知 + 日志，绝不静默失效。
    createQuickEntryWindow()
    onHotkeyStatus((s) => {
      if (s.registered) return
      const body = `${s.accelerator}：${s.reason}`
      showTrayBalloon('速记热键没生效', body)
      try {
        new Notification({ title: '速记热键没生效', body }).show()
      } catch {
        // 通知被系统禁用也就算了，下面还有日志
      }
      console.log(`[hotkey] 冲突可见：${body}`)
    })
    registerHotkey(() => toggleQuickEntry())

    // 提醒调度（到点 / 整点报时）+ 在线时长（自动检测梦幻客户端）
    startReminderScheduler((payload: FirePayload) => sendToPet('pet:event', payload))
    // 在线状态变化：游戏关掉 / 手动计时结束 → 自动弹一次"今日战报"（下线仪式）
    let wasOnline = false
    startOnlineTracker(() => {
      const stats = getOnlineStats()
      sendToPet('online:changed', stats)
      const active = Boolean(stats.autoActive || stats.manualActive)
      if (wasOnline && !active) {
        console.log('[report] 检测到下线，自动打开今日战报')
        setTimeout(() => openReportWindow(), 900)
      }
      wasOnline = active
    })

    app.on('activate', () => {
      if (isAvailable()) showPetWindow()
    })
  })

  // 托盘常驻应用：所有窗口关闭也不退出
  app.on('window-all-closed', () => {
    // 保持后台常驻，退出只走托盘菜单
  })

  app.on('before-quit', () => {
    app.isQuitting = true
  })

  app.on('will-quit', () => {
    stopHotkey()
    stopReminderScheduler()
    stopOnlineTracker()
    stopOutboxScheduler()
    stopCursorWatch()
    void shutdownOcr()
    closeDatabase()
    destroyTray()
  })
}

