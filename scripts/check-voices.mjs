/**
 * 语音自检：台词清单要求的文件，哪些已经放进来了、哪些还缺。
 *
 * 用法：node scripts/check-voices.mjs
 * 规则：文件名即契约（见 docs/语音台词清单_2026-11-26.md），支持 wav/mp3/ogg。
 * 缺的不阻断运行（代码有兜底链，会退到通用音），但设置页不会出现对应试听。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'voice')

/** 基线 19 条（已有）+ 本轮 9 条缺口 */
const REQUIRED = [
  // 点小驿
  'click_happy', 'click_curious', 'click_focus', 'click_surprised',
  'click_sleepy', 'click_proud', 'click_wait', 'click_sorry',
  // 提醒
  'remind_generic', 'remind_war', 'remind_hourly', 'remind_feizei', 'remind_zicai', 'remind_daily',
  // OCR 场景
  'alert_baby', 'alert_ghost', 'alert_yacha', 'alert_xingxiu', 'alert_dati',
  // 封妖地点 + 兜底
  'alert_penglai', 'alert_beiju', 'alert_qilin', 'alert_wanzi',
  'alert_boyue', 'alert_pansi', 'alert_aolai', 'alert_nver', 'alert_generic'
]

const files = fs.existsSync(DIR) ? fs.readdirSync(DIR) : []
const installed = new Map()
for (const file of files) {
  const match = /^(.*)\.(wav|mp3|ogg)$/i.exec(file)
  if (!match) continue
  const name = match[1]
  const size = fs.statSync(path.join(DIR, file)).size
  if (!installed.has(name) || size < installed.get(name).size) {
    installed.set(name, { file, size })
  }
}

const missing = REQUIRED.filter((name) => !installed.has(name))
const extra = [...installed.keys()].filter((name) => !REQUIRED.includes(name))

console.log(`[voices] 目录：${path.relative(ROOT, DIR)}`)
console.log(`[voices] 已装 ${installed.size} 条，清单要求 ${REQUIRED.length} 条`)
if (missing.length) {
  console.log(`[voices] 缺 ${missing.length} 条（不阻断运行，会退到通用音）：`)
  for (const name of missing) console.log(`         - ${name}`)
} else {
  console.log('[voices] 清单已齐')
}
if (extra.length) {
  console.log(`[voices] 清单外 ${extra.length} 条（会自动加载，未登记说明）：`)
  for (const name of extra) console.log(`         + ${name}`)
}

const total = [...installed.values()].reduce((sum, item) => sum + item.size, 0)
console.log(`[voices] 合计 ${(total / 1024 / 1024).toFixed(2)} MB`)
process.exit(missing.length ? 0 : 0)
