#!/usr/bin/env node
/**
 * 补录日期解析单测（`src/main/store/occurredAt.ts`）。
 *
 * 为什么单独一个文件：`wasmSqlite.ts` 一 import 就会拉 sql.js 与 fs，
 * 在纯 node 进程里跑不起来；把纯函数抽出来才能单测。
 *
 * Node 26 原生支持 import .ts（类型擦除），所以这里不需要 tsx。
 *
 * 覆盖：
 * 1) 空值 / null / undefined / 乱写 → null（绝不猜）
 * 2) 只有日期 → 补 00:00:00.000
 * 3) 空格分隔、只有分、带毫秒 → 都能规整成 nowLocalIso 同格式
 * 4) 不存在的日期（2026-02-30）、超范围（13 月、25 点）→ null
 */

import assert from 'node:assert/strict'
import { normalizeOccurredAt } from '../src/main/store/occurredAt.ts'

const c = { reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m', dim: '\x1b[2m' }
let pass = 0
let fail = 0

function check(name, input, expected) {
  const got = normalizeOccurredAt(input)
  try {
    assert.equal(got, expected)
    pass += 1
    console.log(`${c.green}✓${c.reset} ${name} ${c.dim}${JSON.stringify(input)} → ${JSON.stringify(got)}${c.reset}`)
  } catch {
    fail += 1
    console.log(
      `${c.red}✗ ${name}${c.reset} ${JSON.stringify(input)} → ${JSON.stringify(got)}，期望 ${JSON.stringify(expected)}`
    )
  }
}

/* 1) 空值一律 null：调用方会当成「记在现在」，而不是记到 1970 */
check('空串', '', null)
check('null', null, null)
check('undefined', undefined, null)
check('纯空格', '   ', null)
check('乱写', 'garbage', null)
check('只有月日', '11-26', null)

/* 2) 只有日期 → 当天零点；界面上补录「昨天」走的就是这条 */
check('只有日期', '2026-11-26', '2026-11-26T00:00:00.000')
check('日期带月日补零', '2026-01-05', '2026-01-05T00:00:00.000')

/* 3) 各种时间格式 */
check('T 分隔到分', '2026-11-26T18:30', '2026-11-26T18:30:00.000')
check('空格分隔到秒', '2026-11-26 18:30:05', '2026-11-26T18:30:05.000')
check('一位毫秒补零', '2026-11-26T18:30:05.7', '2026-11-26T18:30:05.700')
check('三位毫秒原样', '2026-11-26T18:30:05.123', '2026-11-26T18:30:05.123')
check('首尾空格被吃掉', '  2026-11-26T08:00  ', '2026-11-26T08:00:00.000')

/* 4) 数字合法但日期不存在 / 超范围 → null，不能静默变成 3 月 2 日 */
check('2 月 30 日', '2026-02-30', null)
check('13 月', '2026-13-01', null)
check('0 日', '2026-11-00', null)
check('25 点', '2026-11-26T25:00', null)
check('61 分', '2026-11-26T10:61', null)

/* 5) 闰年边界：2028 是闰年，2 月 29 日存在；2027 不是 */
check('闰年 2 月 29', '2028-02-29', '2028-02-29T00:00:00.000')
check('平年 2 月 29', '2027-02-29', null)

const total = pass + fail
if (fail > 0) {
  console.log(`\n${c.red}FAIL${c.reset} ${pass}/${total} 通过`)
  process.exit(1)
}
console.log(`\n${c.green}OCCURRED_AT_PASSED=${pass}${c.reset}`)
