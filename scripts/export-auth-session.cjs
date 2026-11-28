/**
 * 导出当前 staging 登录态（只落到本地临时文件，终端不打印 token 明文）。
 * 用途：把同一账号的 session 注入 dev 网页（localStorage），避免在报告里出现密码。
 * 用法：node_modules\electron\dist\electron.exe scripts\export-auth-session.cjs
 */
const { app, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const USER_DATA = 'C:\\Users\\GIGABYTE\\AppData\\Roaming\\yunyi-pet'
const MAGIC = 'YUNYIAUTH1'
const OUT = path.join(USER_DATA, '.session-export.json')

app.setPath('userData', USER_DATA)

app.whenReady().then(() => {
  const p = path.join(USER_DATA, 'web-auth.bin')
  const raw = fs.readFileSync(p)
  const head = raw.subarray(0, MAGIC.length).toString('latin1')
  let plain
  if (head === MAGIC) {
    const payload = raw.subarray(MAGIC.length + 4)
    plain = safeStorage.decryptString(payload)
  } else {
    plain = safeStorage.decryptString(raw)
  }
  const parsed = JSON.parse(plain)
  fs.writeFileSync(OUT, JSON.stringify(parsed, null, 2), 'utf8')
  console.log('top-level keys =', Object.keys(parsed))
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === 'string') console.log(`  ${k}: len=${v.length} head=${v.slice(0, 6)}…`)
    else console.log(`  ${k}: ${typeof v}`)
  }
  if (parsed.session && typeof parsed.session === 'object') {
    console.log('session keys =', Object.keys(parsed.session))
    for (const [k, v] of Object.entries(parsed.session)) {
      console.log(`  session.${k}: ${typeof v === 'string' ? 'len=' + v.length : typeof v}`)
    }
  }
  console.log('exported ->', OUT)
  app.quit()
})
