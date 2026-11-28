/** 任务2 证据表：确认卡数字框防御（期望 → 实际） */
const PORT = process.env.CDP_PORT ?? '9222'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && String(t.url).includes('#/quick'))
if (!page) {
  console.log('NO_QUICK_PAGE')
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
    const timer = setTimeout(() => reject(new Error('CDP timeout ' + method)), 15000)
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
  return r?.result?.result?.value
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
  if (document.querySelector('.card')) {
    document.querySelector('.card button.qeReset, .card .cardCancel')?.click();
  }
  setVal(box, '卖 3个 高级金柳露 45万 整单');
  box.focus();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await sleep(700);
  const money = byPh('只收数字');
  const qty = byPh('几个');
  const cost = byPh('必填，不填 0');
  const fee = byPh('必填，如 3');
  if (!money) return { err: 'NO_MONEY_FIELD', phs: [...document.querySelectorAll('.card input')].map((i) => i.placeholder) };
  const rows = [];
  const cases = [
    [money, '金额', '-5', '5'],
    [money, '金额', 'abc', ''],
    [money, '金额', '1.234', '1.23'],
    [money, '金额', '28万', '280000'],
    [money, '金额', '12,000', '12000'],
    [money, '金额', '0.5亿', '50000000'],
    [qty, '数量', '3.7', '3'],
    [qty, '数量', '-2个', '2'],
    [cost, '成本', '-30万', '300000'],
    [cost, '成本', '4.5万', '45000'],
    [fee, '费率', '150', '100'],
    [fee, '费率', '2.55', '2.55'],
    [fee, '费率', '-3', '3'],
    [fee, '费率', '3%', '3']
  ];
  for (const [el, name, input, want] of cases) {
    setVal(el, input);
    await sleep(120);
    rows.push({ name, input, want, got: el.value });
  }
  return { rows };
})()
`

const res = await evaluate(script)
ws.close()

if (!res?.rows) {
  console.log('取值失败：' + JSON.stringify(res))
  process.exit(1)
}

const pad = (s, n, right = false) => {
  const w = [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 127 ? 2 : 1), 0)
  const fill = ' '.repeat(Math.max(0, n - w))
  return right ? fill + s : s + fill
}

console.log('')
console.log('=== 云驿灵宠 · 确认卡数字框「底层防御」实测 ===')
console.log(pad('字段', 8) + pad('你敲进去', 12) + pad('框里实际得到', 16) + '结论')
console.log('-'.repeat(52))
let pass = 0
for (const r of res.rows) {
  const ok = r.got === r.want
  if (ok) pass += 1
  console.log(pad(r.name, 8) + pad(r.input, 12) + pad(JSON.stringify(r.got), 16) + (ok ? 'PASS' : 'FAIL 期望 ' + JSON.stringify(r.want)))
}
console.log('-'.repeat(52))
console.log(`合计 ${pass}/${res.rows.length} 通过：负数/字母/符号进不来，小数最多两位，费率封顶 100`)
