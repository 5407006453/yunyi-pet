/**
 * 灵宠立绘"清晰化"管线 v2（P0-D4）
 *
 * 关键认识：显示尺寸是 264 CSS px，DPR=1 时 Chromium 会把任何大于 264 的素材再下采样一次。
 *   "1536 → 528 → 264" 是两次重采样，锐化效果会被第二次重采样平均掉，白毛照样糊。
 * 所以按"每个输出尺寸各自重采样 + 各自锐化"出两套：
 *   pet_main.webp    264×264（1×，DPR=1 时 1:1 像素，零重采样，最锐）
 *   pet_main@2x.webp 528×528（2×，给高分屏）
 * 再加一圈"极淡"淡蓝描边（只在轮廓外侧，alpha ≤ 0.16），让白毛从黑底里跳出来。
 *
 * 用法: node scripts/harden-pet-assets.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC_DIR = 'G:\\梦幻商人计算器\\素材\\灵宠素材'
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')
const MASK_OUT = path.join(ROOT, 'resources', 'pet-mask.png')

const SIZES = [
  { suffix: '', size: 264 },
  { suffix: '@2x', size: 528 }
]

const ITEMS = ['pet_main', 'exp_idle', 'exp_ok', 'exp_warn']

/** 极淡外描边：淡蓝灰，宁可看不见也不要糊一圈灰边 */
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

mkdirSync(OUT_DIR, { recursive: true })

for (const name of ITEMS) {
  const src = path.join(SRC_DIR, `${name}.png`)

  for (const { suffix, size } of SIZES) {
    const t0 = Date.now()
    const sigma = size <= 264 ? 1.0 : 1.1

    // 直接 1536 → 目标尺寸（一次重采样），然后在这个尺寸上锐化
    const sharpened = await sharp(src)
      .resize(size, size, {
        fit: 'contain',
        kernel: 'lanczos3',
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .sharpen({ sigma, m1: 1.1, m2: 3.0, x1: 2.2, y2: 9.0, y3: 18.0 })
      .png()
      .toBuffer()

    const composed = await haloUnder(sharpened, size <= 264 ? 0.6 : 1.2)
    const webp = await sharp(composed)
      .webp({ quality: 96, alphaQuality: 100, effort: 6, smartSubsample: false })
      .toBuffer()

    const outFile = `${name}${suffix}.webp`
    writeFileSync(path.join(OUT_DIR, outFile), webp)
    console.log(`${outFile}  ${size}x${size}  ${(webp.length / 1024).toFixed(1)}KB  ${Date.now() - t0}ms`)

    if (name === 'pet_main' && suffix === '') {
      const mask = await sharp(sharpened).png().toBuffer()
      writeFileSync(MASK_OUT, mask)
      console.log(`pet-mask.png  264x264  ${(mask.length / 1024).toFixed(1)}KB`)
    }
  }
}

console.log('done')
