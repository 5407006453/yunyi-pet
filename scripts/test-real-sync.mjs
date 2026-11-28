#!/usr/bin/env node
/**
 * staging 真实联调（E2E）
 *
 * 红线：
 * - 只连 MHak-tools-staging（ref vjrzmbqyeiywttelurtj）
 * - 生产库 MHak-tools（ref izizhydnnitvxcpnkhue）在 API 层硬拦截
 * - 未配置 staging 账号 / publishable key 时只做离线静态校验，不发送任何网络请求
 * - 不打印密码、access_token、refresh_token
 *
 * 运行：
 *   PowerShell:
 *     $env:YUNYI_WEB_SUPABASE_ANON_KEY = 'sb_publishable_...'
 *     $env:YUNYI_STAGING_EMAIL = 'test@example.com'
 *     $env:YUNYI_STAGING_PASSWORD = '...'
 *     node scripts/test-real-sync.mjs
 *   或把上述变量写进项目根 .env.staging（不要提交）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = path.join(ROOT, '.cache', 'real-sync-tests')
const require = createRequire(import.meta.url)

try {
  // Node 20.12+：存在才加载，不覆盖外部已设变量
  process.loadEnvFile(path.join(ROOT, '.env.staging'))
} catch {
  // 没有 .env.staging 就只用当前进程环境变量
}

function compile() {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  fs.rmSync(CACHE, { recursive: true, force: true })
  execFileSync(
    process.execPath,
    [
      tsc,
      'src/shared/parse/web-mapper.ts',
      'src/main/sync/api.ts',
      '--ignoreConfig',
      '--target',
      'ES2022',
      '--module',
      'commonjs',
      '--esModuleInterop',
      '--skipLibCheck',
      '--strict',
      '--outDir',
      CACHE,
      '--rootDir',
      'src',
      '--types',
      'node'
    ],
    { cwd: ROOT, stdio: 'inherit' }
  )
}

function loadModules() {
  return {
    mapper: require(path.join(CACHE, 'shared/parse/web-mapper.js')),
    api: require(path.join(CACHE, 'main/sync/api.js'))
  }
}

const USER_PLACEHOLDER = '00000000-0000-4000-8000-000000000000'
const NOW = new Date('2026-11-25T02:00:00.000Z')

const LOCAL_TRADES = [
  {
    id: 'e2e-buy-free',
    side: 'buy',
    serverType: 'free',
    itemName: '高级魔兽要诀',
    displayName: '高级魔兽要诀',
    totalPrice: 120_000,
    unitPrice: 120_000,
    quantity: 1,
    feeRate: null,
    channel: '玩家',
    role: '化生寺',
    createdAt: '2026-11-25T01:50:00.000Z'
  },
  {
    id: 'e2e-sell-time',
    side: 'sell',
    serverType: 'time',
    itemName: '高级魔兽要诀',
    displayName: '高级魔兽要诀',
    totalPrice: 300_000,
    unitPrice: 300_000,
    quantity: 1,
    cost: 240_000,
    feeRate: 0.05,
    channel: '摆摊',
    role: '狮驼岭',
    createdAt: '2026-11-25T01:55:00.000Z'
  }
]

const LOCAL_INVENTORY = [
  {
    serverType: 'time',
    itemKey: 'e2e-produce-time',
    displayName: '金柳露',
    itemCategory: '消耗品',
    quantity: 3,
    purchaseQty: 0,
    produceQty: 3,
    unitCost: 0
  }
]

function buildPayloads(mapper, userId) {
  const out = mapper.mapLocalToWeb(
    { trades: LOCAL_TRADES, inventory: LOCAL_INVENTORY },
    { userId, now: NOW }
  )
  return out
}

function staticChecks(mapper, api, userId = USER_PLACEHOLDER) {
  const out = buildPayloads(mapper, userId)
  const trade = out.tradeRecords
  const inv = out.inventoryItems

  if (out.skipped.length !== 0) throw new Error(`映射被跳过：${JSON.stringify(out.skipped)}`)
  if (trade.length !== 2) throw new Error(`期望 2 条 trade，实际 ${trade.length}`)
  if (inv.length !== 1) throw new Error(`期望 1 条 inventory，实际 ${inv.length}`)

  const buy = trade.find((r) => r.type === 'buy')
  const sell = trade.find((r) => r.type === 'sell')
  if (!buy || !sell) throw new Error('缺少 buy / sell 行')
  if (buy.server_type !== 'free') throw new Error(`买入 server_type=${buy.server_type}`)
  if (sell.server_type !== 'time') throw new Error(`卖出 server_type=${sell.server_type}`)
  if (buy.buy_price !== 120_000) throw new Error(`买入 buy_price=${buy.buy_price}`)
  if (sell.buy_price !== 240_000) throw new Error(`卖出 buy_price=${sell.buy_price}，应为整笔成本 240000`)
  if (sell.sell_price !== 300_000) throw new Error(`卖出 sell_price=${sell.sell_price}`)
  if (sell.fee_rate !== 5) throw new Error(`卖出 fee_rate=${sell.fee_rate}`)
  if (inv[0].server_type !== 'time') throw new Error(`库存 server_type=${inv[0].server_type}`)
  if (inv[0].source !== 'asset') throw new Error(`产出入库 source=${inv[0].source}，期望 asset`)
  if (inv[0].stock !== 3) throw new Error(`产出入库 stock=${inv[0].stock}，期望 3`)
  if (inv[0].mhb_price !== 0) throw new Error(`产出入库 mhb_price=${inv[0].mhb_price}，期望 0`)

  const cfg = api.resolveSyncConfig()
  const checked = api.assertStagingEndpoint(cfg.supabaseUrl)
  if (!checked.ok) throw new Error(checked.message)
  if (!cfg.configured) {
    // 配置缺失不算静态校验失败；真实发送会安全跳过
  }

  return { out, cfg }
}

function summarizePayloads(out) {
  return {
    trade_records: out.tradeRecords.map((r) => ({
      id: r.id,
      type: r.type,
      server_type: r.server_type,
      buy_price: r.buy_price,
      sell_price: r.sell_price,
      fee_rate: r.fee_rate
    })),
    inventory_items: out.inventoryItems.map((r) => ({
      id: r.id,
      name: r.name,
      source: r.source,
      server_type: r.server_type,
      stock: r.stock,
      mhb_price: r.mhb_price
    }))
  }
}

function missingConfig() {
  const missing = []
  if (!process.env.YUNYI_WEB_SUPABASE_ANON_KEY) missing.push('YUNYI_WEB_SUPABASE_ANON_KEY')
  if (!process.env.YUNYI_STAGING_EMAIL) missing.push('YUNYI_STAGING_EMAIL')
  if (!process.env.YUNYI_STAGING_PASSWORD) missing.push('YUNYI_STAGING_PASSWORD')
  return missing
}

/** 纯静态 API 行为检查：用 stub fetch，绝不发真实网络。 */
async function staticApiChecks(api, buyRow) {
  let called = 0
  let seen = null

  const fake201 = async (url, init) => {
    called += 1
    seen = { url, init }
    return new Response(JSON.stringify([buyRow]), {
      status: 201,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  const ok = await api.postTradeRecords([buyRow], 'fake-token', 'free', {
    supabaseUrl: api.STAGING_SUPABASE_URL,
    anonKey: 'static-test-anon-key-not-real',
    fetchImpl: fake201
  })
  if (!ok.ok) throw new Error(`staging 静态请求应成功：${ok.message}`)
  if (called !== 1 || !seen) throw new Error('staging 静态请求未触发 stub')
  if (seen.url.indexOf(api.STAGING_PROJECT_REF) < 0) throw new Error('请求没有走 staging URL')
  if (seen.init.headers.Authorization !== 'Bearer fake-token') throw new Error('缺少 Bearer')
  if (!seen.init.headers.apikey) throw new Error('缺少 apikey')

  const fake401 = async () =>
    new Response('', { status: 401, headers: { 'Content-Type': 'application/json' } })
  const expired = await api.postTradeRecords([buyRow], 'expired-token', 'free', {
    supabaseUrl: api.STAGING_SUPABASE_URL,
    anonKey: 'static-test-anon-key-not-real',
    fetchImpl: fake401
  })
  if (expired.ok || expired.code !== 'AUTH_EXPIRED') throw new Error('401 没有转成 AUTH_EXPIRED')

  let productionCalled = false
  const productionSpy = async () => {
    productionCalled = true
    return new Response('[]', { status: 201 })
  }
  const blocked = await api.postTradeRecords([buyRow], 'fake-token', 'free', {
    supabaseUrl: `https://${api.PRODUCTION_PROJECT_REF}.supabase.co`,
    anonKey: 'static-test-anon-key-not-real',
    fetchImpl: productionSpy
  })
  if (productionCalled) throw new Error('生产库请求未被拦截')
  if (blocked.ok || blocked.code !== 'PRODUCTION_BLOCKED') throw new Error('生产库未返回 PRODUCTION_BLOCKED')

  let missingCalled = false
  const missingSpy = async () => {
    missingCalled = true
    return new Response('[]', { status: 201 })
  }
  const missing = await api.postTradeRecords([buyRow], 'fake-token', 'free', {
    supabaseUrl: api.STAGING_SUPABASE_URL,
    anonKey: '',
    fetchImpl: missingSpy
  })
  if (missingCalled) throw new Error('缺 key 时仍发请求')
  if (missing.ok || missing.code !== 'CONFIG_MISSING') throw new Error('缺 key 未返回 CONFIG_MISSING')

  let lookalikeCalled = false
  const lookalikeSpy = async () => {
    lookalikeCalled = true
    return new Response('[]', { status: 201 })
  }
  const lookalike = await api.postTradeRecords([buyRow], 'fake-token', 'free', {
    supabaseUrl: `https://${api.STAGING_PROJECT_REF}.supabase.co.evil.example`,
    anonKey: 'static-test-anon-key-not-real',
    fetchImpl: lookalikeSpy
  })
  if (lookalikeCalled) throw new Error('相似域名请求未被拦截')
  if (lookalike.ok || lookalike.code !== 'NOT_STAGING') throw new Error('相似域名未返回 NOT_STAGING')

  console.log('② 静态 API 检查通过：Bearer/apikey、401→重登、生产库/相似域名硬拦截、缺 key 不请求')
}

async function signInStaging(cfg) {
  const { createClient } = require('@supabase/supabase-js')
  const client = createClient(cfg.supabaseUrl, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  })
  const { data, error } = await client.auth.signInWithPassword({
    email: process.env.YUNYI_STAGING_EMAIL.trim(),
    password: process.env.YUNYI_STAGING_PASSWORD
  })
  if (error) throw new Error(`登录失败：${error.message}`)
  if (!data.session || !data.user) throw new Error('登录没有返回 session / user')
  return { token: data.session.access_token, userId: data.user.id, email: data.user.email }
}

async function postBatch(api, out, token) {
  const freeTrades = out.tradeRecords.filter((r) => r.server_type === 'free')
  const timeTrades = out.tradeRecords.filter((r) => r.server_type === 'time')
  const timeInv = out.inventoryItems.filter((r) => r.server_type === 'time')

  const results = []
  if (freeTrades.length) {
    results.push(['trade_records/free', await api.postTradeRecords(freeTrades, token, 'free')])
  }
  if (timeTrades.length) {
    results.push(['trade_records/time', await api.postTradeRecords(timeTrades, token, 'time')])
  }
  if (timeInv.length) {
    results.push(['inventory_items/time', await api.postInventoryItems(timeInv, token, 'time')])
  }

  for (const [label, result] of results) {
    if (!result.ok) {
      const hint = result.code === 'AUTH_EXPIRED' ? '（登录已过期，请重新登录 Web 账号）' : ''
      throw new Error(`${label} 写入失败 [${result.code}] ${result.message}${hint}`)
    }
  }
  return results
}

async function readBack(api, cfg, token, tradeIds, inventoryIds) {
  const headers = {
    apikey: cfg.anonKey,
    Authorization: `Bearer ${token}`,
    Accept: 'application/json'
  }

  const tradeQuery = new URLSearchParams({
    id: `in.(${tradeIds.join(',')})`,
    select: 'id,type,server_type,buy_price,sell_price,fee_rate,user_id'
  })
  const tradeRes = await fetch(`${cfg.supabaseUrl}/rest/v1/trade_records?${tradeQuery}`, { headers })
  if (tradeRes.status === 401) throw new Error('回读 401：登录已过期，请重新登录 Web 账号')
  if (!tradeRes.ok) throw new Error(`回读 trade_records 失败：HTTP ${tradeRes.status}`)
  const tradeRows = await tradeRes.json()

  const invQuery = new URLSearchParams({
    id: `in.(${inventoryIds.join(',')})`,
    select: 'id,name,category,source,server_type,stock,mhb_price,user_id'
  })
  const invRes = await fetch(`${cfg.supabaseUrl}/rest/v1/inventory_items?${invQuery}`, { headers })
  if (invRes.status === 401) throw new Error('回读 401：登录已过期，请重新登录 Web 账号')
  if (!invRes.ok) throw new Error(`回读 inventory_items 失败：HTTP ${invRes.status}`)
  const invRows = await invRes.json()

  return {
    tradeRows,
    invRows,
    tradeStatus: tradeRes.status,
    invStatus: invRes.status
  }
}

function verifyReadBack(data) {
  const { tradeRows, invRows } = data
  if (tradeRows.length !== 2) throw new Error(`落库 trade 行数=${tradeRows.length}，期望 2`)
  if (invRows.length !== 1) throw new Error(`落库 inventory 行数=${invRows.length}，期望 1`)

  const types = new Set(tradeRows.map((r) => r.server_type))
  if (!types.has('free') || !types.has('time')) {
    throw new Error(`trade server_type 不是 free/time 双服：${[...types].join(',')}`)
  }

  const sell = tradeRows.find((r) => r.type === 'sell')
  if (!sell) throw new Error('落库后找不到 sell 行')
  if (sell.buy_price !== 240_000) throw new Error(`落库 sell.buy_price=${sell.buy_price}，期望 240000`)
  if (sell.server_type !== 'time') throw new Error(`落库 sell.server_type=${sell.server_type}`)
  if (invRows[0].server_type !== 'time') throw new Error(`落库 inventory.server_type=${invRows[0].server_type}`)
  if (invRows[0].source !== 'asset') throw new Error(`落库 inventory.source=${invRows[0].source}，期望 asset`)
  if (invRows[0].name !== '金柳露') throw new Error(`落库 inventory.name=${invRows[0].name}，期望 金柳露`)
  if (invRows[0].stock !== 3) throw new Error(`落库 inventory.stock=${invRows[0].stock}，期望 3`)
}

async function main() {
  compile()
  const { mapper, api } = loadModules()
  const missing = missingConfig()
  const cfg = api.resolveSyncConfig()
  const endpoint = api.assertStagingEndpoint(cfg.supabaseUrl)

  if (!endpoint.ok) {
    console.error(`✗ 配置被拦截：${endpoint.message}`)
    process.exit(2)
  }

  const { out } = staticChecks(mapper, api)
  console.log('① 离线静态校验通过：3 条 Payload，server_type = free/time，卖出 buy_price = 240000')
  console.log(JSON.stringify(summarizePayloads(out), null, 2))

  const buyRow = out.tradeRecords.find((r) => r.type === 'buy')
  await staticApiChecks(api, buyRow)

  if (!cfg.configured || missing.length > 0) {
    console.log('\n⏭  SKIP：staging 测试账号尚未配置，未发送任何网络请求。')
    console.log(`   缺少：${missing.join(', ') || 'staging anon key'}`)
    console.log('   配置后重跑本脚本；只会连接 MHak-tools-staging。')
    return
  }

  console.log(`\n③ 登录 staging（${cfg.projectRef}）…`)
  const auth = await signInStaging(cfg)
  console.log(`   登录成功：${auth.email || '(email 未返回)'}`)

  // 用真实 user_id 重新映射，确保 RLS 校验的 user_id 与 JWT 一致
  const { out: realOut } = staticChecks(mapper, api, auth.userId)
  const results = await postBatch(api, realOut, auth.token)
  for (const [label, result] of results) {
    console.log(`   POST ${label} HTTP ${result.status}，返回 ${result.rows.length} 行`)
    console.log(JSON.stringify(result.rows, null, 2))
  }

  const tradeIds = realOut.tradeRecords.map((r) => r.id)
  const inventoryIds = realOut.inventoryItems.map((r) => r.id)
  const read = await readBack(api, cfg, auth.token, tradeIds, inventoryIds)
  verifyReadBack(read)

  console.log('\n④ 回读验收通过：')
  console.log(`   GET trade_records HTTP ${read.tradeStatus}，返回 ${read.tradeRows.length} 行`)
  console.log(JSON.stringify(read.tradeRows, null, 2))
  console.log(`   GET inventory_items HTTP ${read.invStatus}，返回 ${read.invRows.length} 行`)
  console.log(JSON.stringify(read.invRows, null, 2))
  console.log(`   trade_records: ${tradeIds.join(', ')}`)
  console.log(`   inventory_items: ${inventoryIds.join(', ')}`)
  console.log('   server_type 覆盖 free / time；卖出 buy_price = 240000（整笔成本）。')
  console.log('   产出行已分流到 inventory_items，source = asset。')
  console.log('   可去 Supabase 后台 staging 表核对以上 id。')
}

main().catch((err) => {
  console.error(`\n✗ E2E 失败：${err.message}`)
  process.exit(1)
})
