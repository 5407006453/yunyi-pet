import { app, Notification } from 'electron'
import { openDatabase, closeDatabase, isAvailable, getSetting } from './store/wasmSqlite'
import { probeNodeSqlite } from './store/probe'
import { createPetWindow, showPetWindow, getPetWindow, startCursorWatch, stopCursorWatch } from './window'
import { createTray, destroyTray, showTrayBalloon } from './tray'
import { openSettingsWindow, bindPetWindow } from './settingsWindow'
import { registerIpc } from './ipc'
import { registerHotkey, stopHotkey, onHotkeyStatus } from './hotkey'
import { toggleQuickEntry, createQuickEntryWindow } from './quickEntryWindow'
import { startReminderScheduler, stopReminderScheduler, type FirePayload } from './reminders'
import { startOnlineTracker, stopOnlineTracker, getOnlineStats } from './online'
import { initOcr, shutdownOcr } from './ocr'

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

    const dbResult = await openDatabase()
    if (dbResult.ok) {
      console.log(`sqlite wasm: available (${dbResult.wasmPath})`)
      // D1 持久化自检：把上一次写入的测试键读出来，落在日志里
      console.log(`d1_test_key: ${getSetting('d1_test_key') ?? '(none)'}`)
    } else {
      console.log(`sqlite wasm: unavailable — ${dbResult.reason ?? 'unknown'}`)
    }

    const nodeProbe = await probeNodeSqlite()
    console.log(`node:sqlite: ${nodeProbe.available ? 'available' : 'unavailable'} (${nodeProbe.detail})`)

    registerIpc()
    bindPetWindow(() => getPetWindow())
    initOcr()

    createTray({
      onShow: () => showPetWindow(),
      onOpen: () => openSettingsWindow(),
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
    startOnlineTracker(() => sendToPet('online:changed', getOnlineStats()))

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
    stopCursorWatch()
    void shutdownOcr()
    closeDatabase()
    destroyTray()
  })
}
