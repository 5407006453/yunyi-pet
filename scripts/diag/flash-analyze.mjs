/**
 * 连拍帧量化分析：读 burst 目录所有 PNG，逐帧统计
 * 平均亮度、不透明(alpha>16)像素占比、与首帧的平均像素差，
 * 标记是否存在异常亮(白框)/异常暗(黑框)跳变帧。
 * 用法: node scripts/diag/flash-analyze.mjs <burst目录>
 */
import { readFileSync, readdirSync } from 'node:fs'
import sharp from 'sharp'

const dir = process.argv[2]
const files = readdirSync(dir).filter((f) => f.endsWith('.png')).sort()

async function stats(buf) {
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  let opaque = 0
  let lumSum = 0
  let px = 0
  for (let i = 0; i < data.length; i += channels) {
    const a = data[i + 3]
    const r = data[i], g = data[i + 1], b = data[i + 2]
    if (a > 16) {
      opaque++
      lumSum += 0.299 * r + 0.587 * g + 0.114 * b
    }
    px++
  }
  const opaqueRatio = opaque / px
  const avgLum = opaque ? lumSum / opaque : 0
  return { width, height, channels, opaqueRatio, avgLum, data }
}

const frames = []
for (const f of files) {
  frames.push({ f, s: await stats(readFileSync(`${dir}/${f}`)) })
}

const base = frames[0].s
console.log('idx  file        size      opaque%  avgLum  diffVsBase')
const anomalies = []
for (const { f, s } of frames) {
  let diff = 0
  if (s.data.length === base.data.length) {
    let acc = 0
    const n = s.data.length
    for (let i = 0; i < n; i += 4) {
      acc += Math.abs(s.data[i] - base.data[i]) + Math.abs(s.data[i + 1] - base.data[i + 1]) + Math.abs(s.data[i + 2] - base.data[i + 2]) + Math.abs(s.data[i + 3] - base.data[i + 3])
    }
    diff = acc / (n / 4) / 4
  }
  const flag = s.avgLum < 12 || s.opaqueRatio < 0.05 || diff > 18 ? '  <-- 异常' : ''
  if (flag) anomalies.push(f)
  console.log(
    `${frames.findIndex((x) => x.f === f)}   ${f}  ${s.width}x${s.height}  ${(s.opaqueRatio * 100).toFixed(1)}%  ${s.avgLum.toFixed(1)}  ${diff.toFixed(2)}${flag}`
  )
}
console.log(anomalies.length ? `\n结论：发现 ${anomalies.length} 个异常帧 → ${anomalies.join(', ')}` : '\n结论：12 帧亮度/不透明度/帧差稳定，无黑框/白框闪帧')
