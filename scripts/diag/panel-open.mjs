/** 双击一次（用于打开面板后截图） */
const PORT = process.env.CDP_PORT ?? '9222'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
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

const evalJs = async (expr) => (await call('Runtime.evaluate', { expression: expr, returnByValue: true }))?.result?.value
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await evalJs('window.petApi.setIgnoreMouse(false), 1')
await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: 150, y: 200, button: 'left', clickCount: 1 })
await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 150, y: 200, button: 'left', clickCount: 1 })
await sleep(90)
await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: 150, y: 200, button: 'left', clickCount: 2 })
await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 150, y: 200, button: 'left', clickCount: 2 })
await sleep(400)
console.log('panel open =', await evalJs('document.querySelector(".panel").dataset.open'))
ws.close()
