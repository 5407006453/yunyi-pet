#!/usr/bin/env node
/**
 * Web 映射器单测（纯离线）。
 * 验收重点：
 * - 只输出 Web trade_records / inventory_items 有的字段；不写生成列、不写 itemKey
 * - 必须显式输出 server_type（free/time）：Web 两表已加列，漏写会让整批数据落进 free 服
 * - buy_price / sell_price 是整笔金额；卖出行 buy_price 必须是整笔成本；fee_rate 是百分数
 * - produce 一律跳过
 * - 库存允许同名多行与 0 库存；不假设 Web 按 name 合并
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'web-mapper-tests')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m' }

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const source = path.join(root, 'src', 'shared', 'parse', 'web-mapper.ts')
const compiled = spawnSync(
  process.execPath,
  [
    tscBin,
    '--ignoreConfig',
    '--outDir',
    outDir,
    // web-mapper 现在依赖 src/shared/outbox-policy.ts（幂等盐），
    // 指定 rootDir 保留 src/shared 下的相对结构，否则产物会落成 parse/web-mapper.js
    '--rootDir',
    path.join(root, 'src', 'shared'),
    '--module',
    'commonjs',
    '--target',
    'ES2022',
    '--strict',
    '--skipLibCheck',
    source
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('web-mapper.ts 编译失败')
}
const requireCjs = createRequire(import.meta.url)
const { mapLocalToWeb, toWebTradeRecord, toWebInventoryItem, normalizeUserChannel, isRejectedChannelValue, channelRejectionDiagnostics } = requireCjs(
  path.join(outDir, 'parse', 'web-mapper.js')
)
const { nextChannelRejectedTotal } = requireCjs(path.join(outDir, 'outbox-policy.js'))

const USER = '9f3d9a46-2a97-4f5d-a4e4-8a8a8d0e2f31'
const NOW = new Date('2026-11-25T00:00:00.000Z')

/**
 * 跨仓契约（唯一权威）：contracts/trade-channel.contract.v1.json
 * 与 Web 仓 src/lib/tradeDraft.test.ts 读同一份拷贝（逐字节相同）。
 * 渠道期望值全部来自 fixture，本脚本不再手写「玩家收购」这类断言。
 */
const contract = JSON.parse(
  fs.readFileSync(path.join(root, 'contracts', 'trade-channel.contract.v1.json'), 'utf8')
)
const feeContract = JSON.parse(
  fs.readFileSync(path.join(root, 'contracts', 'trade-fee.contract.v1.json'), 'utf8')
)

function trade(patch = {}) {
  return {
    id: 1,
    side: 'buy',
    serverType: 'time',
    itemName: '3级红玛瑙',
    displayName: '3级红玛瑙',
    itemKey: 'gem|红玛瑙|L3|P|Q|N|T',
    itemCategory: 'gem',
    totalPrice: 200,
    unitPrice: 100,
    quantity: 2,
    cost: null,
    feeRate: null,
    channel: '玩家',
    role: '化生',
    createdAt: '2026-11-25T01:02:03.004',
    ...patch
  }
}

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

ok('契约写入 case：遍历 fixture 全量断言（空/未选 → null，用户值不加后缀）', () => {
  assert.ok(contract.writeCases.length >= 6, '契约写入 case 少于 6 条')
  for (const c of contract.writeCases) {
    const r = toWebTradeRecord(trade({ side: c.side, channel: c.channel }), { userId: USER, now: NOW })
    assert.ok(!('error' in r), `${c.id} 不应报错`)
    assert.deepEqual(
      { buy_channel: r.buy_channel, sell_channel: r.sell_channel },
      c.expect,
      `${c.id} · ${c.desc}`
    )
  }
})

ok('契约负向 case：来源标记 / 历史后缀必须拒绝落库（归 null）', () => {
  assert.ok(contract.rejectCases.length >= 2, '契约负向 case 少于 2 条')
  for (const c of contract.rejectCases) {
    for (const value of c.values) {
      assert.equal(isRejectedChannelValue(value), true, `${c.id} · ${value} 应被识别为拒绝值`)
      assert.equal(normalizeUserChannel(value), c.expect, `${c.id} · ${value} 必须归 null`)
      const r = toWebTradeRecord(trade({ side: 'sell', channel: value }), { userId: USER, now: NOW })
      assert.ok(!('error' in r), `${c.id} 不应报错（降级为未指定，不阻断同步）`)
      assert.equal(r.buy_channel, null, `${c.id} · 买入方向列不得落库`)
      assert.equal(r.sell_channel, null, `${c.id} · 卖出方向列不得落库`)
    }
  }
})

ok('买入：整笔金额进 buy_price，sell_price=0，渠道原样不补「收购」', () => {
  const r = toWebTradeRecord(trade(), { userId: USER, now: NOW })
  assert.ok(!('error' in r))
  assert.equal(r.type, 'buy')
  assert.equal(r.buy_price, 200)
  assert.equal(r.sell_price, 0)
  assert.equal(r.fee_rate, 0)
  assert.equal(r.buy_channel, '玩家')
  assert.equal(r.sell_channel, null, '买入行不得替用户凭空写一个 sell_channel')
  assert.equal(r.item_name, '3级红玛瑙')
  assert.equal(r.trade_at, new Date('2026-11-25T01:02:03.004').toISOString())
})

ok('卖出：成本进 buy_price，售价进 sell_price，费率 0.015 → 1.5，渠道原样不补「出售」', () => {
  const r = toWebTradeRecord(
    trade({
      side: 'sell',
      totalPrice: 300,
      unitPrice: 150,
      quantity: 2,
      cost: 240,
      feeRate: 0.015,
      channel: '普通摊位'
    }),
    { userId: USER, now: NOW }
  )
  assert.ok(!('error' in r))
  assert.equal(r.type, 'sell')
  assert.equal(r.buy_price, 240)
  assert.equal(r.sell_price, 300)
  assert.equal(r.fee_rate, 1.5)
  assert.equal(r.sell_channel, '普通摊位')
  assert.equal(r.buy_channel, null, '卖出行不得替用户凭空写一个 buy_channel')
})

ok('费率契约：0.01 → 1，0.0 → 0；本地误填 1.0 → 100 必须拒绝', () => {
  assert.equal(feeContract.unit, 'percent')
  assert.equal(feeContract.range.max, 100)
  assert.equal(feeContract.range.maxInclusive, false)
  const parentFeeContract = path.resolve(root, '..', 'contracts', 'trade-fee.contract.v1.json')
  const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  assert.equal(
    sha(path.join(root, 'contracts', 'trade-fee.contract.v1.json')),
    sha(parentFeeContract),
    '费率契约两仓 SHA256 必须一致'
  )

  const one = toWebTradeRecord(trade({ side: 'sell', totalPrice: 300, feeRate: 0.01 }), {
    userId: USER,
    now: NOW
  })
  assert.ok(!('error' in one))
  assert.equal(one.fee_rate, 1)

  const zero = toWebTradeRecord(trade({ side: 'sell', totalPrice: 300, feeRate: 0 }), {
    userId: USER,
    now: NOW
  })
  assert.ok(!('error' in zero))
  assert.equal(zero.fee_rate, 0)

  const hundred = toWebTradeRecord(trade({ side: 'sell', totalPrice: 300, feeRate: 1 }), {
    userId: USER,
    now: NOW
  })
  assert.ok('error' in hundred, '本地 1.0 会换算成 100%，契约上限 <100，必须拒绝')
  assert.match(hundred.error, /费率/)
})

ok('渠道拒绝值：mapper 降级 null，计数诊断 +1（不阻断同步）', () => {
  const diag = channelRejectionDiagnostics('自产入库')
  assert.equal(diag.count, 1)
  assert.deepEqual(diag.values, ['自产入库'])
  assert.equal(nextChannelRejectedTotal(0, diag.count), 1, '计数必须 +1')
  assert.equal(nextChannelRejectedTotal(5, 1), 6, '累计计数继续 +1')
  assert.equal(nextChannelRejectedTotal('bad', 1), 1, '坏旧值不得污染累计')
  const r = toWebTradeRecord(trade({ side: 'sell', totalPrice: 300, channel: '自产入库' }), {
    userId: USER,
    now: NOW
  })
  assert.ok(!('error' in r))
  assert.equal(r.buy_channel, null)
  assert.equal(r.sell_channel, null)
})

ok('渠道为空 → null，绝不默认成绿通摊位出售/收购，也不写「未指定」占位', () => {
  const buy = toWebTradeRecord(trade({ channel: null }), { userId: USER, now: NOW })
  assert.ok(!('error' in buy))
  assert.equal(buy.buy_channel, null)
  assert.equal(buy.sell_channel, null)

  const sell = toWebTradeRecord(
    trade({ side: 'sell', totalPrice: 300, unitPrice: 150, quantity: 2, cost: 240, feeRate: 0, channel: null }),
    { userId: USER, now: NOW }
  )
  assert.ok(!('error' in sell))
  assert.equal(sell.sell_channel, null)
  assert.equal(sell.buy_channel, null)
})

ok('自产零成本卖出：buy_price=0 + cost_basis=produce，绝不 skipped，也不写进渠道列', () => {
  const r = toWebTradeRecord(
    trade({
      side: 'sell',
      totalPrice: 300,
      unitPrice: 300,
      quantity: 1,
      cost: 0,
      costBasis: 'produce',
      feeRate: 0.01,
      channel: null
    }),
    { userId: USER, now: NOW }
  )
  assert.ok(!('error' in r), '自产卖出必须能同步，不能像旧实现那样整行 skipped')
  assert.equal(r.buy_price, 0)
  assert.equal(r.sell_price, 300)
  assert.equal(r.cost_basis, 'produce', '来源只走 cost_basis 列')
  assert.equal(r.buy_channel, null, '卖出的 buy_channel 不得被系统占用')
  assert.equal(r.sell_channel, null, '用户没选渠道就是 null，来源不能借用渠道字段')
})

ok('缺成本卖出：照常同步并写 cost_basis=missing，渠道保持 null', () => {
  const r = toWebTradeRecord(
    trade({ side: 'sell', totalPrice: 300, unitPrice: 150, quantity: 2, cost: null, feeRate: 0.01 }),
    { userId: USER, now: NOW }
  )
  assert.ok(!('error' in r), '缺成本也要同步，宁可标 △ 也不要静默丢行/虚增利润')
  assert.equal(r.buy_price, 0)
  assert.equal(r.cost_basis, 'missing')
  assert.equal(r.buy_channel, null, '来源不明时不得伪造来源标记')
})

ok('已配对成本卖出：cost_basis=purchase', () => {
  const r = toWebTradeRecord(
    trade({ side: 'sell', totalPrice: 300, unitPrice: 150, quantity: 2, cost: 240, feeRate: 0.01 }),
    { userId: USER, now: NOW }
  )
  assert.ok(!('error' in r))
  assert.equal(r.cost_basis, 'purchase')
})

ok('买入行 cost_basis 一律 null（来源只描述卖出行）', () => {
  const r = toWebTradeRecord(trade(), { userId: USER, now: NOW })
  assert.ok(!('error' in r))
  assert.equal(r.cost_basis, null)
})

ok('按渠道聚合：绝不出现「自产入库」这类系统标记，也不出现后缀渠道', () => {
  const out = mapLocalToWeb(
    {
      trades: [
        trade({ id: 31, side: 'sell', totalPrice: 300, quantity: 1, cost: 0, costBasis: 'produce', channel: null }),
        trade({ id: 32, side: 'sell', totalPrice: 300, quantity: 1, cost: 0, costBasis: null, channel: null }),
        trade({ id: 33, side: 'buy', totalPrice: 240, quantity: 1, cost: null, channel: null })
      ],
      inventory: []
    },
    { userId: USER, now: NOW }
  )
  const channels = new Set()
  for (const r of out.tradeRecords) {
    if (r.buy_channel) channels.add(r.buy_channel)
    if (r.sell_channel) channels.add(r.sell_channel)
  }
  assert.deepEqual([...channels], [], `用户没选渠道时两列都应为 null，实际：${[...channels].join(',')}`)
})

ok('整批映射对零成本卖出点名告警：自产与缺成本分开统计', () => {
  const out = mapLocalToWeb(
    {
      trades: [
        trade({ id: 11, side: 'sell', totalPrice: 300, quantity: 1, cost: 0, costBasis: 'produce' }),
        trade({ id: 12, side: 'sell', totalPrice: 900, quantity: 1, cost: 0, costBasis: null })
      ],
      inventory: []
    },
    { userId: USER, now: NOW }
  )
  assert.equal(out.tradeRecords.length, 2, '两条卖出都必须同步，不能被 skipped 掉')
  assert.equal(out.skipped.length, 0)
  assert.ok(out.warnings.some((w) => w.includes('自产零成本')), '自产要单独点名')
  assert.ok(out.warnings.some((w) => w.includes('待补成本')), '缺成本要单独点名')
})

ok('未知渠道保留原文，不丢信息也不补后缀', () => {
  const r = toWebTradeRecord(trade({ channel: '藏宝阁' }), { userId: USER, now: NOW })
  assert.ok(!('error' in r))
  assert.equal(r.buy_channel, '藏宝阁')
})

ok('totalPrice 缺失时用 单价×数量 回退', () => {
  const r = toWebTradeRecord(trade({ totalPrice: null, unitPrice: 88, quantity: 3 }), {
    userId: USER,
    now: NOW
  })
  assert.ok(!('error' in r))
  assert.equal(r.buy_price, 264)
})

ok('produce 不映射，明确报错', () => {
  const r = toWebTradeRecord(trade({ side: 'produce' }), { userId: USER, now: NOW })
  assert.ok('error' in r)
  assert.match(r.error, /produce/)
})

ok('缺少 user_id 拒绝生成可同步数据', () => {
  assert.throws(() => mapLocalToWeb({ trades: [trade()], inventory: [] }, { userId: '' }), /user_id/)
  const r = toWebTradeRecord(trade(), { userId: '' })
  assert.ok('error' in r)
})

ok('非法数量/时间进入 skipped，不静默造数', () => {
  const out = mapLocalToWeb(
    {
      trades: [trade({ id: 1, quantity: 0 }), trade({ id: 2, createdAt: 'not-a-date' }), trade({ id: 3 })],
      inventory: []
    },
    { userId: USER, now: NOW }
  )
  assert.equal(out.tradeRecords.length, 1)
  assert.equal(out.skipped.length, 2)
  assert.match(out.skipped[0].reason, /数量/)
  assert.match(out.skipped[1].reason, /时间/)
})

ok('输出只含 Web 白名单字段，没有 itemKey/生成列，且带 server_type', () => {
  const out = mapLocalToWeb(
    { trades: [trade()], inventory: [] },
    { userId: USER, now: NOW }
  )
  const keys = Object.keys(out.tradeRecords[0]).sort()
  assert.deepEqual(keys, [
    'buy_channel',
    'buy_price',
    'cost_basis',
    'fee_rate',
    'id',
    'item_name',
    'quantity',
    'role',
    'sell_channel',
    'sell_price',
    'server_type',
    'trade_at',
    'type',
    'user_id'
  ])
  for (const banned of ['itemKey', 'serverType', 'itemAttrs', 'fee', 'gross_profit', 'net_profit']) {
    assert.equal(keys.includes(banned), false, `不应输出 ${banned}`)
  }
  assert.equal(out.tradeRecords[0].server_type, 'time')
})

ok('server_type 收敛：time → time，free/缺失 → free，异常值 → free 且告警', () => {
  const t1 = toWebTradeRecord(trade({ serverType: 'time' }), { userId: USER, now: NOW })
  assert.ok(!('error' in t1))
  assert.equal(t1.server_type, 'time')

  const t2 = toWebTradeRecord(trade({ serverType: 'free' }), { userId: USER, now: NOW })
  assert.ok(!('error' in t2))
  assert.equal(t2.server_type, 'free')

  const dirty = mapLocalToWeb(
    {
      trades: [trade({ serverType: 'FREE' })],
      inventory: [
        {
          serverType: 'unknown',
          itemKey: 'gem|红玛瑙|L3|P|Q|N|T',
          displayName: '3级红玛瑙',
          quantity: 1,
          purchaseQty: 1,
          produceQty: 0,
          unitCost: 100
        }
      ]
    },
    { userId: USER, now: NOW }
  )
  assert.equal(dirty.tradeRecords[0].server_type, 'free')
  assert.equal(dirty.inventoryItems[0].server_type, 'free')
  assert.ok(dirty.warnings.some((w) => w.includes('serverType')))
})

ok('id 稳定：同输入同 now 两次生成一致，不同 server 会分叉', () => {
  const a = toWebTradeRecord(trade(), { userId: USER, now: NOW })
  const b = toWebTradeRecord(trade(), { userId: USER, now: NOW })
  const c = toWebTradeRecord(trade({ serverType: 'free' }), { userId: USER, now: NOW })
  assert.equal(a.id, b.id)
  assert.notEqual(a.id, c.id)
  assert.match(a.id, /^yunyi-/)
})

const inventory = (patch = {}) => ({
  serverType: 'time',
  itemKey: 'gem|红玛瑙|L3|P|Q|N|T',
  displayName: '3级红玛瑙',
  quantity: 3,
  purchaseQty: 3,
  produceQty: 0,
  unitCost: 100,
  ...patch
})

ok('库存：name 用 displayName，价格是单价，收购来源=buy', () => {
  const r = toWebInventoryItem(inventory(), { userId: USER })
  assert.ok(!('error' in r))
  assert.equal(r.name, '3级红玛瑙')
  assert.equal(r.stock, 3)
  assert.equal(r.mhb_price, 100)
  assert.equal(r.source, 'buy')
  assert.equal(r.category, '其他')
  assert.match(r.id, /^inv-/)
})

ok('库存：宝石分类映射到「宝石」，纯产出库存 source=asset', () => {
  const r = toWebInventoryItem(
    {
      ...inventory({
        itemKey: 'gem|黑宝石|L2|P|Q|N|T',
        displayName: '2级黑宝石',
        purchaseQty: 0,
        produceQty: 2,
        unitCost: 0,
        itemCategory: 'gem'
      })
    },
    { userId: USER }
  )
  assert.ok(!('error' in r))
  assert.equal(r.category, '宝石')
  assert.equal(r.source, 'asset')
  assert.equal(r.mhb_price, 0)
})

ok('库存 stock=0 仍是合法 Web 行', () => {
  const r = toWebInventoryItem(inventory({ quantity: 0, purchaseQty: 0, produceQty: 0 }), { userId: USER })
  assert.ok(!('error' in r))
  assert.equal(r.stock, 0)
})

ok('同名多 itemKey 不假设合并，提示扣减只打第一条', () => {
  const out = mapLocalToWeb(
    {
      trades: [],
      inventory: [
        inventory({ itemKey: 'gem|红玛瑙|L3|P|Q|N|T', displayName: '红玛瑙' }),
        inventory({ itemKey: 'gem|红玛瑙|L4|P|Q|N|T', displayName: '红玛瑙', quantity: 2 })
      ]
    },
    { userId: USER }
  )
  assert.equal(out.inventoryItems.length, 2)
  assert.ok(out.warnings.some((w) => w.includes('applyTrade')))
})

ok('多服输入：各带 server_type 落库，两服不同池', () => {
  const out = mapLocalToWeb(
    {
      trades: [trade({ serverType: 'free' }), trade({ id: 2, serverType: 'time' })],
      inventory: [
        inventory({ serverType: 'free' }),
        inventory({ serverType: 'time', itemKey: 'gem|红玛瑙|L3|T' })
      ]
    },
    { userId: USER, now: NOW }
  )
  assert.ok(out.warnings.some((w) => w.includes('server_type')))
  assert.equal(out.tradeRecords.length, 2)
  assert.equal(out.inventoryItems.length, 2)
  assert.equal(out.tradeRecords[0].server_type, 'free')
  assert.equal(out.tradeRecords[1].server_type, 'time')
  assert.equal(out.inventoryItems[1].server_type, 'time')
})

ok('整批映射：produce 被 skipped，并提示不要改写成 buy/sell', () => {
  const out = mapLocalToWeb(
    {
      trades: [trade({ id: 1 }), trade({ id: 2, side: 'produce' })],
      inventory: [inventory()]
    },
    { userId: USER, now: NOW }
  )
  assert.equal(out.tradeRecords.length, 1)
  assert.equal(out.skipped.length, 1)
  assert.match(out.skipped[0].reason, /produce/)
  assert.ok(out.warnings.some((w) => w.includes('没有落点')))
})

console.log(`\n${c.green}${passed} passed${c.reset}`)
fs.rmSync(outDir, { recursive: true, force: true })

