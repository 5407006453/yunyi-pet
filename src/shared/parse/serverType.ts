/**
 * 服务器双轨：时间服 / 畅玩服。
 *
 * 本地所有资产数据（流水、库存、产出）都必须带 server_type；
 * 任何库存查询、统计都先按服过滤，禁止跨服串号。
 */

export type ServerType = 'time' | 'free'

export const SERVER_TYPES: ServerType[] = ['time', 'free']

export function isServerType(value: unknown): value is ServerType {
  return value === 'time' || value === 'free'
}

/** 老库/旧请求没有 server_type 时统一落到时间服，避免升级后丢数据 */
export function normalizeServerType(value: unknown): ServerType {
  return isServerType(value) ? value : 'time'
}

export function serverLabel(server: ServerType): string {
  return server === 'free' ? '畅玩服' : '时间服'
}

/** 库存/聚合键的服前缀；只用于纯逻辑测试或本地 Map，不写进 DB 主键字段 */
export function serverStockKey(server: ServerType, itemKey: string): string {
  return `${server}|${itemKey}`
}
