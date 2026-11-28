/**
 * 渲染层“当前服务器”的唯一来源。
 *
 * 设置窗和快速录入窗是两个独立 BrowserWindow，但同源，共用 localStorage。
 * 这里只存一个 time/free 标记；真正的数据隔离在主进程 SQLite 的
 * (server_type, item_key) 复合键与 trades.server_type 上。
 */
import { isServerType, normalizeServerType, type ServerType } from '../../shared/parse/serverType'

export const ACTIVE_SERVER_KEY = 'yunyi.activeServer'

export function readActiveServer(): ServerType {
  try {
    return normalizeServerType(window.localStorage.getItem(ACTIVE_SERVER_KEY))
  } catch {
    return 'time'
  }
}

export function writeActiveServer(server: ServerType): void {
  if (!isServerType(server)) return
  try {
    window.localStorage.setItem(ACTIVE_SERVER_KEY, server)
  } catch {
    // localStorage 不可用时退回时间服，不阻断界面
  }
}

/** 跨窗口同步：设置窗切换服务器时，已打开的快速录入窗跟着切 */
export function onActiveServerChange(handler: (server: ServerType) => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key !== ACTIVE_SERVER_KEY) return
    handler(normalizeServerType(event.newValue))
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}
