/**
 * 清理 staging 上本轮验收产生的测试行（仅本人 uid 的行，走 authenticated + RLS，不用 anon、不用 service key）。
 * 用法：node scripts/staging-clean-rows.mjs [--dry]
 */
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const SESSION_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', '.session-export.json')
const dry = process.argv.includes('--dry')
/** --only <品名>：只删指定品名的行（保留已验收的两笔证据） */
const onlyIdx = process.argv.indexOf('--only')
const only = onlyIdx > -1 ? process.argv[onlyIdx + 1] : null
const store = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
const ANON_KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!ANON_KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_ANON_KEY（或 SB_ANON）环境变量')
const supabase = createClient(`https://${store.projectRef}.supabase.co`, ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const { data, error } = await supabase.auth.setSession({ access_token: store.accessToken, refresh_token: store.refreshToken })
let auth = data
if (error) {
  // refresh token 一次性轮换，导出文件常已失效；退到本地测试账号密码登录（不打印密码）
  console.warn('setSession 失败（' + error.message + '），改用本地测试账号密码登录')
  const PW_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', 'test-account-password.txt')
  const creds = {}
  for (const line of fs.readFileSync(PW_FILE, 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i === -1) continue
    creds[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  const r = await supabase.auth.signInWithPassword({ email: creds.email, password: creds.password })
  if (r.error) {
    console.error('登录失败', r.error.message)
    process.exit(1)
  }
  auth = r.data
}
const uid = auth.user.id
console.log('uid =', uid)

const { data: rows, error: listErr } = await supabase
  .from('trade_records')
  .select('id,item_name,server_type,created_at,user_id')
  .eq('user_id', uid)
  .or(
    only
      ? `item_name.eq.${only}`
      : "id.like.iso-%,id.like.probe-%,item_name.like.RT_PROBE%,item_name.like.RT验证%,item_name.like.RT断网%,item_name.like.RT重连%,item_name.like.P0D5-%",
  )
console.log('待清行 =', rows?.length ?? 0, listErr ? 'ERR ' + listErr.message : '')
for (const r of rows ?? []) console.log(' ', r.id, '|', r.item_name, '|', r.server_type, '|', r.created_at)

if (dry) {
  console.log('dry-run，未删除')
  process.exit(0)
}
if (rows?.length) {
  const { error: delErr, count } = await supabase.from('trade_records').delete({ count: 'exact' }).in('id', rows.map((r) => r.id))
  console.log('删除结果 =', delErr ? 'ERR ' + delErr.message : `ok, deleted=${count}`)
}
process.exit(0)
