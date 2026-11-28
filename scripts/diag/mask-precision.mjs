/**
 * 掩码精度体检：把 pet-mask（命中判定用）和立绘实际 alpha 逐像素对比
 * 用法: node scripts/diag/mask-precision.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const SIZE = 264
const ROOT = process.cwd()

async function alphaAt(file, size = SIZE) {
  const img = sharp(file).resize(size, size, { fit: 'fill' }).ensureAlpha()
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true })
  const out = new Uint8Array(size * size)
  let solid = 0
  for (let i = 0; i < size * size; i++) {
    const a = data[i * info.channels + 3]
    out[i] = a > 24 ? 1 : 0
    if (out[i]) solid++
  }
  return { mask: out, solid }
}

const skins = [
  {
    id: 'xiaoyi',
    art: path.join(ROOT, 'src/renderer/src/assets/pet/pet_main.webp'),
    mask: path.join(ROOT, 'resources/pet-mask.png')
  },
  {
    id: 'otter',
    art: path.join(ROOT, 'src/renderer/src/assets/pet/otter_idle.webp'),
    mask: path.join(ROOT, 'resources/pet-mask-otter.png')
  }
]

for (const s of skins) {
  if (!fs.existsSync(s.art) || !fs.existsSync(s.mask)) {
    console.log(`${s.id}: 缺文件 ${s.art} / ${s.mask}`)
    continue
  }
  const art = await alphaAt(s.art)
  const msk = await alphaAt(s.mask)
  let both = 0
  let maskOnly = 0
  let artOnly = 0
  for (let i = 0; i < SIZE * SIZE; i++) {
    const a = art.mask[i]
    const m = msk.mask[i]
    if (a && m) both++
    else if (m) maskOnly++
    else if (a) artOnly++
  }
  const precision = both / (both + maskOnly) // 掩码说是身体，实际也是身体
  const recall = both / (both + artOnly) // 实际是身体，掩码也覆盖了
  console.log(
    `${s.id}: 立绘实体 ${art.solid}px｜掩码实体 ${msk.solid}px｜重合 ${both}｜掩码多出 ${maskOnly}（${(
      (maskOnly / msk.solid) * 100
    ).toFixed(2)}%）｜漏掉 ${artOnly}（${((artOnly / art.solid) * 100).toFixed(2)}%）｜precision ${(
      precision * 100
    ).toFixed(1)}%｜recall ${(recall * 100).toFixed(1)}%`
  )
}

/* 给实机点测用：导出若干取样点的期望（1=该点是身体） */
const probes = [
  [132, 150],
  [132, 60],
  [132, 250],
  [40, 130],
  [225, 130],
  [70, 40],
  [132, 210],
  [20, 20],
  [244, 244]
]
const out = {}
for (const s of skins) {
  const msk = await alphaAt(s.mask)
  out[s.id] = probes.map(([x, y]) => ({ x, y, solid: msk.mask[y * SIZE + x] }))
}
fs.writeFileSync(path.join(ROOT, '.cache/mask-probes.json'), JSON.stringify(out, null, 2))
console.log('取样点期望已写入 .cache/mask-probes.json')
