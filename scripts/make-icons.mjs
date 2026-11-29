/**
 * 小驿图标流水线：一张头像 → 托盘 .ico（多尺寸）+ 安装包 .ico + 关于页 png。
 *
 * 设计约束（2026-11-29）：
 * 1. 托盘和安装包都用小驿本人头像，不再用旧矢量猫头或全身立绘。
 * 2. 头像按正方形裁切，装进圆角深色底；耳朵/头发不会溢出图标边界。
 * 3. 每个尺寸都从 1536 高分头像重新缩放，不拿 256 图硬缩，避免 16/20/24 托盘尺寸发虚。
 * 4. 16–32px 用更近的脸部裁切，48px 起用带头肩的裁切。
 *
 * 用法：
 *   node scripts/make-icons.mjs
 *   node scripts/make-icons.mjs --src resources/art/tray-head.png
 *
 * 产出（全部可重建，别手工改）：
 *   resources/tray.ico          16/20/24/32/48/64/128/256 八档头像
 *   resources/icon.png          256×256 头像（旧路径兜底/关于页）
 *   build/icon.ico              electron-builder 打包用（应用图标、安装器图标）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 头像主图：优先独立头像，其次旧的头部特写，最后才从全身立绘裁。 */
const SRC_CANDIDATES = [
  path.join(ROOT, 'resources', 'art', 'xiaoyi-avatar.png'),
  path.join(ROOT, 'resources', 'art', 'xiaoyi-avatar.webp'),
  path.join(ROOT, 'resources', 'art', 'tray-head.png'),
  path.join(ROOT, 'resources', 'art', 'tray-head.webp')
]

/**
 * 头像裁切框，按主图短边的比例给，换图后不用改像素坐标。
 * full：带两只耳朵和一点肩，适合 48px 以上。
 * tiny：脸更近，适合 16–32px 托盘。
 */
const CROP_FULL = { left: 0.117, top: 0.026, size: 0.742 }
const CROP_TINY = { left: 0.195, top: 0.065, size: 0.599 }

const ICON_SIZES = [16, 20, 24, 32, 48, 64, 128, 256]

/** 品牌青色（与设置页 #3fd8d0 同源） */
const ACCENT = '#3fd8d0'
const BADGE_BG = '#151c22'

function pickSource() {
  const explicit = process.argv.indexOf('--src')
  if (explicit > 0) {
    const given = path.resolve(ROOT, process.argv[explicit + 1] ?? '')
    if (!fs.existsSync(given)) {
      console.error(`[icons] 指定的头像不存在：${given}`)
      process.exit(1)
    }
    return given
  }
  for (const candidate of SRC_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate
  }
  console.error('[icons] 找不到小驿头像。请放 resources/art/tray-head.png，或用 --src 指定。')
  process.exit(1)
}

async function rasterSvg(svg, size) {
  return sharp(Buffer.from(svg)).resize(size, size, { fit: 'fill' }).png().toBuffer()
}

function badgeBaseSvg(size) {
  const radius = size * 0.22
  const inset = Math.max(1, size * 0.008)
  const ring = Math.max(1, size * 0.018)
  return `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${size}" height="${size}" rx="${radius}" fill="${BADGE_BG}"/>
    <rect x="${inset}" y="${inset}" width="${size - 2 * inset}" height="${size - 2 * inset}"
      rx="${Math.max(0, radius - inset)}" fill="none" stroke="${ACCENT}"
      stroke-width="${ring}" opacity="0.9"/>
  </svg>`
}

function badgeMaskSvg(size) {
  const radius = size * 0.22
  return `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${size}" height="${size}" rx="${radius}" fill="#fff"/>
  </svg>`
}

function cropFor(size) {
  return size <= 32 ? CROP_TINY : CROP_FULL
}

/**
 * 直接按 4 倍目标尺寸渲染，再缩到最终尺寸：
 * - 圆角、描边、头像边缘都在 4x 下抗锯齿，16px 也不会出现锯齿白边；
 * - 所有尺寸都从原图重采样，避免“256 缩到 16”带来的糊。
 */
async function renderBadge(sourceBuffer, size) {
  const s = size * 4
  const crop = cropFor(size)
  const meta = await sharp(sourceBuffer).metadata()
  const W = meta.width ?? 0
  const H = meta.height ?? 0
  if (!W || !H) throw new Error('头像读不到尺寸')

  const shortSide = Math.min(W, H)
  const side = Math.max(1, Math.round(shortSide * crop.size))
  const maxLeft = Math.max(0, W - side)
  const maxTop = Math.max(0, H - side)
  const left = Math.min(maxLeft, Math.max(0, Math.round(W * crop.left)))
  const top = Math.min(maxTop, Math.max(0, Math.round(H * crop.top)))

  const mask = await rasterSvg(badgeMaskSvg(s), s)
  const avatar = await sharp(sourceBuffer)
    .extract({ left, top, width: side, height: side })
    .resize(s, s, { fit: 'fill', kernel: 'lanczos3' })
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()

  const base = await rasterSvg(badgeBaseSvg(s), s)
  const composed = await sharp(base).composite([{ input: avatar, left: 0, top: 0 }]).png().toBuffer()

  return sharp(composed)
    .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

/** 手写 ICO 容器：每档塞一张 PNG（Vista 起系统原生支持，Win10/11 托盘无问题） */
function buildIco(entries) {
  const count = entries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const dirSize = 16 * count
  let offset = 6 + dirSize
  const dirs = []
  for (const entry of entries) {
    const dir = Buffer.alloc(16)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 0)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 1)
    dir.writeUInt8(0, 2)
    dir.writeUInt8(0, 3)
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(entry.data.length, 8)
    dir.writeUInt32LE(offset, 12)
    dirs.push(dir)
    offset += entry.data.length
  }
  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.data)])
}

async function main() {
  const src = pickSource()
  console.log(`[icons] 头像：${path.relative(ROOT, src)}`)
  const sourceBuffer = fs.readFileSync(src)

  const entries = []
  for (const size of ICON_SIZES) {
    entries.push({ size, data: await renderBadge(sourceBuffer, size) })
  }

  const ico = buildIco(entries)
  fs.mkdirSync(path.join(ROOT, 'resources'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'resources', 'tray.ico'), ico)

  const png256 = entries.find((entry) => entry.size === 256).data
  fs.writeFileSync(path.join(ROOT, 'resources', 'icon.png'), png256)

  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), ico)

  const kb = (n) => `${(n / 1024).toFixed(1)} KB`
  console.log(`[icons] resources/tray.ico  ${kb(ico.length)}  头像 ${ICON_SIZES.join('/')}`)
  console.log(`[icons] resources/icon.png  ${kb(png256.length)}  256×256`)
  console.log(`[icons] build/icon.ico      ${kb(ico.length)}  打包用`)
}

main().catch((error) => {
  console.error('[icons] 失败：', error?.message ?? error)
  process.exit(1)
})
