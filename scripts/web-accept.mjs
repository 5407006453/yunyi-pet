/**
 * P0-D5 Realtime 验收 · CDP 驱动脚本（不改页面代码，全部通过 CDP 操作独立浏览器实例）。
 *
 * 用法：
 *   node scripts/web-accept.mjs targets
 *   node scripts/web-accept.mjs inject                 # 用 refresh token 恢复同一会话（不输入密码）
 *   node scripts/web-accept.mjs goto-ledger            # 切到「收益统计 → 全量流水台账」并滚到位
 *   node scripts/web-accept.mjs diag                   # 读 window.__rtDiag
 *   node scripts/web-accept.mjs shot <文件名>           # 截图到 04_验收截图
 *   node scripts/web-accept.mjs watch --ms 12000 --dir <目录> --interval 300   # 连拍 + 采样，证明没刷新
 *   node scripts/web-accept.mjs record <品名>           # 通过桌宠 CDP（9222）记一笔
 *   node scripts/web-accept.mjs outbox                  # 桌宠 outbox 统计
 *   node scripts/web-accept.mjs loads                   # 页面 reload 次数（证明全程没刷新）
 */
import fs from 'node:fs'
import path from 'node:path'

const EDGE_PORT = 9333
const PET_PORT = 9222
const MATCH = 'localhost:8001'
const SHOT_DIR = 'G:\\梦幻商人计算器\\协作出入库\\04_验收截图'
const SESSION_FILE = path.join(process.env.APPDATA || '', 'yunyi-pet', '.session-export.json')
const ANON_KEY = process.env.YUNYI_WEB_SUPABASE_ANON_KEY || process.env.SB_ANON
if (!ANON_KEY) throw new Error('缺少 YUNYI_WEB_SUPABASE_ANON_KEY（或 SB_ANON）环境变量')

const args = process.argv.slice(2)
const cmd = args[0]

function parseFlags(list) {
  const out = {}
  for (let i = 0; i < list.length; i++) {
    if (list[i].startsWith('--')) {
      out[list[i].slice(2)] = list[i + 1]
      i++
    }
  }
  return out
}
const flags = parseFlags(args)

async function pickTarget(port, match, types = ['page']) {
  const res = await fetch(`http://127.0.0.1:${port}/json`)
  const list = await res.json()
  const cands = list.filter((t) => types.includes(t.type) && (!match || (t.url || '').includes(match)))
  if (!cands.length) throw new Error(`no target on ${port} matching ${match}; have=${list.map((t) => t.type + ':' + t.url).join(' | ')}`)
  return cands[0]
}

class Rpc {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg)
        this.pending.delete(msg.id)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)))
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
}

async function connect(port, match) {
  const t = await pickTarget(port, match)
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res)
    ws.addEventListener('error', rej)
  })
  return { rpc: new Rpc(ws), target: t, close: () => ws.close() }
}

async function evalJs(rpc, expression) {
  const r = await rpc.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error('JS 异常：' + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails))
  return r.result?.value
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const api = {
  async targets() {
    for (const p of [EDGE_PORT, PET_PORT]) {
      const res = await fetch(`http://127.0.0.1:${p}/json`)
      const list = await res.json()
      console.log(`--- ${p} ---`)
      for (const t of list) console.log(t.type, '|', t.title, '|', t.url)
    }
  },

  async inject() {
    const store = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
    const ref = store.projectRef
    const userRes = await fetch(`https://${ref}.supabase.co/auth/v1/user`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${store.accessToken}` },
    })
    const user = await userRes.json()
    if (!user?.id) throw new Error('拿不到 user：' + JSON.stringify(user))
    const session = {
      access_token: store.accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(store.expiresAt / 1000),
      refresh_token: store.refreshToken,
      user,
    }
    const c = await connect(EDGE_PORT, MATCH)
    await evalJs(c.rpc, `localStorage.setItem('sb-${ref}-auth-token', ${JSON.stringify(JSON.stringify(session))}); 'ok'`)
    await c.rpc.send('Page.reload', { ignoreCache: false })
    c.close()
    await sleep(6000)
    const c2 = await connect(EDGE_PORT, MATCH)
    const info = await evalJs(c2.rpc, `JSON.stringify({url:location.href, keys:Object.keys(localStorage), loggedKeys:Object.keys(localStorage).filter(k=>k.startsWith('sb-'))})`)
    c2.close()
    console.log('after reload:', info)
    // 把 reload 计数基线写下来
    fs.writeFileSync(path.join(SHOT_DIR, '.loads-baseline.json'), JSON.stringify({ at: Date.now() }), 'utf8')
  },

  async 'goto-ledger'() {
    const c = await connect(EDGE_PORT, MATCH)
    const r1 = await evalJs(
      c.rpc,
      `(() => {
        const tabs = [...document.querySelectorAll('[role="tab"]')].map(e => e.textContent.trim());
        const target = [...document.querySelectorAll('[role="tab"]')].find(e => /收益统计|梦幻币交易/.test(e.textContent));
        if (target) target.click();
        return JSON.stringify({ tabs, clicked: target ? target.textContent.trim() : null });
      })()`,
    )
    console.log('tab click:', r1)
    await sleep(1500)
    const r2 = await evalJs(
      c.rpc,
      `(() => {
        const sub = [...document.querySelectorAll('[role="tab"]')].filter(e => /全量|台账|流水/.test(e.textContent));
        const info = { subTabs: sub.map(e => e.textContent.trim()) };
        const first = sub.find(e => /台账|流水/.test(e.textContent));
        if (first) { first.click(); info.clickedSub = first.textContent.trim(); }
        return JSON.stringify(info);
      })()`,
    )
    console.log('sub tab:', r2)
    await sleep(1200)
    const r3 = await evalJs(
      c.rpc,
      `(() => {
        const el = document.getElementById('trade-ledger-full');
        if (el) el.scrollIntoView({ block: 'center' });
        const diag = document.querySelector('.font-mono');
        return JSON.stringify({ hasLedger: !!el, ledgerRowsText: el ? el.innerText.slice(0, 200) : null });
      })()`,
    )
    console.log('ledger:', r3)
    c.close()
  },

  async eval() {
    const expr = args[1]
    const c = await connect(EDGE_PORT, MATCH)
    const r = await evalJs(c.rpc, expr)
    console.log(typeof r === 'string' ? r : JSON.stringify(r))
    c.close()
  },

  async 'hard-reload'() {
    const c = await connect(EDGE_PORT, MATCH)
    await c.rpc.send('Page.reload', { ignoreCache: true })
    c.close()
    await sleep(6000)
    const c2 = await connect(EDGE_PORT, MATCH)
    const info = await evalJs(c2.rpc, `JSON.stringify({url:location.href, head:document.body.innerText.slice(0,160)})`)
    console.log('hard reload ->', info)
    c2.close()
  },

  async nav() {
    const url = args[1]
    const c = await connect(EDGE_PORT, MATCH)
    await c.rpc.send('Page.navigate', { url })
    c.close()
    await sleep(4000)
    const c2 = await connect(EDGE_PORT, MATCH)
    const info = await evalJs(c2.rpc, `JSON.stringify({url:location.href, head:document.body.innerText.slice(0,200)})`)
    console.log('nav ->', info)
    c2.close()
  },

  async diag() {
    const c = await connect(EDGE_PORT, MATCH)
    const r = await evalJs(c.rpc, `JSON.stringify(window.__rtDiag ?? null)`)
    const ledger = await evalJs(
      c.rpc,
      `(() => { const el = document.getElementById('trade-ledger-full'); return el ? el.innerText.slice(0, 300) : null })()`,
    )
    console.log('__rtDiag =', r)
    console.log('ledger head =', ledger)
    c.close()
  },

  async shot() {
    const name = args[1] || 'shot'
    const c = await connect(EDGE_PORT, MATCH)
    const r = await c.rpc.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    const out = path.join(SHOT_DIR, name.endsWith('.png') ? name : name + '.png')
    fs.writeFileSync(out, Buffer.from(r.data, 'base64'))
    c.close()
    console.log('saved', out)
  },

  async watch() {
    const ms = Number(flags.ms ?? 12000)
    const dir = flags.dir
    const interval = Number(flags.interval ?? 300)
    if (!dir) throw new Error('watch 需要 --dir')
    fs.mkdirSync(dir, { recursive: true })
    const c = await connect(EDGE_PORT, MATCH)
    // 统计页面加载次数：每次 load 会触发 Page.loadEventFired，我们订阅并计数
    let loads = 0
    c.rpc.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.method === 'Page.loadEventFired') loads++
    })
    await c.rpc.send('Page.enable')
    const t0 = Date.now()
    const samples = []
    let i = 0
    while (Date.now() - t0 < ms) {
      const diag = await evalJs(c.rpc, `JSON.stringify(window.__rtDiag ?? null)`)
      const ledgerHas = await evalJs(
        c.rpc,
        `(() => {
          const el = document.getElementById('trade-ledger-full');
          if (!el) return 'no-ledger';
          const names = ['RT验证2-1125','RT验证-1125','RT断网-1125'];
          const hit = names.filter(n => el.innerText.includes(n));
          return JSON.stringify({ hit, url: location.href, textLen: el.innerText.length });
        })()`,
      )
      const r = await c.rpc.send('Page.captureScreenshot', { format: 'jpeg', quality: 60, captureBeyondViewport: false })
      const f = `f${String(i).padStart(3, '0')}-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`
      fs.writeFileSync(path.join(dir, f), Buffer.from(r.data, 'base64'))
      samples.push({ i, at: new Date().toISOString(), ms: Date.now() - t0, diag: JSON.parse(diag), ledger: JSON.parse(ledgerHas), file: f })
      i++
      await sleep(interval)
    }
    fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify({ interval, total: i, loads, samples }, null, 2), 'utf8')
    console.log('watch done. frames =', i, 'pageLoads =', loads)
    const firstHit = samples.find((s) => s.ledger?.hit?.length)
    console.log('first frame with item =', firstHit ? JSON.stringify(firstHit) : 'none')
    c.close()
  },

  async record() {
    const name = args[1] || 'RT验证-1125'
    const serverType = flags.server ?? 'time'
    const channel = flags.channel ?? '验收'
    const pet = await connect(PET_PORT, '')
    const expr = `(async () => {
      const r = await window.petApi.addTrade({
        serverType: ${JSON.stringify(serverType)},
        side: 'buy',
        itemName: ${JSON.stringify(name)},
        itemAttrs: {},
        priceBasis: 'unit',
        unitPrice: 100,
        totalPrice: 100,
        quantity: 1,
        cost: 0,
        feeRate: 0,
        channel: ${JSON.stringify(channel)},
        raw: 'P0-D5 Realtime 验收记录（脚本注入）',
        draftToken: 'rt-${Date.now()}'
      });
      return JSON.stringify(r);
    })()`
    const r = await evalJs(pet.rpc, expr)
    console.log('addTrade ->', r)
    pet.close()
  },

  async outbox() {
    const pet = await connect(PET_PORT, '')
    const stats = await evalJs(pet.rpc, `(async () => JSON.stringify(await window.petApi.getOutboxStats()))()`)
    const auth = await evalJs(pet.rpc, `(async () => JSON.stringify(await window.petApi.getWebAuthStatus()))()`)
    console.log('outbox =', stats)
    console.log('auth =', auth)
    pet.close()
  },

  async loads() {
    const c = await connect(EDGE_PORT, MATCH)
    let n = 0
    c.rpc.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.method === 'Page.loadEventFired') n++
    })
    await c.rpc.send('Page.enable')
    // 用 Performance API 读导航次数：只有 reload/navigate 才会增加
    const nav = await evalJs(
      c.rpc,
      `JSON.stringify({ navEntries: performance.getEntriesByType('navigation').map(e=>e.type), now: new Date().toISOString() })`,
    )
    await sleep(1500)
    console.log('nav =', nav, 'newLoadEvents(in 1.5s) =', n)
    c.close()
  },
}

if (!api[cmd]) {
  console.error('unknown command:', cmd)
  process.exit(1)
}
await api[cmd]()
process.exit(0)
