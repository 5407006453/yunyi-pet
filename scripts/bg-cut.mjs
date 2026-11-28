/**
 * 白底泛洪抠图（只挖与图像边缘连通的白，不碰角色内部的白围裙）
 * 用法：node scripts\bg-cut.mjs <输出边长>
 */
import sharp from 'sharp'
import path from 'node:path'
import fs from 'node:fs'

const SIZE = Number(process.argv[2] ?? 256)
const SRC_DIR = 'resources/sprites/expressions'
const DST_DIR = 'src/renderer/src/assets/expr'
const THRESH = 238

const names = fs
  .readdirSync(SRC_DIR)
  .filter((f) => f.endsWith('.png') && !f.startsWith('_'))
  .sort()

if (!fs.existsSync(DST_DIR)) fs.mkdirSync(DST_DIR, { recursive: true })

for (const name of names) {
  const srcPath = path.join(SRC_DIR, name)
  const dstPath = path.join(DST_DIR, name)

  const { data, info } = await sharp(srcPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width
  const h = info.height
  const px = new Uint8ClampedArray(data)

  const visited = new Uint8Array(w * h)
  const stack = []

  const pushIfWhite = (idx) => {
    if (visited[idx]) return
    const o = idx * 4
    if (px[o] >= THRESH && px[o + 1] >= THRESH && px[o + 2] >= THRESH) {
      visited[idx] = 1
      stack.push(idx)
    }
  }

  for (let x = 0; x < w; x++) {
    pushIfWhite(x)
    pushIfWhite((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    pushIfWhite(y * w)
    pushIfWhite(y * w + w - 1)
  }

  let removed = 0
  while (stack.length) {
    const idx = stack.pop()
    px[idx * 4 + 3] = 0
    removed++
    const x = idx % w
    const y = (idx - x) / w
    if (x > 0) pushIfWhite(idx - 1)
    if (x < w - 1) pushIfWhite(idx + 1)
    if (y > 0) pushIfWhite(idx - w)
    if (y < h - 1) pushIfWhite(idx + w)
  }

  await sharp(Buffer.from(px), { raw: { width: w, height: h, channels: 4 } })
    .resize(SIZE, SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(dstPath)

  const kb = (fs.statSync(dstPath).size / 1024).toFixed(1)
  console.log(`${name.padEnd(18)} 挖白底 ${String(removed).padStart(8)} px → ${kb} KB`)
}
