/**
 * 补录日期解析：把界面上填的「记在哪天」规整成与 nowLocalIso 同格式的本地时间戳。
 *
 * 单独成文件是为了能脱离 sql.js 单测——(wasmSqlite.ts 一 import 就会拉 wasm 与 fs)。
 *
 * 接受：`YYYY-MM-DD`、`YYYY-MM-DDTHH:mm`、`YYYY-MM-DDTHH:mm:ss`（`.` 毫秒可有可无），
 * 空格分隔也可。只有日期时补 `00:00:00.000`，没有秒时补 `:00.000`。
 *
 * 解析不出来一律返回 null，由调用方决定「当成现在」还是「报错」——**绝不猜**。
 * 例：`2026-02-30` 数字合法但日期不存在，返回 null。
 */
export function normalizeOccurredAt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?)?$/.exec(
    text
  )
  if (!m) return null
  const [, y, mo, d, hh, mi, ss, ms] = m
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const hour = hh === undefined ? 0 : Number(hh)
  const min = mi === undefined ? 0 : Number(mi)
  const sec = ss === undefined ? 0 : Number(ss)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || min > 59 || sec > 59) return null
  // 用本地时间构造再回读，能挡住 2 月 30 日这类「数字合法但日期不存在」的输入
  const probe = new Date(year, month - 1, day, hour, min, sec)
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null
  }
  const p = (n: number, l = 2): string => String(n).padStart(l, '0')
  const milli = ms === undefined ? '000' : ms.padEnd(3, '0')
  return `${y}-${mo}-${d}T${p(hour)}:${p(min)}:${p(sec)}.${milli}`
}
