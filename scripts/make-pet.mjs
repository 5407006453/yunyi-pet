/**
 * 桌宠本体图片流水线：九宫格 → 四态胸像（264×300）+ 主图 + 换装缩略图 + 点击掩码。
 *
 * 为什么要这个脚本：
 * 1) 原先 assets/pet/ 下的图是 11-24 的旧设计（黑耳、蓝瞳、旧外套），换新主图后不重算
 *    会出现「托盘是新脸、桌面上是旧人」的分裂。
 * 2) 即梦出的图是 RGB 模式、纯白不透明底色；不清底的话桌宠窗口里会带一块白方块。
 *    这里用「与四边连通的近白」做 flood fill，只清背景，不碰人物身上的白衣与银白发。
 * 3) 立绘是 919×1735 的竖长条（宽高比 0.53），塞进正方形框后只剩 141 宽、脸 62px，
 *    等于把她缩成一根手指。按高度铺满 420 又只得到胸像以下的全身，脸仍小。
 *    最终结论：显示框取 264×300 的胸像，按宽度铺满，脸才看得清。
 * 4) 九宫格九格本来就是同一套胸像取景，用同一个缩放系数铺满即可，
 *    不需要再按眼睛去猜——按眼睛对齐反而会出现「主图膝上、表情胸像」两套取景。
 * 5) 胸像是从全身图上裁下来的，底边是死直线；不柔化的话摆在桌面上像被横切一刀。
 *
 * 用法：
 *   node scripts/make-pet.mjs
 *   node scripts/make-pet.mjs --src resources/art/xiaoyi-master.png
 *   node scripts/make-pet.mjs --exp-sheet resources/art/expressions-sheet.png
 *   node scripts/make-pet.mjs --full        不用九宫格，走全身构图（备用路线）
 *   node scripts/make-pet.mjs --debug       额外输出对齐校验图
 *
 * 产出（全部可重建，别手工改）：
 *   src/renderer/src/assets/pet/pet_main.webp       264×300
 *   src/renderer/src/assets/pet/pet_main@2x.webp    528×600
 *   src/renderer/src/assets/pet/exp_<mood>(.@2x).webp   cold / ok / warn / think，同尺寸同脸位
 *   src/renderer/src/assets/pet/xiaoyi_thumb.webp   换装卡片 192×192（胸像）
 *   resources/pet-mask.png                          264×300 点击掩码（与 pet_main 同 alpha）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')
const MASK_OUT = path.join(ROOT, 'resources', 'pet-mask.png')

/**
 * 显示框：必须与 src/main/window.ts 的 PET_BOX、style.css 的 .petWrap 一致
 *
 * 为什么高是 300 而不是 420：九宫格表情是胸像（格子 512×512 里内容近乎正方形），
 * 按宽度铺满 264 之后高度就是 264，420 会在底部白白空出 150px——
 * 那 150px 不是「半身」，是透明空气，只会让气泡飘到离她很远的地方。
 */
const BOX_W = 264
const BOX_H = 300
const SCALE = 2 // @2x

const SRC_CANDIDATES = [
  path.join(ROOT, 'resources', 'art', 'xiaoyi-master.png'),
  path.join(ROOT, 'resources', 'art', 'xiaoyi-master.webp')
]

const SHEET_CANDIDATE = path.join(ROOT, 'resources', 'art', 'expressions-sheet.png')

/**
 * 九宫格 → 四个状态。索引按「行优先」：0=左上 … 8=右下。
 *
 * 为什么这么配（对着图选，不按情绪标签硬套）：
 *   0 中性冷淡   → cold   这正是「待机·冷酷」想要的
 *   4 皱眉凝视   → warn   警告时要"被盯住"的感觉，比张嘴惊讶更像拦截
 *   1 浅笑       → ok     确认入账只需要"她点头了"，不需要大笑（3 号太欢脱）
 *   7 半垂眼发呆 → think  解析中要"正在读"，8 号脸红不适用
 *
 * 3 号大笑、2 号张嘴惊讶、5 号含泪、6 号疲惫、8 号脸红暂不入册，
 * 留给以后「抓到宝宝」之类的彩蛋表情。
 */
const EXPRESSION_CELLS = { cold: 0, ok: 1, warn: 4, think: 7 }

const DEBUG = process.argv.includes('--debug')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}

function pickSheet() {
  const explicit = arg('exp-sheet')
  if (explicit) {
    const given = path.resolve(ROOT, explicit)
    if (!fs.existsSync(given)) {
      console.error(`[pet] 指定的九宫格不存在：${given}`)
      process.exit(1)
    }
    return given
  }
  return fs.existsSync(SHEET_CANDIDATE) ? SHEET_CANDIDATE : null
}

function pickSource() {
  const explicit = arg('src')
  if (explicit) {
    const given = path.resolve(ROOT, explicit)
    if (!fs.existsSync(given)) {
      console.error(`[pet] 指定的主图不存在：${given}`)
      process.exit(1)
    }
    return given
  }
  for (const c of SRC_CANDIDATES) if (fs.existsSync(c)) return c
  console.error('[pet] 找不到主图。请把立绘放到 resources/art/xiaoyi-master.png。')
  process.exit(1)
}

/**
 * 只抠「与图像四边连通的近白背景」。
 * flood fill 而不是全局亮度阈值：银白发与白外套是亮的，但和边缘不连通，不会被误伤。
 */
async function knockoutWhite(input, tol = 238) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  const visited = new Uint8Array(W * H)
  const stack = []
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const p = y * W + x
    if (visited[p]) return
    const i = p * C
    if (data[i] < tol || data[i + 1] < tol || data[i + 2] < tol) return
    visited[p] = 1
    stack.push(p)
  }
  for (let x = 0; x < W; x += 1) {
    push(x, 0)
    push(x, H - 1)
  }
  for (let y = 0; y < H; y += 1) {
    push(0, y)
    push(W - 1, y)
  }
  while (stack.length) {
    const p = stack.pop()
    const x = p % W
    const y = (p - x) / W
    push(x + 1, y)
    push(x - 1, y)
    push(x, y + 1)
    push(x, y - 1)
  }
  let hit = 0
  for (let p = 0; p < W * H; p += 1) {
    if (!visited[p]) continue
    data[p * C + 3] = 0
    hit += 1
  }
  return {
    buffer: await sharp(data, { raw: { width: W, height: H, channels: C } }).png().toBuffer(),
    removed: hit / (W * H)
  }
}

/**
 * 去白边（color decontamination）。
 *
 * 即梦导出的「透明 PNG」其实是「alpha 形状 + 白底合成后的 RGB」：
 * 轮廓上那一圈半透明像素的 RGB 仍是白的（实测第 1 格半透明像素里 44% 近白）。
 * 直接放到深色桌面上，这圈白就会显出灰蒙蒙的雾边，像贴纸没贴平。
 *
 * 做法：从完全不透明的像素往外，把颜色「扩散」进半透明区，alpha 原样保留。
 * 不采用「减白除法」(c - 255*(1-a))/a —— 当 a 很小时它会把噪声放大成黑边。
 */
async function decontaminateWhite(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  const done = new Uint8Array(W * H)
  const queue = []
  for (let p = 0; p < W * H; p += 1) {
    if (data[p * C + 3] >= 250) {
      done[p] = 1
      queue.push(p)
    }
  }
  let head = 0
  let touched = 0
  while (head < queue.length) {
    const p = queue[head]
    head += 1
    const x = p % W
    const y = (p - x) / W
    const sr = data[p * C]
    const sg = data[p * C + 1]
    const sb = data[p * C + 2]
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
        const q = ny * W + nx
        if (done[q]) continue
        if (data[q * C + 3] === 0) continue
        done[q] = 1
        data[q * C] = sr
        data[q * C + 1] = sg
        data[q * C + 2] = sb
        touched += 1
        queue.push(q)
      }
    }
  }
  return {
    buffer: await sharp(data, { raw: { width: W, height: H, channels: C } }).png().toBuffer(),
    touched
  }
}

/** 不透明像素的外接框（margin 用来忽略贴边杂点，九宫格切出来的格子边缘常有 1~3px 残留） */
async function alphaBox(buf, margin = 0) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  let x0 = W
  let y0 = H
  let x1 = -1
  let y1 = -1
  for (let y = margin; y < H - margin; y += 1) {
    for (let x = margin; x < W - margin; x += 1) {
      if (data[(y * W + x) * C + 3] > 16) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return null
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/**
 * 找青绿色瞳孔。
 *
 * 服装上也有青色（袜口环、鞋带），所以不能"取最大青色块"了事；
 * 这里找「面积接近、高度接近、水平分开、都在图上部的两块」，那只能是眼睛。
 * 找不到返回 null，调用方回落到比例取景。
 */
async function detectEyes(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  const isTeal = (x, y) => {
    const i = (y * W + x) * C
    if (data[i + 3] < 200) return false
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    return g > 140 && b > 130 && r < g - 50 && Math.abs(g - b) < 70
  }

  const seen = new Uint8Array(W * H)
  const blobs = []
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (seen[y * W + x] || !isTeal(x, y)) continue
      const stack = [[x, y]]
      seen[y * W + x] = 1
      let n = 0
      let x0 = x
      let x1 = x
      let y0 = y
      let y1 = y
      while (stack.length) {
        const [cx, cy] = stack.pop()
        n += 1
        if (cx < x0) x0 = cx
        if (cx > x1) x1 = cx
        if (cy < y0) y0 = cy
        if (cy > y1) y1 = cy
        for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
          const np = ny * W + nx
          if (seen[np] || !isTeal(nx, ny)) continue
          seen[np] = 1
          stack.push([nx, ny])
        }
      }
      blobs.push({ n, x0, x1, y0, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 })
    }
  }

  const minArea = Math.max(6, Math.round(W * H * 0.00002))
  const cand = blobs.filter((b) => b.n >= minArea && b.w / b.h > 0.4 && b.w / b.h < 2.6)
  if (cand.length < 2) return null

  let best = null
  let bestScore = Infinity
  for (let i = 0; i < cand.length; i += 1) {
    for (let j = i + 1; j < cand.length; j += 1) {
      const a = cand[i]
      const b = cand[j]
      const dx = Math.abs(a.cx - b.cx)
      const dy = Math.abs(a.cy - b.cy)
      // 眼睛必须水平分开（间距在宽度的 2%~30%），高度几乎齐平
      if (dx < W * 0.02 || dx > W * 0.3) continue
      if (dy > Math.max(dx * 0.5, H * 0.02)) continue
      const sizeRatio = Math.max(a.n, b.n) / Math.min(a.n, b.n)
      if (sizeRatio > 3.2) continue
      // 越低越可能是眼睛：面积接近 + 在上半身 + 高度齐平
      const score = (sizeRatio - 1) * 2 + (dy / H) * 10 + ((a.cy + b.cy) / 2 / H) * 1.5
      if (score < bestScore) {
        bestScore = score
        best = a.cx < b.cx ? { left: a, right: b } : { left: b, right: a }
      }
    }
  }
  if (!best) return null
  const { left, right } = best
  return {
    cx: (left.cx + right.cx) / 2,
    cy: (left.cy + right.cy) / 2,
    dist: right.cx - left.cx,
    left,
    right
  }
}

/** 把已抠白的全身图按高度铺满 BOX，水平居中，输出 BOX 画布（1×） */
async function fitFullBody(knocked) {
  const box = await alphaBox(knocked)
  if (!box) throw new Error('抠白后没有可用像素，检查主图是否纯白背景')
  const s = BOX_H / box.h
  const dw = Math.round(box.w * s)
  const dh = BOX_H
  const left = Math.round((BOX_W - dw) / 2)
  const body = await sharp(knocked)
    .extract({ left: box.x0, top: box.y0, width: box.w, height: box.h })
    .resize(dw, dh, { fit: 'fill' })
    .png()
    .toBuffer()
  const canvas = await sharp({
    create: { width: BOX_W, height: BOX_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  })
    .composite([{ input: body, left, top: 0 }])
    .png()
    .toBuffer()
  console.log(`[pet] 全身：源 ${box.w}×${box.h} → ${dw}×${dh} @ x=${left}（缩放 ${s.toFixed(3)}）`)
  return { canvas, scale: s, offsetX: left, offsetY: 0, box }
}

/**
 * 半身构图：裁「头顶到 bbox 高度的 ratio 处」，按高度铺满 BOX。
 *
 * 这条路线只在没有九宫格、或显式 --full 之外的兜底时用。
 * 有九宫格时以九宫格为准（见 alignExpression 的注释），因为九格同一套取景，
 * 天然保证四种状态脸的大小与位置完全一致。
 *
 * 关键：裁切以「脸」为中心，不是以不透明 bbox 为中心。
 * 她的站姿是头偏左、长发与衣摆甩向右侧，bbox 中心比脸偏右一百多像素，
 * 按 bbox 居中会把脸裁到框外（第一版就是这么错的）。
 */
async function fitBust(knocked, eyes, ratio = 0.4) {
  const box = await alphaBox(knocked)
  if (!box) throw new Error('抠白后没有可用像素，检查主图是否纯白背景')
  const cropH = Math.max(1, Math.round(box.h * ratio))
  const s = BOX_H / cropH
  const wantW = Math.round(BOX_W / s)
  const w = Math.min(wantW, box.w)
  const centerX = eyes ? eyes.cx : box.x0 + box.w / 2
  const left0 = Math.round(Math.max(box.x0, Math.min(centerX - w / 2, box.x1 - w + 1)))
  const body = await sharp(knocked)
    .extract({ left: left0, top: box.y0, width: w, height: cropH })
    .resize(BOX_W, BOX_H, { fit: 'fill' })
    .png()
    .toBuffer()
  const canvas = await sharp({
    create: { width: BOX_W, height: BOX_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  })
    .composite([{ input: body, left: 0, top: 0 }])
    .png()
    .toBuffer()
  console.log(
    `[pet] 半身：源 ${box.w}×${box.h} 裁 ${w}×${cropH} @ x=${left0}（以${eyes ? '脸' : 'bbox'}为中心 ${Math.round(centerX)}）→ ${BOX_W}×${BOX_H}（缩放 ${s.toFixed(3)}）`
  )
  return { canvas, scale: s, cropH, cropX: left0, cropY: box.y0, box }
}

/**
 * 九宫格格子 → BOX 画布（统一变换，不逐格检测）。
 *
 * 九个格子是同一张图生成的、构图一致，所以只用「不透明区域就位」这一个规则：
 * 顶边贴到 BOX_H 的 2%、高度占 BOX_H 的 92%。四格走同一条路，
 * 保证切表情时脸的大小与位置完全不动，只有表情在变。
 */
/**
 * 九宫格格子 → BOX 画布（按不透明区域铺满，作为没有眼睛时的兜底路径）。
 */
async function fitSheetCell(knocked) {
  // margin=6：切出来的格子四边常有 1~3px 没被 flood fill 吃掉的浅灰残留，
  // 不排掉的话 bbox 永远是整格，人物会被缩成一小点
  const box = await alphaBox(knocked, 6)
  if (!box) return null
  // 高度与宽度都要塞得进 BOX，取更紧的那个比例（否则会「composite must have same dimensions or smaller」）
  const s = Math.min((BOX_H * 0.92) / box.h, (BOX_W * 0.98) / box.w)
  const dw = Math.round(box.w * s)
  const dh = Math.round(box.h * s)
  const left = Math.round((BOX_W - dw) / 2)
  const top = Math.round((BOX_H - dh) / 2)
  const body = await sharp(knocked)
    .extract({ left: box.x0, top: box.y0, width: box.w, height: box.h })
    .resize(dw, dh, { fit: 'fill' })
    .png()
    .toBuffer()
  const png = await sharp({
    create: { width: BOX_W, height: BOX_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  })
    .composite([{ input: body, left, top }])
    .png()
    .toBuffer()
  return { png, bbox: box, scale: s, left, top }
}

/**
 * 九宫格单格 → BOX 画布。
 *
 * 为什么按「宽度铺满」而不按「瞳距对齐」：
 * 九宫格九格本来就是同一套胸像取景，只要用同一个缩放系数把宽度铺满，
 * 脸的大小和位置天然一致，不需要再用眼睛去猜。
 * 而按主图瞳距对齐会得到两种构图：主图是膝上半身（充满 420 高），
 * 表情格是胸像（只有 216 高），切表情时人会突然缩一半。
 * 所以这里让表情成为权威构图，主图也从 exp_cold 出。
 */
async function alignExpression(cell) {
  const knocked = await knockoutWhite(cell, 238)
  const clean = await decontaminateWhite(knocked.buffer)
  const box = await alphaBox(clean.buffer, 6)
  if (box.w <= 0 || box.h <= 0) return null

  const s = (BOX_W * 0.98) / box.w
  const dw = Math.max(1, Math.round(box.w * s))
  const dh = Math.max(1, Math.round(box.h * s))
  const left = Math.round((BOX_W - dw) / 2)
  // 垂直居中，但略微偏上：胸像的留白放到底部，头顶别顶边
  const top = Math.max(0, Math.round((BOX_H - dh) * 0.42))

  const fitted = await sharp(clean.buffer)
    .extract({ left: box.x0, top: box.y0, width: box.w, height: box.h })
    .resize(dw, dh, { fit: 'fill' })
    .png()
    .toBuffer()

  const png = await sharp({
    create: { width: BOX_W, height: BOX_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
  })
    .composite([{ input: fitted, left, top }])
    .png()
    .toBuffer()
  return { png, bbox: box, scale: s, left, top }
}

/**
 * 底边柔化：胸像是从全身图上裁下来的，底边是一条死直线，
 * 直接摆在桌面上像被切了一刀。这里在最后 FADE_H 像素上做 alpha 渐隐，
 * 让它像浮在桌面上而不是贴了一张贴纸。
 * 必须是「乘」到 alpha 上（dest-in），不能改成白色渐变，否则会出灰边。
 */
const FADE_H = 76

async function fadeBottom(pngBuffer, width, height, fadeH = FADE_H) {
  if (fadeH <= 0) return pngBuffer
  const top = Math.max(0, height - fadeH)
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
       <defs>
         <linearGradient id="f" x1="0" y1="0" x2="0" y2="1">
           <stop offset="0" stop-color="#fff" stop-opacity="1"/>
           <stop offset="1" stop-color="#fff" stop-opacity="0"/>
         </linearGradient>
       </defs>
       <rect x="0" y="0" width="${width}" height="${top}" fill="#fff"/>
       <rect x="0" y="${top}" width="${width}" height="${fadeH}" fill="url(#f)"/>
     </svg>`
  )
  return sharp(pngBuffer).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
}

async function writeWebp(pngBuffer, file, scale = 1, quality = 92) {
  const buf = await sharp(pngBuffer)
    .resize(BOX_W * scale, BOX_H * scale, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .webp({ quality, alphaQuality: 100 })
    .toBuffer()
  fs.writeFileSync(file, buf)
  return buf.length
}

/** 换装卡片缩略图：正方形，取上半身 */
async function makeThumb(knocked) {
  const box = await alphaBox(knocked)
  const side = Math.round(Math.min(box.w, box.h * 0.62))
  const cx = Math.round(box.x0 + box.w / 2)
  const left = Math.max(box.x0, Math.min(cx - Math.round(side / 2), box.x1 - side + 1))
  const top = box.y0
  const h = Math.min(side, box.y1 - top + 1)
  return sharp(knocked)
    .extract({ left, top, width: side, height: h })
    .resize(192, 192, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 90, alphaQuality: 100 })
    .toBuffer()
}

async function main() {
  const src = pickSource()
  const useFull = process.argv.includes('--full')
  const sheet = pickSheet()
  console.log(
    `[pet] 主图：${path.relative(ROOT, src)}  目标显示框 ${BOX_W}×${BOX_H}  构图：${useFull ? '全身' : sheet ? '胸像(九宫格为准)' : '半身(膝上)'}`
  )

  const knocked = await knockoutWhite(fs.readFileSync(src))
  const clean = await decontaminateWhite(knocked.buffer)
  console.log(
    `[pet] 抠白：去掉 ${(knocked.removed * 100).toFixed(1)}% 边界白底；去白边：重着色 ${clean.touched} 个半透明像素`
  )

  fs.mkdirSync(OUT, { recursive: true })

  /** 四态图（PNG，已含底边渐隐），有九宫格时由九宫格出，否则共用主图 */
  const moods = {}

  if (sheet) {
    console.log(`[pet] 表情九宫格：${path.relative(ROOT, sheet)}`)
    const meta = await sharp(sheet).metadata()
    const cw = Math.floor((meta.width ?? 0) / 3)
    const ch = Math.floor((meta.height ?? 0) / 3)
    if (!cw || !ch) throw new Error('九宫格读不到尺寸')
    console.log(`[pet] 单格 ${cw}×${ch}`)

    for (const [mood, index] of Object.entries(EXPRESSION_CELLS)) {
      const col = index % 3
      const row = Math.floor(index / 3)
      const cell = await sharp(sheet)
        .extract({ left: col * cw, top: row * ch, width: cw, height: ch })
        .png()
        .toBuffer()
      const aligned = await alignExpression(cell)
      if (!aligned) {
        console.log(`[pet] exp_${mood} 跳过：格子抠白后是空的`)
        continue
      }
      const faded = await fadeBottom(aligned.png, BOX_W, BOX_H)
      moods[mood] = faded
      const len1 = await writeWebp(faded, path.join(OUT, `exp_${mood}.webp`), 1)
      const len2 = await writeWebp(faded, path.join(OUT, `exp_${mood}@2x.webp`), SCALE)
      console.log(
        `[pet] exp_${mood} ← 第${index + 1}格（缩放 ${aligned.scale.toFixed(3)} @ ${aligned.left},${aligned.top}）` +
          `  ${BOX_W}=${len1}B ${BOX_W * SCALE}=${len2}B`
      )
      if (DEBUG) fs.writeFileSync(path.join(ROOT, 'resources', 'art', `debug-exp-${mood}.png`), faded)
    }
  }

  // 权威构图：有九宫格就用 cold 当主图，保证「主图 == 待机脸」，不会出现两套取景
  let bodyFaded
  if (moods.cold) {
    bodyFaded = moods.cold
    console.log('[pet] 主图取 exp_cold（与待机状态同一张，避免主图/表情两套取景）')
  } else {
    const eyes0 = await detectEyes(clean.buffer)
    if (!eyes0) console.log('[pet] 警告：主图未检出双眼，半身将按 bbox 居中')
    const body = useFull ? await fitFullBody(clean.buffer) : await fitBust(clean.buffer, eyes0)
    bodyFaded = useFull ? body.canvas : await fadeBottom(body.canvas, BOX_W, BOX_H)
    for (const mood of Object.keys(EXPRESSION_CELLS)) {
      if (moods[mood]) continue
      moods[mood] = bodyFaded
      await writeWebp(bodyFaded, path.join(OUT, `exp_${mood}.webp`), 1)
      await writeWebp(bodyFaded, path.join(OUT, `exp_${mood}@2x.webp`), SCALE)
    }
    console.log('[pet] 没有九宫格，四种状态共用主图')
  }

  // 胸像底边柔化已在上面做过；这里只负责落 pet_main / 缩略图 / 掩码
  const mainLen = await writeWebp(bodyFaded, path.join(OUT, 'pet_main.webp'), 1)
  const main2xLen = await writeWebp(bodyFaded, path.join(OUT, 'pet_main@2x.webp'), SCALE)
  const thumb = await makeThumb(clean.buffer)
  fs.writeFileSync(path.join(OUT, 'xiaoyi_thumb.webp'), thumb)
  console.log(
    `[pet] pet_main ${BOX_W}×${BOX_H}=${mainLen}B  ${BOX_W * 2}×${BOX_H * 2}=${main2xLen}B  thumb=${thumb.length}B` +
      (useFull ? '' : `  底边渐隐 ${FADE_H}px`)
  )

  // 点击掩码：与 pet_main 完全同 alpha，主进程按 BOX 尺寸读取
  const maskBuf = await sharp(bodyFaded).resize(BOX_W, BOX_H).png({ compressionLevel: 9 }).toBuffer()
  fs.writeFileSync(MASK_OUT, maskBuf)
  console.log(`[pet] resources/pet-mask.png ${BOX_W}×${BOX_H} ${maskBuf.length}B`)

  if (DEBUG) {
    const strip = []
    const names = ['pet_main', ...Object.keys(EXPRESSION_CELLS).map((m) => `exp_${m}`)]
    for (const n of names) {
      const p = path.join(OUT, `${n}.webp`)
      if (!fs.existsSync(p)) continue
      strip.push({ input: await sharp(p).resize(BOX_W, BOX_H, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer() })
    }
    const totalW = strip.length * (BOX_W + 12) + 12
    const comps = strip.map((s, i) => ({ input: s.input, left: 12 + i * (BOX_W + 12), top: 12 }))
    await sharp({ create: { width: totalW, height: BOX_H + 24, channels: 4, background: { r: 24, g: 28, b: 34, alpha: 255 } } })
      .composite(comps)
      .png()
      .toFile(path.join(ROOT, 'resources', 'art', 'debug-strip.png'))
    console.log(`[pet] 校验图 → resources/art/debug-strip.png（${names.join(' | ')}）`)
  }

  console.log('[pet] 完成')
}

main().catch((e) => {
  console.error('[pet] 失败：', e?.message ?? e)
  process.exit(1)
})
