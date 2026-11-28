/**
 * 珍珠等级（50–150 级）
 *
 * 珍珠当前不新增数据库类别：等级只体现在品名里（如 130珍珠）。
 * 这里提供 50–150 的步进器，改等级会同步改上方品名；不自动补 1、不自动提交。
 */
import type { ReactElement } from 'react'

type Props = {
  value: number | null
  onChange: (level: number) => void
}

export default function PearlLevelPanel({ value, onChange }: Props): ReactElement {
  const step = (delta: number): void => {
    const base = value ?? 130
    onChange(Math.max(50, Math.min(150, base + delta)))
  }

  return (
    <div className="attrPanel pearlPanel">
      <div className="attrPanelHead">
        <span className="attrPanelTitle">珍珠 · 等级（50–150级）</span>
        <span className="attrPanelHint">改等级会同步改品名；不自动入账</span>
      </div>
      <div className="pearlLevelRow">
        <button type="button" className="attrChip" onMouseDown={(e) => e.preventDefault()} onClick={() => step(-1)}>
          −1
        </button>
        <input
          className="pearlLevelInput"
          type="number"
          min={50}
          max={150}
          step={1}
          value={value ?? ''}
          placeholder="130"
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n) && n >= 50 && n <= 150) onChange(Math.round(n))
          }}
        />
        <span className="pearlLevelUnit">级</span>
        <button type="button" className="attrChip" onMouseDown={(e) => e.preventDefault()} onClick={() => step(1)}>
          +1
        </button>
        <button type="button" className="attrChip" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(130)}>
          130
        </button>
        <button type="button" className="attrChip" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(150)}>
          150
        </button>
      </div>
    </div>
  )
}
