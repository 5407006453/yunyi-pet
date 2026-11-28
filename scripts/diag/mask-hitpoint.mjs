// 解析 otter 掩码，找窄态（shiftX=-28）头部实体安全落点
import sharp from 'sharp'
import fs from 'node:fs'
import path from 'node:path'

const maskPath = path.join(process.cwd(), 'resources', 'pet-mask-otter.png')
const buf = fs.readFileSync(maskPath)
sharp(buf).ensureAlpha().resize(264, 264, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => {
  const ch = info.channels
  const shiftX = -28 // COLLAPSED_SHIFT.left
  const PET_LEFT = 28, PET_TOP = 4
  // 收集窄态窗口内 (lx in 0..119) 的实体点，按行统计
  const rows = {}
  let best = null
  for (let my = 0; my < 264; my++) {
    for (let mx = 0; mx < 264; mx++) {
      const a = data[(my * 264 + mx) * ch + (ch - 1)]
      if (a <= 24) continue
      const lx = mx + PET_LEFT + shiftX
      const ly = my + PET_TOP
      if (lx < 0 || lx > 119) continue
      rows[ly] = rows[ly] || []
      rows[ly].push(lx)
    }
  }
  const ys = Object.keys(rows).map(Number).sort((a, b) => a - b)
  console.log('窄态实体行范围 y:', ys[0], '~', ys[ys.length - 1])
  // 取头部区域（上半段）最宽的一行，选其中点
  const headRows = ys.filter((y) => y >= 10 && y <= 120)
  let widest = null
  for (const y of headRows) {
    const xs = rows[y]
    const w = Math.max(...xs) - Math.min(...xs)
    if (!widest || w > widest.w) widest = { y, w, min: Math.min(...xs), max: Math.max(...xs) }
  }
  const cx = Math.round((widest.min + widest.max) / 2)
  console.log('头部最宽行:', JSON.stringify(widest), '→ 落点 lx,ly =', cx, widest.y)
  console.log('屏内落点（窗 x=0,y=678）:', cx, 678 + widest.y)
})
