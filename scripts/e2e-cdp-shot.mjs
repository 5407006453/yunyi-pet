#!/usr/bin/env node
/**
 * 通过 CDP 给真实运行的桌宠窗口截图（用于 P0-D4 验收留证）。
 * 用法：
 *   node scripts/e2e-cdp-shot.mjs --out <png路径> [--match settings]
 */
import fs from 'node:fs'
import path from 'node:path'

const PORT = Number(process.env.CDP_PORT || 9222)
const argv = process.argv.slice(2)
const outIdx = argv.indexOf('--out')
const matchIdx = argv.indexOf('--match')
const out = outIdx >= 0 ? argv[outIdx + 1] : 'shot.png'
const match = matchIdx >= 0 ? argv[matchIdx + 1] : ''

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const pages = targets.filter((t) => t.type === 'page')
const picked =
  (match && pages.find((t) => decodeURIComponent(t.url).includes(match))) || pages[0]
if (!picked) throw new Error('没有页面 target')

const ws = new WebSocket(picked.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', () => rej(new Error('CDP 连接失败')), { once: true })
})

const dataUrl = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('截图超时')), 10000)
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id !== 1) return
    clearTimeout(timer)
    if (msg.error) return reject(new Error(JSON.stringify(msg.error)))
    resolve(msg.result.data)
  })
  ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }))
})
ws.close()

const buf = Buffer.from(String(dataUrl), 'base64')
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
fs.writeFileSync(out, buf)
console.log(`saved = ${out} (${buf.length} bytes)`)
console.log(`target = ${decodeURIComponent(picked.url)}`)
