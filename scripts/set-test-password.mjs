/**
 * 把 staging 测试账号改成随机密码（用页面当前已登录的 access token 调 Auth REST）。
 * 密码写入本地文件，不进任何报告。
 * 用法：node scripts/set-test-password.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const PORT = 9333
const MATCH = 'localhost:8001'
const SUPABASE_URL = process.env.YUNYI_WEB_SUPABASE_URL
const ANON_KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!SUPABASE_URL || !ANON_KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_URL / YUNYI_WEB_SUPABASE_ANON_KEY 环境变量')
const OUT = path.join(process.env.APPDATA || '', 'yunyi-pet', 'test-account-password.txt')

async function pickTarget() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json`)
  const list = await res.json()
  const cands = list.filter((t) => t.type === 'page' && (t.url || '').includes(MATCH))
  if (!cands.length) throw new Error('no page target')
  return cands[0]
}

class Rpc {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg)
        this.pending.delete(msg.id)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)))
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
}

const t = await pickTarget()
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res)
  ws.addEventListener('error', rej)
})
const rpc = new Rpc(ws)
const r = await rpc.send('Runtime.evaluate', {
  expression: `(()=>{const k=Object.keys(localStorage).find(x=>x.indexOf('sb-')===0&&x.endsWith('-auth-token')); if(!k) return ''; const v=JSON.parse(localStorage.getItem(k)); return JSON.stringify({email:v.user&&v.user.email, at:v.access_token});})()`,
  returnByValue: true,
})
ws.close()

const parsed = JSON.parse(r.result.value || '{}')
if (!parsed.at) throw new Error('页面没有可用的登录态')

const password = 'Yy' + crypto.randomBytes(10).toString('base64url') + '#9'
const resp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
  method: 'PUT',
  headers: {
    apikey: ANON_KEY,
    Authorization: `Bearer ${parsed.at}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ password }),
})
const body = await resp.json().catch(() => ({}))
if (!resp.ok) {
  console.error('改密失败', resp.status, body && (body.msg || body.message || body.error_description))
  process.exit(1)
}
fs.writeFileSync(OUT, `email=${parsed.email}\npassword=${password}\nchangedAt=${new Date().toISOString()}\n`, { mode: 0o600 })
console.log(JSON.stringify({ email: parsed.email, changed: true, savedTo: OUT, passwordPrinted: false }))
