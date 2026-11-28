/**
 * 把"透明底的窗口页面"抓下来，垫一层深色渐变底再存图（证据图用）
 * 用法: node scripts/diag/compose-shot.mjs "<url片段 或 !hash>" "<out.png>"
 */
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'

const PORT = process.env.CDP_PORT ?? '9222'
const part = process.argv[2]
const out = process.argv[3]
if (!part || !out) {
  console.log('用法: node scripts/diag/compose-shot.mjs "<url片段|!hash>" "<out.png>"')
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

let data = null
for (let i = 0; i < 3 && !data; i++) {
  let state = 'visible'
  try {
    const r = await send(100 + i, 'Runtime.evaluate', { expression: 'document.visibilityState' })
    state = r?.result?.result?.value ?? 'visible'
  } catch {
    state = 'visible'
  }
  if (state !== 'visible') {
    // 窗口被隐藏时 Page.captureScreenshot 会一直等到超时，这里直接快失败
    console.log('HIDDEN 窗口当前不可见，先把它显示出来再截图')
    process.exit(4)
  }
  const shot = await send(1, 'Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    omitBackground: true
  })
  data = shot?.result?.data ?? null
  if (!data) await new Promise((r) => setTimeout(r, 500))
}
if (!data) {
  console.log('ERR 截图失败（窗口可能被隐藏）')
  process.exit(3)
}
ws.close()

const raw = Buffer.from(data, 'base64')
if (process.env.RAW === '1') {
  // RAW=1 存"带透明通道的原图"，不做垫底（用于像素级前后对比）
  writeFileSync(out, raw)
  console.log(`OK ${out} (raw)`)
  process.exit(0)
}
const meta = await sharp(raw).metadata()
const W = meta.width ?? 320
const H = meta.height ?? 380
const PAD = 22
const OW = W + PAD * 2
const OH = H + PAD * 2
const bg = Buffer.from(
  `<svg width="${OW}" height="${OH}" xmlns="http://www.w3.org/2000/svg">
     <defs>
       <linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1">
         <stop offset="0" stop-color="#1b2733"/>
         <stop offset="0.55" stop-color="#121a22"/>
         <stop offset="1" stop-color="#0a0f14"/>
       </linearGradient>
       <radialGradient id="v" cx="0.5" cy="0.42" r="0.62">
         <stop offset="0" stop-color="#2b3f50" stop-opacity="0.55"/>
         <stop offset="1" stop-color="#000000" stop-opacity="0"/>
       </radialGradient>
     </defs>
     <rect width="${OW}" height="${OH}" rx="26" fill="url(#g)"/>
     <rect width="${OW}" height="${OH}" rx="26" fill="url(#v)"/>
   </svg>`
)

const composed = await sharp(bg)
  .composite([{ input: raw, left: PAD, top: PAD }])
  .png()
  .toBuffer()
writeFileSync(out, composed)
console.log(`OK ${out} ${OW}x${OH}`)

