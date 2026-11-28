#!/usr/bin/env node
/**
 * 通过 Chrome DevTools Protocol 在**真实运行的桌宠渲染进程**里执行一段 JS。
 * 用途：P0-D4 验收 —— 模拟"快速双击确认"，真正走 preload → IPC → 主进程事务这条链路，
 * 而不是在数据库外面伪造两行数据。
 *
 * 前置：桌宠以 `electron.exe . --remote-debugging-port=9222` 启动。
 *
 * 用法：
 *   node scripts/e2e-cdp-eval.mjs --list
 *   node scripts/e2e-cdp-eval.mjs --expr "JSON.stringify(await window.petApi.getOutboxStats())"
 */

const PORT = Number(process.env.CDP_PORT || 9222)
const argv = process.argv.slice(2)

async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json`)
  if (!res.ok) throw new Error(`/json 返回 ${res.status}`)
  return res.json()
}

async function evalInPage(expression, targetId) {
  const targets = await listTargets()
  const page =
    (targetId && targets.find((t) => t.id === targetId)) ||
    targets.find((t) => t.type === 'page' && /yunyi-pet|index\.html/i.test(decodeURIComponent(t.url))) ||
    targets.find((t) => t.type === 'page')
  if (!page) throw new Error('没有可用的页面 target')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true })
  })

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP 执行超时（8s）')), 8000)
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id !== 1) return
      clearTimeout(timer)
      resolve(msg.result)
    })
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true, userGesture: false }
      })
    )
  })
  ws.close()
  return { page, result }
}

if (argv.includes('--list')) {
  const targets = await listTargets()
  for (const t of targets) console.log(`${t.type}\t${t.id}\t${decodeURIComponent(t.url)}`)
  process.exit(0)
}

const exprIdx = argv.indexOf('--expr')
const expression = exprIdx >= 0 ? argv[exprIdx + 1] : ''
if (!expression) {
  console.error('缺少 --expr "<js>"')
  process.exit(1)
}

const { page, result } = await evalInPage(expression, process.env.CDP_TARGET_ID)
console.log(`target = ${page.type} ${decodeURIComponent(page.url)}`)
if (result.exceptionDetails) {
  console.error('页面抛异常：')
  console.error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  process.exit(1)
}
const value = result.result?.value
console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
