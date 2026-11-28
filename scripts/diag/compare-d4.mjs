import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ev = join(here, '..', 'docs', '证据_P0-D2_D3_2026-11-24')

const BEFORE = join(ev, 'D4-before.png')
const AFTER = join(ev, 'D4-after-v2.png')

// 立绘盒 left:28 top:4 size:264 → 取头/耳一带（y 8–172），放大 200%
const CROP = { left: 56, top: 8, width: 248, height: 164 }
const ZOOM = 2
const W = CROP.width * ZOOM
const H = CROP.height * ZOOM
const PAD = 18
const LABEL = 46

function label(text, w) {
  return Buffer.from(
    `<svg width="${w}" height="${LABEL}" xmlns="http://www.w3.org/2000/svg">
      <defs><style>
        .t{font-family:"Microsoft YaHei",sans-serif;font-size:20px;fill:#E8F1FA}
        .s{font-family:Consolas,monospace;font-size:14px;fill:#8FA6BC}
      </style></defs>
      <rect width="${w}" height="${LABEL}" fill="#0E1620"/>
      <text class="t" x="0" y="26">${text[0]}</text>
      <text class="s" x="0" y="42">${text[1]}</text>
    </svg>`
  )
}

async function panel(file) {
  const img = sharp(file)
  const meta = await img.metadata()
  const cropped = await img
    .extract({ left: CROP.left, top: CROP.top, width: CROP.width, height: CROP.height })
    .resize(W, H, { kernel: 'nearest' })
    .png()
    .toBuffer()
  return { buf: cropped, meta }
}

const b = await panel(BEFORE)
const a = await panel(AFTER)

const canvasW = W * 2 + PAD * 3
const canvasH = H + LABEL + PAD * 2
const bg = { r: 14, g: 22, b: 32, alpha: 1 }

await sharp({ create: { width: canvasW, height: canvasH, channels: 4, background: bg } })
  .composite([
    { input: label(['优化前  512 单套 PNG → 缩到 264（被重采样两遍）', 'before · 1.94x oversample · downsample · soft'], W), left: PAD, top: PAD },
    { input: b.buf, left: PAD, top: PAD + LABEL },
    { input: label(['优化后  264 WebP 1:1 + 锐化 + 淡描边', 'after · 1x 264 exact · lanczos3 · sharpen · 1px halo'], W), left: PAD * 2 + W, top: PAD },
    { input: a.buf, left: PAD * 2 + W, top: PAD + LABEL }
  ])
  .png()
  .toFile(join(ev, 'D4-compare-200.png'))

console.log('before meta', b.meta.width, b.meta.height)
console.log('after  meta', a.meta.width, a.meta.height)
console.log('OK D4-compare-200.png', canvasW + 'x' + canvasH)
