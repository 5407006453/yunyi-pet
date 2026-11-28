/**
 * 本地 Web 同步 Mock 接收器（纯内存，不联网、不写库）。
 *
 * 目的：在真实 Supabase 联调前，用与《Web端数据契约 v3》一致的
 * 字段白名单 / 类型 / 枚举 / 生成列禁令，先验一遍 mapper 产出的 Payload。
 * v3 起 trade_records / inventory_items 必须带 server_type（free/time）。
 *
 * 注意：
 * - 这里只模拟 PostgREST 的 `POST /rest/v1/<table>?on_conflict=id`；
 * - 不调用 fetch、不读环境变量里的真实 key、不连接任何 Supabase 项目；
 * - 校验失败的行不会进入 requests，只进入 rejected，便于定位。
 */

import type {
  WebInventoryItem,
  WebMapperResult,
  WebMapperSkip,
  WebTradeRecord
} from '../parse/web-mapper'

export type WebTable = 'trade_records' | 'inventory_items'

export type WebMockRequest = {
  method: 'POST'
  table: WebTable
  /** 例如 `/rest/v1/trade_records?on_conflict=id` */
  path: string
  url: string
  headers: Record<string, string>
  body: Array<WebTradeRecord | WebInventoryItem>
}

export type WebMockRejection = {
  table: WebTable
  id: string
  errors: string[]
}

export type WebMockReceipt = {
  ok: boolean
  mode: 'local-mock'
  baseUrl: string
  requests: WebMockRequest[]
  accepted: { trade_records: number; inventory_items: number }
  rejected: WebMockRejection[]
  stored: { trade_records: number; inventory_items: number }
  warnings: string[]
  skipped: WebMapperSkip[]
}

export type WebSyncMock = {
  receive: (payload: WebMapperResult) => WebMockReceipt
  snapshot: () => { trade_records: WebTradeRecord[]; inventory_items: WebInventoryItem[] }
}

const TRADE_FIELDS = [
  'id',
  'type',
  'item_name',
  'quantity',
  'buy_price',
  'sell_price',
  'fee_rate',
  'buy_channel',
  'sell_channel',
  'role',
  'trade_at',
  'cost_basis',
  'server_type',
  'user_id'
] as const

const INVENTORY_FIELDS = [
  'id',
  'name',
  'category',
  'source',
  'stock',
  'mhb_price',
  'server_type',
  'user_id'
] as const

/** 数据库生成列 / 本地私有字段：出现即拒绝，避免 428C9 或污染契约 */
const FORBIDDEN_FIELDS = [
  'fee',
  'gross_profit',
  'net_profit',
  'created_at',
  'deleted_at',
  'itemKey',
  'serverType',
  'source_channel',
  'item_key',
  'itemAttrs',
  'itemCategory',
  'displayName',
  'totalPrice',
  'unitPrice',
  'quantity_buy',
  'quantity_produce'
]

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === 'string'
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isPositiveInt(v: unknown): v is number {
  return isFiniteNumber(v) && Number.isInteger(v) && v > 0
}

function isNonNegativeInt(v: unknown): v is number {
  return isFiniteNumber(v) && Number.isInteger(v) && v >= 0
}

function isNonNegativeNumber(v: unknown): v is number {
  return isFiniteNumber(v) && v >= 0
}

/** numeric(p,s) 的小数位检查，避免 mock 放过后端再截断 */
function scaleOf(n: number): number {
  const text = String(n)
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : text.length - dot - 1
}

function checkExactKeys(row: Record<string, unknown>, allowed: readonly string[], errors: string[]): void {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(row)) {
    if (!allowedSet.has(key)) {
      errors.push(
        FORBIDDEN_FIELDS.includes(key)
          ? `禁止字段「${key}」（生成列/本地私有字段不得写入 Web）`
          : `契约外字段「${key}」`
      )
    }
  }
  for (const key of allowed) {
    if (!(key in row)) errors.push(`缺少契约字段「${key}」`)
  }
}

function validateTrade(row: Record<string, unknown>): string[] {
  const errors: string[] = []
  checkExactKeys(row, TRADE_FIELDS, errors)

  if (!isNonEmptyString(row.id)) errors.push('id 必须为非空字符串')
  if (row.type !== 'buy' && row.type !== 'sell') {
    errors.push(`type 只能是 buy/sell；收到 ${JSON.stringify(row.type)}（produce 无 CHECK 支持）`)
  }
  if (!isNonEmptyString(row.item_name)) errors.push('item_name 不能为空')
  if (!isPositiveInt(row.quantity)) errors.push('quantity 必须是正整数（check quantity > 0）')
  if (!isNonNegativeNumber(row.buy_price)) errors.push('buy_price 必须是非负数字')
  if (!isNonNegativeNumber(row.sell_price)) errors.push('sell_price 必须是非负数字')
  if (isNonNegativeNumber(row.buy_price) && scaleOf(row.buy_price) > 2) {
    errors.push('buy_price 超过 numeric(20,2) 的 2 位小数')
  }
  if (isNonNegativeNumber(row.sell_price) && scaleOf(row.sell_price) > 2) {
    errors.push('sell_price 超过 numeric(20,2) 的 2 位小数')
  }
  if (!isNonNegativeNumber(row.fee_rate)) errors.push('fee_rate 必须是非负百分数')
  if (isNonNegativeNumber(row.fee_rate)) {
    if (row.fee_rate > 100) errors.push('fee_rate 是百分数，不能超过 100')
    if (scaleOf(row.fee_rate) > 4) errors.push('fee_rate 超过 numeric(8,4) 的 4 位小数')
  }
  if (!isNullableString(row.buy_channel)) errors.push('buy_channel 只能是字符串或 null')
  if (!isNullableString(row.sell_channel)) errors.push('sell_channel 只能是字符串或 null')
  if (!isNullableString(row.role)) errors.push('role 只能是字符串或 null')
  // 来源/渠道解耦后，渠道列不允许再出现任何来源标记（自产入库之类）
  for (const key of ['buy_channel', 'sell_channel'] as const) {
    const v = row[key]
    if (typeof v === 'string' && /自产|入库来源|produce/i.test(v)) {
      errors.push(`${key} 是用户渠道字段，不允许写入来源标记「${v}」`)
    }
  }
  if (!(row.cost_basis === null || row.cost_basis === 'purchase' || row.cost_basis === 'produce' || row.cost_basis === 'mixed' || row.cost_basis === 'missing')) {
    errors.push(`cost_basis 只能是 purchase/produce/mixed/missing 或 null；收到 ${JSON.stringify(row.cost_basis)}`)
  }
  if (row.type === 'buy' && row.cost_basis !== null) {
    errors.push('买入行 cost_basis 必须为 null（成本来源只描述卖出行）')
  }
  if (row.server_type !== 'free' && row.server_type !== 'time') {
    errors.push(`server_type 只能是 free/time；收到 ${JSON.stringify(row.server_type)}`)
  }
  if (!isNonEmptyString(row.user_id)) errors.push('user_id 不能为空（RLS 要求 = auth.uid()）')

  if (isNonEmptyString(row.trade_at)) {
    const t = new Date(row.trade_at)
    if (Number.isNaN(t.getTime())) errors.push('trade_at 不是有效时间')
  } else if ('trade_at' in row) {
    errors.push('trade_at 必须为 ISO 8601 字符串')
  }

  if (row.type === 'buy') {
    if (isNonNegativeNumber(row.sell_price) && row.sell_price !== 0) {
      errors.push('买入行 sell_price 必须写 0')
    }
    if (isNonNegativeNumber(row.buy_price) && row.buy_price <= 0) {
      errors.push('买入行 buy_price 应为整笔金额且大于 0')
    }
    if (isNonNegativeNumber(row.fee_rate) && row.fee_rate !== 0) {
      errors.push('买入行 fee_rate 必须写 0')
    }
  }
  if (row.type === 'sell') {
    if (isNonNegativeNumber(row.buy_price) && row.buy_price <= 0) {
      errors.push('卖出行 buy_price 应写整笔成本且大于 0（写 0 会让 Web 净利虚高）')
    }
    if (isNonNegativeNumber(row.sell_price) && row.sell_price <= 0) {
      errors.push('卖出行 sell_price 应为整笔金额且大于 0')
    }
  }

  return errors
}

function validateInventory(row: Record<string, unknown>): string[] {
  const errors: string[] = []
  checkExactKeys(row, INVENTORY_FIELDS, errors)

  if (!isNonEmptyString(row.id)) errors.push('id 必须为非空字符串')
  if (!isNonEmptyString(row.name)) errors.push('name 不能为空（Web 按 name 关联进销存第一条）')
  if (!isNonEmptyString(row.category)) errors.push('category 必须为非空文本（无 CHECK，但不得为空）')
  if (row.source !== 'buy' && row.source !== 'asset') {
    errors.push(`source 只能是 buy/asset；收到 ${JSON.stringify(row.source)}`)
  }
  if (!isNonNegativeInt(row.stock)) errors.push('stock 必须是非负整数（0 是合法库存）')
  if (!isNonNegativeNumber(row.mhb_price)) errors.push('mhb_price 必须是非负数字')
  if (isNonNegativeNumber(row.mhb_price) && scaleOf(row.mhb_price) > 2) {
    errors.push('mhb_price 超过 numeric(20,2) 的 2 位小数')
  }
  if (row.server_type !== 'free' && row.server_type !== 'time') {
    errors.push(`server_type 只能是 free/time；收到 ${JSON.stringify(row.server_type)}`)
  }
  if (!isNonEmptyString(row.user_id)) errors.push('user_id 不能为空（RLS 要求 = auth.uid()）')

  return errors
}

function mockHeaders(userId: string): Record<string, string> {
  return {
    apikey: 'MOCK_ANON_KEY_NOT_REAL',
    Authorization: `Bearer MOCK_JWT_NOT_REAL`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates',
    'x-mock-user-id': userId
  }
}

export function createWebSyncMock(options: { baseUrl?: string } = {}): WebSyncMock {
  const baseUrl = (options.baseUrl || 'http://local-mock.supabase.invalid').replace(/\/+$/, '')
  const trades = new Map<string, WebTradeRecord>()
  const inventory = new Map<string, WebInventoryItem>()

  return {
    receive(payload: WebMapperResult): WebMockReceipt {
      const rejected: WebMockRejection[] = []
      const acceptedTrades: WebTradeRecord[] = []
      const acceptedInventory: WebInventoryItem[] = []
      let userId = ''

      for (const row of payload.tradeRecords) {
        const raw = row as unknown as Record<string, unknown>
        const errors = validateTrade(raw)
        if (errors.length > 0) {
          rejected.push({ table: 'trade_records', id: String(raw.id ?? ''), errors })
          continue
        }
        acceptedTrades.push(row)
        userId = row.user_id
        trades.set(row.id, row)
      }

      for (const row of payload.inventoryItems) {
        const raw = row as unknown as Record<string, unknown>
        const errors = validateInventory(raw)
        if (errors.length > 0) {
          rejected.push({ table: 'inventory_items', id: String(raw.id ?? ''), errors })
          continue
        }
        acceptedInventory.push(row)
        userId = userId || row.user_id
        inventory.set(row.id, row)
      }

      const requests: WebMockRequest[] = []
      if (acceptedTrades.length > 0) {
        requests.push({
          method: 'POST',
          table: 'trade_records',
          path: '/rest/v1/trade_records?on_conflict=id',
          url: `${baseUrl}/rest/v1/trade_records?on_conflict=id`,
          headers: mockHeaders(userId),
          body: acceptedTrades
        })
      }
      if (acceptedInventory.length > 0) {
        requests.push({
          method: 'POST',
          table: 'inventory_items',
          path: '/rest/v1/inventory_items?on_conflict=id',
          url: `${baseUrl}/rest/v1/inventory_items?on_conflict=id`,
          headers: mockHeaders(userId),
          body: acceptedInventory
        })
      }

      return {
        ok: rejected.length === 0,
        mode: 'local-mock',
        baseUrl,
        requests,
        accepted: {
          trade_records: acceptedTrades.length,
          inventory_items: acceptedInventory.length
        },
        rejected,
        stored: {
          trade_records: trades.size,
          inventory_items: inventory.size
        },
        warnings: payload.warnings,
        skipped: payload.skipped
      }
    },
    snapshot() {
      return {
        trade_records: Array.from(trades.values()),
        inventory_items: Array.from(inventory.values())
      }
    }
  }
}
