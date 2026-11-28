import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'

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
}

function ensureSchema(): void {
  if (!db) return
  db.run(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
  // 在线时长记录：一段一段存，手动/自动都走这张表
  db.run(`
    CREATE TABLE IF NOT EXISTS online_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      start_ts TEXT NOT NULL,
      end_ts TEXT,
      source TEXT NOT NULL,
      note TEXT
    );
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_online_start ON online_sessions (start_ts);`)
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
    ensureSchema()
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
  const stmt = db.prepare('SELECT value FROM app_settings WHERE key = ?')
  try {
    stmt.bind([key])
    if (stmt.step()) {
      const row = stmt.getAsObject() as { value?: string }
      return row.value ?? null
    }
    return null
  } finally {
    stmt.free()
  }
}

export function setSetting(key: string, value: string): void {
  if (!db) return
  db.run('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)', [
    key,
    value,
    new Date().toISOString()
  ])
  persist(db.export() as Uint8Array)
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
  db.run('INSERT INTO online_sessions (start_ts, end_ts, source) VALUES (?, NULL, ?)', [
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
    db.run('UPDATE online_sessions SET end_ts = ? WHERE id = ? AND end_ts IS NULL', [nowIso(), id])
  } else if (source) {
    db.run(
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
    db.run('UPDATE online_sessions SET end_ts = ? WHERE id = ?', [row.start_ts, row.id])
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
