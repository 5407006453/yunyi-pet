/**
 * 主进程 / preload / 渲染层共享的同步类型。
 * 只描述本地状态和 UI 结果，不包含 token、endpoint 或任何密钥。
 */

/**
 * 账本行的同步状态。
 * queued = 已进本地 outbox 等发送（P0-D4 起成为主路径）；
 * 其余是旧枚举，保留给历史数据与兼容查询。
 */
export type SyncStatus = 'unsynced' | 'queued' | 'synced' | 'local_only' | 'failed'

export type SyncStats = {
  unsynced: number
  synced: number
  /** 产出流水：Web trade_records 没有落点，只留本地，不计入失败 */
  localOnly: number
  failed: number
  total: number
}

export type SyncRunCode =
  | 'NOT_LOGGED_IN'
  | 'CONFIG_MISSING'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN'
  | 'PRODUCTION_BLOCKED'
  | 'NOT_STAGING'
  | 'NETWORK'
  | 'HTTP_ERROR'
  | 'INVALID_PAYLOAD'
  | 'SERVER_TYPE_MISMATCH'
  | 'DB'
  | 'NO_PENDING'

export type SyncRunResult = {
  ok: boolean
  code?: SyncRunCode
  total: number
  synced: number
  failed: number
  /** 本次识别到的产出流水数量：不进入 failed，只提示“暂不支持云端” */
  skippedProduce: number
  message: string
}
