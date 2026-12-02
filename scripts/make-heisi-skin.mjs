/**
 * 第三套形象「黑丝ver」素材管线
 *
 * 输入：一张已经抠好底的全身立绘（.素材/灵宠素材/小驿_黑丝_全身立绘_透明.png，1014×1773）
 * 输出：assets/pet/heisi_full{,@2x,@3x,@4x,@5x}.webp + heisi_main{,@2x}.webp + heisi_thumb.webp
 *       resources/pet-mask-heisi.png（命中掩码，跟着皮肤走）
 *
 * 2:3 画布与白丝版一致（240×360 母版），渲染层不用改尺寸逻辑。
 * 用法: node scripts/make-heisi-skin.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join('G:', '梦幻商人计算器', '素材', '灵宠素材', '小驿_黑丝_全身立绘_透明.png')
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')
const MASK_OUT = path.join(ROOT, 'resources', 'pet-mask-heisi.png')

const HALO = { r: 196, g: 222, b: 240 }
const HALO_GAIN = 1.8
const HALO_MAX = 0.18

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

const meta = await sharp(SRC).metadata()
const srcH = meta.height
// 补到 2:3 画布（原图偏瘦，左右补透明），后面各档都从这块画布上取
const targetW = Math.ceil(srcH * 2 / 3)
const padTotal = Math.max(0, targetW - meta.width)
const padded = await sharp(SRC)
  .extend({
    left: Math.floor(padTotal / 2),
    right: Math.ceil(padTotal / 2),
    top: 0,
    bottom: 0,
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  })
  .png()
  .toBuffer()
const PAD_META = await sharp(padded).metadata()
console.log(`padded ${PAD_META.width}x${PAD_META.height} (源 ${meta.width}x${meta.height})`)

const SIZES = [
  { suffix: '', w: 240 },
  { suffix: '@2x', w: 480 },
  { suffix: '@3x', w: 720 },
  { suffix: '@4x', w: 960 },
  { suffix: '@5x', w: 1200 }
]

for (const { suffix, w } of SIZES) {
  const t0 = Date.now()
  const h = Math.round(w * 3 / 2)
  const sharpened = await sharp(padded)
    .resize(w, h, { fit: 'inside', kernel: 'lanczos3' })
    .extend({
      top: 0,
      bottom: h - Math.round((PAD_META.height / PAD_META.width) * w),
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
  const out = path.join(OUT_DIR, `heisi_full${suffix}.webp`)
  fs.writeFileSync(out, webp)
  console.log(`heisi_full${suffix}.webp  ${w}x${h}  ${(webp.length / 1024).toFixed(1)}KB  ${Date.now() - t0}ms`)
}

/* 半身（胸像）：取全身顶部 52%，塞进 264×300 的方形框 */
const bustSrc = await sharp(padded)
  .extract({ left: 0, top: 0, width: PAD_META.width, height: Math.round(PAD_META.height * 0.52) })
  .png()
  .toBuffer()

for (const { suffix, w } of [
  { suffix: '', w: 264 },
  { suffix: '@2x', w: 528 }
]) {
  const h = Math.round(w * 300 / 264)
  const out = await sharp(bustSrc)
    .resize(w, h, { fit: 'contain', kernel: 'lanczos3', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .sharpen({ sigma: w <= 264 ? 1.0 : 1.1, m1: 1.1, m2: 3.0, x1: 2.2, y2: 9.0, y3: 18.0 })
    .webp({ quality: 96, alphaQuality: 100, effort: 6, smartSubsample: false })
    .toBuffer()
  fs.writeFileSync(path.join(OUT_DIR, `heisi_main${suffix}.webp`), out)
  console.log(`heisi_main${suffix}.webp  ${w}x${h}  ${(out.length / 1024).toFixed(1)}KB`)
}

/* 设置页换装缩略图 192×192（半身构图，和 xiaoyi_thumb 一致） */
const thumb = await sharp(bustSrc)
  .resize(192, 192, { fit: 'contain', kernel: 'lanczos3', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .webp({ quality: 90, alphaQuality: 100 })
  .toBuffer()
fs.writeFileSync(path.join(OUT_DIR, 'heisi_thumb.webp'), thumb)
console.log(`heisi_thumb.webp  192x192  ${(thumb.length / 1024).toFixed(1)}KB`)

/* 命中掩码：240×360 的 alpha，主进程会再缩放到窗口尺寸 */
const mask = await sharp(padded)
  .resize(240, 360, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer()
fs.writeFileSync(MASK_OUT, mask)
console.log('pet-mask-heisi.png  240x360')

/* 半身档掩码：和 heisi_main 同一块裁切，264×300 */
const bustMask = await sharp(bustSrc)
  .resize(264, 300, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer()
fs.writeFileSync(path.join(ROOT, 'resources', 'pet-mask-heisi-bust.png'), bustMask)
console.log('pet-mask-heisi-bust.png  264x300')

console.log('done')
