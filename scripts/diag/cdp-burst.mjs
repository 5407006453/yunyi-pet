/**
 * 连拍：先在一个页面里执行动作（比如按下 Enter），紧接着对另一个页面连抓 N 帧
 * 用法: node scripts/diag/cdp-burst.mjs "#/quick" "<js>" "!hash" "<前缀>" 5 70
 */
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'

const PORT = process.env.CDP_PORT ?? '9222'
const [, , actPart, actJs, shotPart, prefix, countArg, gapArg] = process.argv
const count = Number(countArg ?? 5)
const gap = Number(gapArg ?? 70)

async function pageFor(part) {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page =
    part === '!hash'
      ? list.find((t) => t.type === 'page' && !String(t.url).includes('#'))
      : list.find((t) => t.type === 'page' && String(t.url).includes(part))
  if (!page) throw new Error('NO_PAGE ' + list.map((t) => t.url).join(' | '))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true })
    ws.addEventListener('error', j, { once: true })
  })
  let id = 0
  const send = (method, params) =>
    new Promise((resolve, reject) => {
      const myId = ++id
      const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 15000)
      const onMsg = (ev) => {
        const m = JSON.parse(String(ev.data))
        if (m.id === myId) {
          clearTimeout(timer)
          ws.removeEventListener('message', onMsg)
          resolve(m)
        }
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id: myId, method, params }))
    })
  return { ws, send }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const act = await pageFor(actPart)
if (actJs && actJs !== '-') {
  await act.send('Runtime.evaluate', { expression: actJs, awaitPromise: true })
}
const shot = await pageFor(shotPart)

const frames = []
const t0 = Date.now()
for (let i = 0; i < count; i++) {
  const t = Date.now()
  const r = await shot.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    omitBackground: true
  })
  const data = r?.result?.data
  if (data) frames.push({ at: t - t0, buf: Buffer.from(data, 'base64') })
  if (i < count - 1) await sleep(Math.max(0, gap - (Date.now() - t)))
}

const meta = await sharp(frames[0].buf).metadata()
const W = meta.width ?? 320
const H = meta.height ?? 380
const PAD = 22
const OW = W + PAD * 2
const OH = H + PAD * 2
const bg = Buffer.from(
  `<svg width="${OW}" height="${OH}" xmlns="http://www.w3.org/2000/svg">
     <defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1">
       <stop offset="0" stop-color="#1b2733"/><stop offset="0.55" stop-color="#121a22"/><stop offset="1" stop-color="#0a0f14"/>
     </linearGradient>
     <radialGradient id="v" cx="0.5" cy="0.42" r="0.62">
       <stop offset="0" stop-color="#2b3f50" stop-opacity="0.55"/><stop offset="1" stop-color="#000" stop-opacity="0"/>
     </radialGradient></defs>
     <rect width="${OW}" height="${OH}" rx="26" fill="url(#g)"/>
     <rect width="${OW}" height="${OH}" rx="26" fill="url(#v)"/>
   </svg>`
)

for (const [i, f] of frames.entries()) {
  const out = `${prefix}-${i}.png`
  const composed = await sharp(bg)
    .composite([{ input: f.buf, left: PAD, top: PAD }])
    .png()
    .toBuffer()
  writeFileSync(out, composed)
  console.log(`F${i} @${f.at}ms -> ${out}`)
}
act.ws.close()
shot.ws.close()
