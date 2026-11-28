#!/usr/bin/env node
/**
 * 出图验收：拿到新素材先跑这条，10 秒告诉你能不能直接用。
 *
 * 用法：
 *   node scripts/check-art.mjs                # 查 resources/art/ 下三个标准母版
 *   node scripts/check-art.mjs 图.png          # 查指定文件
 *   node scripts/check-art.mjs --final        # 额外检查成品 assets/pet/*.webp
 *
 * 只检查**像素级确定的事实**（尺寸、可抠性、安全边、是否实心背景）。
 * 水印不做自动识别——她的银白发、白外套本身就是低饱和高亮像素，
 * 用颜色判水印会 100% 误判（实测误报 19%~49%）。水印列入人工确认项。
 *
 * BLOCK = 不能用，必须重出
 * WARN  = 能用，但要多一步或效果打折
 *
 * 退出码：0 可用 / 1 有 BLOCK / 2 脚本自身出错
 */
import sharp from 'sharp'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const ART = path.join(ROOT, 'resources', 'art')
const PET = path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'pet')
const WHITE_TOL = 238

const STANDARD = [
  { file: 'xiaoyi-master.png', kind: 'single', min: [1024, 1536], label: '主图（全身立绘）' },
  { file: 'tray-head.png', kind: 'single', min: [1024, 1024], label: '头部特写' },
  { file: 'expressions-sheet.png', kind: 'sheet', min: [1536, 1536], label: '表情九宫格' },
]

const CELL_NAMES = [
  '中性冷淡', '浅笑', '大笑闭眼',
  '张嘴惊讶', '皱眉凝视', '含泪委屈',
  '半垂眼疲惫', '半垂眼平静', '脸红',
]

let blockers = 0
let warns = 0
const block = (m) => { blockers++; console.log(`  ✗ BLOCK  ${m}`) }
const warn = (m) => { warns++; console.log(`  ! WARN   ${m}`) }
const ok = (m) => console.log(`  ✓ ${m}`)
const info = (m) => console.log(`  · ${m}`)

/** 洪水填充求前景：只有与四边连通的近白算背景（银白发不吃亏） */
async function analyze(buf) {
  const { data, info: meta } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: W, height: H, channels: C } = meta
  const total = W * H
  const bg = new Uint8Array(total)
  const queue = new Int32Array(total)
  let tail = 0
  const isBgColor = (p) => {
    const i = p * C
    return data[i] >= WHITE_TOL && data[i + 1] >= WHITE_TOL && data[i + 2] >= WHITE_TOL
  }
  const seed = (p) => {
    if (bg[p] || !isBgColor(p)) return
    bg[p] = 1
    queue[tail++] = p
  }
  for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x) }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1) }
  for (let h = 0; h < tail; h++) {
    const p = queue[h]
    const x = p % W
    if (x + 1 < W) seed(p + 1)
    if (x > 0) seed(p - 1)
    if (p + W < total) seed(p + W)
    if (p - W >= 0) seed(p - W)
  }
  let x0 = W, y0 = H, x1 = -1, y1 = -1, fg = 0
  for (let p = 0; p < total; p++) {
    if (bg[p]) continue
    if (data[p * C + 3] < 16) continue
    fg++
    const x = p % W
    const y = (p - x) / W
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  return {
    W, H, total, fgCount: fg,
    bgRatio: total ? 1 - fg / total : 0,
    box: x1 < 0 ? null : { x0, y0, x1, y1 },
  }
}

async function checkSingle(a, label, minW, minH) {
  if (a.W < minW || a.H < minH) block(`尺寸不足：要求 ≥${minW}×${minH}，当前 ${a.W}×${a.H}`)
  else ok(`尺寸达标（≥${minW}×${minH}）`)

  if (!a.box) { block('抠掉背景后什么都没有，等于空图'); return }
  if (a.bgRatio < 0.03) {
    block(`可抠背景只占 ${(a.bgRatio * 100).toFixed(1)}% → 背景不是纯白或不是纯色，抠不干净，必须重出`)
    return
  }
  ok(`可抠背景 ${(a.bgRatio * 100).toFixed(1)}%`)

  const padX = Math.min(a.box.x0, a.W - 1 - a.box.x1) / a.W
  const padY = Math.min(a.box.y0, a.H - 1 - a.box.y1) / a.H
  const pad = Math.min(padX, padY) * 100
  if (pad < 1) warn(`人物贴边（安全边 ${pad.toFixed(1)}%）→ 裁切/缩小时会被切到，建议重出留白 ≥5%`)
  else if (pad < 5) warn(`安全边 ${pad.toFixed(1)}%（建议 ≥5%）`)
  else ok(`安全边 ${pad.toFixed(1)}%`)
}

async function checkOne(item) {
  const full = path.isAbsolute(item.file) ? item.file : path.join(ART, item.file)
  console.log(`\n── ${item.label}  ${path.basename(full)}`)
  if (!fs.existsSync(full)) { block('文件不存在'); return }

  const buf = fs.readFileSync(full)
  const meta = await sharp(buf).metadata()
  const W = meta.width ?? 0
  const H = meta.height ?? 0
  info(`${W}×${H}  ${(buf.length / 1024).toFixed(1)} KB  format=${meta.format}  hasAlpha=${meta.hasAlpha}`)

  if (meta.hasAlpha) ok('已有 alpha 通道（真透明可直接用）')
  else warn('无 alpha 通道（白底图）→ 流水线会抠白，能用；想要更干净边缘建议重出为透明 PNG')

  const a = await analyze(buf)

  if (item.kind === 'sheet') {
    await checkSheet(buf, a, W, H)
  } else {
    await checkSingle(a, item.label, item.min[0], item.min[1])
  }

  info('人工确认：右下角无「豆包AI生成」等水印字样（自动检测会误判白发，故不自动判）')
}

async function checkSheet(buf, a, W, H) {
  if (W < 1536 || H < 1536) block(`尺寸不足：要求 ≥1536×1536，当前 ${W}×${H}`)
  else ok(`尺寸达标（≥${W >= 1536 ? 1536 : W}×${H >= 1536 ? 1536 : H}）`)
  if (W % 3 !== 0 || H % 3 !== 0) warn(`画布不能被 3 整除（${W}×${H}），切格会有 1px 偏移`)

  const cw = Math.floor(W / 3)
  const chh = Math.floor(H / 3)
  info(`单格 ${cw}×${chh}`)

  let bad = 0
  let touched = 0
  for (let i = 0; i < 9; i++) {
    const cell = await sharp(buf)
      .ensureAlpha()
      .extract({ left: (i % 3) * cw, top: Math.floor(i / 3) * chh, width: cw, height: chh })
      .png()
      .toBuffer()
    const ca = await analyze(cell)
    if (!ca.box) { warn(`第 ${i + 1} 格（${CELL_NAMES[i]}）是空的`); bad++; continue }
    if (ca.bgRatio < 0.03) { warn(`第 ${i + 1} 格（${CELL_NAMES[i]}）背景抠不掉（可抠 ${(ca.bgRatio * 100).toFixed(1)}%）`); bad++; continue }
    const touches =
      ca.box.x0 <= 1 || ca.box.y0 <= 1 || ca.box.x1 >= cw - 2 || ca.box.y1 >= chh - 2
    if (touches) { info(`第 ${i + 1} 格（${CELL_NAMES[i]}）胸像撑满格内（正常，缩小会自动内缩）`); touched++ }
  }
  if (!bad) ok(`九格抠白均成功${touched ? `（${touched} 格胸像撑满格内，正常）` : '、人物未越界'}`)
  else info(`九格中 ${bad} 处需注意（仍可用，但可能略挤）`)
}

/** --final：成品是否实心背景（真正的白方块故障） */
async function checkFinal() {
  console.log('\n══ 成品检查（assets/pet/*.webp）══')
  const want = ['pet_main.webp', 'pet_main@2x.webp', 'exp_cold.webp', 'exp_think.webp', 'exp_ok.webp', 'exp_warn.webp', 'xiaoyi_thumb.webp']
  for (const name of want) {
    const full = path.join(PET, name)
    if (!fs.existsSync(full)) { block(`${name} 不存在`); continue }
    const buf = fs.readFileSync(full)
    const meta = await sharp(buf).metadata()
    if (!meta.hasAlpha) { block(`${name} 没有 alpha 通道（会显示成白方块）`); continue }
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const total = data.length / info.channels
    let solid = 0
    for (let p = 0; p < total; p++) if (data[p * info.channels + 3] > 250) solid++
    const ratio = solid / total
    if (ratio > 0.92) block(`${name} 不透明像素 ${(ratio * 100).toFixed(1)}% → 背景是实心的，会显示成白方块`)
    else ok(`${name} ${meta.width}×${meta.height}  不透明 ${(ratio * 100).toFixed(0)}%（背景已透明）`)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const asFinal = argv.includes('--final')
  const args = argv.filter((x) => !x.startsWith('-'))

  console.log('云驿灵宠 · 出图验收')
  console.log(`仓库：${ROOT}`)

  if (!args.length) {
    for (const item of STANDARD) await checkOne(item)
  } else {
    for (const f of args) {
      const base = path.basename(f)
      const isSheet = base.includes('sheet') || f.includes('九宫格')
      await checkOne({
        file: f,
        kind: isSheet ? 'sheet' : 'single',
        min: isSheet ? [1536, 1536] : [512, 512],
        label: base,
      })
    }
  }

  if (asFinal) await checkFinal()

  console.log('\n' + '─'.repeat(48))
  if (blockers) {
    console.log(`结论：${blockers} 个 BLOCK、${warns} 个 WARN —— 有必须重出的项，见上`)
    process.exit(1)
  }
  console.log(`结论：可用${warns ? `（${warns} 个 WARN 不影响使用）` : ''} → 接着跑 npm run pet && npm run icons`)
}

main().catch((e) => {
  console.error('验收脚本自身出错：', e)
  process.exit(2)
})
