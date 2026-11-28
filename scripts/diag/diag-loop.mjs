const PORT = process.env.CDP_PORT ?? '9222'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }) })
async function once(i) {
  const expr = `(async () => { const s = await window.petApi.diagState(); return JSON.stringify({i:${i}, snap:s.snapSide, exp:s.expanded, drag:s.dragging, peek:s.bubblePeek, ign:s.ignoring, hit:s.hit, cur:s.cursor, b:s.bounds}) })()`
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
    ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === i) { clearTimeout(timer); resolve(m) } })
    ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
  })
  return reply?.result?.result?.value
}
for (let i = 1; i <= 6; i++) {
  console.log(await once(i))
  await new Promise((r) => setTimeout(r, 600))
}
ws.close()
