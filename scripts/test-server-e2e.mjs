#!/usr/bin/env node
/**
 * 双服隔离 + 产出成本池 —— 真库端到端单测
 *
 * 不启动 Electron、不碰用户真实 pet-db.sqlite、不发网络请求：
 * - 用项目内 tsc 编译 wasmSqlite 数据层到 .cache
 * - 用 Module._load 把 electron 的 app 路径指向临时目录
 * - 用本地 sql.js wasm 在临时库上真实执行 addTrade / checkSellStock / listInventory
 *
 * 覆盖用户指定的两条验收：
 * 1. 畅玩服买入 1 个，时间服卖出同物品 → 必须报库存不足
 * 2. 产出 1@0 + 买入 1@100万 + 卖出 2@150万 → 成本 100 万、利润 200 万
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'server-e2e')
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'yunyi-e2e-'))

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  cyan: '\x1b[36m'
}

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
if (!fs.existsSync(tscBin)) fail('找不到项目内 typescript')
const compiled = spawnSync(
  process.execPath,
  [
    tscBin,
    '--ignoreConfig',
    '--outDir', outDir,
    '--module', 'commonjs',
    '--target', 'ES2022',
    '--strict',
    '--skipLibCheck',
    '--esModuleInterop',
    path.join(root, 'src', 'main', 'store', 'wasmSqlite.ts')
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('wasmSqlite 编译失败')
}

/* electron 只用到 app.getPath / app.getAppPath：指向临时 userData 与项目根，绝不碰真实库 */
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: {
        getPath: () => tmpUserData,
        getAppPath: () => root,
        isPackaged: false
      }
    }
  }
  return originalLoad.call(this, request, parent, isMain)
}

const requireCjs = createRequire(import.meta.url)
const storePath = path.join(outDir, 'main', 'store', 'wasmSqlite.js')
const sharedPath = path.join(outDir, 'shared', 'parse')
if (!fs.existsSync(storePath)) fail(`编译产物缺失：${storePath}`)
const store = requireCjs(storePath)
const { profileItem } = requireCjs(path.join(sharedPath, 'itemAttributes.js'))

function trade(side, serverType, profile, patch = {}) {
  return {
    side,
    serverType,
    itemName: profile.displayName,
    itemCategory: profile.category,
    itemAttrs: profile.attrs,
    itemKey: profile.itemKey,
    displayName: profile.displayName,
    priceBasis: side === 'produce' ? 'package' : 'unit',
    unitPrice: null,
    totalPrice: side === 'produce' ? 0 : null,
    quantity: 1,
    cost: null,
    feeRate: null,
    netProfit: 0,
    channel: null,
    source: side === 'produce' ? '抓鬼' : null,
    role: null,
    raw: 'e2e',
    ...patch
  }
}

let pass = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    console.log(`${c.red}✗${c.reset} ${name}`)
    console.log(`   ${c.red}${err.message}${c.reset}`)
    process.exitCode = 1
  }
}

console.log('')
console.log(`${c.bold}${c.cyan}=== 双服隔离 / 产出成本池 真库端到端 ===${c.reset}`)
console.log('')

const open = await store.openDatabase()
if (!open.ok) fail(`临时库打不开：${open.reason || ''} (${open.dbPath})`)

const gem = profileItem('红玛瑙', { level: 3 })
assert.equal(gem.displayName, '3级红玛瑙')

const freeBuy = store.addTrade(
  trade('buy', 'free', gem, { unitPrice: 1_000_000, totalPrice: 1_000_000, quantity: 1 })
)
assert.equal(freeBuy.ok, true, freeBuy.message || '畅玩服买入失败')

const crossSell = store.checkSellStock({
  serverType: 'time',
  itemKey: gem.itemKey,
  itemName: gem.displayName,
  quantity: 1
})
const crossAdd = store.addTrade(
  trade('sell', 'time', gem, { unitPrice: 1_500_000, totalPrice: 1_500_000, quantity: 1 })
)

check('畅玩服买入后，时间服卖出同物品 → 库存不足且不写流水', () => {
  assert.equal(crossSell.ok, false)
  assert.equal(crossSell.serverType, 'time')
  assert.equal(crossSell.available, 0)
  assert.match(crossSell.message, /库存没有|库存不足/)
  assert.equal(crossAdd.ok, false)
  assert.equal(crossAdd.reason, 'stock')
  assert.equal(crossAdd.available, 0)
})

const freeCheck = store.checkSellStock({
  serverType: 'free',
  itemKey: gem.itemKey,
  itemName: gem.displayName,
  quantity: 1
})
check('同一笔库存只在畅玩服可见：free 查得到且自动带出成本 100 万', () => {
  assert.equal(freeCheck.ok, true)
  assert.equal(freeCheck.available, 1)
  assert.equal(freeCheck.autoCost, 1_000_000)
})

const produce = store.addTrade(
  trade('produce', 'time', gem, { cost: 0, quantity: 1, totalPrice: 0 })
)
check('时间服产出 1 个 3级红玛瑙（成本 0）入库成功', () => {
  assert.equal(produce.ok, true, produce.message || '产出入库失败')
  assert.equal(produce.stockAfter, 1)
})

const timeBuy = store.addTrade(
  trade('buy', 'time', gem, { unitPrice: 1_000_000, totalPrice: 1_000_000, quantity: 1 })
)
check('时间服再买入 1 个（100 万）：产出没有拉低买入均价', () => {
  assert.equal(timeBuy.ok, true, timeBuy.message || '时间服买入失败')
  const row = store.listInventory('time').find((r) => r.itemKey === gem.itemKey)
  assert.ok(row, '库存行缺失')
  assert.equal(row.quantity, 2)
  assert.equal(row.purchaseQty, 1)
  assert.equal(row.avgPurchaseCost, 1_000_000)
  assert.equal(row.produceQty, 1)
  assert.equal(row.avgProduceCost, 0)
})

const timeSell = store.addTrade(
  trade('sell', 'time', gem, {
    unitPrice: 1_500_000,
    totalPrice: 3_000_000,
    quantity: 2,
    feeRate: 0
  })
)
check('时间服卖出 2 个 @150 万：成本 100 万、净利 200 万、库存归零', () => {
  assert.equal(timeSell.ok, true, timeSell.message || '卖出失败')
  assert.equal(timeSell.stockAfter, 0)
  const sellRow = store.listTrades('time').find((t) => t.side === 'sell')
  assert.ok(sellRow, '卖出流水缺失')
  assert.equal(sellRow.cost, 1_000_000, `成本错误：${sellRow.cost}`)
  assert.equal(sellRow.netProfit, 2_000_000, `利润错误：${sellRow.netProfit}`)
  assert.equal(sellRow.serverType, 'time')
})

check('畅玩服原库存未被时间服交易污染，仍为 1 个、均价 100 万', () => {
  const row = store.listInventory('free').find((r) => r.itemKey === gem.itemKey)
  assert.ok(row, '畅玩服库存行缺失')
  assert.equal(row.quantity, 1)
  assert.equal(row.avgPurchaseCost, 1_000_000)
})

check('产出流水带 source=抓鬼，且只留在本地库', () => {
  const p = store.listTrades('time').find((t) => t.side === 'produce')
  assert.ok(p, '产出流水缺失')
  assert.equal(p.source, '抓鬼')
})

store.closeDatabase()
fs.rmSync(tmpUserData, { recursive: true, force: true })

console.log('')
if (process.exitCode) {
  console.log(`${c.red}${c.bold}双服/产出端到端未通过${c.reset}`)
} else {
  console.log(`${c.green}${c.bold}全部通过：${pass}/7${c.reset}`)
}
