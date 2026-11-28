/**
 * 只读排查：把本人名下 RT验证* 行的完整字段打出来（trade_at / deleted_at 尤其关键）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const SESSION_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', '.session-export.json')
const store = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
const ANON_KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!ANON_KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_ANON_KEY（或 SB_ANON）环境变量')
const supabase = createClient(`https://${store.projectRef}.supabase.co`, ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const { data: s, error: e0 } = await supabase.auth.setSession({ access_token: store.accessToken, refresh_token: store.refreshToken })
if (e0) throw e0
const uid = s.user.id

const { data, error } = await supabase
  .from('trade_records')
  .select('id,item_name,server_type,type,quantity,buy_price,trade_at,created_at,deleted_at,user_id')
  .eq('user_id', uid)
  .like('item_name', 'RT验证%')
  .order('created_at', { ascending: true })
if (error) throw error
console.log('rows =', data?.length)
for (const r of data ?? []) console.log(JSON.stringify(r))

// 复刻前端 listWindow 的过滤条件，看它到底能查到几条
const cutoff = new Date(Date.now() - 30 * 86400000).toISOString()
const { data: w, error: e2 } = await supabase
  .from('trade_records')
  .select('id,item_name,trade_at')
  .eq('user_id', uid)
  .eq('server_type', 'free')
  .is('deleted_at', null)
  .gte('trade_at', cutoff)
  .order('trade_at', { ascending: false })
  .limit(50)
if (e2) throw e2
console.log('listWindow-style rows =', w?.length, JSON.stringify(w))
console.log('cutoff =', cutoff, 'now =', new Date().toISOString())
