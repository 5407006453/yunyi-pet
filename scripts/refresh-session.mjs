/**
 * 用本地导出的 refresh token 换一份新 session（staging），写到 .session-export.json。
 * 只打印 uid / 过期时间，不打印 token。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const SESSION_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', '.session-export.json')
const store = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
const SB_URL = `https://${store.projectRef}.supabase.co`
const KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_ANON_KEY（或 SB_ANON）环境变量')

const supabase = createClient(SB_URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const { data, error } = await supabase.auth.setSession({
  access_token: store.accessToken,
  refresh_token: store.refreshToken,
})
if (error) {
  console.error('setSession 失败：', error.message)
  process.exit(1)
}
console.log('uid =', data.user?.id, 'email =', data.user?.email)
console.log('expires_at =', data.session?.expires_at, new Date((data.session?.expires_at ?? 0) * 1000).toISOString())

// 顺手确认登录态能读流水（不是 anon）
const { count, error: dbErr } = await supabase
  .from('trade_records')
  .select('id', { count: 'exact', head: true })
  .eq('user_id', data.user.id)
console.log('authenticated 读本人流水 count =', count, dbErr ? `ERR ${dbErr.code} ${dbErr.message}` : 'ok')

const next = {
  ...store,
  accessToken: data.session.access_token,
  refreshToken: data.session.refresh_token,
  expiresAt: (data.session.expires_at ?? 0) * 1000,
  userId: data.user.id,
  email: data.user.email,
}
fs.writeFileSync(SESSION_FILE, JSON.stringify(next, null, 2), 'utf8')
console.log('已更新 ->', SESSION_FILE)
