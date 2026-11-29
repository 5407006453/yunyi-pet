#!/usr/bin/env node
/**
 * 在线更新运行期策略单测（0.3.5-beta 修复）。
 *
 * 覆盖：
 * 1. 周期复查不能与 available/downloading/downloaded/installing 流程竞争；
 * 2. 两条更新语音资源必须仍在源码资产目录，防止打包前误删。
 *
 * 不连网络、不启动 Electron。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveManualUpdateCheckResult,
  shouldShowUpdateCard,
  shouldSkipPeriodicUpdateCheck
} from '../src/shared/updates.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

function check(name, actual, expected) {
  assert.equal(actual, expected, `${name}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  console.log(`✓ ${name}`)
}

check('无状态时允许周期复查', shouldSkipPeriodicUpdateCheck(null, false), false)
check('checking 状态允许周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'checking' }, false), false)
check('not-available 状态允许周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'not-available', version: '0.3.4-beta' }, false), false)
check('error 状态允许周期复查（下次重试）', shouldSkipPeriodicUpdateCheck({ phase: 'error', message: 'network' }, false), false)

check('available 状态跳过周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'available', version: '0.3.6-beta' }, false), true)
check('downloading 状态跳过周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'downloading', percent: 42 }, false), true)
check('downloaded 状态跳过周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'downloaded', version: '0.3.6-beta' }, false), true)
check('安装请求中跳过周期复查', shouldSkipPeriodicUpdateCheck({ phase: 'not-available' }, true), true)

check('null 状态不显示更新卡片', shouldShowUpdateCard(null), false)
check('checking 状态不显示更新卡片', shouldShowUpdateCard({ phase: 'checking' }), false)
check('not-available 状态不显示更新卡片', shouldShowUpdateCard({ phase: 'not-available', version: '0.3.5-beta' }), false)
check('error 状态不显示空更新卡片', shouldShowUpdateCard({ phase: 'error', message: 'network' }), false)
check('available 状态显示更新卡片', shouldShowUpdateCard({ phase: 'available', version: '0.3.6-beta' }), true)
check('downloading 状态显示更新卡片', shouldShowUpdateCard({ phase: 'downloading', percent: 42 }), true)
check('downloaded 状态显示更新卡片', shouldShowUpdateCard({ phase: 'downloaded', version: '0.3.6-beta' }), true)
check('available 状态被 dismissed 后不显示更新卡片', shouldShowUpdateCard({ phase: 'available', version: '0.3.6-beta' }, true), false)
check('downloaded 状态未 dismissed 时显示更新卡片', shouldShowUpdateCard({ phase: 'downloaded', version: '0.3.6-beta' }, false), true)

check('手动检查 null 结果安全返回不可用', resolveManualUpdateCheckResult(null).available, false)
check('手动检查同版本 updateInfo 存在但 isUpdateAvailable=false 时不误报', resolveManualUpdateCheckResult({
  isUpdateAvailable: false,
  updateInfo: { version: '0.3.5-beta' }
}).available, false)
check('手动检查 isUpdateAvailable=true 时返回可用', resolveManualUpdateCheckResult({
  isUpdateAvailable: true,
  updateInfo: { version: '0.3.6-beta' }
}).available, true)
check('手动检查可用时保留版本号', resolveManualUpdateCheckResult({
  isUpdateAvailable: true,
  updateInfo: { version: '0.3.6-beta' }
}).version, '0.3.6-beta')

const notifierSource = fs.readFileSync(path.join(projectRoot, 'src', 'renderer', 'src', 'UpdateNotifier.tsx'), 'utf8')
const gateCalls = notifierSource.match(/shouldShowUpdateCard\(status,\s*dismissed\)/g) ?? []
assert.equal(gateCalls.length, 2, 'UpdateNotifier 渲染和设置页底部预留必须共用 shouldShowUpdateCard(status, dismissed)')
assert.doesNotMatch(notifierSource, /Boolean\(status && !dismissed\)/, '不得再用未排除空状态的旧条件控制设置页底部预留')
console.log('✓ UpdateNotifier 渲染与设置页底部预留共用 shouldShowUpdateCard 门控')

for (const fileName of ['update_available.mp3', 'update_ready.mp3']) {
  const filePath = path.join(projectRoot, 'src', 'renderer', 'src', 'assets', 'voice', fileName)
  assert.ok(fs.existsSync(filePath), `缺少更新语音资产：${filePath}`)
  const stat = fs.statSync(filePath)
  assert.ok(stat.size > 1024, `更新语音资产过小，疑似空文件：${filePath}`)
  console.log(`✓ 更新语音资产存在且非空：${fileName} (${stat.size} bytes)`)
}

console.log('UPDATE_RUNTIME_TEST_PASSED')
