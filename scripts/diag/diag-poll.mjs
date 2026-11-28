// 只读：返回主进程诊断状态 + 速记窗可见性，JSON 单行输出
const PORT = process.env.CDP_PORT ?? '9222'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
if (!page) { console.log('NO_PAGE'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }) })
const expr = `(async () => {
  const diag = await window.petApi.diagState()
  let quickVisible = null, quickBounds = null
  try {
    const b = await window.petApi.getDiagBounds()
    quickVisible = b.quick.visible
    quickBounds = b.quick
  } catch {}
  return JSON.stringify({ diag, quickVisible, quickBounds })
})()`
const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
  ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === 1) { clearTimeout(timer); resolve(m) } })
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
})
ws.close()
const r = reply?.result?.result
console.log(r?.value !== undefined ? r.value : `ERR ${JSON.stringify(reply?.result)}`)
