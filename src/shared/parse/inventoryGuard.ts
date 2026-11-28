/**
 * 卖出库存守门员（纯函数，不碰 DB / UI / 网络）
 *
 * 规则：
 * - 数量必须 > 0
 * - 标准化 itemKey 在该服本地库存表里必须存在
 * - 该服现有库存必须 >= 本次卖出数量
 * 三条任一不满足 → ok=false，调用方必须在写流水前拦住。
 */

import type { ServerType } from './serverType'

export type StockCheckInput = {
  serverType: ServerType
  itemKey: string
  itemName: string
  quantity: number | null
  /** 该服本地库存表当前数量；没有该 key 时传 null/0 */
  stock: number | null
}

export type StockCheck = {
  ok: boolean
  serverType: ServerType
  itemKey: string
  itemName: string
  required: number
  available: number
  /** 按当前库存批次算出的本次卖出成本；纯 checkStock 不填，库存实现层会补 */
  autoCost?: number | null
  /** 给弹窗直接展示的人话；ok=true 时为空串 */
  message: string
}

function qty(n: number): string {
  return String(Math.round(n * 1000) / 1000)
}

export function checkStock(input: StockCheckInput): StockCheck {
  const required = Number(input.quantity)
  const available = Number(input.stock ?? 0)
  const itemKey = String(input.itemKey ?? '')
  const itemName = String(input.itemName ?? '').trim() || '该物品'
  const serverType = input.serverType

  const base = { serverType, itemKey, itemName, required, available }

  if (!Number.isFinite(required) || required <= 0) {
    return {
      ...base,
      ok: false,
      autoCost: null,
      message: `「${itemName}」的卖出数量无效，必须先填大于 0 的数量。`
    }
  }

  if (!Number.isFinite(available) || available <= 0) {
    return {
      ...base,
      ok: false,
      autoCost: null,
      message: `本地库存没有「${itemName}」，不能卖出（现有 0，需要 ${qty(required)}）。请先在当前服务器记一笔买入或产出。`
    }
  }

  if (available + 1e-9 < required) {
    return {
      ...base,
      ok: false,
      autoCost: null,
      message: `本地库存不足：「${itemName}」现有 ${qty(available)}，本次要卖 ${qty(required)}。`
    }
  }

  return {
    ...base,
    ok: true,
    autoCost: null,
    message: ''
  }
}
