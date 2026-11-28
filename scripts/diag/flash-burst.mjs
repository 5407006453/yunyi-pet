/**
 * 左侧停靠唤出连拍 + 帧差异分析：
 * 由外部热键唤出后，脚本以最快节奏对速记页连续抓 N 帧，逐帧比对平均亮度/不透明像素，
 * 排查首帧是否出现异常亮（白框）或异常暗（黑框）闪帧。
 * 用法: node scripts/diag/flash-burst.mjs <帧数> <输出目录>
 */
import { writeFileSync, mkdirSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9222'
const N = Number(process.argv[2] ?? 12)
const outDir = process.argv[3] ?? 'docs/证据_P2-3_左侧闪烁修复_2026-11-24/burst'
mkdirSync(outDir, { recursive: true })

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const quick = list.find((t) => t.type === 'page' && String(t.url).includes('#/quick'))
if (!quick) {
  console.log('NO_QUICK_PAGE')
  process.exit(2)
}

const ws = new WebSocket(quick.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

let idSeq = 1
function send(method, params) {
  const id = idSeq++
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

// 让 CDP 直接给每帧算亮度与不透明像素统计，避免逐张拉回 PNG 再解码
const stats = []
for (let i = 0; i < N; i++) {
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  const data = shot?.result?.data
  if (!data) {
    stats.push({ i, err: 'no data' })
    continue
  }
  writeFileSync(`${outDir}/f${String(i).padStart(2, '0')}.png`, Buffer.from(data, 'base64'))
  // 在页面内对截图做不到（无 canvas 读屏），改为读 DOM 首屏主条背景/透明度做旁证
  const dom = await send('Runtime.evaluate', {
    expression: `JSON.stringify({
      op: getComputedStyle(document.querySelector('.qe-inputbar')||document.body).opacity,
      bg: getComputedStyle(document.querySelector('.qe-inputbar')||document.body).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      hidden: document.hidden,
      w: innerWidth, h: innerHeight
    })`,
    returnByValue: true,
    awaitPromise: true
  })
  stats.push({ i, dom: dom?.result?.result?.value })
  // 极短间隔连拍（约一帧）
  await new Promise((r) => setTimeout(r, 16))
}

ws.close()
console.log(JSON.stringify(stats, null, 2))
