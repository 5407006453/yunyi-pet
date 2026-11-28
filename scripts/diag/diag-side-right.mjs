// 切到右侧并读 bounds，输出右缘头部落点坐标（CDP 只读 + 调用 setPetSide）
const PORT = process.env.CDP_PORT ?? '9222'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }) })
const expr = `(async () => {
  await window.petApi.setPetSide('right')
  await new Promise(r => setTimeout(r, 400))
  const diag = await window.petApi.diagState()
  return JSON.stringify(diag)
})()`
const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
  ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === 1) { clearTimeout(timer); resolve(m) } })
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
})
ws.close()
console.log(reply?.result?.result?.value ?? `ERR ${JSON.stringify(reply?.result)}`)
