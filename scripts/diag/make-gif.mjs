// 把一堆截帧合成 GIF（sharp 的 join:animated）
// 用法: node scripts/diag/make-gif.mjs "<帧目录>" "<out.gif>" <width> <delayMs>
import { readdirSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const [, , dir, out, widthArg, delayArg] = process.argv
const WIDTH = Number(widthArg ?? 480)
const DELAY = Number(delayArg ?? 200)

const files = readdirSync(dir)
  .filter((f) => /\.png$/i.test(f))
  .sort()
if (!files.length) {
  console.log('没有帧')
  process.exit(1)
}

const frames = files.map((f) => path.join(dir, f))
const meta = await sharp(frames[0]).metadata()
const h = Math.round((WIDTH * (meta.height ?? 840)) / (meta.width ?? 900))

const buf = await sharp(frames, { join: { animated: true } })
  .resize({ width: WIDTH, height: h, fit: 'fill' })
  .gif({ delay: Array(frames.length).fill(DELAY), loop: 0, effort: 7 })
  .toBuffer()

const { writeFileSync } = await import('node:fs')
writeFileSync(out, buf)
console.log(`OK ${out} ${WIDTH}x${h} 帧=${frames.length} ${(buf.length / 1024).toFixed(0)}KB`)
