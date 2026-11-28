#!/usr/bin/env node
/**
 * P0-D4 只读探针：直接打开本地 pet-db.sqlite 的**副本**查状态。
 * 只读，不写、不加锁、不影响正在运行的桌宠。
 *
 * 用法：
 *   node scripts/outbox-db-probe.mjs
 *   node scripts/outbox-db-probe.mjs --db "C:\...\pet-db.sqlite"
 *
 * 输出：表清单、outbox 各状态计数、最近 5 条 outbox、最近 5 条 trades。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const requireCjs = createRequire(import.meta.url)
const initSqlJs = requireCjs(path.join(root, 'node_modules', 'sql.js', 'dist', 'sql-wasm.js'))

const argv = process.argv.slice(2)
const dbIdx = argv.indexOf('--db')
const dbPath =
  dbIdx >= 0 && argv[dbIdx + 1]
    ? argv[dbIdx + 1]
    : path.join(os.homedir(), 'AppData', 'Roaming', 'yunyi-pet', 'pet-db.sqlite')

if (!fs.existsSync(dbPath)) {
  console.error(`找不到数据库：${dbPath}`)
  process.exit(1)
}

const SQL = await initSqlJs({
  locateFile: (f) => path.join(root, 'node_modules', 'sql.js', 'dist', f)
})
const bytes = fs.readFileSync(dbPath) // 读副本，不碰原文件锁
const db = new SQL.Database(bytes)

function all(sql, params = []) {
  const st = db.prepare(sql)
  st.bind(params)
  const rows = []
  while (st.step()) rows.push(st.getAsObject())
  st.free()
  return rows
}

const stat = fs.statSync(dbPath)
console.log(`db      = ${dbPath}`)
console.log(`size    = ${stat.size} bytes`)
console.log(`mtime   = ${stat.mtime.toISOString()}`)
console.log('')

const tables = all(
  `select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name`
).map((r) => r.name)
console.log(`tables  = [${tables.join(', ')}]`)

const hasOutbox = tables.includes('outbox')
console.log(`outbox  = ${hasOutbox ? '存在' : '不存在'}`)
if (!hasOutbox) {
  console.log('\n（没有 outbox 表：说明这个库还是 P0-D4 之前的版本）')
  process.exit(0)
}

const cols = all('pragma table_info(outbox)').map((r) => `${r.name}:${r.type}`)
console.log(`columns = ${cols.join(', ')}`)
console.log('')

for (const t of tables) {
  const n = all(`select count(*) as n from ${t}`)[0].n
  console.log(`${t.padEnd(18)} ${n}`)
}
console.log('')

console.log('--- outbox by status ---')
for (const r of all(`select status, count(*) as n, max(attempts) as max_attempts from outbox group by status`)) {
  console.log(`${String(r.status).padEnd(9)} ${r.n}  (max attempts=${r.max_attempts})`)
}
const alert = all(`select count(*) as n from outbox where attempts >= 10 and status <> 'sent'`)[0].n
console.log(`需告警(attempts>=10) = ${alert}`)
console.log('')

const box = all(
  `select record_id, trade_id, kind, status, attempts, last_error, next_retry_at, created_at
   from outbox order by record_id desc limit 5`
)
console.log('--- 最近 5 条 outbox ---')
if (!box.length) console.log('（空）')
for (const r of box) {
  console.log(
    `#${r.record_id} trade=${r.trade_id} kind=${r.kind} status=${r.status} attempts=${r.attempts}` +
      ` next=${r.next_retry_at ?? '-'} last_error=${r.last_error ?? '-'}`
  )
}
console.log('')

const trades = all(
  `select id, server_type, side, item_name, quantity, total_price, sync_status, created_at
   from trades order by id desc limit 8`
)
console.log('--- 最近 8 条 trades ---')
for (const r of trades) {
  console.log(
    `id=${r.id} ${r.server_type}/${r.side} ${r.item_name} x${r.quantity} ${r.total_price}` +
      ` sync=${r.sync_status} at=${r.created_at}`
  )
}
db.close()
