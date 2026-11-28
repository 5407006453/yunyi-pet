#!/usr/bin/env node
/**
 * P0-D4 发件箱策略单测（纯离线，不联网、不启 Electron）。
 *
 * 覆盖两块：
 * 1) outbox-policy 的失败分类 / 指数退避 / 到期判定 / 告警阈值 —— 产品裁决：
 *    不设 attempts 硬上限（账不能因为网络差就判死），≥10 次才亮"网络异常"；
 *    只有 payload 类语义错误才进 dead。
 * 2) R3 回归：幂等 id 的盐必须与"当前时间"彻底解耦。
 *    历史上 id = yunyi-hash(userId|server|localId|tradeAt|salt)，salt 取自 opts.now，
 *    同步路径恰好没传 now 才恒为 0 —— 只要有人传了 now，幂等就静默失效、云端出重复账。
 *    本断言锁死：同一笔账无论传什么 now，id 必须逐字相同。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'outbox-policy-tests')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m' }

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const sources = [
  path.join(root, 'src', 'shared', 'outbox-policy.ts'),
  path.join(root, 'src', 'shared', 'parse', 'web-mapper.ts')
]
const compiled = spawnSync(
  process.execPath,
  [
    tscBin,
    '--ignoreConfig',
    '--outDir',
    outDir,
    '--rootDir',
    path.join(root, 'src', 'shared'),
    '--module',
    'commonjs',
    '--target',
    'ES2022',
    '--strict',
    '--skipLibCheck',
    ...sources
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('outbox-policy / web-mapper 编译失败')
}

const requireCjs = createRequire(import.meta.url)
const policy = requireCjs(path.join(outDir, 'outbox-policy.js'))
const { toWebTradeRecord } = requireCjs(path.join(outDir, 'parse', 'web-mapper.js'))

const {
  OUTBOX_SALT,
  OUTBOX_ALERT_ATTEMPTS,
  OUTBOX_MAX_BACKOFF_MS,
  OUTBOX_BACKOFF_BASE_MS,
  classifyFailure,
  backoffMs,
  nextRetryAtIso,
  isDue,
  needsAlert,
  statusAfterFailure
} = policy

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

/* ---------------- 1. 失败分类 ---------------- */

ok('数据本身错了才判永久失败（payload / 服值不匹配）', () => {
  assert.equal(classifyFailure('INVALID_PAYLOAD'), 'permanent')
  assert.equal(classifyFailure('server_type_mismatch'), 'permanent')
})

ok('登录类错误不算永久失败，等重登后继续发', () => {
  assert.equal(classifyFailure('AUTH_EXPIRED'), 'auth')
  assert.equal(classifyFailure('FORBIDDEN'), 'auth')
  assert.equal(classifyFailure('CONFIG_MISSING'), 'auth')
  assert.equal(statusAfterFailure('auth'), 'pending')
})

ok('网络类错误一律可重试，绝不判死', () => {
  for (const code of ['NETWORK', 'TIMEOUT', 'SERVER_ERROR', 'RATE_LIMIT', '', undefined, '啥也不是']) {
    assert.equal(classifyFailure(code), 'retry', `code=${code}`)
    assert.equal(statusAfterFailure('retry'), 'pending')
  }
})

/* ---------------- 2. 指数退避 ---------------- */

ok('退避节奏 1s → 3s → 9s → 27s', () => {
  assert.equal(backoffMs(1), 1000)
  assert.equal(backoffMs(2), 3000)
  assert.equal(backoffMs(3), 9000)
  assert.equal(backoffMs(4), 27000)
})

ok('退避严格递增，封顶 10 分钟后不再增长（无硬上限也永不放弃）', () => {
  let prev = 0
  for (let n = 1; n <= 20; n += 1) {
    const v = backoffMs(n)
    assert.ok(v >= prev, `n=${n} 不应回退`)
    assert.ok(v <= OUTBOX_MAX_BACKOFF_MS, `n=${n} 不应超过封顶`)
    prev = v
  }
  assert.equal(backoffMs(30), OUTBOX_MAX_BACKOFF_MS)
  assert.equal(backoffMs(9999), OUTBOX_MAX_BACKOFF_MS)
})

ok('脏 attempts（0 / 负数 / NaN / 小数）按 1 处理，不炸也不秒发', () => {
  for (const bad of [0, -5, NaN, 1.7, null]) {
    const v = backoffMs(bad)
    assert.ok(v >= OUTBOX_BACKOFF_BASE_MS && v <= OUTBOX_MAX_BACKOFF_MS, `attempts=${bad}`)
  }
})

ok('next_retry_at 是 UTC ISO 且等于 now + 退避', () => {
  const now = Date.parse('2026-11-25T10:00:00.000Z')
  assert.equal(nextRetryAtIso(2, now), '2026-11-25T10:00:03.000Z')
  assert.equal(nextRetryAtIso(30, now), '2026-11-25T10:10:00.000Z')
})

/* ---------------- 3. 到期判定 ---------------- */

ok('只有 pending 且已到期才该发', () => {
  const now = Date.parse('2026-11-25T10:00:00.000Z')
  assert.equal(isDue('pending', '2026-11-25T09:59:59.000Z', now), true)
  assert.equal(isDue('pending', '2026-11-25T10:00:00.000Z', now), true)
  assert.equal(isDue('pending', '2026-11-25T10:00:01.000Z', now), false)
  assert.equal(isDue('pending', null, now), true, '没有 next_retry_at 视为立刻可发')
  for (const st of ['sending', 'sent', 'dead', '', null, undefined]) {
    assert.equal(isDue(st, null, now), false, `status=${st} 不该被捞`)
  }
})

/* ---------------- 4. 告警阈值 ---------------- */

ok('attempts ≥ 10 才亮网络异常告警', () => {
  assert.equal(OUTBOX_ALERT_ATTEMPTS, 10)
  assert.equal(needsAlert(0), false)
  assert.equal(needsAlert(9), false)
  assert.equal(needsAlert(10), true)
  assert.equal(needsAlert(99), true)
})

/* ---------------- 5. R3 幂等常量化 ---------------- */

const USER = '9f3d9a46-2a97-4f5d-a4e4-8a8a8d0e2f31'
const localTrade = {
  id: 42,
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
  createdAt: '2026-11-25T01:02:03.004'
}

ok('R3：幂等 id 与传入的 now 完全解耦（传不同 now 必须同 id）', () => {
  const a = toWebTradeRecord(localTrade, { userId: USER })
  const b = toWebTradeRecord(localTrade, { userId: USER, now: new Date('2020-01-01T00:00:00Z') })
  const d = toWebTradeRecord(localTrade, { userId: USER, now: new Date('2030-12-31T23:59:59Z') })
  for (const r of [a, b, d]) assert.ok(!('error' in r), '不应映射失败')
  assert.equal(b.id, a.id, 'now=2020 时 id 不许变')
  assert.equal(d.id, a.id, 'now=2030 时 id 不许变')
  assert.match(a.id, /^yunyi-/)
})

ok('R3：盐是常量，能进快照 —— 改动 OUTBOX_SALT 会让全站幂等键失效', () => {
  assert.equal(OUTBOX_SALT, 'yunyi-outbox-v1')
  // 把盐的指纹也钉住：同输入 → 固定 id（跨版本必须一致）
  const r = toWebTradeRecord(localTrade, { userId: USER })
  assert.ok(!('error' in r))
  assert.equal(r.id, 'yunyi-0bipufm', `幂等 id 变了：${r.id}`)
})

ok('R3：不同账、不同用户、不同服仍能分叉（不是把幂等做成了常量）', () => {
  const base = toWebTradeRecord(localTrade, { userId: USER })
  const otherTrade = toWebTradeRecord({ ...localTrade, id: 43 }, { userId: USER })
  const otherUser = toWebTradeRecord(localTrade, { userId: 'ffffffff-0000-0000-0000-000000000000' })
  const otherServer = toWebTradeRecord({ ...localTrade, serverType: 'free' }, { userId: USER })
  const ids = [base.id, otherTrade.id, otherUser.id, otherServer.id]
  assert.equal(new Set(ids).size, 4, `四者必须互不相同：${ids.join(', ')}`)
})

console.log(`\n${c.green}${passed} passed${c.reset}`)
fs.rmSync(outDir, { recursive: true, force: true })
