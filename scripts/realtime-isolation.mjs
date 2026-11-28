/**
 * P0-D5 跨用户隔离验证（staging）。
 *
 * 两个通道同时订阅 trade_records 的 INSERT：
 *   A. 带 filter（与前端完全一致的 user_id=eq.<本人uid>）—— 生产实际用的口径
 *   B. 不带 filter —— 对照组，看 RLS 是否在 Realtime 层也拦住他人行
 *
 * 验证流程：脚本进入监听窗口后，由 SQL Editor（postgres 身份，绕过 RLS）插入
 * 一条 user_id 属于「另一个真实用户」的行，再插一条属于本人 uid 的行。
 * 期望：A 只收到 own 行；B 也收不到 foreign 行（RLS 生效）。
 *
 * 登录态复用桌宠导出的 staging session（refresh token），不依赖密码。
 * 用法：node scripts/realtime-isolation.mjs [窗口秒数，默认 150]
 */
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const SESSION_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', '.session-export.json')
const WINDOW_S = Number(process.argv[2] ?? 150)
const FOREIGN_UID = '2ccb7e1c-5b63-4928-b933-0cdeaf184422' // hybh@mhxy.example.com（另一个真实用户）
const FOREIGN_EMAIL = 'hybh@mhxy.example.com'

const store = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
const SB_URL = `https://${store.projectRef}.supabase.co`
const KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_ANON_KEY（或 SB_ANON）环境变量')

const ts = () => new Date().toISOString()
const log = (...a) => console.log(`[${ts()}]`, ...a)

const supabase = createClient(SB_URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const { data, error } = await supabase.auth.setSession({
  access_token: store.accessToken,
  refresh_token: store.refreshToken,
})
if (error) {
  log('setSession 失败：', error.message)
  process.exit(1)
}
const UID = data.user.id
log('target =', SB_URL)
log('登录用户 uid =', UID, 'email =', data.user.email)
log('对照用户 uid =', FOREIGN_UID, 'email =', FOREIGN_EMAIL)
if (UID === FOREIGN_UID) {
  log('两个 uid 相同，验证无意义，退出')
  process.exit(1)
}

const events = { filtered: [], nofilter: [] }
const statusLog = []

function makeChannel(kind, opts) {
  const ch = supabase.channel(`iso-${kind}-${Date.now().toString(36)}`)
  ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'trade_records', ...opts }, (payload) => {
    const row = payload.new ?? {}
    const rec = {
      at: ts(),
      id: row.id,
      name: row.item_name,
      user_id: row.user_id,
      created_at: row.created_at,
    }
    events[kind].push(rec)
    log(`EVENT[${kind}]`, JSON.stringify(rec))
  })
  ch.subscribe((status, err) => {
    statusLog.push({ kind, status, at: ts(), err: err ? String(err.message ?? err) : null })
    log(`STATUS[${kind}]`, status, err ? String(err.message ?? err) : '')
  })
  return ch
}

const chFiltered = makeChannel('filtered', { filter: `user_id=eq.${UID}` })
const chNofilter = makeChannel('nofilter', {})

await new Promise((r) => setTimeout(r, 5000))
log(`READY —— 请在下一次插入前后留意时间；监听窗口 ${WINDOW_S}s`)

const t0 = Date.now()
let beat = 0
while (Date.now() - t0 < WINDOW_S * 1000) {
  await new Promise((r) => setTimeout(r, 5000))
  beat += 1
  const elapsed = Math.round((Date.now() - t0) / 1000)
  log(`heartbeat t=+${elapsed}s filtered=${events.filtered.length} nofilter=${events.nofilter.length}`)
}

log('窗口结束，汇总')
log('statusLog =', JSON.stringify(statusLog))
log('filtered events =', JSON.stringify(events.filtered))
log('nofilter events =', JSON.stringify(events.nofilter))

const foreignInFiltered = events.filtered.filter((e) => e.user_id === FOREIGN_UID).length
const foreignInNofilter = events.nofilter.filter((e) => e.user_id === FOREIGN_UID).length
const ownInFiltered = events.filtered.filter((e) => e.user_id === UID).length
log('RESULT', JSON.stringify({ foreignInFiltered, foreignInNofilter, ownInFiltered }))
log(foreignInFiltered === 0 ? 'PASS: 带 filter 通道未收到他人行' : 'FAIL: 带 filter 通道收到了他人行')
log(foreignInNofilter === 0 ? 'PASS: 无 filter 通道也收不到他人行（RLS 在 Realtime 生效）' : 'FAIL: 无 filter 通道收到他人行')
log(ownInFiltered > 0 ? 'PASS: 本人行能收到（证明通道是活的）' : 'WARN: 没收到本人行，通道可能不活，需复核')

await supabase.removeChannel(chFiltered)
await supabase.removeChannel(chNofilter)
process.exit(0)
