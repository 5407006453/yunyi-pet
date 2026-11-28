import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import type { ItemAttrs, ItemCategory } from '../../shared/parse/itemAttributes'
import { profileItem } from '../../shared/parse/itemAttributes'
import type { ServerType } from '../../shared/parse/serverType'
import { normalizeServerType } from '../../shared/parse/serverType'
import type { SyncStats, SyncStatus } from '../../shared/sync'
export type { SyncStats, SyncStatus } from '../../shared/sync'
import type { OutboxStatus } from '../../shared/outbox-policy'
import { needsAlert } from '../../shared/outbox-policy'
import { outboxKey, type LocalTradeLike, type OutboxPayload } from '../../shared/parse/web-mapper'
import {
  addProduceStock,
  addPurchaseStock,
  avgProduceCost,
  avgPurchaseCost,
  EMPTY_STOCK,
  normalizeStock,
  removeSoldStock,
  type StockPool
} from '../../shared/parse/inventoryCost'
import {
  checkStock,
  type StockCheck,
  type StockCheckInput
} from '../../shared/parse/inventoryGuard'
import { notifyDatabaseError } from '../dbGuard'

/**
 * WASM SQLite（sql.js）数据层。
 *
 * 方案红线（02_云驿灵宠开发方案 第 63 行 / A5 / A6 / A17）：
 * - 默认走 WASM，不起本地 C++ 编译，不依赖 better-sqlite3
 * - wasm 只能从本地读取，禁止从 CDN 加载
 * - 落盘必须原子：先写 .tmp，保留 .bak，再 rename
 *
 * P0-D1 阶段只提供 app_settings 键值存取 + 持久化自检，业务表在 D4 再加。
 */

let SQL: SqlJsStatic | null = null
let db: Database | null = null
let dbFilePath = ''
let available = false
let unavailableReason = ''
/** 本次启动是否补过列：补过就立刻落盘，避免每次启动重复迁移 */
let schemaChanged = false

/** 统一捕获 SQL 执行错误：弹窗提示并返回 false，避免写库异常直接打断主进程。 */
function runSql(sql: string, params?: unknown[]): boolean {
  if (!db) return false
  try {
    db.run(sql, params as Parameters<Database['run']>[1])
    return true
  } catch (error) {
    notifyDatabaseError(error, 'sqlite-run')
    return false
  }
}

export type OpenResult = {
  ok: boolean
  wasmPath: string
  dbPath: string
  reason?: string
}

/** 按优先级找本地 sql-wasm.wasm，找不到就返回空串（由调用方判定失败）。 */
export function resolveWasmPath(): string {
  const candidates: string[] = []

  // 开发态：项目根 node_modules
  candidates.push(path.join(app.getAppPath(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'))
  // 打包态：extraResources 复制到 resources 下
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'sql-wasm.wasm'))
  candidates.push(path.join(app.getAppPath(), 'resources', 'sql-wasm.wasm'))
  // 兜底：out/main 往上两级
  candidates.push(path.join(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'))

  for (const p of candidates) {
    if (!p) continue
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 0) return p
    } catch {
      // 忽略不可读的候选路径，继续下一个
    }
  }
  return ''
}

function dbPath(): string {
  return path.join(app.getPath('userData'), 'pet-db.sqlite')
}

/** 原子落盘：tmp 写入 → 旧文件转 .bak → rename 覆盖。 */
function persist(bytes: Uint8Array): void {
  try {
    const target = dbFilePath
    const tmp = `${target}.tmp`
    const bak = `${target}.bak`

    const dir = path.dirname(target)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

    fs.writeFileSync(tmp, bytes)

    if (fs.existsSync(target)) {
      try {
        fs.copyFileSync(target, bak)
      } catch {
        // 备份失败不阻断主流程，主文件不会被破坏
      }
    }

    fs.renameSync(tmp, target)
  } catch (error) {
    // 落盘失败必须提示用户导出日志，但不能让异常冒泡成闪退。
    notifyDatabaseError(error, 'sqlite-persist')
  }
}

/** sqlite_master 的结构指纹：判断这一轮 ensureSchema 是否真的动了结构 */
function schemaFingerprint(): string {
  const conn = db
  if (!conn) return ''
  try {
    const res = conn.exec(
      `select type || ':' || name || ':' || coalesce(sql, '') as s
       from sqlite_master order by type, name`
    )
    return JSON.stringify(res[0]?.values ?? [])
  } catch {
    return ''
  }
}

function ensureSchema(): void {
  if (!db) return
  runSql(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
  // 在线时长记录：一段一段存，手动/自动都走这张表
  runSql(`
    CREATE TABLE IF NOT EXISTS online_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      start_ts TEXT NOT NULL,
      end_ts TEXT,
      source TEXT NOT NULL,
      note TEXT
    );
  `)
  runSql(`CREATE INDEX IF NOT EXISTS idx_online_start ON online_sessions (start_ts);`)

  // P1 本地账本：确认卡解析出的买卖流水。纯本地，不发网络、不碰云端。
  runSql(`
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      side TEXT NOT NULL,
      item_name TEXT NOT NULL,
      price_basis TEXT NOT NULL,
      unit_price REAL,
      total_price REAL,
      quantity REAL,
      cost REAL,
      fee_rate REAL,
      net_profit REAL,
      channel TEXT,
      role TEXT,
      raw TEXT NOT NULL,
      created_at TEXT NOT NULL,
      day_key TEXT NOT NULL,
      item_category TEXT NOT NULL DEFAULT 'simple',
      item_level REAL,
      item_part TEXT,
      item_quality REAL,
      item_layer REAL,
      neidan_type TEXT,
      item_key TEXT,
      display_name TEXT,
      server_type TEXT NOT NULL DEFAULT 'time',
      source TEXT,
      cost_basis TEXT,
      sync_status TEXT NOT NULL DEFAULT 'unsynced'
    );
  `)

  // 老库升级：CREATE IF NOT EXISTS 不会补列，逐列检查后 ALTER，绝不重建/丢数据。
  const cols = new Set<string>()
  const info = db.exec("PRAGMA table_info('trades')")[0]
  if (info) for (const row of info.values) cols.add(String(row[1]))
  const addColumn = (name: string, ddl: string): void => {
    if (cols.has(name) || !db) return
    runSql(`ALTER TABLE trades ADD COLUMN ${name} ${ddl}`)
    cols.add(name)
    schemaChanged = true
  }
  addColumn('item_category', "TEXT NOT NULL DEFAULT 'simple'")
  addColumn('item_level', 'REAL')
  addColumn('item_part', 'TEXT')
  addColumn('item_quality', 'REAL')
  addColumn('item_layer', 'REAL')
  addColumn('neidan_type', 'TEXT')
  addColumn('item_key', 'TEXT')
  addColumn('display_name', 'TEXT')
  addColumn('server_type', "TEXT NOT NULL DEFAULT 'time'")
  addColumn('source', 'TEXT')
  // P0-D5 成本语义修正（2026-11-25）：记录卖出成本来自哪个池。
  // 只加本地列，云端 trade_records 不动。旧行留 NULL = 来源不明，Web 按「待补成本」口径处理。
  addColumn('cost_basis', 'TEXT')
  addColumn('sync_status', "TEXT NOT NULL DEFAULT 'unsynced'")

  // 老数据回填：历史行按"名字自含信息"处理，现金流字段一个都不动
  runSql(`UPDATE trades SET item_key = item_name WHERE item_key IS NULL OR item_key = ''`)
  runSql(`UPDATE trades SET display_name = item_name WHERE display_name IS NULL OR display_name = ''`)
  runSql(
    `UPDATE trades SET sync_status = 'unsynced'
     WHERE sync_status IS NULL
        OR sync_status NOT IN ('unsynced','queued','synced','local_only','failed')`
  )
  if (db.getRowsModified() > 0) schemaChanged = true
  // 产出流水在 Web trade_records 没有落点，统一标“仅本地”，不再进失败统计。
  // 这条也负责把旧版本标成 failed 的产出行迁移回来。
  runSql(`UPDATE trades SET sync_status = 'local_only' WHERE side = 'produce' AND sync_status <> 'local_only'`)
  if (db.getRowsModified() > 0) schemaChanged = true
  runSql(`CREATE INDEX IF NOT EXISTS idx_trades_created ON trades (created_at);`)
  runSql(`CREATE INDEX IF NOT EXISTS idx_trades_day ON trades (day_key);`)
  runSql(`CREATE INDEX IF NOT EXISTS idx_trades_item_key ON trades (day_key, item_key);`)
  runSql(`CREATE INDEX IF NOT EXISTS idx_trades_server_day ON trades (server_type, day_key);`)
  runSql(`CREATE INDEX IF NOT EXISTS idx_trades_sync_status ON trades (sync_status, id);`)

  // ===== P0-D4 发件箱（2026-11-25）=====
  // 职责分离：trades 是唯一账本；outbox 是"提交那一刻冻结的发件副本"。
  // 发送端只读 outbox，绝不回头读 trades——账本字段以后再改，也不会改掉已排队的内容。
  // status: pending（待发/等重试）| sending（已认领）| sent（成功）| dead（语义性错误，需人工）
  runSql(`
    CREATE TABLE IF NOT EXISTS outbox (
      record_id INTEGER PRIMARY KEY AUTOINCREMENT,
      trade_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'trade',
      idempotency_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT
    );
  `)
  // 唯一索引 = 双击/重复入箱的最终裁判：同一幂等键只允许存在一行
  runSql(`CREATE UNIQUE INDEX IF NOT EXISTS ux_outbox_idem ON outbox (idempotency_key);`)
  runSql(`CREATE INDEX IF NOT EXISTS ix_outbox_due ON outbox (status, next_retry_at);`)
  runSql(`CREATE INDEX IF NOT EXISTS ix_outbox_trade ON outbox (trade_id);`)

  // 本地库存：按「服务器 + 标准化 item_key」双轨隔离；
  // 买入池 / 产出池分开存成本，产出入库不会拉低买入池的加权均价。
  const invInfo = db.exec("PRAGMA table_info('inventory_items')")[0]
  const invCols = new Set<string>()
  if (invInfo) for (const row of invInfo.values) invCols.add(String(row[1]))
  const hasInventoryTable = invCols.size > 0
  const inventoryNeedsRebuild =
    hasInventoryTable &&
    (!invCols.has('server_type') ||
      !invCols.has('purchase_qty') ||
      !invCols.has('purchase_cost_total') ||
      !invCols.has('produce_qty') ||
      !invCols.has('produce_cost_total'))

  if (inventoryNeedsRebuild) {
    // 老表主键是 item_key，SQLite 不能原地改成复合主键；整表重建。
    // 旧库存本来就是由历史流水累积出来的，直接按 trades 重放更可靠，
    // 不保留可能已经失真的旧 quantity。
    runSql('DROP TABLE inventory_items')
    schemaChanged = true
  }

  runSql(`
    CREATE TABLE IF NOT EXISTS inventory_items (
      server_type TEXT NOT NULL,
      item_key TEXT NOT NULL,
      display_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      purchase_qty REAL NOT NULL DEFAULT 0,
      purchase_cost_total REAL NOT NULL DEFAULT 0,
      produce_qty REAL NOT NULL DEFAULT 0,
      produce_cost_total REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (server_type, item_key)
    );
  `)
  runSql(`CREATE INDEX IF NOT EXISTS idx_inventory_updated ON inventory_items (server_type, updated_at);`)
  if (!hasInventoryTable || inventoryNeedsRebuild) {
    // 老库首次升级：用历史买卖/产出流水重建当前库存，避免升级后把已有货判成 0。
    rebuildInventoryFromTrades()
    schemaChanged = true
  }
}

export async function openDatabase(): Promise<OpenResult> {
  const wasm = resolveWasmPath()
  dbFilePath = dbPath()

  if (!wasm) {
    available = false
    unavailableReason = 'sql-wasm.wasm not found locally'
    return { ok: false, wasmPath: '', dbPath: dbFilePath, reason: unavailableReason }
  }

  try {
    const fileBuf = fs.readFileSync(wasm)
    // Buffer 底层可能带偏移，先切出干净的 ArrayBuffer 再交给 initSqlJs
    const wasmBinary = fileBuf.buffer.slice(
      fileBuf.byteOffset,
      fileBuf.byteOffset + fileBuf.byteLength
    ) as ArrayBuffer
    // 直接喂 wasmBinary 字节，避开 locateFile 联网取 wasm
    // useOldExtensionFunctions: false → 用 SQLite 标准数学函数，不用 sql.js 的非标旧函数
    SQL = await initSqlJs({ wasmBinary, useOldExtensionFunctions: false })
  } catch (err) {
    available = false
    unavailableReason = `init failed: ${(err as Error).message}`
    return { ok: false, wasmPath: wasm, dbPath: dbFilePath, reason: unavailableReason }
  }

  const open = (bytes?: Uint8Array): void => {
    db = bytes ? new SQL!.Database(bytes) : new SQL!.Database()
    // 建表前先取一次结构指纹：CREATE TABLE IF NOT EXISTS 静默新建表时不会置 schemaChanged，
    // 若只看 schemaChanged，新加的表（如 outbox）会一直活在内存在、磁盘上却没有 ——
    // 那样重启瞬间崩溃就等于没建。指纹对比保证"结构一变就落盘"。
    const before = schemaFingerprint()
    ensureSchema()
    if (schemaChanged || before !== schemaFingerprint()) {
      persist(db!.export() as Uint8Array)
      schemaChanged = false
    }
  }

  try {
    if (fs.existsSync(dbFilePath)) {
      open(new Uint8Array(fs.readFileSync(dbFilePath)))
    } else {
      open()
      persist(db!.export() as Uint8Array)
    }
  } catch (err) {
    // 主库损坏 → 尝试 .bak 恢复；不准静默丢数据
    const bak = `${dbFilePath}.bak`
    try {
      if (fs.existsSync(bak)) {
        open(new Uint8Array(fs.readFileSync(bak)))
        persist(db!.export() as Uint8Array)
        available = true
        unavailableReason = 'main db corrupted, restored from .bak'
        return { ok: true, wasmPath: wasm, dbPath: dbFilePath, reason: unavailableReason }
      }
    } catch {
      // 落到下面统一失败
    }
    available = false
    unavailableReason = `open failed: ${(err as Error).message}`
    return { ok: false, wasmPath: wasm, dbPath: dbFilePath, reason: unavailableReason }
  }

  available = true
  unavailableReason = ''
  return { ok: true, wasmPath: wasm, dbPath: dbFilePath }
}

export function isAvailable(): boolean {
  return available
}

export function getUnavailableReason(): string {
  return unavailableReason
}

export function getSetting(key: string): string | null {
  if (!db) return null
  let stmt: ReturnType<Database['prepare']> | null = null
  try {
    stmt = db.prepare('SELECT value FROM app_settings WHERE key = ?')
    stmt.bind([key])
    if (stmt.step()) {
      const row = stmt.getAsObject() as { value?: string }
      return row.value ?? null
    }
    return null
  } catch (error) {
    notifyDatabaseError(error, 'sqlite-get-setting')
    return null
  } finally {
    stmt?.free()
  }
}

/** 只读判断本地是否已有账本流水，用于区分真新用户与 0.3.1 老用户升级。 */
export function hasTradesRows(): boolean {
  if (!db) return false

  let stmt: ReturnType<Database['prepare']> | null = null
  try {
    stmt = db.prepare('SELECT 1 FROM trades LIMIT 1')
    return stmt.step()
  } catch (error) {
    notifyDatabaseError(error, 'sqlite-has-trades')
    return false
  } finally {
    stmt?.free()
  }
}

export function setSetting(key: string, value: string): void {
  if (!db) return
  try {
    if (!runSql('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)', [
      key,
      value,
      new Date().toISOString()
    ])) {
      return
    }
    persist(db.export() as Uint8Array)
  } catch (error) {
    notifyDatabaseError(error, 'sqlite-set-setting')
  }
}

export function closeDatabase(): void {
  if (db) {
    try {
      persist(db.export() as Uint8Array)
    } catch {
      // 关闭阶段落盘失败不抛
    }
    db.close()
    db = null
  }
  available = false
}

/* ---------------- 在线时长 ---------------- */

export type SessionRow = { id: number; start: string; end: string | null; source: string }

function nowIso(): string {
  return new Date().toISOString()
}

/** 开始一段在线。source: auto=检测到游戏进程 / manual=手动计时 */
export function startSession(source: 'auto' | 'manual'): number | null {
  if (!db) return null
  runSql('INSERT INTO online_sessions (start_ts, end_ts, source) VALUES (?, NULL, ?)', [
    nowIso(),
    source
  ])
  const id = queryLastId()
  persist(db.export() as Uint8Array)
  return id
}

function queryLastId(): number | null {
  if (!db) return null
  const stmt = db.prepare('SELECT id FROM online_sessions ORDER BY id DESC LIMIT 1')
  try {
    if (!stmt.step()) return null
    const row = stmt.getAsObject() as { id?: number }
    return typeof row.id === 'number' ? row.id : null
  } finally {
    stmt.free()
  }
}

/** 结束一段在线。找不到对应 id 时结束该 source 最近一条未收尾的 */
export function endSession(id: number | null, source?: 'auto' | 'manual'): void {
  if (!db) return
  if (id !== null) {
    runSql('UPDATE online_sessions SET end_ts = ? WHERE id = ? AND end_ts IS NULL', [nowIso(), id])
  } else if (source) {
    runSql(
      `UPDATE online_sessions SET end_ts = ?
       WHERE id = (SELECT id FROM online_sessions WHERE end_ts IS NULL AND source = ? ORDER BY id DESC LIMIT 1)`,
      [nowIso(), source]
    )
  }
  persist(db.export() as Uint8Array)
}

/** 启动自检：上次崩溃遗留的未收尾段，按“零时长”收尾，避免把时长算虚 */
export function closeDanglingSessions(): number {
  if (!db) return 0
  const stmt = db.prepare('SELECT id, start_ts FROM online_sessions WHERE end_ts IS NULL')
  const fixed: { id: number; start_ts: string }[] = []
  try {
    while (stmt.step()) fixed.push(stmt.getAsObject() as { id: number; start_ts: string })
  } finally {
    stmt.free()
  }
  if (fixed.length === 0) return 0
  for (const row of fixed) {
    runSql('UPDATE online_sessions SET end_ts = ? WHERE id = ?', [row.start_ts, row.id])
  }
  persist(db.export() as Uint8Array)
  return fixed.length
}

/** 某一天（本地时间）的统计：总时长 + 分来源时长 */
export function dayStats(day: string): { total: number; auto: number; manual: number } {
  const empty = { total: 0, auto: 0, manual: 0 }
  if (!db) return empty
  const startOfDay = `${day}T00:00:00`
  const stmt = db.prepare(
    'SELECT start_ts, end_ts, source FROM online_sessions WHERE start_ts >= ? ORDER BY id'
  )
  let auto = 0
  let manual = 0
  const now = Date.now()
  try {
    stmt.bind([startOfDay])
    while (stmt.step()) {
      const row = stmt.getAsObject() as { start_ts: string; end_ts: string | null; source: string }
      const s = Date.parse(row.start_ts)
      const e = row.end_ts ? Date.parse(row.end_ts) : now
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue
      const ms = Math.max(0, e - s)
      if (row.source === 'manual') manual += ms
      else auto += ms
    }
  } finally {
    stmt.free()
  }
  return { total: auto + manual, auto, manual }
}

/* ---------------- P1 本地账本 ---------------- */

export type TradeSide = 'buy' | 'sell' | 'produce'
export type TradeBasis = 'unit' | 'package' | 'unknown'

/** 写入前由主进程清洗过的一笔入账数据（渲染层不直接落库） */
export type TradeInput = {
  side: TradeSide
  /** 双服隔离：这笔流水属于时间服还是畅玩服 */
  serverType: ServerType
  itemName: string
  itemCategory: ItemCategory
  itemAttrs: ItemAttrs
  itemKey: string
  displayName: string
  priceBasis: TradeBasis
  unitPrice: number | null
  totalPrice: number | null
  quantity: number | null
  /** 卖出=成本总额；产出=入库估值（默认 0）；买入=null */
  cost: number | null
  feeRate: number | null
  netProfit: number
  channel: string | null
  /** 产出渠道：抓鬼/封妖等；买/卖为 null */
  source: string | null
  role: string | null
  raw: string
}

/** 列表 / 汇总读出的一行 */
export type TradeRow = {
  id: number
  side: TradeSide
  serverType: ServerType
  itemName: string
  itemCategory: ItemCategory
  itemAttrs: ItemAttrs
  itemKey: string
  displayName: string
  priceBasis: TradeBasis
  unitPrice: number | null
  totalPrice: number | null
  quantity: number | null
  cost: number | null
  feeRate: number | null
  netProfit: number
  channel: string | null
  source: string | null
  role: string | null
  raw: string
  createdAt: string
  /** 成本来源：purchase/produce/mixed；NULL=旧行来源不明 */
  costBasis: CostBasis | null
  syncStatus: SyncStatus
}

/**
 * 卖出成本来源（P0-D5 成本语义修正 · 2026-11-25）。
 * 由库存双层成本池的结转结果决定，不再靠「成本是不是 0」猜：
 * - purchase：这批货全部来自买入池（有真实收购成本）
 * - produce：全部来自产出（自产）池 —— 抓鬼/封妖/任务产出，成本天然为 0，卖出全价就是利润
 * - mixed：买入池 + 产出池混合结转
 * - missing：来源不明（旧数据 / 外部导入，没有这一列）
 */
export type CostBasis = 'purchase' | 'produce' | 'mixed' | 'missing'

/** 今日汇总：总支出（买入成本流出，正值口径）与总净利（卖出结算后）分开 */
export type TradeSummary = {
  buyCount: number
  sellCount: number
  /** 产出笔数：不计现金流 */
  produceCount: number
  /** 买入总成本（支出，正数展示口径） */
  buyCost: number
  /** 卖出总净收益（结算后利润，正/负都可能） */
  sellProfit: number
}

function todayLocalKey(): string {
  return new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD（本地时区）
}

/** 本地时区可读时间戳：YYYY-MM-DDTHH:mm:ss.SSS，便于按本地日期过滤与展示 */
function nowLocalIso(): string {
  const d = new Date()
  const p = (n: number, l = 2): string => String(n).padStart(l, '0')
  return (
    `${d.toLocaleDateString('sv-SE')}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(
      d.getMilliseconds(),
      3
    )}`
  )
}

/**
 * 把补录传进来的日期规整成与 nowLocalIso 同格式的本地时间戳。
 * 实现搬到了 ./occurredAt.ts（能脱离 sql.js 单测），这里 import 进来供 addTrade 用，
 * 同时 re-export 出去，别处想用不必再知道具体文件。
 */
import { normalizeOccurredAt } from './occurredAt'
export { normalizeOccurredAt }

/** 计算净收益：卖出 = 总价×(1−费率)−成本；买入 = −总价（资金流出，负值）；产出 = 0（不产生现金流） */
export function computeNetProfit(
  side: TradeSide,
  totalPrice: number | null,
  cost: number | null,
  feeRate: number | null
): number {
  if (side === 'sell') {
    const total = totalPrice ?? 0
    const fee = feeRate ?? 0
    const c = cost ?? 0
    return total * (1 - fee) - c
  }
  if (side === 'produce') return 0
  return totalPrice === null ? 0 : -totalPrice
}

/** 读某一服的一行库存；exists=false 表示该服从未入过这个 item_key */
function readStock(serverType: ServerType, itemKey: string): { exists: boolean; stock: StockPool } {
  if (!db || !itemKey) return { exists: false, stock: { ...EMPTY_STOCK } }
  const stmt = db.prepare(
    `SELECT quantity, purchase_qty, purchase_cost_total, produce_qty, produce_cost_total
     FROM inventory_items WHERE server_type = ? AND item_key = ?`
  )
  try {
    stmt.bind([serverType, itemKey])
    if (!stmt.step()) return { exists: false, stock: { ...EMPTY_STOCK } }
    const row = stmt.getAsObject() as Record<string, unknown>
    return {
      exists: true,
      stock: normalizeStock({
        quantity: Number(row.quantity),
        purchaseQty: Number(row.purchase_qty),
        purchaseCostTotal: Number(row.purchase_cost_total),
        produceQty: Number(row.produce_qty),
        produceCostTotal: Number(row.produce_cost_total)
      })
    }
  } finally {
    stmt.free()
  }
}

/** 当前库存数量（没有该变体时返回 0）；serverType 省略时按时间服兼容旧调用 */
export function getStock(itemKey: string, serverType: ServerType = 'time'): number {
  return readStock(serverType, itemKey).stock.quantity
}

/** 某服库存列表：给设置页「库存」卡片用，买入均价与产出均价分开展示 */
export type InventoryRow = {
  serverType: ServerType
  itemKey: string
  displayName: string
  quantity: number
  purchaseQty: number
  avgPurchaseCost: number
  purchaseCostTotal: number
  produceQty: number
  avgProduceCost: number
  produceCostTotal: number
  unitCost: number
  /** 成本占用 = 买入池总成本 + 产出池总成本 */
  costOccupied: number
  updatedAt: string
}

/** 某服库存列表；includeZero=true 时连 quantity<=0 的历史行一起返回（账本表格用） */
export function listInventory(serverType: ServerType, includeZero = false): InventoryRow[] {
  if (!db) return []
  const stmt = db.prepare(
    `SELECT item_key, display_name, quantity, purchase_qty, purchase_cost_total,
            produce_qty, produce_cost_total, updated_at
     FROM inventory_items WHERE server_type = ? ${includeZero ? '' : 'AND quantity > 0'}
     ORDER BY updated_at DESC`
  )
  const out: InventoryRow[] = []
  try {
    stmt.bind([serverType])
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>
      const stock = normalizeStock({
        quantity: Number(row.quantity),
        purchaseQty: Number(row.purchase_qty),
        purchaseCostTotal: Number(row.purchase_cost_total),
        produceQty: Number(row.produce_qty),
        produceCostTotal: Number(row.produce_cost_total)
      })
      const totalCost = stock.purchaseCostTotal + stock.produceCostTotal
      out.push({
        serverType,
        itemKey: String(row.item_key ?? ''),
        displayName: String(row.display_name ?? ''),
        quantity: stock.quantity,
        purchaseQty: stock.purchaseQty,
        avgPurchaseCost: avgPurchaseCost(stock),
        purchaseCostTotal: stock.purchaseCostTotal,
        produceQty: stock.produceQty,
        avgProduceCost: avgProduceCost(stock),
        produceCostTotal: stock.produceCostTotal,
        unitCost: stock.quantity > 0 ? totalCost / stock.quantity : 0,
        costOccupied: totalCost,
        updatedAt: String(row.updated_at ?? '')
      })
    }
  } finally {
    stmt.free()
  }
  return out
}

/** 卖出前校验：与 UI 共用同一套规则，主进程不信任渲染层传来的 stock */
export function checkSellStock(input: StockCheckInput): StockCheck {
  if (!db) {
    return {
      ok: false,
      serverType: input.serverType,
      itemKey: input.itemKey,
      itemName: input.itemName,
      required: Number(input.quantity ?? 0),
      available: 0,
      autoCost: null,
      message: '本地库不可用，无法校验库存，未写入流水。'
    }
  }
  const current = readStock(input.serverType, input.itemKey)
  const sold = removeSoldStock(current.stock, Number(input.quantity ?? 0))
  const check = checkStock({
    ...input,
    stock: current.stock.quantity
  })
  return {
    ...check,
    autoCost: check.ok && sold.ok ? sold.cost : null
  }
}

/** 事务内写入某一服的库存快照；只允许调用方在 BEGIN 之后调用 */
function writeStock(
  serverType: ServerType,
  itemKey: string,
  displayName: string,
  next: StockPool
): number {
  if (!db) throw new Error('本地库不可用')
  const normalized = normalizeStock(next)
  runSql(
    `INSERT OR REPLACE INTO inventory_items
      (server_type, item_key, display_name, quantity, purchase_qty, purchase_cost_total,
       produce_qty, produce_cost_total, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      serverType,
      itemKey,
      displayName,
      normalized.quantity,
      normalized.purchaseQty,
      normalized.purchaseCostTotal,
      normalized.produceQty,
      normalized.produceCostTotal,
      nowLocalIso()
    ]
  )
  return normalized.quantity
}

/** 老库升级时，用历史流水重建库存：按服、按 id 顺序重放买入/产出/卖出成本池 */
function rebuildInventoryFromTrades(): void {
  if (!db) return
  const buckets = new Map<string, { serverType: ServerType; itemKey: string; displayName: string; stock: StockPool }>()
  const stmt = db.prepare(
    `SELECT id, server_type, side, item_name, item_level, item_part, item_quality, item_layer,
            neidan_type, quantity, total_price, unit_price, cost
     FROM trades ORDER BY id`
  )
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>
      const name = typeof row.item_name === 'string' ? row.item_name : ''
      if (!name) continue
      const rawQty = Number(row.quantity)
      if (!Number.isFinite(rawQty) || rawQty <= 0) continue
      const serverType = normalizeServerType(row.server_type)

      const attrs: ItemAttrs = {
        level: Number.isFinite(Number(row.item_level)) && row.item_level !== null ? Number(row.item_level) : null,
        part: typeof row.item_part === 'string' && row.item_part ? row.item_part : null,
        quality:
          Number.isFinite(Number(row.item_quality)) && row.item_quality !== null
            ? Number(row.item_quality)
            : null,
        layer:
          Number.isFinite(Number(row.item_layer)) && row.item_layer !== null ? Number(row.item_layer) : null,
        neidanType: row.neidan_type === '高级' || row.neidan_type === '低级' ? row.neidan_type : null
      }
      const profile = profileItem(name, attrs)
      const key = profile.itemKey
      if (!key) continue

      const bucketKey = `${serverType}|${key}`
      const cell = buckets.get(bucketKey) ?? {
        serverType,
        itemKey: key,
        displayName: profile.displayName || name,
        stock: { ...EMPTY_STOCK }
      }

      if (row.side === 'buy') {
        const total = Number(row.total_price)
        const fallback = Number(row.unit_price) * rawQty
        const cost = Number.isFinite(total) ? total : Number.isFinite(fallback) ? fallback : 0
        cell.stock = addPurchaseStock(cell.stock, rawQty, cost)
      } else if (row.side === 'produce') {
        const valuation = Number(row.cost)
        cell.stock = addProduceStock(cell.stock, rawQty, Number.isFinite(valuation) ? valuation : 0)
      } else if (row.side === 'sell') {
        const sold = removeSoldStock(cell.stock, rawQty)
        // 历史数据里可能先卖后买；重建时只能保留能对上的部分，绝不造负数库存
        if (sold.ok) cell.stock = sold.stock
      }
      buckets.set(bucketKey, cell)
    }
  } finally {
    stmt.free()
  }

  for (const cell of buckets.values()) {
    writeStock(cell.serverType, cell.itemKey, cell.displayName, cell.stock)
  }
}

/** 新增一笔入账，返回结果；库不可用/库存不足时不会写任何一行 */
export type AddTradeResult =
  | { ok: true; id: number; stockAfter: number; /** 是否已写入 outbox（产出为 false） */ queued: boolean }
  | {
      ok: false
      reason: 'db' | 'stock'
      message: string
      available?: number
      required?: number
    }

/**
 * 入账时的可选上下文。
 * userId 只作为"入箱那一刻的登录身份"记进快照，**不再是入箱的前置条件**：
 * 未登录也必须进保险柜（这是 P0-D4 的地基，不是可选项）。
 */
export type AddTradeOptions = {
  userId?: string | null
  /** 一次性草稿令牌：同 token 第二次提交直接命中，不新建行（IPC 层已拦，这里只做最后一道） */
  draftToken?: string | null
  /**
   * 补录用：这笔账「实际发生」的时间，格式 `YYYY-MM-DD` 或 `YYYY-MM-DDTHH:mm[:ss]`。
   * 不传 = 现在。传了就用它写 created_at / day_key 与 outbox 快照。
   *
   * 注意：补录只改「这笔账记在哪一天」，**不会回头重算已经入账的卖出成本**——
   * 卖出成本在写入那一刻就按当时的库存池结转并写死了。
   */
  occurredAt?: string | null
}

/** 幂等入箱用的 UTC 时间（outbox 的时间字段统一用标准 ISO，别混本地格式） */
function utcNow(): string {
  return new Date().toISOString()
}

function lastInsertId(): number {
  if (!db) return 0
  const stmt = db.prepare('SELECT last_insert_rowid() AS id')
  try {
    if (!stmt.step()) return 0
    const row = stmt.getAsObject() as { id?: unknown }
    const n = Number(row.id)
    return Number.isFinite(n) ? n : 0
  } finally {
    stmt.free()
  }
}

/**
 * 新增一笔入账，返回结果；库不可用/库存不足时不会写任何一行。
 *
 * 双服隔离：库存与流水都带 server_type，卖出只校验同服库存，绝不跨服。
 *
 * 成本口径：
 * - 买入：totalPrice 进「买入成本池」；
 * - 产出：cost（默认 0）进「产出成本池」，绝不拉低买入池均价；
 * - 卖出：按「先买入池、后产出池」结转真实成本，覆盖手填的参考成本，
 *   保证流水利润和库存成本池一致。
 *
 * ⚠️ 产出流水暂不上传 Web 端：Web `trade_records.type` 只有 buy/sell，
 * 强推 produce 会触发 CHECK 错误。等 Web 端契约扩展后再做映射。
 */
export function addTrade(input: TradeInput, opts: AddTradeOptions = {}): AddTradeResult {
  if (!db) return { ok: false, reason: 'db', message: '本地库不可用，未入账' }
  const userId = typeof opts.userId === 'string' && opts.userId.trim() ? opts.userId.trim() : null
  // 补录：传了 occurredAt 就记到那一天；没传或解析不出来就用现在。
  // 解析失败不报错是有意的——用户在界面上填错了日期，不能在主进程里弹错丢掉整笔账，
  // 界面上必须先自己校验过一次（见 QuickEntry 的日期行）。
  const occurred = normalizeOccurredAt(opts.occurredAt)
  const createdAt = occurred ?? nowLocalIso()
  const dayKey = createdAt.slice(0, 10)
  const quantity = input.quantity ?? 0
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, reason: 'db', message: '数量必须大于 0，未入账' }
  }

  const serverType = normalizeServerType(input.serverType)
  const current = readStock(serverType, input.itemKey)

  let nextStock: StockPool
  let finalCost: number | null = input.cost
  /**
   * 成本来源（P0-D5 成本语义修正 · 2026-11-25）：
   * 不能用「cost 是否为 0」反推来源 —— 自产入库的货成本本来就是 0，那是真实收益，不是缺数据。
   * 来源只能从库存双层池的结转结果读：这次卖出到底结的买入池、产出池，还是两池都结了。
   */
  let costBasis: CostBasis =
    input.side === 'produce' ? 'produce' : input.side === 'buy' ? 'purchase' : 'missing'
  if (input.side === 'sell') {
    const sold = removeSoldStock(current.stock, quantity)
    if (!sold.ok) {
      return {
        ok: false,
        reason: 'stock',
        message: sold.message,
        available: sold.available,
        required: quantity
      }
    }
    nextStock = sold.stock
    finalCost = sold.cost
    costBasis =
      sold.purchaseUsed > 0 && sold.produceUsed > 0
        ? 'mixed'
        : sold.purchaseUsed > 0
          ? 'purchase'
          : sold.produceUsed > 0
            ? 'produce'
            : 'missing'
  } else if (input.side === 'produce') {
    nextStock = addProduceStock(current.stock, quantity, input.cost ?? 0)
  } else {
    nextStock = addPurchaseStock(current.stock, quantity, input.totalPrice ?? 0)
  }

  const netProfit =
    input.side === 'sell'
      ? computeNetProfit('sell', input.totalPrice, finalCost, input.feeRate)
      : input.side === 'produce'
        ? 0
        : computeNetProfit('buy', input.totalPrice, null, null)

  try {
    // 立刻拿写锁：双击并发时第二个事务排队等，不会在事务中间插队
    runSql('BEGIN IMMEDIATE')
    runSql(
      `INSERT INTO trades
        (side, server_type, item_name, price_basis, unit_price, total_price, quantity, cost, fee_rate,
         net_profit, channel, source, role, raw, created_at, day_key,
         item_category, item_level, item_part, item_quality, item_layer, neidan_type, item_key, display_name,
         cost_basis, sync_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.side,
        serverType,
        input.itemName,
        input.priceBasis,
        input.unitPrice,
        input.totalPrice,
        input.quantity,
        finalCost,
        input.feeRate,
        netProfit,
        input.channel,
        input.source,
        input.role,
        input.raw,
        createdAt,
        dayKey,
        input.itemCategory,
        input.itemAttrs.level,
        input.itemAttrs.part,
        input.itemAttrs.quality,
        input.itemAttrs.layer,
        input.itemAttrs.neidanType,
        input.itemKey,
        input.displayName,
        costBasis,
        input.side === 'produce' ? 'local_only' : 'unsynced'
      ]
    )
    // 必须在 writeStock 之前取 tradeId：
    // writeStock 可能往 inventory_items 插新行，那会让 last_insert_rowid() 变成库存行的 id，
    // 之后再用它去 UPDATE trades / 写 outbox.trade_id 就会串号（实测踩过，把产出流水标成 queued）。
    const tradeId = lastInsertId()
    writeStock(serverType, input.itemKey, input.displayName, nextStock)

    // ===== P0-D4：同事务入箱（trades + outbox + stock 三者要么全成、要么全滚）=====
    // 入箱存的是「账本快照 + 当时的登录身份」，不是最终 Web payload：
    // - 未登录也进箱子（保险柜不能有后门）
    // - user_id 在发送那一刻才定，换号/重登都不会让一笔账永远发不出去
    // - 幂等键用 outboxKey(不含 user_id)，唯一索引才护得住重复入箱
    let queued = false
    if (input.side !== 'produce') {
      const snapshot: LocalTradeLike = {
        id: tradeId,
        side: input.side,
        serverType,
        itemName: input.itemName,
        displayName: input.displayName,
        itemKey: input.itemKey,
        itemCategory: input.itemCategory,
        itemAttrs: input.itemAttrs as unknown as Record<string, unknown>,
        totalPrice: input.totalPrice,
        unitPrice: input.unitPrice,
        quantity: input.quantity,
        // 卖出必须带整笔成本；买入不带（Web 用 buy_price 表示支出）
        cost: input.side === 'sell' ? finalCost : null,
        feeRate: input.feeRate,
        channel: input.channel,
        role: input.role,
        createdAt,
        // 成本来源必须跟着快照走：没有它，Web 端无法区分「自产零成本」和「缺成本」
        costBasis
      }
      const payload: OutboxPayload = { trade: snapshot, userId }
      const nowUtc = utcNow()
      // INSERT OR IGNORE + 唯一索引：同一幂等键重复入箱不报错、不产生第二行
      runSql(
        `INSERT OR IGNORE INTO outbox
           (trade_id, kind, idempotency_key, payload_json, status, attempts, next_retry_at, last_error, created_at)
         VALUES (?, 'trade', ?, ?, 'pending', 0, ?, NULL, ?)`,
        [tradeId, outboxKey(snapshot), JSON.stringify(payload), nowUtc, nowUtc]
      )
      runSql(`UPDATE trades SET sync_status = 'queued' WHERE id = ?`, [tradeId])
      queued = true
    }

    runSql('COMMIT')
    persist(db.export() as Uint8Array)
    return { ok: true, id: tradeId, stockAfter: nextStock.quantity, queued }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, reason: 'db', message: `入账失败，未写入：${(err as Error).message}` }
  }
}


function rowFromObject(obj: Record<string, unknown>): TradeRow {
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v : null
  return {
    id: Number(obj.id ?? 0),
    side: obj.side === 'sell' ? 'sell' : obj.side === 'produce' ? 'produce' : 'buy',
    serverType: normalizeServerType(obj.server_type),
    itemName: String(obj.item_name ?? ''),
    itemCategory:
      obj.item_category === 'gem' ||
      obj.item_category === 'book' ||
      obj.item_category === 'medicine' ||
      obj.item_category === 'neidan'
        ? obj.item_category
        : 'simple',
    itemAttrs: {
      level: num(obj.item_level),
      part: str(obj.item_part),
      quality: num(obj.item_quality),
      layer: num(obj.item_layer),
      neidanType:
        obj.neidan_type === '高级' || obj.neidan_type === '低级' ? obj.neidan_type : null
    },
    itemKey: String(obj.item_key ?? obj.item_name ?? ''),
    displayName: String(obj.display_name ?? obj.item_name ?? ''),
    priceBasis:
      obj.price_basis === 'unit' || obj.price_basis === 'package' ? obj.price_basis : 'unknown',
    unitPrice: num(obj.unit_price),
    totalPrice: num(obj.total_price),
    quantity: num(obj.quantity),
    cost: num(obj.cost),
    feeRate: num(obj.fee_rate),
    netProfit: num(obj.net_profit) ?? 0,
    channel: obj.channel ? String(obj.channel) : null,
    source: obj.source ? String(obj.source) : null,
    role: obj.role ? String(obj.role) : null,
    raw: String(obj.raw ?? ''),
    createdAt: String(obj.created_at ?? ''),
    costBasis:
      obj.cost_basis === 'purchase' ||
      obj.cost_basis === 'produce' ||
      obj.cost_basis === 'mixed' ||
      obj.cost_basis === 'missing'
        ? (obj.cost_basis as CostBasis)
        : null,
    syncStatus:
      obj.sync_status === 'synced' ||
      obj.sync_status === 'local_only' ||
      obj.sync_status === 'failed'
        ? obj.sync_status
        : 'unsynced'
  }
}

/** 按服、按日期倒序列出流水；day 缺省取今天（本地时区，按 day_key 精确匹配） */
export function listTrades(serverType: ServerType = 'time', day?: string): TradeRow[] {
  if (!db) return []
  const key = day ?? todayLocalKey()
  const stmt = db.prepare(
    'SELECT * FROM trades WHERE server_type = ? AND day_key = ? ORDER BY created_at DESC, id DESC'
  )
  const out: TradeRow[] = []
  try {
    stmt.bind([serverType, key])
    while (stmt.step()) out.push(rowFromObject(stmt.getAsObject() as Record<string, unknown>))
  } finally {
    stmt.free()
  }
  return out
}

/** 同步统计：跨服汇总，设置页只展示一个总数，不混到某个服的流水里 */
export function getSyncStats(): SyncStats {
  const out: SyncStats = { unsynced: 0, synced: 0, localOnly: 0, failed: 0, total: 0 }
  if (!db) return out
  const stmt = db.prepare('SELECT sync_status, COUNT(*) AS n FROM trades GROUP BY sync_status')
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as { sync_status?: unknown; n?: unknown }
      const status =
        row.sync_status === 'synced' ||
        row.sync_status === 'local_only' ||
        row.sync_status === 'failed'
          ? row.sync_status
          : 'unsynced'
      const n = Number(row.n ?? 0)
      if (!Number.isFinite(n) || n <= 0) continue
      if (status === 'local_only') out.localOnly += n
      else out[status] += n
      out.total += n
    }
  } finally {
    stmt.free()
  }
  return out
}

/** 待同步流水：跨服取 unsynced，按 id 升序，由同步服务自行按服分组；产出永远不进待同步队列 */
export function listPendingSyncTrades(): TradeRow[] {
  if (!db) return []
  const stmt = db.prepare(
    "SELECT * FROM trades WHERE sync_status = 'unsynced' AND side <> 'produce' ORDER BY id ASC"
  )
  const out: TradeRow[] = []
  try {
    while (stmt.step()) out.push(rowFromObject(stmt.getAsObject() as Record<string, unknown>))
  } finally {
    stmt.free()
  }
  return out
}

/** 批量回写同步状态；要么全部成功，要么回滚，避免半批状态 */
export function markTradeSyncStatus(
  ids: number[],
  status: SyncStatus
): { ok: true; updated: number } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用，同步状态未写入' }
  if (
    status !== 'unsynced' &&
    status !== 'queued' &&
    status !== 'synced' &&
    status !== 'local_only' &&
    status !== 'failed'
  ) {
    return { ok: false, message: '同步状态非法' }
  }
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))]
  if (unique.length === 0) return { ok: true, updated: 0 }
  const placeholders = unique.map(() => '?').join(',')
  try {
    runSql('BEGIN')
    runSql(`UPDATE trades SET sync_status = ? WHERE id IN (${placeholders})`, [status, ...unique])
    const updated = db.getRowsModified()
    runSql('COMMIT')
    if (updated > 0) persist(db.export() as Uint8Array)
    return { ok: true, updated }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `同步状态写入失败：${(err as Error).message}` }
  }
}

/* ========================================================================
 * P0-D4 发件箱（outbox）读写层
 * 规矩：
 * - 写入只发生在 addTrade 的那个事务里，以及 backfill；别处不许直接 INSERT
 * - 发送端只通过 claim / mark 系列改状态，永远不回头读 trades
 * - 每次写入都 persist，保证"杀进程重启"后箱子还在
 * ====================================================================== */

export type OutboxRow = {
  recordId: number
  tradeId: number
  kind: string
  idempotencyKey: string
  payloadJson: string
  status: OutboxStatus
  attempts: number
  nextRetryAt: string
  lastError: string | null
  createdAt: string
  sentAt: string | null
}

export type OutboxStats = {
  /** 待发 + 等重试 */
  pending: number
  /** 已被调度器认领、正在发 */
  sending: number
  /** 已成功 */
  sent: number
  /** 永久失败，等人工 */
  dead: number
  /** 连续失败达到告警阈值的条数（UI 要亮"网络异常"） */
  alerted: number
  /** 渠道拒绝值累计：来源标记/历史后缀已按契约归 null，但发生过拒绝的条数 */
  channelRejected: number
  total: number
}

function rowFromOutbox(obj: Record<string, unknown>): OutboxRow {
  const status = obj.status
  return {
    recordId: Number(obj.record_id ?? 0),
    tradeId: Number(obj.trade_id ?? 0),
    kind: String(obj.kind ?? 'trade'),
    idempotencyKey: String(obj.idempotency_key ?? ''),
    payloadJson: String(obj.payload_json ?? '{}'),
    status:
      status === 'sending' || status === 'sent' || status === 'dead' ? status : 'pending',
    attempts: Number(obj.attempts ?? 0),
    nextRetryAt: String(obj.next_retry_at ?? ''),
    lastError: obj.last_error == null ? null : String(obj.last_error),
    createdAt: String(obj.created_at ?? ''),
    sentAt: obj.sent_at == null ? null : String(obj.sent_at)
  }
}

/** 取出本轮该发的行：只认 status='pending' 且 next_retry_at 已到期（按到期时间、再按入箱顺序） */
export function listOutboxDue(nowIso: string = new Date().toISOString(), limit = 10): OutboxRow[] {
  if (!db) return []
  const cap = Math.max(1, Math.min(200, Math.floor(limit) || 10))
  const stmt = db.prepare(
    `SELECT * FROM outbox
      WHERE status = 'pending' AND next_retry_at <= ?
      ORDER BY next_retry_at ASC, record_id ASC
      LIMIT ${cap}`
  )
  const out: OutboxRow[] = []
  try {
    stmt.bind([nowIso])
    while (stmt.step()) out.push(rowFromOutbox(stmt.getAsObject() as Record<string, unknown>))
  } finally {
    stmt.free()
  }
  return out
}

/** 认领：把 pending 改成 sending（原子），返回真正被本次认领的行 id。
 * 并发保护：两条 tick 同时跑，只有一条能把同一条从 pending 抢过来。 */
export function claimOutbox(
  recordIds: number[]
): { ok: true; claimed: number[] } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用，未能认领发件箱' }
  const unique = [...new Set(recordIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (unique.length === 0) return { ok: true, claimed: [] }
  try {
    runSql('BEGIN IMMEDIATE')
    const claimed: number[] = []
    for (const id of unique) {
      runSql(`UPDATE outbox SET status = 'sending' WHERE record_id = ? AND status = 'pending'`, [id])
      if (db.getRowsModified() > 0) claimed.push(id)
    }
    runSql('COMMIT')
    if (claimed.length > 0) persist(db.export() as Uint8Array)
    return { ok: true, claimed }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `认领发件箱失败：${(err as Error).message}` }
  }
}

/** 发送成功：attempts+1、状态 sent、记录发送时间；同时把账本行标 synced */
export function markOutboxSent(
  recordId: number,
  tradeId: number
): { ok: true } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用' }
  try {
    const nowUtc = utcNow()
    runSql('BEGIN IMMEDIATE')
    runSql(
      `UPDATE outbox
          SET status = 'sent', attempts = attempts + 1, sent_at = ?, last_error = NULL
        WHERE record_id = ?`,
      [nowUtc, recordId]
    )
    runSql(`UPDATE trades SET sync_status = 'synced' WHERE id = ?`, [tradeId])
    runSql('COMMIT')
    persist(db.export() as Uint8Array)
    return { ok: true }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `回写成功状态失败：${(err as Error).message}` }
  }
}

/** 发送失败：attempts+1，写 last_error，落回 pending 等下次（或按裁决进 dead） */
export function markOutboxFailure(
  recordId: number,
  input: {
    nextStatus: OutboxStatus
    nextRetryAt: string
    lastError: string
    /** 账本侧要不要同时标 failed（仅 dead 时才标，避免"断网一次就死信"重演） */
    markTradeFailed?: boolean
    tradeId?: number
  }
): { ok: true } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用' }
  try {
    runSql('BEGIN IMMEDIATE')
    runSql(
      `UPDATE outbox
          SET status = ?, attempts = attempts + 1, next_retry_at = ?, last_error = ?
        WHERE record_id = ?`,
      [input.nextStatus, input.nextRetryAt, String(input.lastError).slice(0, 500), recordId]
    )
    if (input.markTradeFailed && input.tradeId) {
      runSql(`UPDATE trades SET sync_status = 'failed' WHERE id = ?`, [input.tradeId])
    }
    runSql('COMMIT')
    persist(db.export() as Uint8Array)
    return { ok: true }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `回写失败状态失败：${(err as Error).message}` }
  }
}

/** UI 用的箱子统计：待同步数字**必须**从这里来，不再读 trades.sync_status */
export function getOutboxStats(): OutboxStats {
  const out: OutboxStats = {
    pending: 0,
    sending: 0,
    sent: 0,
    dead: 0,
    alerted: 0,
    channelRejected: 0,
    total: 0
  }
  const rejected = Number(getSetting('outbox_channel_rejected_total') ?? '0')
  if (Number.isFinite(rejected) && rejected > 0) out.channelRejected = rejected
  if (!db) return out
  const stmt = db.prepare('SELECT status, COUNT(*) AS n, MAX(attempts) AS maxAttempts FROM outbox GROUP BY status')
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as { status?: unknown; n?: unknown; maxAttempts?: unknown }
      const n = Number(row.n ?? 0)
      if (!Number.isFinite(n) || n <= 0) continue
      const s = String(row.status ?? '')
      if (s === 'sending') out.sending += n
      else if (s === 'sent') out.sent += n
      else if (s === 'dead') out.dead += n
      else out.pending += n
      out.total += n
    }
  } finally {
    stmt.free()
  }
  // 有没有"连续失败到该亮告警"的行（pending 且 attempts ≥ 阈值）
  const alertStmt = db.prepare(`SELECT attempts FROM outbox WHERE status = 'pending' AND attempts > 0`)
  try {
    while (alertStmt.step()) {
      const row = alertStmt.getAsObject() as { attempts?: unknown }
      if (needsAlert(Number(row.attempts ?? 0))) out.alerted += 1
    }
  } finally {
    alertStmt.free()
  }
  return out
}

export type OutboxSendSnapshot = {
  ok: boolean
  /** pending + sending：还没真正发出去的笔数 */
  pending: number
  /** 最近一次成功发送时间（ISO，UTC）；从没成功过为 null */
  lastSentAt: string | null
}

/**
 * 设置页同步卡片用的实时快照：待发送笔数 + 上次成功时间。
 * 读库失败返回 ok=false，界面必须显示「状态未知」而不是 0。
 */
export function getOutboxSendSnapshot(): OutboxSendSnapshot {
  if (!db) return { ok: false, pending: 0, lastSentAt: null }
  try {
    let pending = 0
    let lastSentAt: string | null = null
    const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM outbox WHERE status IN ('pending','sending')`)
    try {
      if (countStmt.step()) {
        const row = countStmt.getAsObject() as { n?: unknown }
        pending = Number(row.n ?? 0)
        if (!Number.isFinite(pending) || pending < 0) return { ok: false, pending: 0, lastSentAt: null }
      }
    } finally {
      countStmt.free()
    }
    const lastStmt = db.prepare(`SELECT MAX(sent_at) AS last FROM outbox WHERE status = 'sent'`)
    try {
      if (lastStmt.step()) {
        const row = lastStmt.getAsObject() as { last?: unknown }
        lastSentAt = row.last == null || row.last === '' ? null : String(row.last)
      }
    } finally {
      lastStmt.free()
    }
    return { ok: true, pending, lastSentAt }
  } catch {
    return { ok: false, pending: 0, lastSentAt: null }
  }
}

/** 人工"重投"：把 dead 全部放回 pending、次数清零 */
export function resetOutboxDead(): { ok: true; reset: number } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用' }
  try {
    const nowUtc = utcNow()
    runSql('BEGIN IMMEDIATE')
    runSql(
      `UPDATE outbox
          SET status = 'pending', attempts = 0, next_retry_at = ?, last_error = NULL
        WHERE status = 'dead'`,
      [nowUtc]
    )
    const reset = db.getRowsModified()
    runSql(`UPDATE trades SET sync_status = 'queued'
             WHERE id IN (SELECT trade_id FROM outbox WHERE status = 'pending')`)
    runSql('COMMIT')
    if (reset > 0) persist(db.export() as Uint8Array)
    return { ok: true, reset }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `重投失败：${(err as Error).message}` }
  }
}

/**
 * 存量回填：把历史 `sync_status='unsynced'` 的非产出行搬进 outbox。
 * 幂等：靠 trade_id 反连接跳过已入箱的行 + 唯一索引兜底，重复调用不会产生第二行。
 * 必须在"发送开关打开"之前跑，否则这些历史账会永久漏发。
 *
 * 不需要登录：存的是账本快照（user_id 到发送那一刻才补），
 * 所以"迁移验证"可以完全离线做，不必先连云端登录。
 */
export function backfillOutbox(
  userId: string | null = null,
  options: { nowIso?: string } = {}
): { ok: true; enqueued: number; skipped: number; failed: number } | { ok: false; message: string } {
  if (!db) return { ok: false, message: '本地库不可用，未能回填' }
  const uid = String(userId ?? '').trim() || null
  const nowUtc = options.nowIso ?? utcNow()

  const stmt = db.prepare(
    `SELECT * FROM trades
      WHERE sync_status = 'unsynced' AND side <> 'produce'
        AND id NOT IN (SELECT trade_id FROM outbox)
      ORDER BY id ASC`
  )
  let enqueued = 0
  let skipped = 0
  let failed = 0
  try {
    runSql('BEGIN IMMEDIATE')
    while (stmt.step()) {
      const row = rowFromObject(stmt.getAsObject() as Record<string, unknown>)
      const snapshot: LocalTradeLike = {
        id: row.id,
        side: row.side,
        serverType: row.serverType,
        itemName: row.itemName,
        displayName: row.displayName,
        itemKey: row.itemKey,
        itemCategory: row.itemCategory,
        itemAttrs: row.itemAttrs as unknown as Record<string, unknown>,
        totalPrice: row.totalPrice,
        unitPrice: row.unitPrice,
        quantity: row.quantity,
        cost: row.cost,
        feeRate: row.feeRate,
        channel: row.channel,
        role: row.role,
        createdAt: row.createdAt,
        costBasis: row.costBasis
      }
      if (!snapshot.createdAt || !(Number(snapshot.quantity) > 0)) {
        // 时间/数量本身不合法：留着账，但明确计为 failed，别在箱子里塞坏行
        failed += 1
        continue
      }
      const payload: OutboxPayload = { trade: snapshot, userId: uid }
      runSql(
        `INSERT OR IGNORE INTO outbox
           (trade_id, kind, idempotency_key, payload_json, status, attempts, next_retry_at, last_error, created_at)
         VALUES (?, 'trade', ?, ?, 'pending', 0, ?, NULL, ?)`,
        [row.id, outboxKey(snapshot), JSON.stringify(payload), nowUtc, nowUtc]
      )
      if (db.getRowsModified() > 0) {
        enqueued += 1
        runSql(`UPDATE trades SET sync_status = 'queued' WHERE id = ?`, [row.id])
      } else {
        skipped += 1
      }
    }
    runSql('COMMIT')
    if (enqueued > 0) persist(db.export() as Uint8Array)
    return { ok: true, enqueued, skipped, failed }
  } catch (err) {
    try {
      runSql('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    return { ok: false, message: `回填失败：${(err as Error).message}` }
  } finally {
    stmt.free()
  }
}

/** 发给调度器用：按 trade_id 找箱子行（用于认领后重读 payload，避免事务外持有旧对象） */
export function getOutboxRow(recordId: number): OutboxRow | null {
  if (!db) return null
  const stmt = db.prepare('SELECT * FROM outbox WHERE record_id = ?')
  try {
    stmt.bind([recordId])
    if (!stmt.step()) return null
    return rowFromOutbox(stmt.getAsObject() as Record<string, unknown>)
  } finally {
    stmt.free()
  }
}

/** 今日战报：比 todaySummary 多算成交额、净收益、利润率与热门品名 */
export type DayReport = {
  serverType: ServerType
  day: string
  buyCount: number
  sellCount: number
  /** 产出笔数：只记数量，不计现金流 */
  produceCount: number
  buyTotal: number
  sellTotal: number
  sellProfit: number
  net: number
  margin: number | null
  topItems: { itemName: string; count: number; amount: number }[]
}

export function dayReport(serverType: ServerType = 'time', day?: string): DayReport {
  const key = day ?? todayLocalKey()
  const rows = listTrades(serverType, key)
  const rep: DayReport = {
    serverType,
    day: key,
    buyCount: 0,
    sellCount: 0,
    produceCount: 0,
    buyTotal: 0,
    sellTotal: 0,
    sellProfit: 0,
    net: 0,
    margin: null,
    topItems: []
  }
  const items = new Map<string, { itemName: string; count: number; amount: number }>()

  for (const r of rows) {
    const amount = r.totalPrice ?? 0
    const name = r.displayName || r.itemName || '(未填品名)'
    const variantKey = r.itemKey || r.itemName || name
    if (r.side === 'sell') {
      rep.sellCount += 1
      rep.sellTotal += amount
      rep.sellProfit += r.netProfit
    } else if (r.side === 'buy') {
      rep.buyCount += 1
      rep.buyTotal += amount
    } else {
      // 产出不是现金流，只计数；不进热门品名金额榜，避免"0 元物品"污染排行
      rep.produceCount += 1
      continue
    }
    const cell = items.get(variantKey) ?? { itemName: name, count: 0, amount: 0 }
    cell.count += 1
    cell.amount += amount
    items.set(variantKey, cell)
  }

  rep.net = rep.sellProfit - rep.buyTotal
  // 买入为 0 时利润率没有分母，返回 null（前端显示"未投入"，不瞎算 0% / 无穷大）
  rep.margin = rep.buyTotal > 0 ? rep.net / rep.buyTotal : null
  rep.topItems = [...items.values()].sort((a, b) => b.amount - a.amount).slice(0, 3)
  return rep
}

/** 今日汇总：买入总支出（正数）与卖出总净利分开统计 */
export function todaySummary(serverType: ServerType = 'time', day?: string): TradeSummary {
  const empty: TradeSummary = {
    buyCount: 0,
    sellCount: 0,
    produceCount: 0,
    buyCost: 0,
    sellProfit: 0
  }
  const rows = listTrades(serverType, day)
  for (const r of rows) {
    if (r.side === 'sell') {
      empty.sellCount += 1
      empty.sellProfit += r.netProfit
    } else if (r.side === 'buy') {
      empty.buyCount += 1
      // 买入 net_profit 存的是负值（资金流出），支出口径取相反数
      empty.buyCost += r.totalPrice === null ? 0 : r.totalPrice
    } else {
      empty.produceCount += 1
    }
  }
  return empty
}

/** 最近 N 天每天总时长，做趋势用 */
export function recentDays(n: number): { day: string; ms: number }[] {
  if (!db) return []
  const out: { day: string; ms: number }[] = []
  const stmt = db.prepare('SELECT start_ts, end_ts FROM online_sessions')
  const now = Date.now()
  const buckets = new Map<string, number>()
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as { start_ts: string; end_ts: string | null }
      const s = Date.parse(row.start_ts)
      const e = row.end_ts ? Date.parse(row.end_ts) : now
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue
      const day = new Date(s).toLocaleDateString('sv-SE') // YYYY-MM-DD
      buckets.set(day, (buckets.get(day) ?? 0) + Math.max(0, e - s))
    }
  } finally {
    stmt.free()
  }
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const key = d.toLocaleDateString('sv-SE')
    out.push({ day: key, ms: buckets.get(key) ?? 0 })
  }
  return out
}
