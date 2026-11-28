const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const ROOT = 'G:\\梦幻商人计算器\\梦幻云驿阁桌宠'
const PORT = 9231
const USER_DATA = path.join(ROOT, 'tmp', `bug-quick-esc-${new Date().toISOString().replace(/[:.]/g, '-')}`)
const OUT_DIR = path.join(ROOT, 'tmp', 'quick-esc-regression')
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
const dispatchEnter = (send) => dispatchKey(send, 'Enter', 'Enter', 13)

async function quickState(send) {
  return evaluate(send, `(() => ({
    visibility: document.visibilityState,
    hasInput: Boolean(document.querySelector('.qe-input')),
    hasCard: Boolean(document.querySelector('.qeCard')),
    hint: document.querySelector('.qe-compactHint')?.textContent?.trim() || null,
    roleInput: Boolean(document.querySelector('.roleAddInput'))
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
    const onboardingTarget = await waitTarget(
      (t) => t.type === 'page' && t.url.includes('#/onboarding')
    )
    const onboarding = await createClient(onboardingTarget.webSocketDebuggerUrl)
    await onboarding.send('Page.enable')
    await onboarding.send('Runtime.enable')
    await onboarding.send('Page.bringToFront')
    await sleep(1200)

    // 引导完成会立即关闭当前 target；这里不等待 CDP Promise 回包，避免窗口关闭打断响应。
    await evaluate(onboarding.send, `window.petApi.completeOnboarding({
      privacyAcceptedAt: new Date().toISOString(),
      loginSkipped: true,
      hotkey: {
        accelerator: 'Ctrl+Alt+M',
        testedAt: new Date().toISOString(),
        registered: false,
        skipped: true
      }
    }).then((result) => { window.__onboardingComplete = result }).catch((error) => { window.__onboardingError = String(error) })`, false)
    await waitTargetGone((t) => t.type === 'page' && t.url.includes('#/onboarding'))
    console.log('onboarding target closed')

    const quickTarget = await waitTarget((t) => t.type === 'page' && t.url.includes('#/quick'))
    const petTarget = await waitTarget((t) => t.type === 'page' && !t.url.includes('#/'))
    const quick = await createClient(quickTarget.webSocketDebuggerUrl)
    const pet = await createClient(petTarget.webSocketDebuggerUrl)
    await quick.send('Page.enable')
    await quick.send('Runtime.enable')
    await pet.send('Runtime.enable')

    // 1. 输入态：焦点在输入框，ESC 硬关闭并清掉确认卡。
    await showQuick(pet.send, quick.send)
    await evaluate(quick.send, `document.querySelector('.qe-input')?.focus()`)
    await sleep(150)
    await screenshot(quick.send, '00-input-before-esc.png')
    await dispatchEscape(quick.send)
    await sleep(750)
    const inputClosed = await quickState(quick.send)
    console.log('input ESC state:', JSON.stringify(inputClosed))
    assert(inputClosed.visibility === 'hidden', '输入态按 ESC 后速记窗隐藏')
    assert(inputClosed.hasCard === false, '输入态 ESC 硬关闭，不保留确认卡')

    // 2. 确认态：焦点在“取消”按钮上，ESC 必须软收起并保留卡片。
    await showQuick(pet.send, quick.send)
    await evaluate(quick.send, `document.querySelector('.qe-input')?.focus()`)
    await sleep(120)
    await dispatchEnter(quick.send)
    await sleep(750)
    const confirmShown = await quickState(quick.send)
    console.log('confirm state:', JSON.stringify(confirmShown))
    assert(confirmShown.hasCard === true, '空输入回车可进入确认卡用于回归')
    assert(/Esc 收起/.test(confirmShown.hint || ''), '确认卡提示 ESC 收起留卡')
    await evaluate(quick.send, `document.querySelector('.qeCard button.ghost')?.focus()`)
    await sleep(150)
    await screenshot(quick.send, '01-confirm-focus-cancel-before-esc.png')
    await dispatchEscape(quick.send)
    await sleep(750)
    const softHidden = await quickState(quick.send)
    console.log('confirm ESC state:', JSON.stringify(softHidden))
    assert(softHidden.visibility === 'hidden', '确认卡按钮焦点下按 ESC 后窗口隐藏')
    assert(softHidden.hasCard === true, '确认态 ESC 软收起，确认卡仍保留')

    // 3. 点灵宠待确认气泡：软收起的卡片可重新打开。
    await showQuick(pet.send, quick.send)
    await sleep(500)
    const reopened = await quickState(quick.send)
    console.log('reopen state:', JSON.stringify(reopened))
    assert(reopened.visibility === 'visible', '软收起后可通过待确认气泡重新打开')
    assert(reopened.hasCard === true, '重开后确认卡仍在')
    await screenshot(quick.send, '02-soft-card-reopened.png')

    // 4. 新增角色输入框：ESC 只取消本地输入，不能连带关闭整个速记窗。
    await evaluate(quick.send, `document.querySelector('.qeCard button.chip.roleAddBtn')?.click()`)
    await sleep(350)
    const roleOpen = await quickState(quick.send)
    assert(roleOpen.roleInput === true, '新增角色输入框可打开')
    await dispatchEscape(quick.send)
    await sleep(300)
    const roleClosed = await quickState(quick.send)
    console.log('role input ESC state:', JSON.stringify(roleClosed))
    assert(roleClosed.roleInput === false, '角色输入框 ESC 只关闭角色输入态')
    assert(roleClosed.hasCard === true, '角色输入框 ESC 不关闭确认卡')
    assert(roleClosed.visibility === 'visible', '角色输入框 ESC 不隐藏速记窗')

    const allLogs = logs.join('')
    assert(/\[quick\] hide begin mode=min soft=false/.test(allLogs), '主进程记录输入态 hard close')
    assert(/\[quick\] hide begin mode=min soft=true/.test(allLogs), '主进程记录确认态 soft hide')

    await evaluate(quick.send, `window.petApi.quickClose()`)
    await sleep(300)
    console.log('QUICK_ESC_REGRESSION_PASSED')
  } finally {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      child.kill()
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
