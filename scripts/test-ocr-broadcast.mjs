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
const ocr = requireCjs(path.join(outDir, 'shared', 'ocr.js'))
const locations = requireCjs(path.join(outDir, 'shared', 'ocrLocations.js'))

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
  assert.equal(batches[0].phrase, '有妖怪了')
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
  assert.equal(batches[0].phrase, '有妖怪了')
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

ok('地点模式：同一批多个简称合并为完整地名，只播一条', () => {
  const events = [
    { match: match('蓬莱仙岛', '蓬莱', '蓬莱：妖怪出现'), at: 0 },
    { match: match('北俱芦洲', '北俱', '北俱：妖怪出现'), at: 100 },
    { match: match('长寿郊外', '郊外', '郊外：妖怪出现'), at: 200 }
  ]
  const batches = broadcast.groupBroadcasts(events, { windowMs: 2_000, now: 1_000 })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].items.length, 1)
  assert.equal(batches[0].phrase, '蓬莱仙岛、北俱芦洲、长寿郊外有妖怪了')
  assert.deepEqual(batches[0].items[0].locations, ['蓬莱仙岛', '北俱芦洲', '长寿郊外'])
  assert.equal(batches[0].items[0].voice, '蓬莱仙岛')
})

ok('简洁模式：封妖只出通用句和通用音，不泄露地点', () => {
  const events = [{ match: match('蓬莱仙岛', '蓬莱', '蓬莱：妖怪出现'), at: 0 }]
  const batches = broadcast.groupBroadcasts(events, {
    windowMs: 2_000,
    now: 1_000,
    alertStyle: 'generic'
  })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].phrase, '有妖怪了')
  assert.equal(batches[0].items[0].voice, 'alert_generic')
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

ok('封妖地点冷却：不同地点互不影响，可各自连播', () => {
  const events = [
    { match: match('蓬莱仙岛', '蓬莱', '蓬莱：妖怪出现'), at: 0 },
    { match: match('北俱芦洲', '北俱', '北俱：妖怪出现'), at: 100 }
  ]
  const batches = broadcast.groupBroadcasts(events, {
    windowMs: 2_000,
    now: 15_000,
    lastSent: new Map([['fengyao_蓬莱仙岛', 0]])
  })
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].items[0].locations, ['北俱芦洲'])
  assert.equal(batches[0].phrase, '北俱芦洲有妖怪了')
})

ok('封妖地点冷却：同一地点 30 秒内不重复播', () => {
  const events = [{ match: match('北俱芦洲', '北俱', '北俱：妖怪出现'), at: 0 }]
  const batches = broadcast.groupBroadcasts(events, {
    windowMs: 2_000,
    now: 5_000,
    lastSent: new Map([['fengyao_北俱芦洲', 0]])
  })
  assert.equal(batches.length, 0)
})

ok('封妖无地点命中：退回 sceneId 整场景冷却', () => {
  const events = [{ match: match('封妖', '妖怪出现', '有妖怪出现'), at: 0 }]
  const batches = broadcast.groupBroadcasts(events, {
    windowMs: 2_000,
    now: 5_000,
    lastSent: new Map([['fengyao', 0]])
  })
  assert.equal(batches.length, 0)
  assert.deepEqual(broadcast.cooldownKeysForItem(broadcast.broadcastItemForMatch(events[0].match, 0)), ['fengyao'])
})

ok('封妖冷却键生成：地点名标准化为完整地名', () => {
  const item = broadcast.broadcastItemForMatch(match('蓬莱仙岛', '蓬莱', '蓬莱：妖怪出现'), 0)
  assert.deepEqual(broadcast.cooldownKeysForItem(item), ['fengyao_蓬莱仙岛'])
  assert.deepEqual(broadcast.cooldownKeysForItem({ ...item, sceneId: 'yacha' }), ['yacha'])
})

ok('双服地点表：时间服 13 / 畅玩服 12，门派不进表，波月洞只在畅玩服', () => {
  assert.equal(locations.fengyaoLocationsForServer('time').length, 13)
  assert.equal(locations.fengyaoLocationsForServer('free').length, 12)
  assert.equal(locations.canonicalFengyaoName('盘丝洞'), null)
  assert.equal(locations.canonicalFengyaoName('女儿国'), null)
  assert.equal(locations.canonicalFengyaoName('波月'), '波月洞')
  assert.equal(locations.defaultFengyaoGroups('time').includes('柳林坡'), true)
  assert.equal(locations.defaultFengyaoGroups('time').includes('波月洞'), false)
  assert.equal(locations.defaultFengyaoGroups('free').includes('波月洞'), true)
  assert.equal(locations.defaultFengyaoGroups('free').includes('柳林坡'), false)
})

ok('多地点命中：蓬莱/北俱/郊外同时出现时全部识别，顺序不丢', () => {
  const groups = ocr.parseKeywordGroups(locations.defaultFengyaoGroups('time'))
  const matches = ocr.findKeywordMatches('蓬莱 北俱 郊外有妖怪了', groups)
  const names = matches.map((item) => item.group)
  assert.equal(names.includes('蓬莱仙岛'), true)
  assert.equal(names.includes('北俱芦洲'), true)
  assert.equal(names.includes('长寿郊外'), true)
})

ok('最近命中原文只保留含关键字行', () => {
  const groups = ocr.parseKeywordGroups(locations.defaultFengyaoGroups('time'))
  const lines = ocr.filterMatchedLines(
    '队伍集合\n蓬莱：妖怪出现\n长安城有人摆摊\n郊外：妖怪出现',
    groups
  )
  assert.deepEqual(lines, ['蓬莱：妖怪出现', '郊外：妖怪出现'])
})

ok('补全地点：旧组合别名“郊外北俱”被移除，门派不写回', () => {
  const merged = locations.mergeFengyaoGroups(
    '郊外北俱\n郊外北俱=郊外,北俱\n封妖=封妖\n盘丝洞=盘丝\n女儿国=女儿',
    'time'
  )
  assert.equal(merged.includes('郊外北俱'), false)
  assert.equal(merged.includes('盘丝洞'), false)
  assert.equal(merged.includes('女儿国'), false)
  assert.equal(merged.includes('封妖=封妖'), true)
  assert.equal(merged.includes('蓬莱仙岛=蓬莱,仙岛,蓬莱仙岛'), true)
  const timeMerged = locations.mergeFengyaoGroups('波月洞=波月,波月洞', 'time')
  assert.equal(timeMerged.includes('波月洞'), false)
  assert.equal(timeMerged.includes('柳林坡'), true)
})

ok('14 个封妖地点语音文件都已存在且非空', () => {
  const voiceDir = path.join(root, 'src', 'renderer', 'src', 'assets', 'voice')
  for (const location of locations.OCR_FENGYAO_LOCATIONS) {
    const file = path.join(voiceDir, `${location.voice}.wav`)
    assert.equal(fs.existsSync(file), true, `${location.name} 缺 ${location.voice}.wav`)
    assert.equal(fs.statSync(file).size > 1000, true, `${location.name} 语音为空`)
  }
  assert.equal(fs.existsSync(path.join(voiceDir, 'alert_generic.wav')), true)
})

ok('气泡字号：未设置回 16，低于 12/高于 20 收敛到峰值区间', () => {
  assert.equal(ocr.normalizeOcrBubbleFont(null), 16)
  assert.equal(ocr.normalizeOcrBubbleFont(undefined), 16)
  assert.equal(ocr.normalizeOcrBubbleFont(''), 16)
  assert.equal(ocr.normalizeOcrBubbleFont('10'), 12)
  assert.equal(ocr.normalizeOcrBubbleFont('28'), 20)
  assert.equal(ocr.normalizeOcrBubbleFont('18'), 18)
})

console.log(`\nOCR_BROADCAST_PASSED=${passed}`)
console.log(`OCR_BROADCAST_EXIT=0`)
