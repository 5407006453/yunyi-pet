/**
 * P0-D5 断网演练 v3：用 Network.setBlockedURLs 屏蔽 Supabase 域名（HTTP + WS 握手都拦）。
 * CDP 的 offline 模拟在本机 Edge 上不生效，blockedURLs 是可验证的等效手段；
 * 每次切换后立刻 fetch 自检，确认真的断了/通了。
 * 用法：node scripts/net-offline.mjs block | unblock
 */
const mode = process.argv[2]
const hold = Number(process.argv[3] || 0) || 0
const portFlag = process.argv.indexOf('--port')
const PORT = portFlag > -1 ? Number(process.argv[portFlag + 1]) : 9333
const MATCH = 'localhost:8001'
const blocking = mode === 'block'

async function pickTarget() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json`)
  const list = await res.json()
  const cands = list.filter((t) => t.type === 'page' && (t.url || '').includes(MATCH))
  if (!cands.length) throw new Error(`no page target on ${PORT}`)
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
      this.pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)))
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
await rpc.send('Network.enable')
await rpc.send('Network.setBlockedURLs', {
  urls: blocking ? ['*supabase.co*', '*supabase.in*', 'wss://*supabase*'] : [],
})

const probe = await rpc.send('Runtime.evaluate', {
  expression: `(async()=>{try{const r=await fetch('https://vjrzmbqyeiywttelurtj.supabase.co/auth/v1/health',{cache:'no-store'}); return 'reachable '+r.status;}catch(e){return 'blocked '+String(e&&e.message||e);}})()`,
  awaitPromise: true,
  returnByValue: true,
})
console.log(JSON.stringify({ blocking, probe: probe.result?.value, at: new Date().toISOString() }))

// blockedURLs 是会话级设置：CDP 连接一断规则就失效，必须保持会话常驻
if (hold > 0) {
  console.log(`holding CDP session for ${hold}s ...`)
  await new Promise((r) => setTimeout(r, hold * 1000))
  if (blocking) await rpc.send('Network.setBlockedURLs', { urls: [] })
  console.log('session released at', new Date().toISOString())
}
ws.close()
