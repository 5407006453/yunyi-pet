#!/usr/bin/env node
/**
 * 卡十五·2 OCR 播报合并 / 优先级 / sceneId 冷却离线单测。
 *
 * 覆盖：
 * 1) 1.5 秒内先封妖再夜叉：2000ms 合并窗内只播 1 次，文案同时含两个词名。
 * 2) 间隔 3 秒：拆成两批，播 2 次。
 * 3) 同一场景连报 5 次：批内去重，只播 1 次。
 * 4) 合并句内顺序：宝宝 > 封妖/夜叉/星宿 > 抓鬼 > 答题。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'ocr-broadcast-tests')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m' }

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const sources = [
  path.join(root, 'src', 'main', 'ocrBroadcast.ts'),
  path.join(root, 'src', 'config', 'ocrScenes.ts'),
  path.join(root, 'src', 'shared', 'ocr.ts')
]
const compiled = spawnSync(
  process.execPath,
  [
    tscBin,
    '--ignoreConfig',
    '--outDir',
    outDir,
    '--rootDir',
    path.join(root, 'src'),
    '--module',
    'commonjs',
    '--target',
    'ES2022',
    '--strict',
    '--skipLibCheck',
    ...sources
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('ocr-broadcast 编译失败')
}

const requireCjs = createRequire(import.meta.url)
const broadcast = requireCjs(path.join(outDir, 'main', 'ocrBroadcast.js'))

function match(group, alias, line) {
  return { group, alias, line, at: 0 }
}

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed++
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    fail(`${name}\n  ${err?.message ?? err}`)
  }
}

ok('1.5 秒内封妖 + 夜叉：只播 1 次，合并文案含两个词名', () => {
  const events = [
    { match: match('封妖', '封妖', '封妖出现'), at: 0 },
    { match: match('夜叉', '夜叉', '夜叉来了'), at: 1_500 }
  ]
  const batches = broadcast.groupBroadcasts(events, { windowMs: 2_000, now: 2_000 })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].items.length, 2)
  assert.match(batches[0].phrase, /封妖/)
  assert.match(batches[0].phrase, /夜叉/)
  assert.equal(batches[0].phrase, '封妖、夜叉同时出现')
})

ok('间隔 3 秒：拆成 2 批，播 2 次', () => {
  const events = [
    { match: match('封妖', '封妖', '封妖出现'), at: 0 },
    { match: match('夜叉', '夜叉', '夜叉来了'), at: 3_000 }
  ]
  const batches = broadcast.groupBroadcasts(events, { windowMs: 2_000, now: 3_000 })
  assert.equal(batches.length, 2)
  assert.equal(batches[0].items.length, 1)
  assert.equal(batches[1].items.length, 1)
  assert.equal(batches[0].phrase, '刷妖了')
  assert.equal(batches[1].phrase, '夜叉出现')
})

ok('同一场景连报 5 次：批内去重，只播 1 次', () => {
  const events = Array.from({ length: 5 }, (_, index) => ({
    match: match('封妖', '封妖', `封妖第 ${index + 1} 次`),
    at: index * 100
  }))
  const batches = broadcast.groupBroadcasts(events, { windowMs: 2_000, now: 1_000 })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].items.length, 1)
  assert.equal(batches[0].phrase, '刷妖了')
})

ok('合并句顺序：宝宝 > 封妖/夜叉/星宿 > 抓鬼 > 答题', () => {
  const events = [
    { match: match('答题', '答题', '请回答'), at: 0 },
    { match: match('抓大小鬼', '鬼', '遇到鬼了'), at: 100 },
    { match: match('封妖', '封妖', '封妖出现'), at: 200 },
    { match: match('抓宝宝', '宝宝', '出现宝宝了'), at: 300 }
  ]
  const batches = broadcast.groupBroadcasts(events, { windowMs: 2_000, now: 1_000 })
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].items.map((item) => item.sceneId), ['baby', 'fengyao', 'ghost', 'dati'])
  assert.equal(batches[0].phrase, '抓宝宝、封妖、抓大小鬼、答题同时出现')
})

ok('sceneId 冷却内不再播同一场景', () => {
  const events = [
    { match: match('封妖', '封妖', '封妖出现'), at: 0 },
    { match: match('夜叉', '夜叉', '夜叉来了'), at: 100 }
  ]
  const batches = broadcast.groupBroadcasts(events, {
    windowMs: 2_000,
    now: 1_000,
    lastSent: new Map([['fengyao', 0]])
  })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].items.length, 1)
  assert.equal(batches[0].items[0].sceneId, 'yacha')
})

console.log(`\nOCR_BROADCAST_PASSED=${passed}`)
console.log(`OCR_BROADCAST_EXIT=0`)
