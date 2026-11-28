/**
 * 确认卡数字输入的下层防御：只有数字能进框。
 * - 全角数字自动压成半角
 * - 负号、字母、特殊符号一律进不来
 * - 小数点最多一个，小数最多两位
 * - 顺手认"28万 / 0.5亿"这种人话，直接换成 280000 / 50000000，
 *   免得"28"被当成 28 块记进账
 */

const MULT: Record<string, number> = { 万: 1e4, 亿: 1e8 }

export function halfWidthDigits(raw: string): string {
  return raw.replace(/[０-９．]/g, (ch) => {
    if (ch === '．') return '.'
    return String(ch.charCodeAt(0) - 0xfee0)
  })
}

/** 千分位逗号直接去掉：28,000 → 28000 */
function stripGrouping(text: string): string {
  return text.replace(/(\d)[,，](?=\d{3}(\D|$))/g, '$1')
}

function roundTo(value: number, decimals: number): string {
  const f = Math.pow(10, decimals)
  const n = Math.round(value * f) / f
  return String(n)
}

export function sanitizeNumber(
  raw: string,
  opts: { decimal?: boolean; maxDecimals?: number; max?: number } = {}
): string {
  const decimal = opts.decimal !== false
  const maxDecimals = Math.min(4, Math.max(0, opts.maxDecimals ?? 2))

  let text = halfWidthDigits(stripGrouping(raw ?? ''))

  // 人话单位：只认"数字 + 万/亿"这一种，其余字母照旧丢掉
  const unitHit = text.match(/(\d+(?:\.\d+)?)\s*(万|亿)/)
  if (unitHit) {
    const value = Number(unitHit[1]) * MULT[unitHit[2]]
    text = Number.isFinite(value) ? roundTo(value, maxDecimals) : ''
  }

  // 只留数字和小数点
  text = text.replace(/[^\d.]/g, '')
  if (!text) return ''

  if (!decimal) {
    // 整数框（比如"数量"）：小数点后面直接砍掉，不能把 3.7 拼成 37（那是十倍账）
    const dot = text.indexOf('.')
    if (dot >= 0) text = text.slice(0, dot)
    text = text.slice(0, 9)
    return text
  }

  // 只保留第一个小数点
  const firstDot = text.indexOf('.')
  if (firstDot >= 0) {
    text = text.slice(0, firstDot + 1) + text.slice(firstDot + 1).replace(/\./g, '')
  }
  const [intPartRaw, decPartRaw] = text.split('.')
  const intPart = intPartRaw.slice(0, 11)
  let out = decPartRaw === undefined ? intPart : `${intPart}.${decPartRaw.slice(0, maxDecimals)}`
  if (out.startsWith('.')) out = `0${out}`
  // 末尾的"12."这种半截小数保留，方便继续敲
  if (opts.max !== undefined) {
    const n = Number(out.replace(/\.$/, ''))
    if (Number.isFinite(n) && n > opts.max) out = String(opts.max)
  }
  return out
}
