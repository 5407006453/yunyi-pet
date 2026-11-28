// 把 JPEG 帧序列合成 GIF（支持抽帧降速），用于交付可视化录屏
// 用法: node scripts/diag/make-gif-frames.mjs <dir> <out.gif> <width> <delayMs> <step>
import { readdirSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const [, , dir, out, widthArg, delayArg, stepArg] = process.argv
const WIDTH = Number(widthArg ?? 640)
const DELAY = Number(delayArg ?? 50)
const STEP = Math.max(1, Number(stepArg ?? 1))

const files = readdirSync(dir)
  .filter((f) => /\.(jpg|jpeg|png)$/i.test(f))
  .sort()
if (!files.length) {
  console.log('没有帧')
  process.exit(1)
}

const picked = files.filter((_, i) => i % STEP === 0).map((f) => path.join(dir, f))
const meta = await sharp(picked[0]).metadata()
const h = Math.round((WIDTH * (meta.height ?? 580)) / (meta.width ?? 900))

const buf = await sharp(picked, { join: { animated: true } })
  .resize({ width: WIDTH, height: h, fit: 'fill' })
  .gif({ delay: Array(picked.length).fill(DELAY), loop: 0, effort: 6 })
  .toBuffer()

import('node:fs').then((fs) => fs.writeFileSync(out, buf))
console.log(`GIF ${picked.length} 帧 → ${out} (${(buf.length / 1024 / 1024).toFixed(2)} MB, ${widthArg}x${h})`)
