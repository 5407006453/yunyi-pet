const PORT = process.env.CDP_PORT ?? '9222'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
if (!page) {
  console.log('NO_PAGE', JSON.stringify(list.map((t) => t.url)))
  process.exit(1)
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})
const expr = `(async () => {
  const b = await window.petApi.getDiagBounds()
  const side = await window.petApi.getPetSide()
  const snap = await window.petApi.isSnapped()
  return JSON.stringify({ side, snap, bounds: b })
})()`
const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data))
    if (m.id === 1) { clearTimeout(timer); resolve(m) }
  })
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
})
ws.close()
const r = reply?.result?.result
console.log(r?.value !== undefined ? `OK ${r.value}` : `ERR ${JSON.stringify(reply?.result)}`)
