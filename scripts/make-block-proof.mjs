/**
 * 把"生产库硬拦截"验收脚本的真实输出渲染成证据图。
 * 用法：node scripts\make-block-proof.mjs
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const run = spawnSync(process.execPath, [path.join(here, 'test-production-block.mjs')], {
  encoding: 'utf8',
  cwd: root
})
const raw = `${run.stdout || ''}${run.stderr || ''}`.replace(/\x1b\[[0-9;]*m/g, '')
console.log(raw)

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0d1117;color:#c9d1d9;font:14px/1.7 Consolas,"Cascadia Mono",monospace;padding:28px 34px}
h1{font:600 17px/1.4 "Microsoft YaHei",sans-serif;color:#e6edf3;margin:0 0 4px}
p.sub{font:12px/1.6 "Microsoft YaHei",sans-serif;color:#8b949e;margin:0 0 18px}
pre{white-space:pre-wrap;word-break:break-word;margin:0;padding:16px 18px;background:#010409;border:1px solid #21262d;border-radius:8px;color:#d2e3d2}
</style></head><body>
<h1>P0-D5 防呆闸门验收 · test-production-block.mjs 真实输出</h1>
<p class="sub">本机运行 ${new Date().toLocaleString('zh-CN')} · 工程 G:\\梦幻商人计算器\\梦幻云驿阁桌宠 · 未发起任何真实网络请求</p>
<pre>${esc(raw.trimEnd())}</pre>
</body></html>`

const htmlPath = path.join(root, '.cache', 'production-block-proof.html')
fs.mkdirSync(path.dirname(htmlPath), { recursive: true })
fs.writeFileSync(htmlPath, html, 'utf8')

const out = 'G:\\梦幻商人计算器\\协作出入库\\04_验收截图\\P0D5_生产库硬拦截_终端证据.png'
const shot = spawnSync(
  path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
  [path.join(here, 'shot-html.cjs'), htmlPath, out, '1160', '760'],
  { encoding: 'utf8', cwd: root }
)
console.log(shot.stdout || '', shot.stderr || '')
