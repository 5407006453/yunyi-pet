/**
 * 轮询页面 DOM，测「某一行出现在台账」的时刻。
 * 用法：node scripts/poll-dom.mjs <品名> [--ms 10000]
 * 输出：{item, appearedAt, waitedMs, frames}
 */
const item = process.argv[2]
const msIdx = process.argv.indexOf('--ms')
const budget = msIdx > -1 ? Number(process.argv[msIdx + 1]) : 10000
const PORT = 9333
const MATCH = 'localhost:8001'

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
const expr = `(()=>{const h=document.querySelector('#trade-ledger-full'); return h?h.innerText.includes(${JSON.stringify(item)}):false})()`
const startedAt = Date.now()
let appearedAt = null
let frames = 0
while (Date.now() - startedAt < budget) {
  const r = await rpc.send('Runtime.evaluate', { expression: expr, returnByValue: true })
  frames++
  if (r.result?.value === true) {
    appearedAt = new Date().toISOString()
    break
  }
  await new Promise((res) => setTimeout(res, 250))
}
console.log(JSON.stringify({ item, appearedAt, waitedMs: appearedAt ? Date.now() - startedAt : null, frames }))
ws.close()
