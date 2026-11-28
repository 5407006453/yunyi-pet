#!/usr/bin/env node
/**
 * 本地库存守门员单测
 *
 * 覆盖：
 * 1. 红玛瑙 + 点选 3 级 → 底层拼成 "3级红玛瑙"
 * 2. 卖出 3级红玛瑙、库存 0 → 必须被拦截
 * 3. 库存 2、卖 3 → 库存不足拦截；库存 3/5 → 放行
 * 4. 特殊物品只打字不点选 → canConfirm 不放行
 * 5. 金刚石属于五宝，不再被误判成宝石强制要等级
 * 6. 双服隔离、产出成本池、产出口语解析（produce + source）
 *
 * 不连 DB、不发网络；只编译 shared 纯逻辑并用 Node assert 断言。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const parseDir = path.join(root, 'src', 'shared', 'parse')
const outDir = path.join(root, '.cache', 'inventory-tests')

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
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
if (!fs.existsSync(tscBin)) fail('找不到项目内的 typescript，无法编译 shared 逻辑')

const sources = [
  'money.ts',
  'itemDictionary.ts',
  'itemAttributes.ts',
  'tradeParser.ts',
  'inventoryGuard.ts',
  'serverType.ts',
  'inventoryCost.ts'
].map((f) => path.join(parseDir, f))
const args = [
  tscBin,
  '--ignoreConfig',
  '--outDir', outDir,
  '--module', 'commonjs',
  '--target', 'ES2022',
  '--strict',
  '--skipLibCheck',
  '--esModuleInterop',
  ...sources
]
const compiled = spawnSync(process.execPath, args, { encoding: 'utf8' })
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('shared 逻辑编译失败（tsc 非 0 退出）')
}

const requireCjs = createRequire(import.meta.url)
const { profileItem } = requireCjs(path.join(outDir, 'itemAttributes.js'))
const { checkStock } = requireCjs(path.join(outDir, 'inventoryGuard.js'))
const { parseTrade, canConfirm } = requireCjs(path.join(outDir, 'tradeParser.js'))
const {
  EMPTY_STOCK,
  addPurchaseStock,
  addProduceStock,
  removeSoldStock,
  avgPurchaseCost,
  avgProduceCost
} = requireCjs(path.join(outDir, 'inventoryCost.js'))

let pass = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    console.log(`${c.red}✗${c.reset} ${name}`)
    console.log(`   ${c.red}${(err).message}${c.reset}`)
    process.exitCode = 1
  }
}

console.log('')
console.log(`${c.bold}${c.cyan}=== 本地库存守门员单测（卖出 3级红玛瑙 / 库存 0） ===${c.reset}`)
console.log('')

check('红玛瑙 + 点选 3 级 → 标准名 3级红玛瑙', () => {
  const p = profileItem('红玛瑙', { level: 3 })
  assert.equal(p.category, 'gem')
  assert.equal(p.displayName, '3级红玛瑙')
  assert.equal(p.missing.length, 0)
  assert.match(p.itemKey, /^gem\|红玛瑙\|L3\|/)
})

check('卖出 3级红玛瑙 ×3，本地库存 0 → 拦截', () => {
  const p = profileItem('红玛瑙', { level: 3 })
  const r = checkStock({
    serverType: 'time',
    itemKey: p.itemKey,
    itemName: p.displayName,
    quantity: 3,
    stock: 0
  })
  assert.equal(r.ok, false)
  assert.equal(r.available, 0)
  assert.equal(r.required, 3)
  assert.match(r.message, /库存没有|不能卖出/)
})

check('卖出 3级红玛瑙 ×3，本地库存 2 → 库存不足拦截', () => {
  const p = profileItem('红玛瑙', { level: 3 })
  const r = checkStock({
    serverType: 'time',
    itemKey: p.itemKey,
    itemName: p.displayName,
    quantity: 3,
    stock: 2
  })
  assert.equal(r.ok, false)
  assert.equal(r.available, 2)
  assert.equal(r.required, 3)
  assert.match(r.message, /库存不足/)
})

check('卖出 3级红玛瑙 ×3，本地库存 3 / 5 → 放行', () => {
  const p = profileItem('红玛瑙', { level: 3 })
  for (const stock of [3, 5]) {
    const r = checkStock({
      serverType: 'time',
      itemKey: p.itemKey,
      itemName: p.displayName,
      quantity: 3,
      stock
    })
    assert.equal(r.ok, true)
    assert.equal(r.message, '')
  }
})

check('只打字 "3级红玛瑙"、不点属性面板 → canConfirm 不放行', () => {
  const p = parseTrade('卖 3级红玛瑙 3个 30万 整单 成本 10万 费率 3%')
  assert.equal(p.itemCategory, 'gem')
  assert.equal(p.itemName, '3级红玛瑙')
  assert.equal(p.itemMissing.length, 0)
  assert.equal(p.itemAttrsConfirmed, false)
  const gate = canConfirm(p)
  assert.equal(gate.ok, false)
  assert.match(gate.blockers.join('、'), /需点选确认/)
})

check('点选 3 级后再卖出 → canConfirm 放行', () => {
  const p = parseTrade('卖 红玛瑙 3个 30万 整单 成本 10万 费率 3%', { level: 3 })
  assert.equal(p.itemName, '3级红玛瑙')
  assert.equal(p.itemAttrsConfirmed, true)
  const gate = canConfirm(p)
  assert.equal(gate.ok, true, `仍被拦：${gate.blockers.join('、')}`)
})

check('金刚石是五宝，不再强制要宝石等级', () => {
  const p = profileItem('金刚石')
  assert.equal(p.category, 'simple')
  assert.equal(p.missing.length, 0)
  assert.equal(p.displayName, '金刚石')
})

check('双服隔离：畅玩服有货，时间服卖同物品 → 库存没有拦截', () => {
  const p = profileItem('红玛瑙', { level: 3 })
  // 模拟主进程按服读取库存：free 有 1 个，time 没有
  const stockByServer = { time: EMPTY_STOCK, free: addPurchaseStock(EMPTY_STOCK, 1, 1_000_000) }
  const freeCheck = checkStock({
    serverType: 'free',
    itemKey: p.itemKey,
    itemName: p.displayName,
    quantity: 1,
    stock: stockByServer.free.quantity
  })
  assert.equal(freeCheck.ok, true)
  assert.equal(freeCheck.serverType, 'free')

  const timeCheck = checkStock({
    serverType: 'time',
    itemKey: p.itemKey,
    itemName: p.displayName,
    quantity: 1,
    stock: stockByServer.time.quantity
  })
  assert.equal(timeCheck.ok, false, '时间服不应看到畅玩服库存')
  assert.equal(timeCheck.serverType, 'time')
  assert.equal(timeCheck.available, 0)
})

check('产出入库 1 个（成本 0）不拉低买入均价', () => {
  let stock = addPurchaseStock(EMPTY_STOCK, 1, 1_000_000)
  assert.equal(avgPurchaseCost(stock), 1_000_000)
  stock = addProduceStock(stock, 1, 0)
  assert.equal(stock.quantity, 2)
  assert.equal(avgPurchaseCost(stock), 1_000_000, '买入池均价被产出污染')
  assert.equal(avgProduceCost(stock), 0)
})

check('产出 1@0 + 买入 1@100万 + 卖出 2@150万 → 成本 100万，利润 200万', () => {
  let stock = addPurchaseStock(EMPTY_STOCK, 1, 1_000_000)
  stock = addProduceStock(stock, 1, 0)
  const sold = removeSoldStock(stock, 2)
  assert.equal(sold.ok, true)
  assert.equal(sold.cost, 1_000_000, '卖出成本应按买入池 100 万结转')
  assert.equal(sold.purchaseCost, 1_000_000)
  assert.equal(sold.produceCost, 0)
  assert.equal(sold.stock.quantity, 0)

  const revenue = 2 * 1_500_000
  const profit = revenue - sold.cost
  assert.equal(profit, 2_000_000, '利润必须精确等于 200 万')
})

check('只卖产出的 1 个（成本 0）→ 成本 0，利润为全额成交额', () => {
  const stock = addProduceStock(EMPTY_STOCK, 1, 0)
  const sold = removeSoldStock(stock, 1)
  assert.equal(sold.ok, true)
  assert.equal(sold.cost, 0)
  assert.equal(sold.stock.quantity, 0)
})

check('产出口语解析：产出 红玛瑙 7个 抓鬼 → produce + source 抓鬼 + 3级红玛瑙', () => {
  const p = parseTrade('产出 红玛瑙 7个 抓鬼', { level: 3 })
  assert.equal(p.side, 'produce')
  assert.equal(p.source, '抓鬼')
  assert.equal(p.itemName, '3级红玛瑙')
  assert.equal(p.quantity, 7)
  assert.equal(p.cost, null)
  const gate = canConfirm(p)
  assert.equal(gate.ok, true, `仍被拦：${gate.blockers.join('、')}`)
})

check('口语动词清洗：卖出三级红玛瑙 → 3级红玛瑙（不得残留“出/级”）', () => {
  for (const input of ['卖出三级红玛瑙', '卖三级红玛瑙', '卖出3级红玛瑙', '出售3级红玛瑙']) {
    const p = parseTrade(input)
    assert.equal(p.side, 'sell', `${input} 类型错误`)
    assert.equal(p.itemName, '3级红玛瑙', `${input} 品名污染：${p.itemName}`)
    assert.equal(p.itemBaseName, '红玛瑙', `${input} 基础名污染：${p.itemBaseName}`)
    assert.equal(p.itemAttrs.level, 3, `${input} 等级错误`)
    assert.doesNotMatch(p.itemName, /出|三|级红玛瑙级/, `${input} 仍含动词残片`)
  }
})

check('属性数字不吞金额：3级红玛瑙的 3 不能被当钱', () => {
  const p = parseTrade('卖出3级红玛瑙 2个 30万 整单 成本 10万 费率 3%')
  assert.equal(p.amount, 300000)
  assert.equal(p.quantity, 2)
  assert.equal(p.itemName, '3级红玛瑙')
})

console.log('')
if (process.exitCode) {
  console.log(`${c.red}${c.bold}库存守门员单测未通过${c.reset}`)
} else {
  console.log(`${c.green}${c.bold}全部通过：${pass}/14${c.reset}`)
}
