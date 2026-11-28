/**
 * 本地高维账本 → Web 扁平契约映射器（纯函数，不写库、不发请求）。
 *
 * Web 契约（2026-11-25 三审，v3）关键事实：
 * - trade_records 只有 buy / sell，没有 produce，没有物品属性列
 * - trade_records / inventory_items **已加 server_type**（staging 迁移 SQL 11；
 *   生产库需等 Web 端推上线后才有）。本映射器必须显式落 server_type，
 *   否则 Web 侧（前端已改为显式传值）会在自己的查询里过滤掉它：
 *   写 'free' 的行在时间服查不到，等于数据丢失。
 * - item_name 是自由文本；特殊物品把等级/部位/品质/层数拼进名字
 * - buy_price / sell_price 是整笔金额，不是单价
 * - 卖出行 buy_price 必须写「整笔成本」，不能写 0；否则 Web 生成列会把全部售价算成利润
 * - fee_rate 是百分数值（1 = 1%），不是 0.01；Web 表单按 2 位小数落库
 * - fee / gross_profit / net_profit 是生成列，禁止写入
 * - inventory_items 允许同名多行，不按 name 合并；mhb_price 是单价（两），stock 是整数且可为 0
 * - 同一账号可以同时有两服数据：靠 server_type 物理隔离，不是靠两个库/两个账号
 *
 * 本模块只做“能安全提交的最小形状”；itemKey / itemCategory / itemAttrs 绝不直传。
 */

import { OUTBOX_SALT } from '../outbox-policy'

export type LocalTradeSide = 'buy' | 'sell' | 'produce'

export type LocalTradeLike = {
  id: number | string
  side: LocalTradeSide
  serverType: 'time' | 'free' | string
  itemName: string
  displayName?: string
  itemKey?: string
  itemCategory?: string
  itemAttrs?: Record<string, unknown>
  totalPrice: number | null
  unitPrice: number | null
  quantity: number | null
  /** 卖出行必填：整笔成本总额；买入/产出可为 null */
  cost?: number | null
  feeRate: number | null
  channel: string | null
  role: string | null
  createdAt: string
  /**
   * 本地成本来源（P0-D5 成本语义修正 · 2026-11-25）：
   * purchase=全部来自买入池 / produce=全部来自产出（自产）池 / mixed=两池混合 / missing=来源不明。
   * 旧行没有这一列（null），按「来源不明」处理，Web 一律显示「待补成本」。
   */
  costBasis?: 'purchase' | 'produce' | 'mixed' | 'missing' | string | null
}

export type LocalInventoryLike = {
  serverType: 'time' | 'free' | string
  itemKey: string
  displayName: string
  itemCategory?: string
  quantity: number
  purchaseQty: number
  produceQty: number
  unitCost: number
}

export type WebServerType = 'free' | 'time'

export type WebTradeRecord = {
  id: string
  type: 'buy' | 'sell'
  item_name: string
  quantity: number
  buy_price: number
  sell_price: number
  fee_rate: number
  buy_channel: string | null
  sell_channel: string | null
  role: string | null
  trade_at: string
  /**
   * 卖出成本来源（P0-D5·2 · 2026-11-26）：purchase / produce / mixed / missing。
   * 买入行与「来源不明」一律写 null；**渠道列不再承载任何来源标记**。
   */
  cost_basis: 'purchase' | 'produce' | 'mixed' | 'missing' | null
  /** 双服隔离键：Web trade_records.server_type（check 约束只允许 free/time） */
  server_type: WebServerType
  user_id: string
}

export type WebInventoryItem = {
  id: string
  name: string
  category: string
  source: 'buy' | 'asset'
  stock: number
  mhb_price: number
  /** 双服隔离键：Web inventory_items.server_type */
  server_type: WebServerType
  user_id: string
}

export type WebMapperSkip = {
  kind: 'trade' | 'inventory'
  localId: string
  reason: string
}

export type WebMapperResult = {
  tradeRecords: WebTradeRecord[]
  inventoryItems: WebInventoryItem[]
  skipped: WebMapperSkip[]
  warnings: string[]
}

export type WebMapperOptions = {
  userId: string
  /**
   * @deprecated 只保留兼容：**不参与 id 生成**。
   * R3 事故复盘：旧实现把 opts.now 当 id 盐，任何一处给同步路径传了 now，
   * 同一笔账就会算出两个不同 id，云端幂等当场失效、开始出重复行。
   * 现在 id 盐固定为 OUTBOX_SALT 常量，并由 test-web-mapper.mjs 锁死。
   */
  now?: Date
}

/**
 * 用户没填渠道时**不再写入任何值**（卡七契约 v1，2026-11-26）：写侧一律 null。
 * 旧实现写占位字面「未指定」，会让库里同时存在 null 与「未指定」两种「没选」，
 * 读侧必须再做一次归桶。现在写侧直接写 null，读侧统一展示「未指定」。
 * 权威契约：contracts/trade-channel.contract.v1.json（两仓逐字节相同）。
 */
export const CHANNEL_UNSPECIFIED = '未指定'

/**
 * 卖出成本来源（P0-D5·2 · 2026-11-26）：**只走 trade_records.cost_basis 列**。
 *
 * 旧实现（2026-11-25）把「自产入库」写进卖出的 buy_channel 当作来源标记，被用户否掉：
 * 渠道是用户语义字段，来源是来源；混用会让「按渠道统计」凭空多出一个渠道，
 * 且抓鬼 / 封妖 / 活动产出无法再细分。渠道列现在只允许用户选过的值（未选 = null）。
 */
export type CostBasisValue = 'purchase' | 'produce' | 'mixed' | 'missing'

/** 合法的列取值；表上是 text + check（迁移 SQL 里加了约束），这里先收敛一遍 */
export function normalizeCostBasis(raw: unknown): CostBasisValue | null {
  const text = String(raw ?? '').trim().toLowerCase()
  if (text === 'purchase' || text === 'produce' || text === 'mixed' || text === 'missing') return text
  return null
}

/**
 * 用户渠道归一（卡七契约 v1）：空 / 纯空白 / 字面「未指定」→ null；
 * 用户值原样保留，**绝不追加「收购 / 出售」后缀**。
 * 旧实现 webChannel() 会给每一行补后缀（玩家收购 / 普通摊位出售），
 * 用户从没选过这种值，是「按渠道统计」里凭空多行的根因，已删除。
 *
 * 契约 rejectCases：来源标记「自产入库」与旧后缀「绿通摊位出售 / 绿通摊位收购」
 * 不是渠道，拒绝落库 → null（来源只走 cost_basis）。
 */
export const REJECTED_CHANNEL_VALUES = ['自产入库', '绿通摊位出售', '绿通摊位收购'] as const

export function isRejectedChannelValue(raw: unknown): boolean {
  const text = String(raw ?? '').trim()
  return (REJECTED_CHANNEL_VALUES as readonly string[]).includes(text)
}

export function normalizeUserChannel(raw: string | null | undefined): string | null {
  const text = String(raw ?? '').trim()
  if (!text) return null
  if (text === CHANNEL_UNSPECIFIED) return null
  if (isRejectedChannelValue(text)) return null
  return text
}

/**
 * 渠道拒绝值诊断（费率契约同款“不静默”原则）：
 * 映射仍按契约降级 null 入库，但调用方必须把“发生过拒绝”计数并留痕。
 */
export function channelRejectionDiagnostics(raw: unknown): {
  count: number
  values: string[]
} {
  const text = String(raw ?? '').trim()
  if (!text || !isRejectedChannelValue(text)) return { count: 0, values: [] }
  return { count: 1, values: [text] }
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/**
 * 本地 serverType 收敛成 Web 的两值枚举。
 * 库里 server_type 是 text + check(free,time)，写入别的值会被 23514 拒掉；
 * 这里宁可统一按 free 落（并在 warnings 里点名），也不要让整批同步失败。
 */
function webServerType(raw: unknown): { value: WebServerType; dirty: boolean } {
  const text = String(raw ?? '').trim().toLowerCase()
  if (text === 'time') return { value: 'time', dirty: false }
  if (text === 'free' || text === '') return { value: 'free', dirty: text !== 'free' }
  return { value: 'free', dirty: true }
}

/** FNV-1a 32 位：只用于生成稳定、可读的本地→Web 记录 id，不作安全用途 */
export function hash32(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36).padStart(7, '0')
}

/**
 * outbox 里真正存的东西：**账本快照** + 入箱那一刻的登录身份（可以是 null）。
 *
 * 为什么不直接存最终 Web payload：
 * - 未登录也要能进保险柜（否则"确认后只写本地"就成了空话，未登录用户等于没保险柜）
 * - 登录身份会变（换号、token 过期重登），payload 里的 user_id 必须是"发送那一刻"的，
 *   提前写死会让一笔账永远发不出去。
 */
export type OutboxPayload = {
  trade: LocalTradeLike
  /** 入箱时的登录 user_id；发送时优先用当前登录身份 */
  userId: string | null
}

/**
 * outbox 本地指纹（`ux_outbox_idem` 唯一索引用）：**不含 user_id**。
 * 同一笔本地账在登录前后必须算出同一把钥匙，否则唯一索引护不住重复入箱。
 */
export function outboxKey(local: LocalTradeLike): string {
  return `obox-${hash32(
    [local.serverType ?? 'free', local.id, local.createdAt, OUTBOX_SALT].join('|')
  )}`
}

function localDateToIso(value: string): string | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString()
}

function totalAmount(trade: LocalTradeLike): number {
  const direct = Number(trade.totalPrice)
  if (trade.totalPrice != null && Number.isFinite(direct) && direct >= 0) return round2(direct)
  const unit = Number(trade.unitPrice)
  const qty = Number(trade.quantity)
  if (trade.unitPrice != null && Number.isFinite(unit) && Number.isFinite(qty) && unit >= 0 && qty > 0) {
    return round2(unit * qty)
  }
  return 0
}

function inventoryCategory(category: string | undefined): string {
  // Web inventory category 是自由文本；映射到现有 5 个预设，无法覆盖的一律「其他」
  if (category === 'gem') return '宝石'
  if (category === 'medicine') return '消耗品'
  return '其他'
}

/**
 * 单笔交易 → Web trade_records 行。
 * produce 没有落点，返回 null，由调用方记录 skipped。
 */
export function toWebTradeRecord(
  trade: LocalTradeLike,
  opts: WebMapperOptions
): WebTradeRecord | { error: string } {
  if (!opts.userId || !opts.userId.trim()) return { error: '缺少当前登录 user_id，拒绝生成可同步数据' }
  if (trade.side === 'produce') return { error: 'Web trade_records 不支持 produce，未映射' }

  const itemName = String(trade.displayName || trade.itemName || '').trim()
  if (!itemName) return { error: '物品名为空' }

  const quantity = Math.round(Number(trade.quantity))
  if (!Number.isFinite(quantity) || quantity <= 0) return { error: '数量必须为正整数' }

  const tradeAt = localDateToIso(trade.createdAt)
  if (!tradeAt) return { error: 'createdAt 不是有效时间，无法生成 trade_at' }

  const amount = totalAmount(trade)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: '整笔金额必须大于 0，Web 表单不接受 0 金额' }
  }
  const isBuy = trade.side === 'buy'
  const costAmount = trade.cost == null ? null : round2(Number(trade.cost))
  /**
   * 卖出成本三态（P0-D5 成本语义修正 · 2026-11-25）：
   * 1. cost > 0              → 已配对成本，正常造 buy_price；
   * 2. cost <= 0 且来自产出池 → 自产零成本（抓鬼/封妖/自产入库的货），buy_price=0 且打自产标记，
   *    Web 按售价算利润 —— 这是五开搬砖的核心收益，绝不能再像旧实现那样整行 skipped 丢掉；
   * 3. cost <= 0 且来源不明   → 缺成本：照样同步（不丢行），但不打标记，Web 显示「待补成本」且不计净利。
   * 旧实现的「拒绝造 0 成本」把 2 和 3 一起丢掉了，等于把自产收益从台账里抹掉。
   */
  const zeroCostSell = !isBuy && (costAmount == null || !Number.isFinite(costAmount) || costAmount <= 0)
  /**
   * 成本来源（只写列，不碰渠道）：
   * - 卖出有成本 → purchase；若本地明确是两池混合 → mixed
   * - 卖出零成本 → 本地 produce/mixed → produce（自产，正常计利）；否则 missing（待补成本 △）
   * - 买入行 → null（买入不涉及「卖出的成本来源」）
   */
  const declaredBasis = normalizeCostBasis(trade.costBasis)
  const costBasis: CostBasisValue | null = isBuy
    ? null
    : zeroCostSell
      ? declaredBasis === 'produce' || declaredBasis === 'mixed'
        ? 'produce'
        : 'missing'
      : declaredBasis === 'mixed'
        ? 'mixed'
        : 'purchase'
  // Web 的 toRow 用 money() 统一到 2 位小数；DB 虽允许 numeric(8,4)，这里跟随 Web 口径
  // 费率单位契约（contracts/trade-fee.contract.v1.json）：
  // 本地是小数（0.01 = 1%），Web 是百分数（1.0 = 1%）；换算是显式的 *100。
  // 本地误填 1.0 会得到 100（=100%），契约上限是 <100，必须拒绝，绝不能写成 0 净利。
  const feeRate = trade.feeRate == null ? 0 : round2(Number(trade.feeRate) * 100)
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 100) {
    return { error: '费率无效：按契约必须是百分数且 0 ≤ 费率 < 100（本地小数 0.01 = 1%）' }
  }

  const localId = String(trade.id ?? '')
  // 幂等盐必须恒定（R3）：绝不从 opts.now / 当前时间取值。
  // 同一笔本地流水（同 userId + 同服 + 同 localId + 同 tradeAt）永远算出同一个 Web id，
  // 配合 PostgREST 的 on_conflict=id + merge-duplicates，重复提交只会覆盖、不会多行。
  const salt = OUTBOX_SALT
  // 服值先收敛再用：id 里必须用收敛后的值，否则 'FREE' 与 'free' 会生成两个 id，Web 上出现重复行
  const server = webServerType(trade.serverType).value
  const id = `yunyi-${hash32(`${opts.userId}|${server}|${localId}|${tradeAt}|${salt}`)}`

  return {
    id,
    type: isBuy ? 'buy' : 'sell',
    item_name: itemName,
    quantity,
    buy_price: isBuy ? amount : zeroCostSell ? 0 : (costAmount as number),
    sell_price: isBuy ? 0 : amount,
    fee_rate: isBuy ? 0 : feeRate,
    // 渠道列只承载用户语义：未选 = null（读侧显示「未指定」），绝不写系统标记或后缀
    buy_channel: isBuy ? normalizeUserChannel(trade.channel) : null,
    sell_channel: isBuy ? null : normalizeUserChannel(trade.channel),
    role: trade.role ? String(trade.role).trim() || null : null,
    trade_at: tradeAt,
    cost_basis: costBasis,
    server_type: server,
    user_id: opts.userId
  }
}

/** 当前库存行 → Web inventory_items 行；Web 允许同名多行，不替它做合并 */
export function toWebInventoryItem(
  row: LocalInventoryLike,
  opts: WebMapperOptions
): WebInventoryItem | { error: string } {
  if (!opts.userId || !opts.userId.trim()) return { error: '缺少当前登录 user_id，拒绝生成可同步数据' }
  const name = String(row.displayName || '').trim()
  if (!name) return { error: 'displayName 为空，Web 没有 itemKey 可替代' }
  const stock = Math.round(Number(row.quantity))
  if (!Number.isFinite(stock) || stock < 0) return { error: '库存数量必须为非负整数' }
  const price = Number(row.unitCost)
  if (!Number.isFinite(price) || price < 0) return { error: '库存单价无效' }

  const server = webServerType(row.serverType).value
  const id = `inv-${hash32(`${opts.userId}|${server}|${row.itemKey}`)}`
  return {
    id,
    name,
    category: inventoryCategory(String((row as { itemCategory?: string }).itemCategory ?? '')),
    source: Number(row.purchaseQty) > 0 ? 'buy' : 'asset',
    stock,
    mhb_price: round2(price),
    server_type: server,
    user_id: opts.userId
  }
}

/**
 * 一批本地数据 → Web 扁平 JSON。
 * 不生成 fee / gross_profit / net_profit / created_at，也不写 itemKey；server_type 必写。
 */
export function mapLocalToWeb(
  input: { trades: LocalTradeLike[]; inventory: LocalInventoryLike[] },
  opts: WebMapperOptions
): WebMapperResult {
  if (!opts.userId || !opts.userId.trim()) {
    throw new Error('Web 映射必须提供当前登录用户 user_id（RLS 要求 user_id = auth.uid()）')
  }

  const tradeRecords: WebTradeRecord[] = []
  const inventoryItems: WebInventoryItem[] = []
  const skipped: WebMapperSkip[] = []
  const warnings: string[] = []
  const inventoryNames = new Map<string, number>()

  for (const trade of input.trades) {
    const mapped = toWebTradeRecord(trade, opts)
    if ('error' in mapped) {
      skipped.push({ kind: 'trade', localId: String(trade.id ?? ''), reason: mapped.error })
      continue
    }
    tradeRecords.push(mapped)
  }

  for (const row of input.inventory) {
    const mapped = toWebInventoryItem(row, opts)
    if ('error' in mapped) {
      skipped.push({ kind: 'inventory', localId: row.itemKey, reason: mapped.error })
      continue
    }
    inventoryItems.push(mapped)
    inventoryNames.set(mapped.name, (inventoryNames.get(mapped.name) ?? 0) + 1)
  }

  for (const [name, count] of inventoryNames) {
    if (count > 1) {
      warnings.push(
        `库存名「${name}」有 ${count} 个本地 itemKey；Web 允许同名多行，但 applyTrade 只累加最早一条，扣减可能打偏`
      )
    }
  }
  const mixedSource = input.inventory.filter(
    (row) => Number(row.purchaseQty) > 0 && Number(row.produceQty) > 0
  )
  if (mixedSource.length > 0) {
    warnings.push(
      `有 ${mixedSource.length} 条「收购+产出」混合库存；Web source 只能二选一（buy/asset），产出数量会丢失`
    )
  }
  const serverTypes = new Set(
    [...input.trades.map((t) => webServerType(t.serverType).value), ...input.inventory.map((r) => webServerType(r.serverType).value)]
  )
  if (serverTypes.size > 1) {
    warnings.push(
      `输入包含 ${serverTypes.size} 个服（${Array.from(serverTypes).join('/')}）；已按 server_type 分别落库，Web 侧按当前服查询，不会混池`
    )
  }
  // 脏服值（缺失 / 大小写异常 / 未知枚举）会被统一按 free 落库，必须点名，否则数据会静默进错服
  const dirtyServerRows = [...input.trades, ...input.inventory].filter(
    (row) => webServerType(row.serverType).dirty
  )
  if (dirtyServerRows.length > 0) {
    warnings.push(
      `有 ${dirtyServerRows.length} 条本地数据的 serverType 不是 free/time（缺失或异常），已按 'free' 落库；请核对后再同步`
    )
  }
  if (input.trades.some((t) => t.side === 'produce')) {
    warnings.push('本地 produce（产出）在 Web trade_records 没有落点，已跳过；不要改写成 buy/sell')
  }
  // 零成本卖出必须点名：自产的属正常收益，来源不明的属「缺成本」，两类都不能静默
  const zeroCostSells = input.trades.filter(
    (t) => t.side === 'sell' && !(t.cost != null && Number(t.cost) > 0)
  )
  const selfSells = zeroCostSells.filter((t) => t.costBasis === 'produce' || t.costBasis === 'mixed')
  const missingSells = zeroCostSells.filter((t) => !(t.costBasis === 'produce' || t.costBasis === 'mixed'))
  if (selfSells.length > 0) {
    warnings.push(
      `${selfSells.length} 笔卖出为自产零成本（产出池结转），已写 cost_basis=produce，Web 按售价正常计利润；渠道保持用户选择不变`
    )
  }
  if (missingSells.length > 0) {
    warnings.push(
      `${missingSells.length} 笔卖出成本来源不明（无本地 cost_basis），已照常同步并写 cost_basis=missing，Web 会显示「待补成本」且不计净利`
    )
  }
  if (input.inventory.length > 0) {
    warnings.push('Web inventory_items 没有 itemKey 列；映射只用 displayName，等级必须已经拼进名字')
  }

  return { tradeRecords, inventoryItems, skipped, warnings }
}
