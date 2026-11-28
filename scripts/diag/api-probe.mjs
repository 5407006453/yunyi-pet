/**
 * 检查渲染进程里 petApi 的接口是否齐全（preload 有没有挂上）
 * 用法：先用 --remote-debugging-port=9222 启动，再跑本脚本
 */
const PORT = process.env.CDP_PORT ?? '9222'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
if (!page) {
  console.error('没找到页面目标')
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

const expr = `(() => {
  const api = window.petApi || {}
  const keys = ['getDbStatus','getSetting','setSetting','setIgnoreMouse','dragStart','dragMove','dragEnd','requestRestore','isSnapped','onSnapChange']
  const missing = keys.filter((k) => typeof api[k] !== 'function')
  let ignoreOk = null
  try { api.setIgnoreMouse && api.setIgnoreMouse(true); ignoreOk = true } catch (e) { ignoreOk = String(e) }
  return JSON.stringify({ missing, ignoreOk, total: keys.length })
})()`

const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP 超时')), 8000)
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data))
    if (m.id === 1) {
      clearTimeout(timer)
      resolve(m)
    }
  })
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }))
})

ws.close()
console.log(reply?.result?.result?.value ?? JSON.stringify(reply))
