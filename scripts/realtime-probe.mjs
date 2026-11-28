/**
 * Realtime 通路探针（只读判断 + 一条探测写入，全部在预发库）。
 *
 * 目的：在不碰 DDL 的前提下回答两个问题
 *   1) trade_records 是否在 supabase_realtime publication 里（订阅能不能收到 INSERT）
 *   2) 登录用户身份下，RLS 是否允许 Realtime 把该行推给自己
 *
 * 输出：SUBSCRIBED 状态、插入时刻、事件到达时刻、端到端毫秒差。
 * 用法：node scripts/realtime-probe.mjs
 */
import { createClient } from '@supabase/supabase-js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 账号只从本地 env 读，不写死在源码里
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(ROOT, '.env.staging'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
)
const SB_URL = env.YUNYI_WEB_SUPABASE_URL
const KEY = env.YUNYI_WEB_SUPABASE_ANON_KEY
const EMAIL = process.env.RT_EMAIL
const PASS = process.env.RT_PASS
if (!SB_URL || !KEY || !EMAIL || !PASS) {
  console.error('缺少 URL/KEY 或 RT_EMAIL/RT_PASS')
  process.exit(1)
}
console.log('target =', SB_URL)

const supabase = createClient(SB_URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const { data: auth, error: authErr } = await supabase.auth.signInWithPassword({ email: EMAIL, password: PASS })
if (authErr) {
  console.error('登录失败：', authErr.message)
  process.exit(1)
}
console.log('login ok, uid =', auth.user.id)

const results = []
const t0 = Date.now()
const ch = supabase.channel('rt-probe-' + Date.now())
ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'trade_records' }, (payload) => {
  const dt = Date.now() - t0
  results.push({ dt, id: payload.new?.id, name: payload.new?.item_name })
  console.log(`EVENT  +${dt}ms  id=${payload.new?.id} name=${payload.new?.item_name}`)
})
const status = await new Promise((resolve) => {
  ch.subscribe((s) => {
    console.log('subscribe status =', s)
    if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') resolve(s)
  })
  setTimeout(() => resolve('TIMEOUT'), 12000)
})

if (status === 'SUBSCRIBED') {
  const stamp = new Date().toISOString()
  const insAt = Date.now()
  const { data, error } = await supabase
    .from('trade_records')
    .insert({
      id: 'yunyi-rtprobe-' + Date.now().toString(36),
      type: 'buy',
      item_name: 'RT_PROBE_' + stamp.slice(11, 19),
      quantity: 1,
      buy_price: 1,
      trade_at: stamp,
      server_type: 'time'
    })
    .select('id,item_name')
  console.log(`INSERT at +${insAt - t0}ms`, error ? `ERROR ${error.message}` : `ok id=${data?.[0]?.id}`)

  // 等 6 秒看事件是否到达
  for (let i = 0; i < 60 && results.length === 0; i++) await new Promise((r) => setTimeout(r, 100))
  if (results.length === 0) {
    console.log('\n结论：SUBSCRIBED 但 6 秒内没收到 INSERT 事件')
    console.log('→ 表没在 publication 里，或 Realtime 未对该表开启（需要 ALTER PUBLICATION，属 DDL）')
  } else {
    const best = results[0]
    console.log(`\n结论：收到事件，端到端 ${best.dt - (insAt - t0)}ms（从 INSERT 发起到事件回调）`)
    console.log(`是否 ≤2000ms：${best.dt - (insAt - t0) <= 2000 ? 'YES' : 'NO'}`)
  }
} else {
  console.log('\n结论：订阅未建立（status=' + status + '），Realtime 通道不可用')
}
await supabase.removeChannel(ch)
process.exit(0)



