/**
 * 本地库存成本池（纯函数，不碰 DB / UI / 网络）
 *
 * 为什么要分开：
 * - 买入库存有真实成本，卖出时要按成本结转，利润才不是拍脑袋；
 * - 产出入库默认成本 0，但如果把它和买入库存混成一个加权平均，
 *   “100 万买 1 个 + 0 元产出 1 个” 会把均价从 100 万拉到 50 万，
 *   原有库存成本立刻被污染。
 *
 * 因此库存拆成两个成本池：
 *   purchaseQty / purchaseCostTotal  —— 买进来的货
 *   produceQty  / produceCostTotal   —— 产出的货（默认 0，可填估值）
 * 卖出按“先结转买入池、再结转产出池”的顺序，两个池的均价互不干扰。
 */

export type StockPool = {
  /** 当前可卖总量 = purchaseQty + produceQty */
  quantity: number
  purchaseQty: number
  purchaseCostTotal: number
  produceQty: number
  produceCostTotal: number
}

export type SellStockResult =
  | {
      ok: true
      stock: StockPool
      /** 本次卖出的总成本（买入池 + 产出池） */
      cost: number
      purchaseCost: number
      produceCost: number
      purchaseUsed: number
      produceUsed: number
    }
  | {
      ok: false
      stock: StockPool
      cost: 0
      purchaseCost: 0
      produceCost: 0
      purchaseUsed: 0
      produceUsed: 0
      available: number
      message: string
    }

export const EMPTY_STOCK: StockPool = {
  quantity: 0,
  purchaseQty: 0,
  purchaseCostTotal: 0,
  produceQty: 0,
  produceCostTotal: 0
}

const EPS = 1e-9

function nonNegative(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 归一化：quantity 永远等于两个池之和；负数/NaN 一律归零 */
export function normalizeStock(raw: Partial<StockPool> | null | undefined): StockPool {
  const purchaseQty = nonNegative(raw?.purchaseQty)
  const produceQty = nonNegative(raw?.produceQty)
  return {
    quantity: purchaseQty + produceQty,
    purchaseQty,
    purchaseCostTotal: nonNegative(raw?.purchaseCostTotal),
    produceQty,
    produceCostTotal: nonNegative(raw?.produceCostTotal)
  }
}

export function avgPurchaseCost(stock: StockPool): number {
  return stock.purchaseQty > EPS ? stock.purchaseCostTotal / stock.purchaseQty : 0
}

export function avgProduceCost(stock: StockPool): number {
  return stock.produceQty > EPS ? stock.produceCostTotal / stock.produceQty : 0
}

/** 买入入库：数量进买入池，成本进买入池；不影响产出池均价 */
export function addPurchaseStock(
  stock: StockPool,
  quantity: number,
  totalCost: number | null
): StockPool {
  const qty = nonNegative(quantity)
  const cost = nonNegative(totalCost)
  if (qty <= EPS) return normalizeStock(stock)
  return normalizeStock({
    ...stock,
    purchaseQty: stock.purchaseQty + qty,
    purchaseCostTotal: stock.purchaseCostTotal + cost
  })
}

/** 产出入库：数量进产出池，估值进产出池；不会拉低买入池均价 */
export function addProduceStock(
  stock: StockPool,
  quantity: number,
  totalCost: number | null
): StockPool {
  const qty = nonNegative(quantity)
  const cost = nonNegative(totalCost)
  if (qty <= EPS) return normalizeStock(stock)
  return normalizeStock({
    ...stock,
    produceQty: stock.produceQty + qty,
    produceCostTotal: stock.produceCostTotal + cost
  })
}

/** 卖出：先结转买入池，再结转产出池；两个池的均价各自保持，不被对方拉低 */
export function removeSoldStock(stock: StockPool, quantity: number): SellStockResult {
  const qty = nonNegative(quantity)
  const current = normalizeStock(stock)
  if (qty <= EPS) {
    return {
      ok: false,
      stock: current,
      cost: 0,
      purchaseCost: 0,
      produceCost: 0,
      purchaseUsed: 0,
      produceUsed: 0,
      available: current.quantity,
      message: '卖出数量必须大于 0。'
    }
  }
  if (current.quantity + EPS < qty) {
    return {
      ok: false,
      stock: current,
      cost: 0,
      purchaseCost: 0,
      produceCost: 0,
      purchaseUsed: 0,
      produceUsed: 0,
      available: current.quantity,
      message: `库存不足：现有 ${current.quantity}，本次要卖 ${qty}。`
    }
  }

  const purchaseUsed = Math.min(qty, current.purchaseQty)
  const purchaseCost = purchaseUsed * avgPurchaseCost(current)
  const remaining = qty - purchaseUsed
  const produceUsed = Math.min(remaining, current.produceQty)
  const produceCost = produceUsed * avgProduceCost(current)

  if (purchaseUsed + produceUsed + EPS < qty) {
    return {
      ok: false,
      stock: current,
      cost: 0,
      purchaseCost: 0,
      produceCost: 0,
      purchaseUsed: 0,
      produceUsed: 0,
      available: current.quantity,
      message: `库存成本池不完整：现有 ${current.quantity}，本次要卖 ${qty}。`
    }
  }

  const next = normalizeStock({
    quantity: 0,
    purchaseQty: current.purchaseQty - purchaseUsed,
    purchaseCostTotal: current.purchaseCostTotal - purchaseCost,
    produceQty: current.produceQty - produceUsed,
    produceCostTotal: current.produceCostTotal - produceCost
  })

  return {
    ok: true,
    stock: next,
    cost: purchaseCost + produceCost,
    purchaseCost,
    produceCost,
    purchaseUsed,
    produceUsed
  }
}
