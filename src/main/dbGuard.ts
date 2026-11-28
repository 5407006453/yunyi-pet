import { BrowserWindow, dialog, ipcMain } from 'electron'
import { exportDiagnosticBundle } from './diagnostics'

/**
 * P0-D7 任务 B：本地 SQLite 读写失败兜底。
 * 目标：主进程不闪退，用户看到明确弹窗，并可一键导出脱敏诊断包。
 */

let lastShownAt = 0
let exporting = false
let ipcGuardInstalled = false

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isDatabaseError(error: unknown): boolean {
  const message = errorMessage(error)
  return /sqlite|sql\.js|database|disk i\/o|database is locked|no such table|constraint failed|SQLITE_|pet-db\.sqlite/i.test(
    message
  )
}

async function showDatabaseErrorDialog(error: unknown, context?: string): Promise<void> {
  const message = errorMessage(error)
  const detail = context ? `${context}\n${message}` : message
  const parent = BrowserWindow.getFocusedWindow()
  const options = {
    type: 'error' as const,
    title: '本地库保存失败',
    message: '本地库保存失败，请联系客服并导出日志',
    detail,
    buttons: ['导出诊断日志', '知道了'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  }

  const result = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options)

  if (result.response !== 0 || exporting) return
  exporting = true
  try {
    const exported = await exportDiagnosticBundle({ source: 'database-error', context: context ?? null })
    if (exported.ok && exported.path) {
      await dialog.showMessageBox({
        type: 'info',
        title: '诊断日志已导出',
        message: '诊断日志已保存，请把该 ZIP 发给客服。',
        detail: exported.path,
        buttons: ['知道了'],
        defaultId: 0
      })
    } else if (!exported.canceled) {
      await dialog.showMessageBox({
        type: 'warning',
        title: '诊断日志导出失败',
        message: exported.reason || '请稍后从设置页重试导出诊断日志。',
        buttons: ['知道了'],
        defaultId: 0
      })
    }
  } finally {
    exporting = false
  }
}

export function notifyDatabaseError(error: unknown, context?: string): void {
  const message = errorMessage(error)
  console.error(`[db-guard] ${context ?? 'database'} failed:`, message)

  // 同一错误短时间内只弹一次，避免 IPC 轮询或连续写失败刷屏。
  const now = Date.now()
  if (now - lastShownAt < 3000) return
  lastShownAt = now
  void showDatabaseErrorDialog(error, context)
}

/** 给所有 IPC handler 加数据库错误兜底；非数据库错误仍按原行为 reject。 */
export function installIpcDbGuard(): void {
  if (ipcGuardInstalled) return
  ipcGuardInstalled = true

  const anyIpc = ipcMain as unknown as {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => void
  }
  const originalHandle = anyIpc.handle.bind(ipcMain)

  anyIpc.handle = (channel: string, listener: (...args: unknown[]) => unknown) => {
    originalHandle(channel, async (event, ...args) => {
      try {
        return await listener(event, ...args)
      } catch (error) {
        if (isDatabaseError(error)) notifyDatabaseError(error, `ipc:${channel}`)
        throw error
      }
    })
  }
}
