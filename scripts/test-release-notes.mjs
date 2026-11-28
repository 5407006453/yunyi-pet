#!/usr/bin/env node
/**
 * 更新说明共享逻辑单测（0.3.2-beta）。
 *
 * 覆盖：
 * 1. 预发布版本比较，避免 0.3.10 被当成小于 0.3.2；
 * 2. electron-updater releaseNotes 字符串/数组归一化；
 * 3. GitHub Markdown 转安全纯文本，不保留 HTML 标签或 Markdown 控制符。
 *
 * 不连数据库、不发网络。
 */

import assert from 'node:assert/strict'
import {
  DEFAULT_RELEASE_NOTES,
  compareVersions,
  formatReleaseNotesForDisplay,
  normalizeReleaseNotes
} from '../src/shared/releaseNotes.ts'

function check(name, actual, expected) {
  assert.equal(actual, expected, `${name}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  console.log(`✓ ${name}`)
}

check('0.3.2-beta 高于 0.3.1-beta', compareVersions('0.3.2-beta', '0.3.1-beta'), 1)
check('0.3.10-beta 高于 0.3.2-beta', compareVersions('0.3.10-beta', '0.3.2-beta'), 1)
check('正式版高于同号预发布版', compareVersions('0.3.2', '0.3.2-beta'), 1)
check('相同版本返回 0', compareVersions('0.3.2-beta', '0.3.2-beta'), 0)
check('旧版本低于新版本', compareVersions('0.3.1-beta', '0.3.2-beta'), -1)

check('字符串 Release Notes 去除首尾空白', normalizeReleaseNotes('  修复 ESC  \n'), '修复 ESC')
check('数组字符串 Release Notes 合并', normalizeReleaseNotes(['修复 A', '修复 B']), '修复 A\n修复 B')
check('数组对象 Release Notes 读取 note', normalizeReleaseNotes([{ note: '修复 A' }, { note: '修复 B' }]), '修复 A\n修复 B')
check('空 Release Notes 返回 null', normalizeReleaseNotes('   '), null)
check('null Release Notes 返回 null', normalizeReleaseNotes(null), null)

const markdown = `## 本次更新
- 修复 **ESC** 关闭问题
1. 点击 [GitHub Release](https://example.com/release)
<img src="x.png" alt="图片">
\`code\` 与 ~~旧文案~~`

const plain = formatReleaseNotesForDisplay(markdown)
assert.match(plain, /修复 ESC 关闭问题/)
assert.match(plain, /1\. 点击 GitHub Release/)
assert.match(plain, /code 与 旧文案/)
assert.doesNotMatch(plain, /[#*`~]/)
assert.doesNotMatch(plain, /<img|<script|>/i)
console.log('✓ Markdown 转纯文本并移除 HTML/控制符')

assert.equal(DEFAULT_RELEASE_NOTES, '本次更新优化了系统稳定性，修复了若干已知问题。')
console.log('✓ 兜底文案固定')

console.log('RELEASE_NOTES_TEST_PASSED')
