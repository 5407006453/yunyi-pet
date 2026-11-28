import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ev = join(here, '..', 'docs', '证据_P0-D2_D3_2026-11-24')

const files = {
  before: join(ev, 'D4-before.png'),
  after: join(ev, 'D4-after-v2.png')
}

// 拉普拉斯算子：边缘能量，值越高越锐
const LAP = { kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], width: 3, height: 3, scale: 1, offset: 0 }

for (const [k, f] of Object.entries(files)) {
  const crop = sharp(f).extract({ left: 56, top: 8, width: 248, height: 164 })
  const rgb = await crop.clone().removeAlpha().toBuffer()
  const lap = await sharp(rgb).convolve(LAP).toColourspace('b-w').stats()
  const st = await sharp(rgb).toColourspace('b-w').stats()
  console.log(
    k.padEnd(7),
    'laplacian stddev=', lap.channels[0].stdev.toFixed(2),
    ' gray stddev=', st.channels[0].stdev.toFixed(2),
    ' mean=', st.channels[0].mean.toFixed(2)
  )
}
