#!/usr/bin/env node
/**
 * Web 同步本地 Mock 预演（离线、零网络、零业务库写入）。
 *
 * 3 笔本地数据：
 * 1. 普通买入：60级珍珠 ×3，单价 220000 → 整笔 660000
 * 2. 特殊物品卖出：3级红玛瑙 ×2，售价 150000/个 → 整笔 300000；成本 120000/个 → 整笔 240000，费率 1%
 * 3. 产出：2级黑宝石 ×2（抓鬼），本地 side=produce
 *
 * 预期：
 * - trade_records 只能收 buy/sell：普通买入、特殊卖出各 1 条
 * - 产出在 Web 没有 trade 落点 → skipped，不改写成 buy/sell
 * - 产出库存落到 inventory_items(source='asset')
 * - 总计 3 条 Payload：trade_records 2 + inventory_items 1
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'web-sync-preview')
const docsDir = path.join(root, 'docs')
const jsonOut = path.join(docsDir, 'Web同步Mock_3条Payload_2026-11-25.json')
const USER = '9f3d9a46-2a97-4f5d-a4e4-8a8a8d0e2f31'
const NOW = new Date('2026-11-25T00:00:00.000Z')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m', cyan: '\x1b[36m', dim: '\x1b[2m' }

function line(text = '') {
  console.log(text)
}

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

/* ---------- 1. 编译纯 TS 模块，不经过 Electron ---------- */
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const compiled = spawnSync(
  process.execPath,
  [
    tscBin,
    '--ignoreConfig',
    '--outDir',
    outDir,
    '--module',
    'commonjs',
    '--target',
    'ES2022',
    '--strict',
    '--skipLibCheck',
    path.join(root, 'src', 'shared', 'parse', 'web-mapper.ts'),
    path.join(root, 'src', 'shared', 'sync', 'webSyncMock.ts')
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('web-mapper.ts / webSyncMock.ts 编译失败')
}

const requireCjs = createRequire(import.meta.url)
const { mapLocalToWeb } = requireCjs(path.join(outDir, 'parse', 'web-mapper.js'))
const { createWebSyncMock } = requireCjs(path.join(outDir, 'sync', 'webSyncMock.js'))

/* ---------- 2. 三笔本地 fixture ---------- */
const FIXTURES = [
  {
    kind: '普通买入',
    note: '整笔金额 220000 × 3 = 660000；买入侧 sell_price 写 0，fee_rate 写 0',
    trade: {
      id: 1001,
      side: 'buy',
      serverType: 'time',
      itemName: '60级珍珠',
      displayName: '60级珍珠',
      itemKey: 'simple|珍珠',
      itemCategory: 'simple',
      itemAttrs: { level: 60 },
      totalPrice: 660000,
      unitPrice: 220000,
      quantity: 3,
      feeRate: null,
      channel: '玩家',
      role: '化生',
      createdAt: '2026-11-25T09:10:00+08:00'
    }
  },
  {
    kind: '特殊物品卖出',
    note: '本地费率 0.01 → Web 百分数 1；售价整笔 300000，成本整笔 240000 必须进 buy_price',
    trade: {
      id: 1002,
      side: 'sell',      serverType: 'time',
      itemName: '3级红玛瑙',
      displayName: '3级红玛瑙',
      itemKey: 'gem|红玛瑙|L3|P|Q|N|T',
      itemCategory: 'gem',
      itemAttrs: { level: 3 },
      totalPrice: 300000,
      unitPrice: 150000,
      quantity: 2,
      cost: 240000,
      feeRate: 0.01,
      channel: '绿通摊位',
      role: '狮驼1',
      createdAt: '2026-11-25T10:20:00+08:00'
    }
  },
  {
    kind: '产出',
    note: 'Web trade_records 无 produce：本地流水 skipped，只落 inventory_items(source=asset)',
    trade: {
      id: 1003,
      side: 'produce',
      serverType: 'time',
      itemName: '2级黑宝石',
      displayName: '2级黑宝石',
      itemKey: 'gem|黑宝石|L2|P|Q|N|T',
      itemCategory: 'gem',
      itemAttrs: { level: 2 },
      totalPrice: 0,
      unitPrice: 0,
      quantity: 2,
      feeRate: null,
      channel: null,
      role: '狮驼2',
      source: '抓鬼',
      createdAt: '2026-11-25T11:30:00+08:00'
    }
  }
]

/** 产出入库后的本地库存行（买入池 0、产出池 2、成本 0） */
const INVENTORY = [
  {
    serverType: 'time',
    itemKey: 'gem|黑宝石|L2|P|Q|N|T',
    displayName: '2级黑宝石',
    itemCategory: 'gem',
    quantity: 2,
    purchaseQty: 0,
    produceQty: 2,
    unitCost: 0
  }
]

/* ---------- 3. 映射 + 本地 Mock 接收 ---------- */
const mapped = mapLocalToWeb(
  { trades: FIXTURES.map((f) => f.trade), inventory: INVENTORY },
  { userId: USER, now: NOW }
)
const mock = createWebSyncMock({ baseUrl: 'http://local-mock.supabase.invalid' })
const receipt = mock.receive(mapped)
const snapshot = mock.snapshot()

/* ---------- 4. 契约断言（脚本自己先验一遍，不只信 Mock） ---------- */
assert.equal(mapped.tradeRecords.length, 2, 'trade_records 应只有买入/卖出 2 条')
assert.equal(mapped.inventoryItems.length, 1, 'inventory_items 应只有产出库存 1 条')
assert.equal(mapped.skipped.length, 1, '应恰好跳过 1 条 produce 本地流水')
assert.match(mapped.skipped[0].reason, /produce/, 'skipped 必须明确说明 produce 无落点')
assert.equal(mapped.tradeRecords.some((r) => r.type === 'produce'), false, '禁止把 produce 写成 trade')

const buy = mapped.tradeRecords.find((r) => r.item_name === '60级珍珠')
const sell = mapped.tradeRecords.find((r) => r.item_name === '3级红玛瑙')
assert.ok(buy && sell, '买入/卖出两条记录必须存在')
assert.equal(buy.type, 'buy')
assert.equal(buy.buy_price, 660000, 'buy_price 必须是整笔金额')
assert.equal(buy.sell_price, 0, '买入行 sell_price 必须写 0')
assert.equal(buy.fee_rate, 0, '买入行 fee_rate 必须写 0')
assert.equal(buy.buy_channel, '玩家收购')
assert.equal(buy.server_type, 'time')
assert.equal(sell.type, 'sell')
assert.equal(sell.buy_price, 240000, '卖出行 buy_price 必须是整笔成本，不能写 0')
assert.equal(sell.sell_price, 300000, 'sell_price 必须是整笔金额')
assert.equal(sell.fee_rate, 1, '本地 0.01 必须映射为百分数 1，而不是 0.01')
assert.equal(sell.sell_channel, '绿通摊位出售')
assert.equal(sell.server_type, 'time', '卖出行必须显式写 server_type')

const stock = mapped.inventoryItems[0]
assert.equal(stock.name, '2级黑宝石')
assert.equal(stock.server_type, 'time', '库存行必须显式写 server_type')
assert.equal(stock.category, '宝石')
assert.equal(stock.source, 'asset')
assert.equal(stock.stock, 2)
assert.equal(stock.mhb_price, 0)

assert.equal(receipt.ok, true, 'Mock 不应拒绝任何一条 Payload')
assert.equal(receipt.rejected.length, 0)
assert.equal(receipt.accepted.trade_records, 2)
assert.equal(receipt.accepted.inventory_items, 1)
assert.equal(receipt.requests.length, 2, '应按表分两次 POST')
assert.equal(snapshot.trade_records.length, 2)
assert.equal(snapshot.inventory_items.length, 1)

/* ---------- 4.1 Mock 守门自检：坏数据必须被拒，不能只做“happy path” ---------- */
const guard = createWebSyncMock()
const guardReceipt = guard.receive({
  tradeRecords: [
    { ...mapped.tradeRecords[0], fee: 999 },
    { ...mapped.tradeRecords[0], id: 'bad-produce', type: 'produce' },
    { ...mapped.tradeRecords[0], id: 'bad-qty', quantity: 0 }
  ],
  inventoryItems: [{ ...mapped.inventoryItems[0], id: 'bad-source', source: 'produce' }],
  skipped: [],
  warnings: []
})
assert.equal(guardReceipt.ok, false, '坏数据必须被 Mock 拒绝')
assert.equal(guardReceipt.requests.length, 0, '全被拒时不应生成任何请求')
assert.equal(guardReceipt.rejected.length, 4)
assert.ok(guardReceipt.rejected.some((r) => r.errors.some((e) => e.includes('禁止字段「fee」'))))
assert.ok(guardReceipt.rejected.some((r) => r.errors.some((e) => e.includes('type 只能是 buy/sell'))))
assert.ok(guardReceipt.rejected.some((r) => r.errors.some((e) => e.includes('quantity 必须是正整数'))))
assert.ok(guardReceipt.rejected.some((r) => r.errors.some((e) => e.includes('source 只能是 buy/asset'))))

/* ---------- 5. 打印要发往 Supabase 的 JSON ---------- */
line(`${c.cyan}=== Web 同步 Mock 预演（离线，不联网） ===${c.reset}`)
line(`本地 3 笔：买入 1 · 特殊卖出 1 · 产出 1`)
line(`映射结果：trade_records ${mapped.tradeRecords.length} 条 + inventory_items ${mapped.inventoryItems.length} 条；skipped ${mapped.skipped.length} 条`)
line(`Mock 验收：${c.green}PASS${c.reset} · 接收 ${receipt.accepted.trade_records}/${receipt.accepted.inventory_items} · 拒绝 ${receipt.rejected.length}`)
line(`Mock 守门自检：${c.green}PASS${c.reset} · 坏数据 4/4 被拒（fee 生成列 / produce 类型 / 数量 0 / 非法 source）`)
line()

for (const req of receipt.requests) {
  line(`${c.cyan}[POST] ${req.path}${c.reset}`)
  line(`${c.dim}Prefer: ${req.headers.Prefer} · apiKey/JWT 为 mock 占位，不是真实凭据${c.reset}`)
  line(JSON.stringify(req.body, null, 2))
  line()
}

if (mapped.skipped.length > 0) {
  line(`${c.cyan}[SKIPPED] 本地 produce 流水（没有伪装成 buy/sell）${c.reset}`)
  line(JSON.stringify(mapped.skipped, null, 2))
  line()
}

line(`${c.cyan}[WARNINGS]${c.reset}`)
line(JSON.stringify(mapped.warnings, null, 2))
line()

/* ---------- 6. 落一份可查验 JSON ---------- */
const output = {
  meta: {
    generatedAt: new Date().toISOString(),
    mode: 'local-mock',
    network: 'none',
    contract: 'Web端数据契约 v3（server_type 已上线）',
    localProject: 'G:\\梦幻商人计算器\\梦幻云驿阁桌宠',
    note: '本文件是本地预演产物；requests 只用于审查形状，未发送到任何 Supabase 项目',
    serverIsolation: 'trade_records / inventory_items 均显式写 server_type（free/time），按服物理隔离',
    userId: USER,
    idSaltAt: NOW.toISOString(),
    idSaltNote: '固定为 2026-11-25T00:00:00Z，仅用于让 mock id 可复现，不代表生成时间'
  },
  fixtures: FIXTURES.map((f) => ({ kind: f.kind, note: f.note, local: f.trade })),
  mapped: {
    trade_records: mapped.tradeRecords,
    inventory_items: mapped.inventoryItems,
    skipped: mapped.skipped,
    warnings: mapped.warnings
  },
  requests: receipt.requests,
  mock: {
    ok: receipt.ok,
    accepted: receipt.accepted,
    rejected: receipt.rejected,
    stored: receipt.stored,
    snapshot
  }
}
fs.mkdirSync(docsDir, { recursive: true })
fs.writeFileSync(jsonOut, `${JSON.stringify(output, null, 2)}\n`, 'utf8')

line(`${c.green}SQL/HTTP 形状验收通过：2 条 trade_records + 1 条 inventory_items，0 条被拒。${c.reset}`)
line(`JSON 已写入：${jsonOut}`)
fs.rmSync(outDir, { recursive: true, force: true })
