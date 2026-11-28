/**
 * 诊断：web-auth.bin 为什么解不开？
 * 用真实 Electron 主进程跑 safeStorage，逐个尝试 userData 下的凭证文件，
 * 区分三种情况：
 *   A. 密钥可用 + 能解密        → 文件本身没坏，之前是"读到别的项目的文件"或业务判断问题
 *   B. 密钥可用 + 解密失败      → 密文损坏（半截写入 / 被别的密钥加密）
 *   C. 密钥不可用               → 系统凭据服务问题（此时绝不该隔离文件）
 *
 * 用法：node_modules\electron\dist\electron.exe scripts\diag-safe-storage.cjs
 * 输出里不含 token 明文（只打印长度与前缀标记）。
 */
const { app, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const USER_DATA = 'C:\\Users\\GIGABYTE\\AppData\\Roaming\\yunyi-pet'
const MAGIC = 'YUNYIAUTH1'

app.setPath('userData', USER_DATA)

app.whenReady().then(() => {
  console.log('userData            =', app.getPath('userData'))
  let available = false
  try {
    available = safeStorage.isEncryptionAvailable()
  } catch (err) {
    console.log('isEncryptionAvailable threw:', err.message)
  }
  console.log('isEncryptionAvailable =', available)
  try {
    console.log('storageBackend      =', safeStorage.getSelectedStorageBackend?.() ?? '(n/a)')
  } catch (err) {
    console.log('getSelectedStorageBackend threw:', err.message)
  }

  const files = fs.readdirSync(USER_DATA).filter((n) => n.startsWith('web-auth.bin'))
  for (const name of files) {
    const p = path.join(USER_DATA, name)
    const raw = fs.readFileSync(p)
    const head = raw.subarray(0, MAGIC.length).toString('latin1')
    console.log(`\n--- ${name} (${raw.length} bytes) magic=${JSON.stringify(head) === `"${MAGIC}"` ? MAGIC : head}`)
    if (head === MAGIC) {
      const declared = raw.readUInt32LE(MAGIC.length)
      const payload = raw.subarray(MAGIC.length + 4)
      console.log(`    信封声明长度=${declared} 实际=${payload.length} ${declared === payload.length ? '(一致)' : '(不一致=半截写入)'}`)
      try {
        const plain = safeStorage.decryptString(payload)
        const parsed = JSON.parse(plain)
        console.log(`    信封内解密 OK：email=${parsed.email} projectRef=${parsed.projectRef} userLen=${String(parsed.userId || '').length}`)
      } catch (err) {
        console.log(`    信封内解密失败：${err.message}`)
      }
    } else {
      try {
        const plain = safeStorage.decryptString(raw)
        const parsed = JSON.parse(plain)
        console.log(`    裸密文解密 OK：email=${parsed.email} projectRef=${parsed.projectRef}`)
      } catch (err) {
        console.log(`    裸密文解密失败：${err.message}`)
      }
    }
  }
  // 自检：当前进程能加密+解密一轮，证明密钥链路本身是通的
  try {
    const probe = `yunyi-probe-${Date.now()}`
    const enc = safeStorage.encryptString(probe)
    const dec = safeStorage.decryptString(enc)
    console.log(`\n自检 encrypt/decrypt round-trip = ${dec === probe ? 'PASS' : 'FAIL'} (cipher=${enc.length}B)`)
  } catch (err) {
    console.log('\n自检 encrypt/decrypt 失败：', err.message)
  }
  app.quit()
})
