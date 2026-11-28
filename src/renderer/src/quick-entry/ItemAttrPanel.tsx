/**
 * 极简属性补充面板（P2 录入模型升级）
 *
 * 设计原则：
 * - 只在特殊物品（宝石/书铁/三药/内丹）出现时显示
 * - 按钮点选，不打断打字：onMouseDown 阻止默认焦点转移，输入框不会失焦
 * - 不替玩家猜：没点就不填，入账前由 canConfirm 拦住
 */

import type { ReactElement } from 'react'
import type { ItemAttrs, ItemCategory } from '../../../shared/parse/itemAttributes'

type Props = {
  category: ItemCategory
  baseName: string
  attrs: ItemAttrs
  onChange: (patch: Partial<ItemAttrs>) => void
  /** quick = 速记框下方紧凑版；card = 确认卡内嵌版 */
  variant?: 'quick' | 'card'
}

const GEM_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]
const BOOK_LEVELS = [60, 70, 80, 90, 100, 110, 120, 130, 140, 150]
const BOOK_PARTS = ['头盔', '衣服', '鞋子', '腰带', '项链', '武器']
const MEDICINE_QUALITIES = [60, 80, 100, 110, 120, 130, 140, 150]
const NEIDAN_LAYERS = [1, 2, 3, 4, 5]

function Chip({
  label,
  on,
  onClick
}: {
  label: string
  on: boolean
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      className={on ? 'attrChip on' : 'attrChip'}
      // 关键：不让按钮抢走输入框焦点，玩家可以一直打字
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

export default function ItemAttrPanel({
  category,
  baseName,
  attrs,
  onChange,
  variant = 'quick'
}: Props): ReactElement | null {
  if (category === 'simple' || !baseName) return null

  const title =
    category === 'gem'
      ? `${baseName} · 选段数（1-17）`
      : category === 'book'
        ? `${baseName} · 选等级${/指南书/.test(baseName) ? ' + 部位' : ''}`
        : category === 'medicine'
          ? `${baseName} · 选品质`
          : `${baseName} · 选层数 + 类型`

  return (
    <div className={variant === 'card' ? 'attrPanel attrPanelCard' : 'attrPanel'}>
      <div className="attrPanelHead">
        <span className="attrPanelTitle">{title}</span>
        <span className="attrPanelHint">不点也能继续打字，但入账前必须补全</span>
      </div>

      {category === 'gem' ? (
        <div className="attrRow">
          {GEM_LEVELS.map((n) => (
            <Chip
              key={n}
              label={`${n}段`}
              on={attrs.level === n}
              onClick={() => onChange({ level: n })}
            />
          ))}
        </div>
      ) : null}

      {category === 'book' ? (
        <>
          <div className="attrRow">
            {BOOK_LEVELS.map((n) => (
              <Chip
                key={n}
                label={`${n}级`}
                on={attrs.level === n}
                onClick={() => onChange({ level: n })}
              />
            ))}
          </div>
          {/指南书/.test(baseName) ? (
            <div className="attrRow">
              {BOOK_PARTS.map((p) => (
                <Chip
                  key={p}
                  label={p}
                  on={attrs.part === p}
                  onClick={() => onChange({ part: p })}
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {category === 'medicine' ? (
        <div className="attrRow">
          {MEDICINE_QUALITIES.map((n) => (
            <Chip
              key={n}
              label={`${n}品`}
              on={attrs.quality === n}
              onClick={() => onChange({ quality: n })}
            />
          ))}
        </div>
      ) : null}

      {category === 'neidan' ? (
        <>
          <div className="attrRow">
            {NEIDAN_LAYERS.map((n) => (
              <Chip
                key={n}
                label={`${n}层`}
                on={attrs.layer === n}
                onClick={() => onChange({ layer: n })}
              />
            ))}
          </div>
          <div className="attrRow">
            <Chip label="高级" on={attrs.neidanType === '高级'} onClick={() => onChange({ neidanType: '高级' })} />
            <Chip label="低级" on={attrs.neidanType === '低级'} onClick={() => onChange({ neidanType: '低级' })} />
          </div>
        </>
      ) : null}
    </div>
  )
}
