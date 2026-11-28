/** 点她一下，看表情有没有换（CDP 直接派发鼠标事件） */
const PORT = process.env.CDP_PORT ?? '9222'
const X = Number(process.env.CLICK_X ?? 150)
const Y = Number(process.env.CLICK_Y ?? 200)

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

await evalJs('window.petApi.setIgnoreMouse(false), 1')
const before = await evalJs('document.querySelector(".pet").src')
const panelBefore = await evalJs('document.querySelector(".panel").dataset.open')

await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', clickCount: 1 })
await new Promise((r) => setTimeout(r, 60))
await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', clickCount: 1 })
await new Promise((r) => setTimeout(r, 400))

const after = await evalJs('document.querySelector(".pet").src')
const panelAfter = await evalJs('document.querySelector(".panel").dataset.open')

console.log('点之前:', String(before).split('/').pop())
console.log('点之后:', String(after).split('/').pop())
console.log('表情是否变化:', before !== after ? '变了' : '没变')
console.log('面板 open:', panelBefore, '→', panelAfter)
ws.close()
