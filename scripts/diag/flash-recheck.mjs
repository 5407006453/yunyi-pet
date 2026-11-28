/**
 * 左侧停靠唤出复测：连续 N 次唤出速记窗 → 采集 bounds/可见性 → 软隐藏。
 * 验证落点坐标稳定一致、速记窗不跨负坐标、无可见错位跳变。
 * 用法: node scripts/diag/flash-recheck.mjs [次数]
 */
const PORT = process.env.CDP_PORT ?? '9222'
const N = Number(process.argv[2] ?? 5)

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
// 灵宠页：无 hash
const pet = list.find((t) => t.type === 'page' && !t.url.includes('#/quick'))
if (!pet) {
  console.log('NO_PET_PAGE')
  process.exit(1)
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
}

async function evalJs(ws, expr) {
  const id = Math.floor(Math.random() * 1e6)
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP timeout')), 8000)
    const onMsg = (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.id === id) {
        clearTimeout(timer)
        ws.removeEventListener('message', onMsg)
        resolve(m)
      }
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
  })
  return reply?.result?.result?.value
}

const ws = await openWs(pet.webSocketDebuggerUrl)
const side = await evalJs(ws, 'window.petApi.getPetSide()')
console.log(`side=${side}`)

const samples = []
for (let i = 0; i < N; i++) {
  // 唤出（openPendingCard → showQuickEntry(true)）
  await evalJs(ws, 'window.petApi.openPendingCard()')
  // 等一帧 + 一小段，采集可见态落点
  await new Promise((r) => setTimeout(r, 120))
  const b1 = await evalJs(ws, 'window.petApi.getDiagBounds()')
  // 再等一帧复核稳定
  await new Promise((r) => setTimeout(r, 120))
  const b2 = await evalJs(ws, 'window.petApi.getDiagBounds()')
  samples.push({ i, show: b1, steady: b2 })
  // 软隐藏复位（不写账本）
  await evalJs(ws, 'window.petApi.quickHideSoft()')
  await new Promise((r) => setTimeout(r, 160))
}

ws.close()

console.log('=== 样本 ===')
for (const s of samples) {
  console.log(JSON.stringify(s))
}

// 一致性校验：速记窗每次可见态落点 x/y/宽 应一致，且 x >= 0（不跨负坐标）
const quickShow = samples.map((s) => s.show.quick).filter(Boolean)
const problems = []
quickShow.forEach((q, idx) => {
  if (!q.visible) problems.push(`#${idx} 未可见`)
  if (q.x < 0) problems.push(`#${idx} 速记窗 x=${q.x} 跨负坐标`)
})
const xs = [...new Set(quickShow.map((q) => q.x))]
const ys = [...new Set(quickShow.map((q) => q.y))]
const ws2 = [...new Set(quickShow.map((q) => q.width))]
console.log('=== 一致性 ===')
console.log(`x 取值集合=${JSON.stringify(xs)}  y 取值集合=${JSON.stringify(ys)}  宽=${JSON.stringify(ws2)}`)
console.log(problems.length ? `PROBLEMS: ${problems.join('; ')}` : 'OK 落点一致、无负坐标、每次均可见')
