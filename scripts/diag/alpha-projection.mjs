import sharp from 'sharp'
const files = {
  otter: 'src/renderer/src/assets/pet/otter_idle.webp',
  xiaoyi: 'src/renderer/src/assets/pet/pet_main.webp'
}
for (const [k, f] of Object.entries(files)) {
  const { data, info } = await sharp(f).ensureAlpha().resize(264, 264, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height
  const col = new Array(w).fill(0), row = new Array(h).fill(0)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = data[(y * w + x) * 4 + 3]
    if (a > 24) { col[x]++; row[y]++ }
  }
  const cols = col.map((c, x) => ({ x, c })).filter(e => e.c > 0)
  const rs = row.map((r, y) => ({ y, r })).filter(e => e.r > 0)
  // 头部：上半部分列加权中心
  let sx = 0, sc = 0
  for (let y = 0; y < 130; y++) for (let x = 0; x < w; x++) {
    const a = data[(y * w + x) * 4 + 3]
    if (a > 24) { sx += x; sc++ }
  }
  console.log(k, 'cols', cols[0]?.x, '~', cols[cols.length-1]?.x, 'rows', rs[0]?.y, '~', rs[rs.length-1]?.y, 'headCenter', sc ? Math.round(sx/sc) : 0)
}
