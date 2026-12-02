/**
 * 多站姿素材管线（白丝 / 黑丝 各 4 个复刻站姿）
 *
 * 输入：.cache/stands/{skin}_stand{n}_cut.png（已抠底透明 PNG，1254×1881）
 * 输出：src/renderer/src/assets/pet/{skin}_stand{n}_full{,@2x,@3x,@4x,@5x}.webp
 *       resources/pet-mask-{skin}-stand{n}.png（240×360 命中掩码）
 *
 * 口径对齐 make-heisi-skin.mjs：2:3 画布、五档倍率、halo 淡蓝光晕、锐化、webp q96。
 * 与现有默认站姿（xiaoyi_full* / heisi_full*）文件名互不覆盖，并存为站姿变体。
 * 用法: node scripts/make-stands.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(import.meta.dirname, '..')
const CACHE_DIR = path.join(ROOT, '.cache', 'stands')
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')
const MASK_DIR = path.join(ROOT, 'resources')

const HALO = { r: 196, g: 222, b: 240 }
const HALO_GAIN = 1.8
const HALO_MAX = 0.18

const STANDS = [
  { skin: 'xiaoyi', n: 1 },
  { skin: 'xiaoyi', n: 2 },
  { skin: 'xiaoyi', n: 3 },
  { skin: 'xiaoyi', n: 4 },
  { skin: 'heisi', n: 1 },
  { skin: 'heisi', n: 2 },
  { skin: 'heisi', n: 3 },
  { skin: 'heisi', n: 4 }
]

const SIZES = [
  { suffix: '', w: 240 },
  { suffix: '@2x', w: 480 },
  { suffix: '@3x', w: 720 },
  { suffix: '@4x', w: 960 },
  { suffix: '@5x', w: 1200 }
]

async function haloUnder(pngBuffer, sigma) {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height } = info
  const px = width * height
  const alpha = Buffer.alloc(px)
  for (let i = 0; i < px; i++) alpha[i] = data[i * 4 + 3]
  const blurred = await sharp(alpha, { raw: { width, height, channels: 1 } })
    .blur(sigma)
    .raw()
    .toBuffer()
  const halo = Buffer.alloc(px * 4)
  for (let i = 0; i < px; i++) {
    const edge = Math.max(0, blurred[i] - alpha[i]) / 255
    const a = Math.min(HALO_MAX, edge * HALO_GAIN * 255) / 255
    halo[i * 4] = HALO.r
    halo[i * 4 + 1] = HALO.g
    halo[i * 4 + 2] = HALO.b
    halo[i * 4 + 3] = Math.round(a * 255)
  }
  return sharp(halo, { raw: { width, height, channels: 4 } })
    .composite([{ input: pngBuffer, blend: 'over' }])
    .png()
    .toBuffer()
}

/** 裁到 alpha 主体包围盒，再补一圈安全透明边，避免抬手/抬脚/猫耳顶到画幅边缘。 */
async function prepareCanvas(srcPath) {
  const { data, info } = await sharp(srcPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h, channels: c } = info
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * c + 3] > 10) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) throw new Error(`主体为空: ${srcPath}`)

  const padTop = Math.round((y1 - y0) * 0.05)
  const padBottom = padTop
  const padLeft = Math.round((x1 - x0) * 0.12)
  const padRight = padLeft

  const clipped = await sharp(srcPath)
    .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
    .extend({
      top: padTop,
      bottom: padBottom,
      left: padLeft,
      right: padRight,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .png()
    .toBuffer()

  const meta = await sharp(clipped).metadata()
  // 补到 2:3 画布（原图偏瘦时左右补透明），后面各档都从这块画布上取
  const targetW = Math.ceil(meta.height * 2 / 3)
  const padTotal = Math.max(0, targetW - meta.width)
  return sharp(clipped)
    .extend({
      left: Math.floor(padTotal / 2),
      right: Math.ceil(padTotal / 2),
      top: 0,
      bottom: 0,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .png()
    .toBuffer()
}

for (const { skin, n } of STANDS) {
  const src = path.join(CACHE_DIR, `${skin}_stand${n}_cut.png`)
  if (!fs.existsSync(src)) throw new Error(`缺少母版: ${src}`)

  const padded = await prepareCanvas(src)
  const padMeta = await sharp(padded).metadata()
  console.log(`\n${skin}_stand${n} 母版 ${padMeta.width}x${padMeta.height}`)

  for (const { suffix, w } of SIZES) {
    const t0 = Date.now()
    const h = Math.round(w * 3 / 2)
    const sharpened = await sharp(padded)
      .resize(w, h, { fit: 'inside', kernel: 'lanczos3' })
      .extend({
        top: 0,
        bottom: h - Math.round((padMeta.height / padMeta.width) * w),
        left: 0,
        right: 0,
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .sharpen({ sigma: w <= 480 ? 1.0 : 1.1, m1: 1.1, m2: 3.0, x1: 2.2, y2: 9.0, y3: 18.0 })
      .png()
      .toBuffer()

    const composed = await haloUnder(sharpened, w <= 480 ? 0.6 : 1.2)
    const webp = await sharp(composed)
      .webp({ quality: 96, alphaQuality: 100, effort: 6, smartSubsample: false })
      .toBuffer()
    const out = path.join(OUT_DIR, `${skin}_stand${n}_full${suffix}.webp`)
    fs.writeFileSync(out, webp)
    console.log(`${path.basename(out)}  ${w}x${h}  ${(webp.length / 1024).toFixed(1)}KB  ${Date.now() - t0}ms`)
  }

  // 命中掩码：240×360 alpha，主进程再缩放到窗口尺寸
  const mask = await sharp(padded)
    .resize(240, 360, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()
  const maskName = `pet-mask-${skin}-stand${n}.png`
  fs.writeFileSync(path.join(MASK_DIR, maskName), mask)
  console.log(`${maskName}  240x360`)
}

console.log('\ndone')
