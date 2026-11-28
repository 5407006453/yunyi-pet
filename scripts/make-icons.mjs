/**
 * 小驿图标流水线：一张立绘 → 托盘 .ico（多尺寸）+ 应用 .ico + 关于页 png。
 *
 * 为什么要有这个脚本：
 * 1) 之前 tray.ts 只找 resources/icon.png，那是 11-23 的初版立绘，且只有 256×256 一种尺寸；
 *    Windows 托盘区实际按 16/20/24/32 取图，单尺寸 PNG 会被系统强行缩小，边缘发虚。
 * 2) 立绘是全身站姿，直接缩到 16×16 只剩一团灰影，托盘上认不出是谁。
 *    托盘区只有 16–24px，那里能承载的信息只有「一张脸」——所以小尺寸用圆形头像章，
 *    大尺寸（窗口/安装器/关于页）才用全身。
 * 3) 立绘换新后托盘还得跟着换，手工导四五个尺寸必然漏。
 *    以后只改一个文件：resources/art/xiaoyi-master.png（或 .webp），跑 `npm run icons`。
 *
 * 用法：
 *   node scripts/make-icons.mjs
 *   node scripts/make-icons.mjs --src resources/art/xiaoyi-master.png
 *
 * 产出（全部可重建，别手工改）：
 *   resources/tray.ico          16/20/24/32/48 头像章 + 64/128/256 全身，托盘与窗口共用
 *   resources/icon.png          256×256 全身，设置页/关于页与旧路径兜底
 *   build/icon.ico              electron-builder 打包用（应用图标、安装器图标）
 *   resources/art/derived/tray-head.png  自动裁出的头部特写（仅供肉眼检查裁得准不准）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 主图候选：按顺序取第一个存在的；换成新立绘时优先放 resources/art/xiaoyi-master.* */
const SRC_CANDIDATES = [
  path.join(ROOT, 'resources', 'art', 'xiaoyi-master.png'),
  path.join(ROOT, 'resources', 'art', 'xiaoyi-master.webp'),
  path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet', 'pet_main@2x.webp'),
  path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet', 'pet_main.webp')
]

/**
 * 托盘小图候选（头部特写）。
 * 出图时若能单独给一张「头部特写」放这里最好——人画/生成的头部比算法裁的准。
 * 没有就从上图自动裁（见 headSquare）。
 */
const HEAD_CANDIDATES = [
  path.join(ROOT, 'resources', 'art', 'tray-head.png'),
  path.join(ROOT, 'resources', 'art', 'tray-head.webp')
]

/** 头像章的小尺寸；>=64 用全身，避免圆形章在大图标上浪费细节 */
const BADGE_SIZES = [16, 20, 24, 32, 48]
const FULL_SIZES = [64, 128, 256]

/** 品牌青色（与设置页 .swFoot / 高亮同源 #3fd8d0） */
const ACCENT = '#3fd8d0'
const BADGE_BG = '#1b2027'

function pickSource() {
  const explicit = process.argv.indexOf('--src')
  if (explicit > 0) {
    const given = path.resolve(ROOT, process.argv[explicit + 1] ?? '')
    if (!fs.existsSync(given)) {
      console.error(`[icons] 指定的主图不存在：${given}`)
      process.exit(1)
    }
    return given
  }
  for (const candidate of SRC_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate
  }
  console.error('[icons] 找不到主图。请把立绘放到 resources/art/xiaoyi-master.png，或用 --src 指定。')
  process.exit(1)
}

/**
 * 把「与图像四边相连的纯白背景」抠成透明。
 *
 * 为什么必须做：即梦出的图是 RGB 模式（PNG colortype=2），白底不透明。
 * 不抠的话圆章会被白底整块盖住，深底 #1b2027 与品牌青描边全看不见，
 * 16px 下在浅色任务栏上就是一个白点——比旧图标更糟。
 *
 * 为什么用 flood fill 而不是「所有白像素一律抠掉」：角色是银白发 + 白色外套，
 * 全局按亮度抠会把头发和外套打出洞。只有从边界连进来的白才是背景。
 */
async function knockoutWhite(input, tol = 232) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  if (!W || !H) throw new Error('抠白：读不到尺寸')

  const visited = new Uint8Array(W * H)
  const stack = []

  const tryPush = (x, y) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const p = y * W + x
    if (visited[p]) return
    const i = p * C
    if (data[i] < tol || data[i + 1] < tol || data[i + 2] < tol) return
    visited[p] = 1
    stack.push(p)
  }

  for (let x = 0; x < W; x += 1) {
    tryPush(x, 0)
    tryPush(x, H - 1)
  }
  for (let y = 0; y < H; y += 1) {
    tryPush(0, y)
    tryPush(W - 1, y)
  }

  while (stack.length > 0) {
    const p = stack.pop()
    const x = p % W
    const y = (p - x) / W
    tryPush(x + 1, y)
    tryPush(x - 1, y)
    tryPush(x, y + 1)
    tryPush(x, y - 1)
  }

  let hit = 0
  for (let p = 0; p < W * H; p += 1) {
    if (!visited[p]) continue
    data[p * C + 3] = 0
    hit += 1
  }
  console.log(
    `[icons] 抠白 ${W}x${H}：去掉 ${((hit / (W * H)) * 100).toFixed(1)}% 的边界白底`
  )
  return sharp(data, { raw: { width: W, height: H, channels: C } }).png().toBuffer()
}

/** 裁掉四周透明留白，再居中补成正方形，避免缩小后人物偏在一角 */
async function squareMaster(input) {
  const knocked = await knockoutWhite(input)
  const trimmed = await sharp(knocked).ensureAlpha().trim({ threshold: 8 }).toBuffer()
  const meta = await sharp(trimmed).metadata()
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  if (!w || !h) throw new Error('主图读不到尺寸')
  const side = Math.max(w, h)
  return sharp(trimmed)
    .extend({
      top: Math.floor((side - h) / 2),
      bottom: Math.ceil((side - h) / 2),
      left: Math.floor((side - w) / 2),
      right: Math.ceil((side - w) / 2),
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .png()
    .toBuffer()
}

/**
 * 从立绘里裁出「头部特写」。
 * 取上 48% 作为头部带，用 alpha 质心定位人物水平中心（立绘常略偏一侧），再裁正方形。
 */
async function headSquare(masterBuffer) {
  const meta = await sharp(masterBuffer).metadata()
  const W = meta.width ?? 0
  const H = meta.height ?? 0
  if (!W || !H) throw new Error('主图读不到尺寸')
  const bandH = Math.max(1, Math.round(H * 0.48))
  const band = await sharp(masterBuffer)
    .extract({ left: 0, top: 0, width: W, height: bandH })
    .toBuffer()

  // 用 64px 缩略图算质心，够准且不用逐像素扫大图
  const probe = await sharp(band).resize(64, 64, { fit: 'fill' }).ensureAlpha().raw().toBuffer({
    resolveWithObject: true
  })
  const px = probe.data
  const ch = probe.info.channels
  let sum = 0
  let weighted = 0
  for (let y = 0; y < probe.info.height; y += 1) {
    for (let x = 0; x < probe.info.width; x += 1) {
      const alpha = px[(y * probe.info.width + x) * ch + 3]
      if (alpha > 24) {
        sum += alpha
        weighted += alpha * x
      }
    }
  }
  const centerX = sum > 0 ? Math.round((weighted / sum / probe.info.width) * W) : Math.round(W / 2)

  const side = Math.min(W, Math.round(H * 0.62))
  const left = Math.min(Math.max(0, centerX - Math.round(side / 2)), Math.max(0, W - side))
  const top = Math.min(Math.max(0, Math.round(H * 0.02)), Math.max(0, H - side))
  return sharp(masterBuffer)
    .extract({ left, top, width: side, height: side })
    .png()
    .toBuffer()
}


/**
 * 托盘小图标：直接按目标尺寸画矢量猫头，不做「照片缩小」。
 *
 * 为什么不用头像特写：托盘只有 16–24px，照片缩到这个尺寸就是一块糊斑 —— 实测过，
 * 8 倍放大后只能看出「白色团块」，猫耳和眼睛全糊掉了。矢量图形没有细节可丢，
 * 16px 下依然是一只带两只三角耳的猫头，隔着一排图标也能一眼认出来。
 * 大尺寸（≥64px）才用立绘，那是任务栏/开始菜单/安装器，看得清细节，可以放人。
 */
function catMarkSvg(size) {
  const u = size / 256
  const f = (n) => (n * u).toFixed(2)
  const ring = Math.max(1, size * 0.055)
  return `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
    <circle cx="${f(128)}" cy="${f(128)}" r="${f(127)}" fill="${BADGE_BG}"/>
    <circle cx="${f(128)}" cy="${f(128)}" r="${f(122)}" fill="none" stroke="${ACCENT}" stroke-width="${ring.toFixed(2)}"/>
    <g fill="#eef4f2">
      <circle cx="${f(128)}" cy="${f(152)}" r="${f(62)}"/>
      <polygon points="${f(72)},${f(112)} ${f(46)},${f(40)} ${f(116)},${f(78)}"/>
      <polygon points="${f(184)},${f(112)} ${f(210)},${f(40)} ${f(140)},${f(78)}"/>
    </g>
    <g fill="${BADGE_BG}">
      <circle cx="${f(104)}" cy="${f(150)}" r="${f(11)}"/>
      <circle cx="${f(152)}" cy="${f(150)}" r="${f(11)}"/>
    </g>
    <ellipse cx="${f(128)}" cy="${f(186)}" rx="${f(6)}" ry="${f(4)}" fill="${BADGE_BG}"/>
  </svg>`
}

/** 渲染一档尺寸的托盘图标（矢量直出，16px 不糊） */
async function renderMark(size) {
  return sharp(Buffer.from(catMarkSvg(size)), { density: 72 * Math.max(1, 256 / size) })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

/** 手写 ICO 容器：每档塞一张 PNG（Vista 起系统原生支持，Win10/11 托盘无问题） */
function buildIco(entries) {
  const count = entries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(count, 4)

  const dirSize = 16 * count
  let offset = 6 + dirSize
  const dirs = []
  for (const entry of entries) {
    const dir = Buffer.alloc(16)
    // 256 在 ICO 里用 0 表示
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 0)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 1)
    dir.writeUInt8(0, 2) // 调色板数
    dir.writeUInt8(0, 3) // reserved
    dir.writeUInt16LE(1, 4) // color planes
    dir.writeUInt16LE(32, 6) // bpp
    dir.writeUInt32LE(entry.data.length, 8)
    dir.writeUInt32LE(offset, 12)
    dirs.push(dir)
    offset += entry.data.length
  }
  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.data)])
}

async function main() {
  const src = pickSource()
  console.log(`[icons] 主图：${path.relative(ROOT, src)}`)
  const master = await squareMaster(fs.readFileSync(src))

  // 托盘小尺寸已改为矢量直出（catMarkSvg），不再需要头部特写；
  // headSquare / HEAD_CANDIDATES 保留给「用真人特写做头像」的备选路线。

  const entries = []
  for (const size of BADGE_SIZES) {
    const data = await renderMark(size)
    entries.push({ size, data })
  }
  for (const size of FULL_SIZES) {
    const data = await sharp(master)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer()
    entries.push({ size, data })
  }

  const trayIco = buildIco(entries)
  fs.mkdirSync(path.join(ROOT, 'resources'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'resources', 'tray.ico'), trayIco)

  // 关于页/旧路径兜底：单张 256 png
  const png256 = entries.find((e) => e.size === 256).data
  fs.writeFileSync(path.join(ROOT, 'resources', 'icon.png'), png256)

  // electron-builder 的 build/ 目录：应用图标 + 安装器图标
  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), trayIco)

  const kb = (n) => `${(n / 1024).toFixed(1)} KB`
  console.log(
    `[icons] resources/tray.ico  ${kb(trayIco.length)}  头像章 ${BADGE_SIZES.join('/')} + 全身 ${FULL_SIZES.join('/')}`
  )
  console.log(`[icons] resources/icon.png  ${kb(png256.length)}  256×256`)
  console.log(`[icons] build/icon.ico      ${kb(trayIco.length)}  打包用`)
}

main().catch((error) => {
  console.error('[icons] 失败：', error?.message ?? error)
  process.exit(1)
})
