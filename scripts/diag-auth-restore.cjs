/**
 * 恢复被误隔离的登录凭证（一次性工具）。
 *
 * 事实：web-auth.bin.corrupt-* 里的密文**完全可用**（safeStorage 解密成功，
 * email=hybh@qq.com，projectRef=vjrzmbqyeiywttelurtj）。它被隔离不是文件坏了，
 * 而是旧代码把"凭证属于别的项目"也当成"不可读"，日志文案还误导成"已损坏"。
 *
 * 本脚本：把旧裸密文解出来 → 用新的信封格式（YUNYIAUTH1 + 长度 + 密文）原子写回 web-auth.bin，
 * 顺便打印过期时间，判断是否需要 refresh。
 *
 * 用法：electron.exe scripts\diag-auth-restore.cjs [--dry]
 */
const { app, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const USER_DATA = 'C:\\Users\\GIGABYTE\\AppData\\Roaming\\yunyi-pet'
const MAGIC = 'YUNYIAUTH1'
const EXPECTED_REF = 'vjrzmbqyeiywttelurtj'
const DRY = process.argv.includes('--dry')

app.setPath('userData', USER_DATA)

function wrap(cipher) {
  const len = Buffer.alloc(4)
  len.writeUInt32LE(cipher.length, 0)
  return Buffer.concat([Buffer.from(MAGIC, 'latin1'), len, cipher])
}

app.whenReady().then(() => {
  const dir = app.getPath('userData')
  const main = path.join(dir, 'web-auth.bin')
  const cands = fs
    .readdirSync(dir)
    .filter((n) => n.startsWith('web-auth.bin.corrupt-'))
    .map((n) => path.join(dir, n))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)

  if (!cands.length) {
    console.log('没有待恢复的 corrupt 文件')
    app.quit()
    return
  }
  const src = cands[0]
  const raw = fs.readFileSync(src)
  let plain
  try {
    plain = safeStorage.decryptString(raw)
  } catch (err) {
    console.log('解密失败，放弃恢复：', err.message)
    app.quit()
    return
  }
  const parsed = JSON.parse(plain)
  console.log(`来源文件      = ${path.basename(src)} (${raw.length}B)`)
  console.log(`email        = ${parsed.email}`)
  console.log(`projectRef   = ${parsed.projectRef} ${parsed.projectRef === EXPECTED_REF ? '(= 当前预发，可用)' : '(≠ 当前预发)'}`)
  const expiresAt = Number(parsed.expiresAt)
  const leftMs = expiresAt - Date.now()
  console.log(`expiresAt    = ${new Date(expiresAt).toISOString()} (${leftMs > 0 ? `剩余 ${Math.round(leftMs / 60000)} 分钟` : '已过期，需要 refresh'})`)
  console.log(`userId 长度   = ${String(parsed.userId || '').length}`)

  if (parsed.projectRef !== EXPECTED_REF) {
    console.log('项目不匹配，本脚本不改写（避免把别的环境凭证塞回来）')
    app.quit()
    return
  }
  if (DRY) {
    console.log('\n[dry] 不写盘')
    app.quit()
    return
  }

  const cipher = safeStorage.encryptString(plain)
  const data = wrap(cipher)
  if (fs.existsSync(main)) fs.copyFileSync(main, `${main}.bak-${Date.now()}`)
  const tmp = `${main}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  fs.writeSync(fd, data)
  fs.fsyncSync(fd)
  fs.closeSync(fd)
  fs.renameSync(tmp, main)
  console.log(`\n已恢复：${main} (${data.length}B, 信封格式 v1)`)
  // 回读校验
  const back = fs.readFileSync(main)
  const declared = back.readUInt32LE(MAGIC.length)
  const payload = back.subarray(MAGIC.length + 4)
  const ok = back.subarray(0, MAGIC.length).toString('latin1') === MAGIC && declared === payload.length
  let roundtrip = 'FAIL'
  try {
    roundtrip = JSON.parse(safeStorage.decryptString(payload)).email === parsed.email ? 'PASS' : 'FAIL'
  } catch (err) {
    roundtrip = `FAIL(${err.message})`
  }
  console.log(`回读校验：magic+长度=${ok ? 'OK' : 'BAD'} 解密回环=${roundtrip}`)
  app.quit()
})
