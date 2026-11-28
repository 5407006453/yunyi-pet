import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ev = join(here, '..', 'docs', '证据_P0-D2_D3_2026-11-24')

// 两个"最能看出糊/锐"的细节区：猫耳内构、白毛发丝
const REGIONS = [
  { name: '猫耳内构 ×400', left: 186, top: 12, width: 100, height: 84 },
  { name: '白毛发丝 ×400', left: 92, top: 96, width: 100, height: 84 }
]
const ZOOM = 4
const PAD = 16
const LABEL = 40

const W = REGIONS.map((r) => r.width * ZOOM)
const maxW = Math.max(...W)
const H = REGIONS.map((r) => r.height * ZOOM)

const totalW = maxW * 2 + PAD * 3
const totalH = PAD + LABEL + H[0] + PAD + LABEL + H[1] + PAD

const label = (title, sub, w, x, y) =>
  Buffer.from(`<svg width="${w}" height="${LABEL}" xmlns="http://www.w3.org/2000/svg">
    <text x="0" y="20" font-family="Microsoft YaHei,sans-serif" font-size="17" fill="#E8F1FA">${title}</text>
    <text x="0" y="36" font-family="Consolas,monospace" font-size="12" fill="#8FA6BC">${sub}</text>
  </svg>`)

const cache = {}
for (const f of ['D4-before.png', 'D4-after-v2.png']) cache[f] = sharp(join(ev, f))

const comps = []
comps.push({
  input: Buffer.from(
    `<svg width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${totalW}" height="${totalH}" fill="#0E1620"/>
      <text x="${PAD}" y="${PAD + 22}" font-family="Microsoft YaHei,sans-serif" font-size="18" fill="#FFFFFF">优化前（512 → 264，浏览器二次重采样）</text>
      <text x="${PAD * 2 + maxW}" y="${PAD + 22}" font-family="Microsoft YaHei,sans-serif" font-size="18" fill="#FFFFFF">优化后（264 1:1 + 锐化 + 淡描边）</text>
    </svg>`
  ),
  left: 0,
  top: 0
})

let y = PAD + LABEL
for (let i = 0; i < REGIONS.length; i++) {
  const r = REGIONS[i]
  for (const [j, f] of ['D4-before.png', 'D4-after-v2.png'].entries()) {
    const x = PAD + j * (maxW + PAD)
    const buf = await cache[f]
      .clone()
      .extract({ left: r.left, top: r.top, width: r.width, height: r.height })
      .resize(r.width * ZOOM, r.height * ZOOM, { kernel: 'nearest' })
      .png()
      .toBuffer()
    comps.push({ input: label(r.name, j === 0 ? 'before · bilinear-soft' : 'after · lanczos+sharpen', maxW, x, y), left: x, top: y })
    comps.push({ input: buf, left: x, top: y + LABEL })
  }
  y += LABEL + H[i] + PAD
}

await sharp({
  create: { width: totalW, height: totalH, channels: 4, background: { r: 14, g: 22, b: 32, alpha: 1 } }
})
  .composite(comps)
  .png()
  .toFile(join(ev, 'D4-detail-400.png'))

console.log('OK D4-detail-400.png', totalW + 'x' + totalH)
