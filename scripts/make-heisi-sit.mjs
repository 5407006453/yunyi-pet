/**
 * 黑丝ver 的坐姿素材管线（对齐白丝 xiaoyi_sit 的规格）
 *
 * 输入：.cache/heisi_sit_general.png（已抠底，1161×2031，保留高脚凳）
 * 输出：assets/pet/heisi_sit{@1x,@2x,@3x,@4x,@5x}.webp + resources/pet-mask-sit-heisi.png
 *
 * 母版 202×312（与 xiaoyi_sit 一致），1× 档直接落 202×312，后续按整数倍放大。
 * 用法: node scripts/make-heisi-sit.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, '.cache', 'heisi_sit_general.png')
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')

const BASE_W = 202
const BASE_H = 312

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

const base = await sharp(SRC)
  .resize(BASE_W, BASE_H, {
    fit: 'contain',
    kernel: 'lanczos3',
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  })
  .png()
  .toBuffer()

const SIZES = [
  { suffix: '@1x', k: 1 },
  { suffix: '@2x', k: 2 },
  { suffix: '@3x', k: 3 },
  { suffix: '@4x', k: 4 },
  { suffix: '@5x', k: 5 }
]

for (const { suffix, k } of SIZES) {
  const w = BASE_W * k
  const h = BASE_H * k
  const sharpened = await sharp(base)
    .resize(w, h, { fit: 'contain', kernel: 'lanczos3', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .sharpen({ sigma: k <= 2 ? 1.0 : 1.1, m1: 1.1, m2: 3.0, x1: 2.2, y2: 9.0, y3: 18.0 })
    .png()
    .toBuffer()
  const composed = await haloUnder(sharpened, k <= 2 ? 0.6 : 1.2)
  const webp = await sharp(composed)
    .webp({ quality: 96, alphaQuality: 100, effort: 6, smartSubsample: false })
    .toBuffer()
  fs.writeFileSync(path.join(OUT_DIR, `heisi_sit${suffix}.webp`), webp)
  console.log(`heisi_sit${suffix}.webp  ${w}x${h}  ${(webp.length / 1024).toFixed(1)}KB`)
}

/* 坐姿命中掩码（主进程按皮肤取，202×312 的 alpha） */
const mask = await sharp(base)
  .resize(BASE_W, BASE_H, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer()
fs.writeFileSync(path.join(ROOT, 'resources', 'pet-mask-sit-heisi.png'), mask)
console.log('pet-mask-sit-heisi.png  202x312')

console.log('done')
