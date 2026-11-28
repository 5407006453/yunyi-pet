const PORT = process.env.CDP_PORT ?? '9222'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }) })
let id = 0
function send(method, params) {
  return new Promise((resolve, reject) => {
    const myId = ++id
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 8000)
    const onMsg = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === myId) { clearTimeout(timer); ws.removeEventListener('message', onMsg); resolve(m) } }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id: myId, method, params }))
  })
}
async function state() {
  const expr = `(async () => JSON.stringify(await window.petApi.diagState()))()`
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  return JSON.parse(r?.result?.result?.value ?? '{}')
}
// 头部全局坐标：窗 x=0 y=678，头部 local 约 (60, 120)
const target = { x: 60, y: 678 + 120 }
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
for (let i = 1; i <= 6; i++) {
  await new Promise((r) => setTimeout(r, 300))
  const s = await state()
  console.log(`t${i}`, JSON.stringify({ exp: s.expanded, snap: s.snapSide, hit: s.hit, ign: s.ignoring, b: s.bounds, cur: s.cursor }))
}
ws.close()
