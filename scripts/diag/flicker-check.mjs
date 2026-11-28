/**
 * 录屏闪烁检测：逐帧算亮度/白像素占比/黑像素占比 + 相邻帧差分，
 * 抓"白底闪 / 黑影闪"这类单帧异常。
 * 用法: node scripts/diag/flicker-check.mjs ".cache/rec1" [--report out.json]
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const dir = process.argv[2] ?? '.cache/rec1'
const frames = fs
  .readdirSync(dir)
  .filter((f) => /^f\d+\.jpg$/.test(f))
  .sort()

if (!frames.length) {
  console.log('没有帧')
  process.exit(1)
}

const rows = []
let prev = null
for (const name of frames) {
  const buf = fs.readFileSync(path.join(dir, name))
  const small = await sharp(buf).resize(120, 86, { fit: 'fill' }).removeAlpha().raw().toBuffer()
  const st = await sharp(buf).stats()
  let sum = 0
  let white = 0
  let black = 0
  for (let i = 0; i < small.length; i += 3) {
    const y = 0.2126 * small[i] + 0.7152 * small[i + 1] + 0.0722 * small[i + 2]
    sum += y
    if (y > 235) white++
    if (y < 18) black++
  }
  const n = small.length / 3
  const mean = sum / n
  let diff = 0
  if (prev) {
    for (let i = 0; i < small.length; i += 3) {
      diff += Math.abs(small[i] - prev[i]) + Math.abs(small[i + 1] - prev[i + 1]) + Math.abs(small[i + 2] - prev[i + 2])
    }
    diff = diff / n
  }
  rows.push({
    i: Number(name.slice(1, 5)),
    name,
    mean: Number(mean.toFixed(2)),
    whitePct: Number(((white / n) * 100).toFixed(2)),
    blackPct: Number(((black / n) * 100).toFixed(2)),
    diff: Number(diff.toFixed(2)),
    entropy: Number(st.entropy.toFixed(3))
  })
  prev = small
}

// 基线：中位数
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}
const meanMed = median(rows.map((r) => r.mean))
const whiteMed = median(rows.map((r) => r.whitePct))
const blackMed = median(rows.map((r) => r.blackPct))
const diffMed = median(rows.filter((r) => r.i > 0).map((r) => r.diff))

// 白闪：白像素占比突然抬高；黑闪：整帧亮度骤降/黑像素骤增；跳变：diff 远高于邻帧
const suspicious = rows.filter(
  (r) =>
    r.whitePct - whiteMed > 8 ||
    r.blackPct - blackMed > 18 ||
    Math.abs(r.mean - meanMed) > 14 ||
    (r.diff > Math.max(24, diffMed * 3.2) && r.whitePct > whiteMed + 3)
)

console.log(`帧数 ${rows.length}｜亮度中位 ${meanMed}｜白像素中位 ${whiteMed}%｜黑像素中位 ${blackMed}%｜帧差中位 ${diffMed}`)
console.log('最亮的 6 帧：', rows.slice().sort((a, b) => b.whitePct - a.whitePct).slice(0, 6).map((r) => `${r.name} 白${r.whitePct}% 亮${r.mean}`).join(' | '))
console.log('最暗的 6 帧：', rows.slice().sort((a, b) => b.blackPct - a.blackPct).slice(0, 6).map((r) => `${r.name} 黑${r.blackPct}% 亮${r.mean}`).join(' | '))
console.log('帧差最大的 6 帧：', rows.slice().sort((a, b) => b.diff - a.diff).slice(0, 6).map((r) => `${r.name} Δ${r.diff}`).join(' | '))
console.log(`可疑闪烁帧 ${suspicious.length} 个${suspicious.length ? '：' + suspicious.map((r) => r.name).join(', ') : '（没有白闪/黑闪）'}`)

fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify({ rows, suspicious, meanMed, whiteMed, blackMed, diffMed }, null, 2))
