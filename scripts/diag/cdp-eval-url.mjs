/** 指定 url 片段打 CDP：node scripts/diag/cdp-eval-url.mjs "#/settings" "<js>" */
const PORT = process.env.CDP_PORT ?? '9222'
const part = process.argv[2]
const expr = process.argv[3]
if (!part || !expr) {
  console.log('用法: node scripts/diag/cdp-eval-url.mjs "<url片段>" "<js 表达式>"')
  process.exit(1)
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page =
  part === '!hash'
    ? list.find((t) => t.type === 'page' && !String(t.url).includes('#'))
    : list.find((t) => t.type === 'page' && String(t.url).includes(part))
if (!page) {
  console.log('NO_PAGE ' + list.map((t) => t.url).join(' | '))
  process.exit(2)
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
