/** 通过 CDP 触发一次 dragEnd（模拟松手），用于贴边自动测试 */
const PORT = process.env.CDP_PORT ?? '9222'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
if (!page) {
  console.log('NO_PAGE')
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
      params: { expression: 'window.petApi.dragEnd(), "sent"', returnByValue: true }
    })
  )
})
ws.close()
console.log('dragEnd 调用:', reply?.result?.result?.value)
