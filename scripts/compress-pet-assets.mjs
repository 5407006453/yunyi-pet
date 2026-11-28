/**
 * 灵宠美术素材压缩（性能优先）
 * 源：G:\梦幻商人计算器\素材\灵宠素材  （1536x1536 透明底 PNG，单张 ~2.8MB）
 * 出：src/renderer/src/assets/pet  512x512 WebP（UI 里最大只画 264px，512 足够 2x 屏）
 * 另外用本体图重建 resources/pet-mask.png（264x264，主进程做点击穿透的 alpha 掩码）
 *
 * 用法：node scripts/compress-pet-assets.mjs
 */
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const SRC = 'G:\\梦幻商人计算器\\素材\\灵宠素材'
const OUT = 'src\\renderer\\src\\assets\\pet'
const MASK_OUT = 'resources\\pet-mask.png'

const JOBS = [
  { src: 'pet_main.png', out: 'pet_main.webp' },
  { src: 'exp_idle.png', out: 'exp_idle.webp' },
  { src: 'exp_ok.png', out: 'exp_ok.webp' },
  { src: 'exp_warn.png', out: 'exp_warn.webp' }
]

const SIZE = 512
const MASK_SIZE = 264

// 降采样后轻度锐化：抵消 1536→512 缩图带来的边缘发虚，只收边缘、不放大噪点
const SHARPEN = { sigma: 0.65, m1: 0.6, m2: 1.05 }

mkdirSync(OUT, { recursive: true })

const kb = (n) => Math.round((n / 1024) * 10) / 10
const rows = []

for (const job of JOBS) {
  const from = join(SRC, job.src)
  const to = join(OUT, job.out)
  await sharp(from)
    .resize(SIZE, SIZE, {
      fit: 'contain',
      kernel: 'lanczos3',
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .sharpen(SHARPEN)
    .webp({ quality: 92, alphaQuality: 100, effort: 6 })
    .toFile(to)
  rows.push({ name: job.out, before: kb(statSync(from).size), after: kb(statSync(to).size) })
}

// 命中掩码跟着新立绘一起换，否则点击/拖动会按旧轮廓算，出现"没挡住也点不到"
await sharp(join(SRC, 'pet_main.png'))
  .resize(MASK_SIZE, MASK_SIZE, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  })
  .png({ compressionLevel: 9 })
  .toFile(MASK_OUT)

const maskBefore = 192 // 旧掩码约 192KB
rows.push({ name: 'pet-mask.png（重建）', before: maskBefore, after: kb(statSync(MASK_OUT).size) })

const pad = (s, n) => String(s).padEnd(n, ' ')
let totalBefore = 0
let totalAfter = 0
console.log('')
console.log(pad('文件', 26) + pad('原图 KB', 12) + pad('压缩后 KB', 12) + '降幅')
console.log('-'.repeat(62))
for (const r of rows) {
  totalBefore += r.before
  totalAfter += r.after
  const cut = Math.round((1 - r.after / r.before) * 100)
  console.log(pad(r.name, 26) + pad(r.before, 12) + pad(r.after, 12) + `${cut}%`)
}
console.log('-'.repeat(62))
console.log(
  `合计 ${totalBefore} KB → ${totalAfter} KB，省掉 ${Math.round(
    (1 - totalAfter / totalBefore) * 100
  )}%（约 ${((totalBefore - totalAfter) / 1024).toFixed(1)} MB）`
)
console.log(`输出目录：${OUT}  掩码：${MASK_OUT}`)
