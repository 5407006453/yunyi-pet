const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const sharp = require('sharp')

const ROOT = 'G:\\梦幻商人计算器\\梦幻云驿阁桌宠'
const PORT = 9232
const USER_DATA = path.join(ROOT, 'tmp', `bug-clipboard-close-${new Date().toISOString().replace(/[:.]/g, '-')}`)
const OUT_DIR = path.join(ROOT, 'docs', '证据_第三方截图误触发_2026-11-28')
fs.mkdirSync(USER_DATA, { recursive: true })
fs.mkdirSync(OUT_DIR, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const logs = []

function assert(condition, message) {
  if (!condition) throw new Error(message)
  console.log(`PASS: ${message}`)
}

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return await res.json()
    } catch (err) {
      lastError = err
    }
    await sleep(300)
  }
  throw new Error(`CDP endpoint not ready: ${url}; ${lastError?.message || ''}`)
}

async function listTargets() {
  return waitForHttp(`http://127.0.0.1:${PORT}/json`)
}

async function waitTarget(predicate, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const targets = await listTargets().catch(() => [])
    const target = targets.find(predicate)
    if (target) return target
    await sleep(350)
  }
  throw new Error('等待 CDP target 超时')
}

async function waitTargetGone(predicate, timeoutMs = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const targets = await listTargets().catch(() => [])
    if (!targets.some(predicate)) return true
    await sleep(300)
  }
  return false
}

function createClient(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (!msg.id || !pending.has(msg.id)) return
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) reject(new Error(JSON.stringify(msg.error)))
    else resolve(msg.result)
  }
  return new Promise((resolve, reject) => {
    ws.onerror = reject
    ws.onopen = () => {
      const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
        const id = ++nextId
        pending.set(id, { resolve: resolveSend, reject: rejectSend })
        ws.send(JSON.stringify({ id, method, params }))
      })
      resolve({ ws, send })
    }
  })
}

async function evaluate(send, expression, awaitPromise = true) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true
  })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || JSON.stringify(result.exceptionDetails))
  }
  return result.result.value
}

async function waitFor(send, expression, timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await evaluate(send, expression)
    if (value) return value
    await sleep(300)
  }
  throw new Error(`等待条件超时: ${expression}`)
}

async function screenshot(send, fileName) {
  const result = await send('Page.captureScreenshot', { format: 'png' })
  const full = path.join(OUT_DIR, fileName)
  fs.writeFileSync(full, Buffer.from(result.data, 'base64'))
  console.log('saved', full)
}

async function dispatchKey(send, key, code, vk) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk
  })
}

const dispatchEscape = (send) => dispatchKey(send, 'Escape', 'Escape', 27)

async function quickState(send) {
  return evaluate(send, `(() => ({
    visibility: document.visibilityState,
    hasInput: Boolean(document.querySelector('.qe-input')),
    hasOcrPanel: Boolean(document.querySelector('.ocrPanel')),
    closeButtons: Array.from(document.querySelectorAll('.ocrPanelFoot button')).map((b) => b.textContent.trim())
  }))()`)
}

async function showQuick(petSend, quickSend) {
  await evaluate(quickSend, `window.petApi.quickCard(true, 'ok')`)
  await sleep(150)
  await evaluate(petSend, `window.petApi.openPendingCard()`)
  await sleep(850)
  await quickSend('Page.bringToFront')
  await sleep(350)
}

async function stageImage(quickSend, dataUrl, origin) {
  await evaluate(quickSend, `window.petApi.stageOcrImage(${JSON.stringify(dataUrl)}, ${JSON.stringify(origin)})`)
  await waitFor(quickSend, `Boolean(document.querySelector('.ocrPanel'))`, 20000)
  await waitFor(
    quickSend,
    `Array.from(document.querySelectorAll('.ocrPanelFoot button')).some((b) => b.textContent.includes('关闭结果'))`,
    40000
  )
  await sleep(500)
}

async function main() {
  const electronPath = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env: {
      ...process.env,
      YUNYI_USER_DATA: USER_DATA,
      QUICK_HIDE: 'min'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString()
    logs.push(text)
    process.stdout.write(`[electron] ${text}`)
  })
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString()
    logs.push(text)
    process.stderr.write(`[electron-err] ${text}`)
  })

  try {
    const onboardingTarget = await waitTarget((t) => t.type === 'page' && t.url.includes('#/onboarding'))
    const onboarding = await createClient(onboardingTarget.webSocketDebuggerUrl)
    await onboarding.send('Page.enable')
    await onboarding.send('Runtime.enable')
    await onboarding.send('Page.bringToFront')
    await sleep(1200)
    await evaluate(onboarding.send, `window.petApi.completeOnboarding({
      privacyAcceptedAt: new Date().toISOString(),
      loginSkipped: true,
      hotkey: { accelerator: 'Ctrl+Alt+M', testedAt: new Date().toISOString(), registered: false, skipped: true }
    }).then((result) => { window.__onboardingComplete = result }).catch((error) => { window.__onboardingError = String(error) })`, false)
    await waitTargetGone((t) => t.type === 'page' && t.url.includes('#/onboarding'))

    const quickTarget = await waitTarget((t) => t.type === 'page' && t.url.includes('#/quick'))
    const petTarget = await waitTarget((t) => t.type === 'page' && !t.url.includes('#/'))
    const quick = await createClient(quickTarget.webSocketDebuggerUrl)
    const pet = await createClient(petTarget.webSocketDebuggerUrl)
    await quick.send('Page.enable')
    await quick.send('Runtime.enable')
    await pet.send('Runtime.enable')

    const allLogs = () => logs.join('')
    assert(!/\[clipboard-ocr\] monitor on/.test(allLogs()), '后台剪贴板监听器不再启动')

    await showQuick(pet.send, quick.send)
    await evaluate(quick.send, `document.querySelector('.qe-input')?.focus()`)
    await sleep(200)

    const png = await sharp({
      create: { width: 160, height: 80, channels: 3, background: { r: 28, g: 78, b: 104 } }
    }).png().toBuffer()
    const pngBase64 = png.toString('base64')
    const dataUrl = `data:image/png;base64,${pngBase64}`

    // 1. 显式暂存剪贴板图片：OCR 面板必须出现，且有可见关闭按钮。
    await stageImage(quick.send, dataUrl, 'clipboard')
    const panelState = await quickState(quick.send)
    console.log('ocr panel state:', JSON.stringify(panelState))
    assert(panelState.hasOcrPanel === true, '显式剪贴板图片可打开 OCR 面板')
    assert(panelState.closeButtons.some((text) => text.includes('关闭结果') || text.includes('取消识别')), 'OCR 面板有显式关闭/取消按钮')
    await screenshot(quick.send, '01-ocr-panel-close-button.png')

    // 2. 鼠标点击“关闭结果”：只收 OCR 面板，速记窗仍在。
    await evaluate(quick.send, `(() => {
      const button = Array.from(document.querySelectorAll('.ocrPanelFoot button')).find((b) => b.textContent.includes('关闭结果'))
      if (!button) return false
      button.click()
      return true
    })()`)
    await waitFor(quick.send, `!document.querySelector('.ocrPanel')`, 5000)
    const panelClosed = await quickState(quick.send)
    assert(panelClosed.hasOcrPanel === false, '点击关闭结果后 OCR 面板消失')
    assert(panelClosed.visibility === 'visible' && panelClosed.hasInput, '关闭 OCR 面板后速记输入窗仍保留')

    // 3. OCR 面板打开时按 ESC：第一次只收面板，第二次才关窗。
    await stageImage(quick.send, dataUrl, 'clipboard')
    await dispatchEscape(quick.send)
    await waitFor(quick.send, `!document.querySelector('.ocrPanel')`, 5000)
    const firstEsc = await quickState(quick.send)
    assert(firstEsc.hasOcrPanel === false && firstEsc.visibility === 'visible', 'OCR 面板打开时第一次 ESC 只关闭面板')
    await dispatchEscape(quick.send)
    await sleep(700)
    const secondEsc = await quickState(quick.send)
    assert(secondEsc.visibility === 'hidden', 'OCR 面板关闭后第二次 ESC 关闭速记窗')

    // 4. 输入栏鼠标 × 可直接关窗。
    await showQuick(pet.send, quick.send)
    await sleep(200)
    await evaluate(quick.send, `document.querySelector('.qe-inputbar .qe-close')?.click()`)
    await sleep(700)
    const mouseClosed = await quickState(quick.send)
    assert(mouseClosed.visibility === 'hidden', '输入栏 × 按钮可关闭速记窗')

    // 5. 显式粘贴图片：合成 paste 事件必须走手动入口并打开 OCR 面板。
    await showQuick(pet.send, quick.send)
    await evaluate(quick.send, `(() => {
      const base64 = ${JSON.stringify(pngBase64)}
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const blob = new Blob([bytes], { type: 'image/png' })
      const file = new File([blob], 'manual-paste.png', { type: 'image/png' })
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(file)
      const input = document.querySelector('.qe-input')
      input.focus()
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dataTransfer }))
      return true
    })()`)
    await waitFor(quick.send, `Boolean(document.querySelector('.ocrPanel'))`, 20000)
    await sleep(500)
    await screenshot(quick.send, '02-manual-paste-panel.png')
    const pasteState = await quickState(quick.send)
    assert(pasteState.hasOcrPanel === true, '显式粘贴图片可打开 OCR 面板')
    await evaluate(quick.send, `(() => {
      const button = Array.from(document.querySelectorAll('.ocrPanelFoot button')).find((b) => b.textContent.includes('关闭结果'))
      button?.click()
      return true
    })()`)
    await sleep(300)
    await evaluate(quick.send, `window.petApi.quickClose()`)
    await sleep(300)

    assert(/\[quick\] hide begin mode=min soft=false/.test(allLogs()), '主进程记录输入态硬关闭')
    fs.writeFileSync(path.join(OUT_DIR, 'electron-stdout.log'), allLogs(), 'utf8')
    console.log('CLIPBOARD_CLOSE_REGRESSION_PASSED')
  } finally {
    try {
      fs.writeFileSync(path.join(OUT_DIR, 'electron-stdout.log'), logs.join(''), 'utf8')
    } catch {}
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
