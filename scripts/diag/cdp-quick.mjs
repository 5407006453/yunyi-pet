/**
 * 在速记窗口（#/quick）里执行 JS：
 *   node scripts/diag/cdp-quick.mjs "<js 表达式>"
 */
const PORT = process.env.CDP_PORT ?? '9222'
const expr = process.argv[2]
if (!expr) {
  console.log('用法: node scripts/diag/cdp-quick.mjs "<js 表达式>"')
  process.exit(1)
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && t.url.includes('#/quick'))
if (!page) {
  console.log('NO_QUICK_PAGE')
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data))
    if (m.id === 1) {
      clearTimeout(timer)
      resolve(m)
    }
  })
  ws.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression: expr, returnByValue: true, awaitPromise: true }
    })
  )
})
ws.close()

const r = reply?.result?.result
console.log(r?.value !== undefined ? `OK ${JSON.stringify(r.value)}` : `ERR ${JSON.stringify(reply?.result)}`)
