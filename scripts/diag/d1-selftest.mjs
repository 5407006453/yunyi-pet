/**
 * D1 自检脚本：通过 Electron 远程调试端口驱动真实渲染进程，
 * 走一遍「渲染进程 → preload → IPC → WASM SQLite 落盘」的完整链路。
 *
 * 用法（先以 --remote-debugging-port=9222 启动应用）：
 *   node scripts\diag\d1-selftest.mjs write   # 写入 d1_test_key
 *   node scripts\diag\d1-selftest.mjs read    # 读回 d1_test_key
 */

const PORT = process.env.CDP_PORT ?? '9222'
const mode = process.argv[2] ?? 'read'

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) {
  console.error('没有找到页面目标，应用可能未启动')
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

const expression =
  mode === 'write'
    ? `window.petApi.setSetting('d1_test_key', 'D1-PASS-${Date.now()}')`
    : `window.petApi.getSetting('d1_test_key')`

const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP 超时')), 10000)
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data))
    if (msg.id === 1) {
      clearTimeout(timer)
      resolve(msg)
    }
  })
  ws.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true }
    })
  )
})

ws.close()

const value = reply?.result?.result?.value
const error = reply?.result?.exceptionDetails?.text
if (error) {
  console.error('调用失败：', error)
  process.exit(2)
}
console.log(`${mode} → ${JSON.stringify(value)}`)
