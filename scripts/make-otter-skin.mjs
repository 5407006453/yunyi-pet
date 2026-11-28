/**
 * 第二套形象「水獭娘 Q 版」素材管线（P2 多形象落地验证）
 *
 * 输入：一张 AI 生成的 2×2 四格透明底表情表（.cache/otter/sheet.png，1536×1536）
 * 输出：assets/pet/otter_{idle,think,ok,warn}.webp + @2x，尺寸/锐化/淡描边与主形象完全同一套标准
 *
 * 用法: node scripts/make-otter-skin.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const ROOT = path.resolve(import.meta.dirname, '..')
const SHEET = path.join(ROOT, '.cache', 'otter', 'sheet.png')
const OUT_DIR = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')

/** 四格 → 表情；左上 待机、右上 思考、左下 确认OK、右下 警告 */
const TILES = [
  { name: 'otter_idle', cell: [0, 0] },
  { name: 'otter_think', cell: [1, 0] },
  { name: 'otter_ok', cell: [0, 1] },
  { name: 'otter_warn', cell: [1, 1] }
]
const SIZES = [
  { suffix: '', size: 264 },
  { suffix: '@2x', size: 528 }
]

const HALO = { r: 196, g: 222, b: 240 }
const HALO_GAIN = 1.8
const HALO_MAX = 0.18

async function haloUnder(pngBuffer, sigma) {
  const { data, info } = await sharp(pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width, height } = info
  const px = width * height
  const alpha = Buffer.alloc(px)
  for (let i = 0; i < px; i++) alpha[i] = data[i * 4 + 3]
  const blurred = await sharp(alpha, { raw: { width, height, channels: 1 } }).blur(sigma).raw().toBuffer()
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

const SHEET_META = await sharp(SHEET).metadata()
const CELL = Math.floor(Math.min(SHEET_META.width, SHEET_META.height) / 2)

for (const tile of TILES) {
  // 1) 切格 + 按透明边界裁紧（四格人物大小不同，裁紧后统一缩放才对得齐）
  const left = tile.cell[0] * CELL
  const top = tile.cell[1] * CELL
  const w = Math.min(CELL, SHEET_META.width - left)
  const h = Math.min(CELL, SHEET_META.height - top)
  // 注意：sharp 的 trim 会先于 extract 生效，必须分两步做（否则第二格会报 bad extract area）
  const cellRaw = await sharp(SHEET).extract({ left, top, width: w, height: h }).png().toBuffer()
  const cellBuf = await sharp(cellRaw).trim({ threshold: 1 }).png().toBuffer()
  const meta = await sharp(cellBuf).metadata()

  for (const { suffix, size } of SIZES) {
    const t0 = Date.now()
    const inner = Math.round(size * 0.94)
    const sharpened = await sharp(cellBuf)
      .resize(inner, inner, { fit: 'inside', kernel: 'lanczos3' })
      .extend({
        top: Math.round((size - inner) / 2),
        bottom: size - inner - Math.round((size - inner) / 2),
        left: Math.round((size - inner) / 2),
        right: size - inner - Math.round((size - inner) / 2),
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .sharpen({ sigma: size <= 264 ? 1.0 : 1.1, m1: 1.1, m2: 3.0, x1: 2.2, y2: 9.0, y3: 18.0 })
      .png()
      .toBuffer()

    const composed = await haloUnder(sharpened, size <= 264 ? 0.6 : 1.2)
    const webp = await sharp(composed)
      .webp({ quality: 96, alphaQuality: 100, effort: 6, smartSubsample: false })
      .toBuffer()
    const out = path.join(OUT_DIR, `${tile.name}${suffix}.webp`)
    fs.writeFileSync(out, webp)
    // 命中掩码也要跟着换皮肤走，否则点她的位置会对不上
    if (tile.name === 'otter_idle' && suffix === '') {
      fs.writeFileSync(path.join(ROOT, 'resources', 'pet-mask-otter.png'), sharpened)
      console.log(`pet-mask-otter.png  ${size}x${size}`)
    }
    console.log(`${tile.name}${suffix}.webp  ${size}x${size}  src ${meta.width}x${meta.height}  ${(webp.length / 1024).toFixed(1)}KB  ${Date.now() - t0}ms`)
  }
}

/* 设置页换装缩略图（两套各一张 96px，避免设置页加载 528 大图） */
for (const [src, out] of [
  ['otter_idle.webp', 'otter_thumb.webp'],
  ['pet_main.webp', 'xiaoyi_thumb.webp']
]) {
  const file = path.join(OUT_DIR, src)
  const buf = await sharp(file).resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 90, alphaQuality: 100 }).toBuffer()
  fs.writeFileSync(path.join(OUT_DIR, out), buf)
  console.log(`${out}  96x96  ${(buf.length / 1024).toFixed(1)}KB`)
}

console.log('done')

