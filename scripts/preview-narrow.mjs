import sharp from 'sharp'
const src = 'src/renderer/src/assets/pet/otter_idle.webp'
const base = await sharp(src).resize(264, 264, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
// 窗内可见立绘列 = [28 - L, 28 - L + 120)
const candidates = [
  { name: 'L-20', L: -20 },
  { name: 'L0', L: 0 },
  { name: 'L28', L: 28 },
  { name: 'L48', L: 48 },
  { name: 'L68', L: 68 }
]
for (const c of candidates) {
  const cropX = Math.max(0, 28 - c.L)
  await sharp(base).extract({ left: cropX, top: 0, width: 120, height: 264 }).toFile(`docs/otter-${c.name}.png`)
  console.log(c.name, 'cropX', cropX)
}
