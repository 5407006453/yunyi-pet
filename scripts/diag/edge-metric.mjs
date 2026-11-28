import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ev = join(here, '..', 'docs', '证据_P0-D2_D3_2026-11-24')
const CROP = { left: 56, top: 8, width: 248, height: 164 }

async function rawGray(file) {
  const { data, info } = await sharp(file)
    .extract(CROP)
    .removeAlpha()
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, w: info.width, h: info.height }
}

function metrics({ data, w, h }) {
  let sum = 0
  let n = 0
  const mags = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = data[i + 1] - data[i - 1]
      const gy = data[i + w] - data[i - w]
      const m = Math.sqrt(gx * gx + gy * gy)
      sum += m
      mags.push(m)
      n++
    }
  }
  mags.sort((a, b) => a - b)
  const p95 = mags[Math.floor(mags.length * 0.95)]
  const p99 = mags[Math.floor(mags.length * 0.99)]
  return { meanGrad: sum / n, p95, p99 }
}

for (const [k, f] of Object.entries({
  before: join(ev, 'D4-before.png'),
  after: join(ev, 'D4-after-v2.png')
})) {
  const r = await rawGray(f)
  const m = metrics(r)
  console.log(
    k.padEnd(7),
    'mean|grad|=', m.meanGrad.toFixed(3),
    'p95=', m.p95.toFixed(1),
    'p99=', m.p99.toFixed(1)
  )
}
