#!/usr/bin/env node
/**
 * 卡十六 · 同步发送开关解析规则单测。
 *
 * 覆盖 4 种组合：
 * 1) 没设环境变量 + 设置页没存过 → 开，source=default
 * 2) 设置页存 '0' → 关，source=settings；存 '1' → 开，source=settings
 * 3) 环境变量 = '0' + 设置页存 '1' → 关，source=env（急停优先）
 * 4) 环境变量 = '1' + 设置页没存过 → 开，source=default（env 写 1 不额外加锁）
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, '.cache', 'send-switch-tests')
const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m' }

function fail(msg) {
  console.error(`${c.red}✗ ${msg}${c.reset}`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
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
    path.join(root, 'src', 'main', 'sync', 'sendSwitch.ts')
  ],
  { encoding: 'utf8' }
)
if (compiled.status !== 0) {
  console.error(compiled.stdout || '')
  console.error(compiled.stderr || '')
  fail('sendSwitch 编译失败')
}

const requireCjs = createRequire(import.meta.url)
const { resolveSendSwitch } = requireCjs(path.join(outDir, 'main', 'sync', 'sendSwitch.js'))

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

ok('没设环境变量 + 设置页没存过 → 开，source=default', () => {
  assert.deepEqual(resolveSendSwitch(undefined, null), { sendEnabled: true, source: 'default' })
  assert.deepEqual(resolveSendSwitch('', null), { sendEnabled: true, source: 'default' })
})

ok("设置页存 '1' → 开，source=settings", () => {
  assert.deepEqual(resolveSendSwitch(undefined, '1'), { sendEnabled: true, source: 'settings' })
})

ok("设置页存 '0' → 关，source=settings", () => {
  assert.deepEqual(resolveSendSwitch(undefined, '0'), { sendEnabled: false, source: 'settings' })
})

ok("环境变量 '0' 优先急停（设置页存 '1' 也关）→ source=env", () => {
  assert.deepEqual(resolveSendSwitch('0', '1'), { sendEnabled: false, source: 'env' })
})

ok("环境变量 '0' + 设置页没存过 → 关，source=env", () => {
  assert.deepEqual(resolveSendSwitch('0', null), { sendEnabled: false, source: 'env' })
})

ok("环境变量 '1' 不额外加锁，仍按设置页 → source=default", () => {
  assert.deepEqual(resolveSendSwitch('1', null), { sendEnabled: true, source: 'default' })
  assert.deepEqual(resolveSendSwitch('1', '0'), { sendEnabled: false, source: 'settings' })
})

console.log(`\nSEND_SWITCH_PASSED=${passed}`)
console.log('SEND_SWITCH_EXIT=0')
