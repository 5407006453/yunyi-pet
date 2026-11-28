/**
 * 命中区几何报告（只读，不改任何代码/配置）
 *
 * 用法（仓库根目录）：
 *   node scripts/diag/hit-region-report.mjs
 *   node scripts/diag/hit-region-report.mjs --win-y 678
 *
 * 输出：
 *   - 贴边收起态（纯 CSS 位移：left:-119px + rotate(24deg)）下，
 *     立绘 alpha 实体在窗口内 / 屏幕上的包围盒与逐行宽度
 *   - 头部 alpha 区域（按立绘行切分：top 0~140 视作头部）的宽度与位置
 *   - 气泡矩形（.bubble：left:50%、top:12px、max-width:264px）与立绘的
 *     水平/垂直间隙，用于判断命中区是否连续
 */
import sharp from 'sharp'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SIZE = 264
const PET_BOX = { left: 28, top: 4, size: 264 }
const WIN = { w: 320, h: 380 }
const ORIGIN = { x: SIZE * 0.5, y: SIZE * 0.97 } // transform-origin: 50% 97%
const COLLAPSED = { left: -119, top: 4, deg: 24 } // data-snap=left,data-expanded=false
const ALPHA_MIN = 24

const winYArg = process.argv.indexOf('--win-y')
const WIN_Y = winYArg > -1 ? Number(process.argv[winYArg + 1]) : 678

function rotatePoint(ax, ay, deg) {
  const rad = (deg * Math.PI) / 180
  const dx = ax - ORIGIN.x
  const dy = ay - ORIGIN.y
  return {
    x: ORIGIN.x + dx * Math.cos(rad) - dy * Math.sin(rad),
    y: ORIGIN.y + dx * Math.sin(rad) + dy * Math.cos(rad)
  }
}

async function loadMask(file) {
  const raw = await sharp(path.join(ROOT, 'resources', file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height, channels } = raw.info
  // 关键：主进程 buildMask 与渲染层 canvas 都把掩码硬拉伸到 PET_BOX.size(264) x 264，
  // 所以这里也按同一拉伸规则采样（水獭掩码原生 180x264 → 横向 ×1.4667）。
  const data = new Uint8Array(SIZE * SIZE)
  for (let ty = 0; ty < SIZE; ty++) {
    const sy = Math.min(height - 1, Math.floor((ty * height) / SIZE))
    for (let tx = 0; tx < SIZE; tx++) {
      const sx = Math.min(width - 1, Math.floor((tx * width) / SIZE))
      data[ty * SIZE + tx] = raw.data[(sy * width + sx) * channels + 3] ?? 0
    }
  }
  return { data, native: { width, height }, channels }
}

function analyse(data, mode, clip) {
  // mode: 'rest'（展开、无位移无旋转）| 'left'（贴左收起）| 'right'（贴右收起）
  const shift = mode === 'left' ? COLLAPSED.left : mode === 'right' ? 175 : PET_BOX.left
  const deg = mode === 'left' ? 24 : mode === 'right' ? -24 : 0
  const clipX0 = clip ? clip[0] : 0
  const clipX1 = clip ? clip[1] : WIN.w - 1
  const rows = new Array(WIN.h).fill(null)
  let count = 0
  let bx0 = Infinity
  let bx1 = -Infinity
  let by0 = Infinity
  let by1 = -Infinity
  let headBx0 = Infinity
  let headBx1 = -Infinity
  let headBy0 = Infinity
  let headBy1 = -Infinity
  let headCount = 0
  for (let ay = 0; ay < SIZE; ay++) {
    for (let ax = 0; ax < SIZE; ax++) {
      const a = data[(ay * SIZE + ax) * 4 + 3]
      if (a <= ALPHA_MIN) continue
      const p = rotatePoint(ax, ay, deg)
      const wx = p.x + shift
      const wy = p.y + PET_BOX.top
      if (wx < clipX0 || wx > clipX1 || wy < 0 || wy >= WIN.h) continue
      count++
      bx0 = Math.min(bx0, wx)
      bx1 = Math.max(bx1, wx)
      by0 = Math.min(by0, wy)
      by1 = Math.max(by1, wy)
      if (ay <= 140) {
        headCount++
        headBx0 = Math.min(headBx0, wx)
        headBx1 = Math.max(headBx1, wx)
        headBy0 = Math.min(headBy0, wy)
        headBy1 = Math.max(headBy1, wy)
      }
      const ry = Math.floor(wy)
      if (!rows[ry]) rows[ry] = { min: wx, max: wx, n: 0 }
      rows[ry].min = Math.min(rows[ry].min, wx)
      rows[ry].max = Math.max(rows[ry].max, wx)
      rows[ry].n++
    }
  }
  return { shift, deg, clip: [clipX0, clipX1], count, bbox: { x0: bx0, x1: bx1, y0: by0, y1: by1 }, head: { count: headCount, x0: headBx0, x1: headBx1, y0: headBy0, y1: headBy1 }, rows }
}

function fmt(n) {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null
}

async function main() {
  const skins = [
    { id: 'xiaoyi', label: '白毛猫娘', file: 'pet-mask.png' },
    { id: 'otter', label: '水獭娘', file: 'pet-mask-otter.png' }
  ]
  const report = { window: WIN, petBox: PET_BOX, origin: ORIGIN, alphaMin: ALPHA_MIN, winY: WIN_Y, skins: {} }
  for (const skin of skins) {
    const mask = await loadMask(skin.file)
    const data = mask.data
    const modes = {}
    for (const mode of ['rest', 'left', 'right']) modes[mode] = analyse(data, mode)
    // 贴边收起态的“可见条带”宽度：窗口在屏内 x=0 时即 bbox.x1
    report.skins[skin.id] = { label: skin.label, file: skin.file, native: mask.native, modes }
  }

  // 气泡几何：max-width 264，居中于窗口（left:50% + translateX(-50%)），top:12px
  // 高度按 1 行 / 2 行 / 3 行文本估算（font-size 12px、line-height 1.4、padding 7px*2、border 1px*2）
  const bubble = { x0Max: WIN.w / 2 - 264 / 2, x1Max: WIN.w / 2 + 264 / 2, top: 12 }
  const lineH = 12 * 1.4
  const padBorder = 7 * 2 + 1 * 2
  const bubbleHeights = { 1: Math.round(lineH + padBorder), 2: Math.round(lineH * 2 + padBorder), 3: Math.round(lineH * 3 + padBorder) }
  report.bubble = { ...bubble, heights: bubbleHeights }

  // 连续性判断：气泡底边与收起态立绘顶边的垂直关系；水平上是否与立绘 bbox 相交
  const gaps = {}
  for (const skin of skins) {
    const st = report.skins[skin.id].modes.left
    const b = {}
    for (const [lines, h] of Object.entries(bubbleHeights)) {
      const bottom = bubble.top + h
      b[lines] = {
        bubbleBottom: bottom,
        petTop: fmt(st.bbox.y0),
        verticalGap: fmt(st.bbox.y0 - bottom), // <0 表示垂直重叠
        horizontalOverlap: fmt(Math.min(bubble.x1Max, st.bbox.x1) - Math.max(bubble.x0Max, st.bbox.x0))
      }
    }
    gaps[skin.id] = b
  }
  report.continuity = gaps

  console.log(JSON.stringify(report, (k, v) => (k === 'rows' ? undefined : v), 2))

  // 人类可读摘要
  for (const skin of skins) {
    const r = report.skins[skin.id]
    const l = r.modes.left
    const right = r.modes.right
    const rest = r.modes.rest
    console.log(`\n=== ${r.label} (${r.file}) ===`)
    console.log(`展开态 alpha bbox: x ${fmt(rest.bbox.x0)}~${fmt(rest.bbox.x1)} (宽 ${fmt(rest.bbox.x1 - rest.bbox.x0 + 1)}), y ${fmt(rest.bbox.y0)}~${fmt(rest.bbox.y1)} | 实体像素 ${rest.count}`)
    console.log(`左侧收起态(左移119/旋转24°) alpha bbox: 窗口内 x ${fmt(l.bbox.x0)}~${fmt(l.bbox.x1)} (宽 ${fmt(l.bbox.x1 - l.bbox.x0 + 1)}), y ${fmt(l.bbox.y0)}~${fmt(l.bbox.y1)} | 屏内 x ${fmt(l.bbox.x0)}~${fmt(l.bbox.x1)}, y ${fmt(l.bbox.y0 + WIN_Y)}~${fmt(l.bbox.y1 + WIN_Y)} | 实体像素 ${l.count}`)
    console.log(`  头部(立绘 y<=140) alpha: 窗口内 x ${fmt(l.head.x0)}~${fmt(l.head.x1)} (宽 ${fmt(l.head.x1 - l.head.x0 + 1)}), y ${fmt(l.head.y0)}~${fmt(l.head.y1)} | 屏内 y ${fmt(l.head.y0 + WIN_Y)}~${fmt(l.head.y1 + WIN_Y)} | 像素 ${l.head.count}`)
    console.log(`  右侧收起态(右移147/旋转-24°) alpha bbox: 窗口内 x ${fmt(right.bbox.x0)}~${fmt(right.bbox.x1)} (宽 ${fmt(right.bbox.x1 - right.bbox.x0 + 1)}), y ${fmt(right.bbox.y0)}~${fmt(right.bbox.y1)} | 实体像素 ${right.count}`)
    console.log(`  右侧头部(立绘 y<=140) alpha: 窗口内 x ${fmt(right.head.x0)}~${fmt(right.head.x1)} (宽 ${fmt(right.head.x1 - right.head.x0 + 1)}), y ${fmt(right.head.y0)}~${fmt(right.head.y1)}`)
    console.log(`  收起态每 10px 行宽抽样（窗口内坐标，x 上限 320）:`)
    for (let y = Math.floor(l.bbox.y0); y <= Math.floor(l.bbox.y1); y += 10) {
      const row = l.rows[y]
      console.log(`    y=${y} (屏 ${y + WIN_Y}) ${row ? `x ${Math.round(row.min)}~${Math.round(row.max)} 宽 ${Math.round(row.max - row.min + 1)}` : '空'}`)
    }
    const c = report.continuity[skin.id]
    console.log(`  气泡(264 宽, top12) vs 立绘顶边 y=${fmt(l.bbox.y0)}:`)
    for (const [lines, v] of Object.entries(c)) {
      console.log(`    ${lines} 行文本: 气泡底 ${v.bubbleBottom} → 垂直间隙 ${v.verticalGap}px（负=重叠）, 水平重叠 ${v.horizontalOverlap}px`)
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
