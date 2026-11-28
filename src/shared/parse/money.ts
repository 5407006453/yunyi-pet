/**
 * 金额与数量换算：万 / 亿 / W / E 都是显式换算，绝不猜。
 * 所有换算结果都要在确认卡上显示出来，让站长能一眼核对。
 */

export type MoneyToken = {
  /** 原始片段，比如 "28万" */
  raw: string
  /** 换算后的金额（元） */
  value: number
  /** 倍数：28万 → 10000 */
  multiplier: number
  start: number
  end: number
}

const MULTIPLIERS: Record<string, number> = {
  '万': 1e4,
  '萬': 1e4,
  w: 1e4,
  W: 1e4,
  '亿': 1e8,
  '億': 1e8
}

/** 数字：允许 1、1.2、0.5；不允许 1,2 这种千分位（游戏里没人这么写） */
const NUM = String.raw`\d+(?:\.\d+)?`
const MONEY_RE = new RegExp(`${NUM}\\s*(万|萬|[wW]|亿|億)(\\s*元)?|${NUM}\\s*元?`, 'g')

/** 把全角数字/符号压成半角，长度逐字一一对应，方便用下标做高亮 */
export function toHalfWidth(text: string): string {
  return text.replace(/[０-９．％／：，、]/g, (ch) => {
    const map: Record<string, string> = {
      '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
      '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
      '．': '.', '％': '%', '／': '/', '：': ':', '，': ',', '、': ','
    }
    return map[ch] ?? ch
  })
}

/** 单个金额片段 → 数值 */
export function parseMoney(raw: string): number | null {
  const text = toHalfWidth(raw).trim()
  const m = text.match(new RegExp(`(${NUM})\\s*(万|萬|[wW]|亿|億)?`))
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isFinite(num)) return null
  const unit = m[2]
  if (!unit) return num
  const mult = MULTIPLIERS[unit]
  if (!mult) return num
  return num * mult
}

/** 扫出文本里所有金额片段（含下标，用于排除已识别的数量/成本/费率） */
export function findMoneyTokens(text: string): MoneyToken[] {
  const out: MoneyToken[] = []
  MONEY_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MONEY_RE.exec(text))) {
    const raw = m[0]
    const value = parseMoney(raw)
    if (value === null) continue
    const unitPart = m[1] ?? null
    out.push({
      raw,
      value,
      multiplier: unitPart ? (MULTIPLIERS[unitPart] ?? 1) : 1,
      start: m.index,
      end: m.index + raw.length
    })
  }
  return out
}

/** 金额显示：1.2亿 / 560万 / 2800 */
export function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  if (value >= 1e8) {
    const yi = value / 1e8
    return `${trimNum(yi)}亿`
  }
  if (value >= 1e4) {
    const wan = value / 1e4
    return `${trimNum(wan)}万`
  }
  return `${Math.round(value)}`
}

/** 保留最多两位小数，去掉尾随 0 */
export function trimNum(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const fixed = Math.round(n * 100) / 100
  return String(fixed)
}

/** 费率显示：0.05 → 5% */
export function formatFeeRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return ''
  const pct = rate * 100
  return `${trimNum(pct)}%`
}
