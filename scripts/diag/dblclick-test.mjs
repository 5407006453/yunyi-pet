/** 双击测试：单击换表情 / 双击开面板 */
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

let nextId = 1
const call = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 8000)
    const onMsg = (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.id === id) {
        clearTimeout(timer)
        ws.removeEventListener('message', onMsg)
        resolve(m.result)
      }
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method, params }))
  })

const evalJs = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true })
  return r?.result?.value
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const press = async (x, y, clickCount) => {
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount })
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount })
}

await evalJs('window.petApi.setIgnoreMouse(false), 1')
console.log('面板初始 open =', await evalJs('document.querySelector(".panel").dataset.open'))

await press(150, 200, 1)
await sleep(90)
await press(150, 200, 2)
await sleep(500)
console.log('双击后 open =', await evalJs('document.querySelector(".panel").dataset.open'))

await press(150, 200, 1)
await sleep(90)
await press(150, 200, 2)
await sleep(500)
console.log('再双击一次 open =', await evalJs('document.querySelector(".panel").dataset.open'))

ws.close()
