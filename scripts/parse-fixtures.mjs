#!/usr/bin/env node
/**
 * P0-D3 单测入口：npm run test:unit -- parseFixtures
 *
 * 不引入任何新依赖：
 *  - 用项目里已有的 typescript 把解析器编译成 CommonJS 到 .cache/
 *  - 用 Node 自带的 assert 做断言
 *  - 用例全部来自 src/shared/parse/parseFixtures.json
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const parseDir = path.join(root, 'src', 'shared', 'parse')
const outDir = path.join(root, '.cache', 'parse-tests')

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m'
}

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

/* ---------- 1. 编译解析器（不装新依赖） ---------- */
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
if (!fs.existsSync(tscBin)) fail('找不到项目内的 typescript，无法编译解析器')

const sources = ['money.ts', 'itemDictionary.ts', 'itemAttributes.ts', 'tradeParser.ts', 'clipboardHint.ts'].map((f) =>
  path.join(parseDir, f)
)
const args = [
  tscBin,
  '--ignoreConfig',
  '--outDir', outDir,
  '--module', 'commonjs',
  '--target', 'ES2022',
  '--strict',
  '--skipLibCheck',
  '--esModuleInterop',
  ...sources
]
const compiled = spawnSync(process.execPath, args, { encoding: 'utf8' })
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('解析器编译失败（tsc 非 0 退出）')
}

const requireCjs = createRequire(import.meta.url)
const parserPath = path.join(outDir, 'tradeParser.js')
if (!fs.existsSync(parserPath)) fail(`编译产物缺失: ${parserPath}`)
const { parseTrade, canConfirm } = requireCjs(parserPath)
const { looksLikeTrade } = requireCjs(path.join(outDir, 'clipboardHint.js'))

/* ---------- 2. 读用例 ---------- */
const fixturesPath = path.join(parseDir, 'parseFixtures.json')
if (!fs.existsSync(fixturesPath)) fail(`用例文件缺失: ${fixturesPath}`)
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'))
const cases = fixtures.cases ?? []

const only = process.argv.slice(2).find((a) => a && a !== 'parseFixtures')
const selected = only ? cases.filter((x) => `${x.name} ${x.input}`.includes(only)) : cases

/* ---------- 3. 断言 ---------- */
function nearly(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return a === b
  return Math.abs(a - b) < 1e-6
}

function compare(item, expected) {
  const parsed = parseTrade(item.input)
  const gate = canConfirm(parsed)
  const diffs = []

  for (const [key, want] of Object.entries(expected)) {
    if (key === 'confirmable') {
      if (gate.ok !== want) diffs.push(`confirmable 期望 ${want} 实际 ${gate.ok}（缺: ${gate.blockers.join('、') || '无'}）`)
      continue
    }
    if (key === 'missing') {
      const got = parsed.missing
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        diffs.push(`missing 期望 ${JSON.stringify(want)} 实际 ${JSON.stringify(got)}`)
      }
      continue
    }
    const got = parsed[key]
    if (typeof want === 'number' || typeof got === 'number') {
      if (!nearly(got, want)) diffs.push(`${key} 期望 ${want} 实际 ${got}`)
    } else if (JSON.stringify(got) !== JSON.stringify(want)) {
      diffs.push(`${key} 期望 ${JSON.stringify(want)} 实际 ${JSON.stringify(got)}`)
    }
  }
  return { parsed, gate, diffs }
}

/* ---------- 4. 跑 ---------- */
console.log('')
console.log(`${c.bold}${c.cyan}=== 云驿灵宠 · P0-D3 解析器单测：${fixtures.suite} ===${c.reset}`)
console.log(`${c.dim}用例文件: src/shared/parse/parseFixtures.json   共 ${selected.length} 条${c.reset}`)
console.log('')

let pass = 0
const failures = []

selected.forEach((item, i) => {
  const idx = String(i + 1).padStart(2, '0')
  const { parsed, diffs } = compare(item, item.expect)
  if (diffs.length === 0) {
    pass++
    const extra =
      item.expect.priceBasis === 'unknown'
        ? `口径=待选`
        : item.expect.priceBasis === 'package'
          ? `整单 ${parsed.totalText || '-'}`
          : `单价 ${parsed.unitText || '-'}`
    const money =
      parsed.side === 'sell'
        ? `成本 ${parsed.costText || '缺'} / 费率 ${parsed.feeText || '缺'}`
        : `金额 ${parsed.amountText || '-'}`
    console.log(
      `${c.green}✓${c.reset} ${idx} ${item.name} ${c.dim}｜${parsed.side ?? '?'} ${parsed.itemName || '(无品名)'} ×${parsed.quantity ?? '?'} ${money} ${extra}${c.reset}`
    )
  } else {
    failures.push({ item, diffs })
    console.log(`${c.red}✗${c.reset} ${idx} ${item.name} ${c.dim}「${item.input}」${c.reset}`)
    for (const d of diffs) console.log(`   ${c.red}- ${d}${c.reset}`)
  }
})

console.log('')
console.log(`${c.bold}合计：${pass}/${selected.length} 通过${c.reset}`)

/* ---------- 5. 两条"绝不瞎猜"的抽查回执 ---------- */
const a = parseTrade('收 130珍珠 20个 28万')
const b = parseTrade('卖 3个 高级金柳露 45万')
const gateA = a.unitPrice === null ? 'null（没有瞎乘数量）' : String(a.unitPrice)
console.log(
  `${c.dim}抽查 1｜收 130珍珠 20个 28万 → 单价=${gateA}，先选口径=${a.priceBasis === 'unknown' ? '是' : '否'}${c.reset}`
)
const gateB = canConfirm(b)
console.log(
  `${c.dim}抽查 2｜卖 3个 高级金柳露 45万 → 可确认=${gateB.ok}，缺 ${gateB.blockers.join('、')}${c.reset}`
)

/* ---------- 6. 剪贴板带入规则（P2）：6 条 ---------- */
const clipCases = [
  { text: '【世界】老王：收130珍珠20个28万', want: true, note: '带频道前缀的喊话' },
  { text: '收 130珍珠 20个 28万，要的MMMM', want: true, note: '带尾巴废话' },
  { text: '卖3个高级金柳露 45万 包', want: true, note: '卖单带整包' },
  { text: 'https://myzxqy.net/calc?item=130珍珠&price=28万', want: false, note: '是网址不是喊话' },
  { text: '今晚八点帮派集合，记得带药', want: false, note: '没价格没收/卖' },
  { text: '', want: false, note: '空剪贴板' }
]
let clipPass = 0
console.log('')
console.log(`${c.bold}${c.cyan}--- 剪贴板带入判定（P2） ---${c.reset}`)
for (const [i, item] of clipCases.entries()) {
  const got = looksLikeTrade(item.text)
  if (got === item.want) {
    clipPass++
    console.log(
      `${c.green}✓${c.reset} C${String(i + 1).padStart(2, '0')} ${item.note} ${c.dim}｜${got ? '带入' : '不带入'}「${item.text || '(空)'}」${c.reset}`
    )
  } else {
    console.log(`${c.red}✗${c.reset} C${String(i + 1).padStart(2, '0')} ${item.note} 期望 ${item.want} 实际 ${got}`)
    failures.push({ item: { name: item.note, input: item.text }, diffs: ['剪贴板判定不符'] })
  }
}
console.log(`${c.dim}剪贴板：${clipPass}/${clipCases.length} 通过${c.reset}`)

if (failures.length > 0) {
  console.log('')
  console.log(`${c.red}${c.bold}有 ${failures.length} 条未通过，见上面的字段差异。${c.reset}`)
  process.exit(1)
}

console.log(`${c.green}${c.bold}全部通过：${pass}/${selected.length}${c.reset}`)
