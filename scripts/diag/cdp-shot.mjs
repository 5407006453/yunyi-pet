/** 页面截图：node scripts/diag/cdp-shot.mjs "#/settings" "out.png" */
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const part = process.argv[2]
const out = process.argv[3]
if (!part || !out) {
  console.log('用法: node scripts/diag/cdp-shot.mjs "<url片段>" "<输出png>"')
  process.exit(1)
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && String(t.url).includes(part))
if (!page) {
  console.log('NO_PAGE ' + list.map((t) => t.url).join(' | '))
  process.exit(2)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

function send(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 10000)
    const onMsg = (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.id === id) {
        clearTimeout(timer)
        ws.removeEventListener('message', onMsg)
        resolve(m)
      }
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const shot = await send(1, 'Page.captureScreenshot', { format: 'png', fromSurface: true })
const data = shot?.result?.data
if (!data) {
  console.log('ERR ' + JSON.stringify(shot).slice(0, 200))
  process.exit(3)
}
writeFileSync(out, Buffer.from(data, 'base64'))
ws.close()
console.log('OK ' + out)
