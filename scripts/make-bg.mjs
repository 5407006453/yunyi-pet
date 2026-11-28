import sharp from 'sharp'
import { writeFileSync } from 'node:fs'

const w = 2560
const h = 1400
const circles = Array.from(
  { length: 6 },
  (_, i) => `<circle cx='${300 + i * 360}' cy='${500 + (i % 2) * 260}' r='120'/>`
).join('')

const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'>
<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>
<stop offset='0' stop-color='#16222e'/><stop offset='0.5' stop-color='#1d3040'/><stop offset='1' stop-color='#12202a'/>
</linearGradient></defs>
<rect width='${w}' height='${h}' fill='url(#g)'/>
<g fill='rgba(120,200,220,0.08)' font-family='sans-serif' font-size='40'>
<text x='60' y='90'>模拟游戏视野背景（中心区域应保持干净）</text>
</g>
<g fill='rgba(120,200,220,0.05)'>${circles}</g>
</svg>`

writeFileSync('docs/证据_P2_贴边UI_2026-11-24/bg.svg', svg)
await sharp(Buffer.from(svg)).png().toFile('docs/证据_P2_贴边UI_2026-11-24/bg.png')
console.log('bg ok')
