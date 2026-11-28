/** 生成表情对照图：把 8 张表情贴在深灰底上，用来检查抠图有没有挖穿 */
import sharp from 'sharp'
import fs from 'node:fs'
import path from 'node:path'

const DIR = 'src/renderer/src/assets/expr'
const CELL = 256
const COLS = 4
const ROWS = 2

const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.png') && !f.startsWith('_')).sort()
const composites = []
files.forEach((f, i) => {
  composites.push({
    input: path.join(DIR, f),
    left: (i % COLS) * CELL,
    top: Math.floor(i / COLS) * CELL
  })
})

await sharp({
  create: {
    width: CELL * COLS,
    height: CELL * ROWS,
    channels: 4,
    background: { r: 43, g: 43, b: 43, alpha: 1 }
  }
})
  .composite(composites)
  .png()
  .toFile('resources/sprites/expressions/_contact_sheet_dark.png')

console.log('对照图: resources\\sprites\\expressions\\_contact_sheet_dark.png')
console.log(files.map((f, i) => `${i + 1}.${f}`).join('  '))
