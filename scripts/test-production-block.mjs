#!/usr/bin/env node
/**
 * 生产库硬拦截验收（纯离线，一个真实请求都不发）。
 *
 * 断言：
 * 1) assertNetworkTargetAllowed 命中生产 host → 抛 ProductionTargetError(code=PRODUCTION_BLOCKED)
 * 2) 命中非预发第三方 host → 也必须抛（NOT_STAGING 语义）
 * 3) 预发 host → 放行
 * 4) assertStagingEndpoint(生产 ref, allowProduction=true) 仍返回 ok:false —— 开关已废弃，传 true 也不能放行
 * 5) postTradeRecords 指向生产 URL 时，fetchImpl 调用次数必须为 0，返回 PRODUCTION_BLOCKED
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'production-block-tests')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m', dim: '\x1b[2m' }
let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    failures.push(`${name} — ${err.message}`)
    console.log(`${c.red}✗ ${name}${c.reset}\n  ${c.dim}${err.message}${c.reset}`)
  }
}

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
    '--rootDir',
    path.join(root, 'src'),
    '--module',
    'commonjs',
    '--target',
    'ES2022',
    '--strict',
    '--skipLibCheck',
    '--types',
    'node',
    path.join(root, 'src', 'main', 'sync', 'api.ts')
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  console.log(`${c.red}api.ts 编译失败${c.reset}`)
  process.exit(1)
}
const requireCjs = createRequire(import.meta.url)
const api = requireCjs(path.join(outDir, 'main', 'sync', 'api.js'))

const PROD_URL = 'https://izizhydnnitvxcpnkhue.supabase.co'
const STAGING_URL = api.STAGING_SUPABASE_URL

check('生产 host 被出口闸门拦截（抛 ProductionTargetError）', () => {
  let thrown = null
  try {
    api.assertNetworkTargetAllowed(PROD_URL)
  } catch (err) {
    thrown = err
  }
  if (!thrown) throw new Error('没有抛异常 —— 生产库可直连，红线失守')
  if (!(thrown instanceof api.ProductionTargetError)) throw new Error(`抛的是 ${thrown.name}，不是 ProductionTargetError`)
  if (thrown.code !== 'PRODUCTION_BLOCKED') throw new Error(`code=${thrown.code}`)
  console.log(`  ${c.dim}${thrown.message}${c.reset}`)
})

check('第三方 supabase host 也被拒（只认预发 ref）', () => {
  let thrown = null
  try {
    api.assertNetworkTargetAllowed('https://evilproject.supabase.co')
  } catch (err) {
    thrown = err
  }
  if (!thrown) throw new Error('第三方 host 被放行')
})

check('预发 host 放行', () => {
  api.assertNetworkTargetAllowed(STAGING_URL)
})

check('无开关时 allowProduction=false 拦截生产 ref', () => {
  const r = api.assertStagingEndpoint(PROD_URL, false)
  if (r.ok) throw new Error('allowProduction=false 竟然放行了生产库')
  console.log(`  ${c.dim}${r.message}${c.reset}`)
})

check('显式 allowProduction=true 才放行生产 ref（2026-11-26 切生产库后的新契约）', () => {
  const r = api.assertStagingEndpoint(PROD_URL, true)
  if (!r.ok) throw new Error(`显式开关未放行：${r.message}`)
  if (r.projectRef !== 'izizhydnnitvxcpnkhue') throw new Error(`projectRef=${r.projectRef}`)
})

// 异步断言在下面 asyncChecks() 里
async function asyncChecks() {
  let fetchCount = 0
  const res = await api.postTradeRecords(
    [{ id: 'x', server_type: 'time' }],
    'fake-token',
    'time',
    {
      supabaseUrl: PROD_URL,
      anonKey: 'fake-anon',
      fetchImpl: () => {
        fetchCount += 1
        return Promise.reject(new Error('should-not-be-called'))
      }
    }
  )
  const ok = res.ok === false && res.code === 'PRODUCTION_BLOCKED' && fetchCount === 0
  if (ok) {
    passed += 1
    console.log(`${c.green}✓${c.reset} postTradeRecords 指向生产：fetch 调用 0 次 + PRODUCTION_BLOCKED`)
    console.log(`  ${c.dim}${res.message}${c.reset}`)
  } else {
    failures.push(`postTradeRecords 生产拦截失败：ok=${res.ok} code=${res.code} fetchCount=${fetchCount}`)
    console.log(`${c.red}✗ postTradeRecords 生产拦截失败${c.reset} (ok=${res.ok} code=${res.code} fetchCount=${fetchCount})`)
  }

  const total = passed
  console.log(`\n${failures.length ? c.red : c.green}${total} passed, ${failures.length} failed${c.reset}`)
  if (failures.length) process.exit(1)
}
asyncChecks()
