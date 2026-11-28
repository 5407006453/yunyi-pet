/**
 * 补录日期选择（2026-11-27 QuickEntry 重构）
 *
 * 站长的硬要求：
 * - 只留 [今天] [昨天] [自定义]，不要一个裸日期框占一行
 * - 点「自定义」出的日历必须是下拉浮层，不能把 560 宽的速记窗撑开
 *
 * 所以这里用自绘的小月历：浮层绝对定位在日期行上方（不是下方），
 * 宽 252，永远落在卡片内；不依赖原生 date picker 的弹窗尺寸。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'

type Props = {
  /** YYYY-MM-DD（本地日期） */
  value: string
  /** 今天 YYYY-MM-DD，未来日期一律禁用 */
  today: string
  onChange: (day: string) => void
  /** 日期不合法时的提示；正常传空串 */
  issue?: string
  disabled?: boolean
}

const WEEK = ['一', '二', '三', '四', '五', '六', '日'] as const

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function dayKey(y: number, m: number, d: number): string {
  return `${y}-${pad(m + 1)}-${pad(d)}`
}

function parseDay(value: string): { y: number; m: number; d: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (m) {
    return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) }
  }
  const now = new Date()
  return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() }
}

/** 用本地日历加减，避免 UTC 跨日 */
function offsetDay(value: string, delta: number): string {
  const p = parseDay(value)
  const d = new Date(p.y, p.m, p.d + delta)
  return dayKey(d.getFullYear(), d.getMonth(), d.getDate())
}

function monthLabel(y: number, m: number): string {
  return `${y} 年 ${m + 1} 月`
}

export default function DateField({
  value,
  today,
  onChange,
  issue = '',
  disabled = false
}: Props): ReactElement {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => {
    const p = parseDay(value || today)
    return { y: p.y, m: p.m }
  })
  const wrapRef = useRef<HTMLDivElement>(null)

  const yesterday = useMemo(() => offsetDay(today, -1), [today])
  const customActive = open || (value !== today && value !== yesterday)

  /* 每次打开都把视图对到当前日期，不在上次翻到的月份里迷路 */
  useEffect(() => {
    if (!open) return
    const p = parseDay(value || today)
    setView({ y: p.y, m: p.m })
  }, [open, value, today])

  /* 点浮层外面就收起；自定义按钮本身在 wrapRef 内，不会刚点开就关 */
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      const el = wrapRef.current
      if (el && e.target instanceof Node && el.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])

  const cells = useMemo(() => {
    const first = new Date(view.y, view.m, 1)
    // 周一开头：getDay() 周日=0 → (0+6)%7=6，正好落在最后一列
    const lead = (first.getDay() + 6) % 7
    const days = new Date(view.y, view.m + 1, 0).getDate()
    const out: Array<{ key: string; d: number; future: boolean } | null> = []
    for (let i = 0; i < lead; i++) out.push(null)
    for (let d = 1; d <= days; d++) {
      const key = dayKey(view.y, view.m, d)
      out.push({ key, d, future: key > today })
    }
    while (out.length % 7 !== 0) out.push(null)
    return out
  }, [view, today])

  const shiftMonth = (delta: number): void => {
    const d = new Date(view.y, view.m + delta, 1)
    setView({ y: d.getFullYear(), m: d.getMonth() })
  }

  return (
    <div className="dateField">
      <div className="dateChips" ref={wrapRef}>
        <button
          type="button"
          className={value === today ? 'dateChip on' : 'dateChip'}
          onClick={() => {
            onChange(today)
            setOpen(false)
          }}
          disabled={disabled}
          title="记在现在（默认）"
        >
          今天
        </button>
        <button
          type="button"
          className={value === yesterday ? 'dateChip on' : 'dateChip'}
          onClick={() => {
            onChange(yesterday)
            setOpen(false)
          }}
          disabled={disabled}
          title="补录昨天那笔"
        >
          昨天
        </button>
        <button
          type="button"
          className={customActive ? 'dateChip on' : 'dateChip'}
          onClick={() => setOpen((v) => !v)}
          disabled={disabled}
          aria-expanded={open}
          title="选一个更早的日期"
        >
          自定义
        </button>

        {open ? (
          <div
            className="datePopover"
            role="dialog"
            aria-label="选择记账日期"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setOpen(false)
              }
            }}
          >
            <div className="dpHead">
              <button type="button" className="dpNav" onClick={() => shiftMonth(-1)} aria-label="上一个月">
                ‹
              </button>
              <span>{monthLabel(view.y, view.m)}</span>
              <button type="button" className="dpNav" onClick={() => shiftMonth(1)} aria-label="下一个月">
                ›
              </button>
            </div>
            <div className="dpWeek">
              {WEEK.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="dpGrid">
              {cells.map((c, i) =>
                c ? (
                  <button
                    key={c.key}
                    type="button"
                    className={c.key === value ? 'dpDay on' : 'dpDay'}
                    disabled={c.future}
                    onClick={() => {
                      onChange(c.key)
                      setOpen(false)
                    }}
                    title={c.future ? '不能记到以后' : c.key}
                  >
                    {c.d}
                  </button>
                ) : (
                  <span key={`b${i}`} className="dpBlank" />
                )
              )}
            </div>
            <div className="dpFoot">
              <button
                type="button"
                className="linkBtn"
                onClick={() => {
                  onChange(today)
                  setOpen(false)
                }}
              >
                回到今天
              </button>
              <button type="button" className="linkBtn" onClick={() => setOpen(false)}>
                收起
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {issue ? (
        <div className="dateHint miss">{issue}</div>
      ) : value !== today && value !== yesterday ? (
        <div className="dateHint">记在 {value}</div>
      ) : null}
    </div>
  )
}
