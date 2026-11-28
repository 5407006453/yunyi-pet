#!/usr/bin/env node
/**
 * 库存键反向解析单测（2026-11-27，卖出改为「从库存里选」的配套）
 *
 * 为什么非要测它：
 * 主进程写库时一律用 profileItem(itemName, attrs) 重算 item_key，不信任客户端。
 * 卖出改成从库存选之后，确认卡拿到的键必须能「拆开再拼回去」逐字节一致，
 * 否则库存校验会按「这个键没库存」把这笔卖出拦下来——那正是改造要消灭的坑。
 *
 * 覆盖：
 * 1. 简单物品（五宝/环装）simple|<名> 往返一致
 * 2. 宝石 gem|名|L5|P|Q|N|T 往返一致
 * 3. 制造指南书（带部位）往返一致
 * 4. 三药（带品质）往返一致
 * 5. 内丹（带层数 + 高级/低级）往返一致
 * 6. 词典没收录的名字（如「这是红玛瑙」）也能往返 —— 这是原文直填做不到的场景
 * 7. 畸形输入返回 null（空串 / 非字符串 / 未知类别 / 缺名字）
 *
 * 不连 DB、不发网络。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const parseDir = path.join(root, 'src', 'shared', 'parse')
const outDir = path.join(root, '.cache', 'itemkey-tests')

const c = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m'
}

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
if (!fs.existsSync(tscBin)) fail('找不到项目内的 typescript，无法编译 shared 逻辑')

const sources = ['itemDictionary.ts', 'itemAttributes.ts'].map((f) => path.join(parseDir, f))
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
  fail('shared 逻辑编译失败（tsc 非 0 退出）')
}

const requireCjs = createRequire(import.meta.url)
const { profileItem, parseItemKey, attrsKey } = requireCjs(path.join(outDir, 'itemAttributes.js'))

let pass = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log(`${c.green}✓${c.reset} ${name}`)
  } catch (err) {
    console.log(`${c.red}✗${c.reset} ${name}`)
    console.log(`   ${c.red}${err.message}${c.reset}`)
    process.exitCode = 1
  }
}

/** 往返：原键 → 拆 → 拼，必须与原键逐字节相同，属性也必须相同 */
function roundTrip(key) {
  const parsed = parseItemKey(key)
  if (!parsed) throw new Error(`解析失败：${key}`)
  if (parsed.itemKey !== key) {
    throw new Error(`键不一致：期望 ${key}，实际 ${parsed.itemKey}`)
  }
  const again = parseItemKey(parsed.itemKey)
  if (!again || attrsKey(again.attrs) !== attrsKey(parsed.attrs)) {
    throw new Error(`属性不一致：${key}`)
  }
  return parsed
}

check('simple|金刚石 往返', () => {
  const key = profileItem('金刚石').itemKey
  roundTrip(key)
})

check('simple|130珍珠（环装模式）往返', () => {
  const key = profileItem('130珍珠').itemKey
  roundTrip(key)
})

check('gem|红玛瑙 L5 往返', () => {
  const key = profileItem('红玛瑙', { level: 5 }).itemKey
  if (!key.includes('L5')) throw new Error(`期望带 L5，实际 ${key}`)
  roundTrip(key)
})

check('book|制造指南书·头盔 L60 往返', () => {
  const key = profileItem('60级制造指南书', { part: '头盔' }).itemKey
  roundTrip(key)
})

check('medicine|金香玉 品质120 往返', () => {
  const key = profileItem('金香玉', { quality: 120 }).itemKey
  roundTrip(key)
})

check('neidan|高级 内丹 层5 往返', () => {
  const key = profileItem('内丹', { layer: 5, neidanType: '高级' }).itemKey
  roundTrip(key)
})

check('词典未收录的名字也能往返（gem|这是红玛瑙 L5）', () => {
  const key = profileItem('这是红玛瑙', { level: 5 }).itemKey
  if (!key.startsWith('gem|这是红玛瑙')) throw new Error(`期望 baseName 原样保留，实际 ${key}`)
  const parsed = roundTrip(key)
  if (parsed.displayName.indexOf('这是红玛瑙') < 0) {
    throw new Error(`displayName 丢了原名：${parsed.displayName}`)
  }
})

check('畸形输入一律返回 null', () => {
  for (const bad of ['', 'gem', 'xxx|名', null, undefined, 123, 'gem|']) {
    const r = parseItemKey(bad)
    if (r !== null) throw new Error(`应当返回 null，实际 ${JSON.stringify(bad)} → ${r.itemKey}`)
  }
})

console.log('')
if (process.exitCode === 1) {
  console.log(`${c.red}ITEMKEY_TEST_FAILED${c.reset}`)
} else {
  console.log(`${c.green}ITEMKEY_TEST_PASSED=${pass}${c.reset}`)
}
