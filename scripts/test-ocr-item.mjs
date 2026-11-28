#!/usr/bin/env node
/**
 * 截图 OCR 物品链路单测（纯逻辑，不碰 UI / DB / 网络）
 *
 * 覆盖设计稿 §4–§9 的状态机：
 * 1. 背包：即使 OCR 读出「3级红玛瑙」，也只取基础名，必须补全
 * 2. 背包：重复格子/提示不构成多物品歧义
 * 3. 仓库：完整标准名直读
 * 4. 仓库：缺等级/部位/品质/层数 → 自动降级
 * 5. OCR 空/乱码、多物品歧义 → 不带入
 * 6. 背包点选 3 级后与仓库直读 3级红玛瑙 item_key 完全一致
 * 7. 卖出仍由本地库存 item_key 守门员拦截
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
const outDir = path.join(root, '.cache', 'ocr-item-tests')

const c = {
  reset: '\x1b[0m',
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
if (!fs.existsSync(tscBin)) fail('找不到项目内的 typescript')

const sources = [
  'money.ts',
  'itemDictionary.ts',
  'itemAttributes.ts',
  'ocrItem.ts',
  'tradeParser.ts',
  'inventoryGuard.ts',
  'serverType.ts'
].map((f) => path.join(parseDir, f))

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
    ...sources
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('shared 逻辑编译失败（tsc 非 0 退出）')
}

const requireCjs = createRequire(import.meta.url)
const { parseOcrItemText, ocrItemWithAttrs } = requireCjs(path.join(outDir, 'ocrItem.js'))
const { parseTrade, canConfirm } = requireCjs(path.join(outDir, 'tradeParser.js'))
const { checkStock } = requireCjs(path.join(outDir, 'inventoryGuard.js'))

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed++
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    fail(`${name}\n  ${err?.message ?? err}`)
  }
}

/* ---------------- 背包：只取基础名，数字属性全丢 ---------------- */

ok('背包 OCR「3级红玛瑙」→ 基础名红玛瑙，强制补全', () => {
  const d = parseOcrItemText('3级红玛瑙', 'bag')
  assert.equal(d.source, 'bag')
  assert.equal(d.mode, 'bag-force-attrs')
  assert.equal(d.item.baseName, '红玛瑙')
  assert.equal(d.item.attrs.level, null)
  assert.equal(d.item.displayName, '红玛瑙')
  assert.deepEqual(d.item.missing, ['level'])
  assert.equal(d.needsAttrs, true)
  assert.equal(d.canDirect, false)
})

ok('背包带 UI 噪声「背包 / 红玛瑙 / 数量 3」仍只取红玛瑙', () => {
  const d = parseOcrItemText('背包\n红玛瑙\n数量 3\n等级 3', 'bag')
  assert.equal(d.mode, 'bag-force-attrs')
  assert.equal(d.item.baseName, '红玛瑙')
  assert.equal(d.item.attrs.level, null)
})

ok('背包同一基础名重复出现不算多物品歧义', () => {
  const d = parseOcrItemText('3级红玛瑙\n4级红玛瑙', 'bag')
  assert.equal(d.mode, 'bag-force-attrs')
  assert.equal(d.item.baseName, '红玛瑙')
  assert.equal(d.item.attrs.level, null)
})

/* ---------------- 仓库：齐全直读 ---------------- */

ok('仓库「3级红玛瑙」→ 直读，等级 3', () => {
  const d = parseOcrItemText('3级红玛瑙', 'warehouse')
  assert.equal(d.mode, 'warehouse-direct')
  assert.equal(d.item.baseName, '红玛瑙')
  assert.equal(d.item.attrs.level, 3)
  assert.equal(d.item.displayName, '3级红玛瑙')
  assert.equal(d.canDirect, true)
  assert.equal(d.needsAttrs, false)
})

ok('仓库「60级制造指南书·头盔」→ 直读，等级+部位齐全', () => {
  const d = parseOcrItemText('60级制造指南书·头盔', 'warehouse')
  assert.equal(d.mode, 'warehouse-direct')
  assert.equal(d.item.baseName, '制造指南书')
  assert.equal(d.item.attrs.level, 60)
  assert.equal(d.item.attrs.part, '头盔')
  assert.equal(d.item.displayName, '60级制造指南书·头盔')
  assert.deepEqual(d.item.missing, [])
})

ok('仓库「120品金香玉」→ 直读，品质 120', () => {
  const d = parseOcrItemText('120品金香玉', 'warehouse')
  assert.equal(d.mode, 'warehouse-direct')
  assert.equal(d.item.attrs.quality, 120)
  assert.equal(d.item.displayName, '120品金香玉')
})

ok('仓库「5层高级催心浪」→ 直读，层数+类型齐全', () => {
  const d = parseOcrItemText('5层高级催心浪', 'warehouse')
  assert.equal(d.mode, 'warehouse-direct')
  assert.equal(d.item.attrs.layer, 5)
  assert.equal(d.item.attrs.neidanType, '高级')
  assert.deepEqual(d.item.missing, [])
})

/* ---------------- 仓库：缺属性降级 ---------------- */

ok('仓库「红玛瑙」→ 缺等级，降级补全', () => {
  const d = parseOcrItemText('红玛瑙', 'warehouse')
  assert.equal(d.mode, 'warehouse-downgrade')
  assert.deepEqual(d.item.missing, ['level'])
  assert.equal(d.needsAttrs, true)
  assert.equal(d.canDirect, false)
})

ok('仓库「60级制造指南书」→ 保留等级但缺部位，降级补全', () => {
  const d = parseOcrItemText('60级制造指南书', 'warehouse')
  assert.equal(d.mode, 'warehouse-downgrade')
  assert.equal(d.item.attrs.level, 60)
  assert.equal(d.item.attrs.part, null)
  assert.deepEqual(d.item.missing, ['part'])
})

/* ---------------- 空 / 乱码 / 歧义 ---------------- */

ok('OCR 空文本 → empty，不生成草稿', () => {
  const d = parseOcrItemText('   \n\n', 'bag')
  assert.equal(d.mode, 'empty')
  assert.equal(d.item, null)
  assert.equal(d.canDirect, false)
})

ok('OCR 乱码/无物品 → empty', () => {
  const d = parseOcrItemText('恭喜发财\n12345678\n#@$%^', 'warehouse')
  assert.equal(d.mode, 'empty')
  assert.equal(d.item, null)
})

ok('仓库多物品「3级红玛瑙 + 120品金香玉」→ ambiguous，不自动选', () => {
  const d = parseOcrItemText('3级红玛瑙\n120品金香玉', 'warehouse')
  assert.equal(d.mode, 'ambiguous')
  assert.equal(d.item, null)
  assert.equal(d.canDirect, false)
  assert.equal(d.candidates.length, 2)
})

/* ---------------- item_key 同口径 ---------------- */

ok('背包点选 3 级与仓库直读 3级红玛瑙 item_key 完全一致', () => {
  const bag = parseOcrItemText('3级红玛瑙', 'bag')
  const warehouse = parseOcrItemText('3级红玛瑙', 'warehouse')
  const picked = ocrItemWithAttrs(bag, { level: 3 })
  assert.ok(picked)
  assert.equal(picked.itemKey, warehouse.item.itemKey)
  assert.equal(picked.displayName, '3级红玛瑙')
})

ok('背包草稿走确认卡：只打字不带 level → 不可确认；点选 3 级后放行', () => {
  const d = parseOcrItemText('红玛瑙', 'bag')
  const bare = parseTrade(d.item.baseName)
  assert.equal(bare.itemMissing.length, 1)
  const gate = canConfirm({
    ...bare,
    side: 'buy',
    quantity: 1,
    amount: 10000,
    priceBasis: 'unit'
  })
  assert.equal(gate.ok, false)
  assert.ok(gate.blockers.includes('物品属性（等级/部位/品质/层数）'))

  const picked = parseTrade(d.item.baseName, { level: 3 })
  const gate2 = canConfirm({
    ...picked,
    side: 'buy',
    quantity: 1,
    amount: 10000,
    priceBasis: 'unit'
  })
  assert.equal(gate2.ok, true)
  assert.equal(picked.itemKey, ocrItemWithAttrs(d, { level: 3 }).itemKey)
  assert.equal(picked.itemKey.startsWith('gem|红玛瑙|L3|'), true)
})

/* ---------------- 本地库存强校验 ---------------- */

const ocrKey = ocrItemWithAttrs(parseOcrItemText('3级红玛瑙', 'bag'), { level: 3 }).itemKey

ok('卖出 OCR 草稿：本地无该 item_key → 库存守门员拦截', () => {
  const check = checkStock({
    serverType: 'time',
    itemKey: ocrKey,
    itemName: '3级红玛瑙',
    quantity: 1,
    stock: 0
  })
  assert.equal(check.ok, false)
  assert.match(check.message, /本地库存没有/)
})

ok('卖出 OCR 草稿：库存足够 → 守门员放行', () => {
  const check = checkStock({
    serverType: 'time',
    itemKey: ocrKey,
    itemName: '3级红玛瑙',
    quantity: 1,
    stock: 3
  })
  assert.equal(check.ok, true)
})

console.log(`\n${c.cyan}OCR item tests: ${passed}/${passed} passed${c.reset}`)
