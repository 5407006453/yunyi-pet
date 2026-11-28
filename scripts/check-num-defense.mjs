/** 任务2 证据：确认卡四个数字框的底层防御（负数/字母/符号/两位小数/万/千分位） */
const PORT = process.env.CDP_PORT ?? '9222'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && String(t.url).includes('#/quick'))
if (!page) {
  console.log('NO_QUICK_PAGE ' + list.map((t) => t.url).join(' | '))
  process.exit(2)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

let seq = 1
function send(method, params) {
  const id = seq++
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

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  const res = r?.result?.result
  if (res?.subtype === 'error') throw new Error(JSON.stringify(res))
  return res?.value
}

const script = String.raw`
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const setVal = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    d.set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const byPh = (part) => [...document.querySelectorAll('.card input')].find((i) => i.placeholder.includes(part));

  const box = document.querySelector('.qeInput') || document.querySelector('input');
  setVal(box, '卖 3个 高级金柳露 45万 整单');
  box.focus();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await sleep(600);

  const money = byPh('只收数字');
  const qty = byPh('几个');
  const cost = byPh('必填，不填 0');
  const fee = byPh('必填，如 3');
  if (!money || !qty || !cost || !fee) {
    return { err: 'FIELD_NOT_FOUND', phs: [...document.querySelectorAll('.card input')].map((i) => i.placeholder) };
  }

  const out = {};
  for (const probe of ['-5', 'abc', '1.234', '28万', '12,000', '￥8万', '0.5亿']) {
    setVal(money, probe);
    await sleep(120);
    out['金额 ← ' + probe] = money.value;
  }
  setVal(qty, '3.7');
  await sleep(120);
  out['数量 ← 3.7'] = qty.value;
  setVal(qty, '-2个');
  await sleep(120);
  out['数量 ← -2个'] = qty.value;
  for (const probe of ['-30万', '40万', '4.5万']) {
    setVal(cost, probe);
    await sleep(120);
    out['成本 ← ' + probe] = cost.value;
  }
  for (const probe of ['-3', '150', '2.55', '3%']) {
    setVal(fee, probe);
    await sleep(120);
    out['费率 ← ' + probe] = fee.value;
  }
  setVal(fee, '2');
  await sleep(150);

  return {
    probes: out,
    buttons: [...document.querySelectorAll('.card button')].map((b) => b.textContent.trim() + (b.disabled ? '(灰)' : '')),
    hint: [...document.querySelectorAll('.card .hint')].map((h) => h.textContent.trim())
  };
})()
`

console.log(JSON.stringify(await evaluate(script), null, 2))
ws.close()
