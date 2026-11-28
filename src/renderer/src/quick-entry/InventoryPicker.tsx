/**
 * 卖出品名选择器（2026-11-27 QuickEntry 重构版）
 *
 * 站长的要求：产出和收购都已经入库了，卖出时不该再手打品名——
 * 打错一个字就卖不出去（库存按 item_key 匹配，名字错一个字符就查不到）。
 *
 * 视觉按已确认的 560px 草图：
 * - 选中后是一行绿色库存行：品名 + 库存 ×N + 均价 + 收起箭头
 * - 展开后是搜索框 + 库存行 + 底部弱化逃生口「没有想要的？手打品名」
 * - 未选中时直接展开搜索框，且搜索词为空 = 干净的重新选择态
 */

import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { InventoryRow } from '../env'
import type { ServerType } from '../../../shared/parse/serverType'
import { formatMoney } from '../../../shared/parse/money'

type Props = {
  serverType: ServerType
  /** 当前选中的库存行 item_key；空串 = 还没选 */
  selectedKey: string
  onPick: (row: InventoryRow) => void
  /** 退回手打品名 */
  onManual: () => void
  disabled?: boolean
}

function serverLabelText(s: ServerType): string {
  return s === 'time' ? '时间服' : '畅玩服'
}

/** 均价按实际库存值展示；0 也是真实值（自产零成本），不能因为 0 就藏掉 */
function avgText(row: InventoryRow): string {
  if (!Number.isFinite(row.unitCost)) return ''
  return `均价 ${formatMoney(Math.round(row.unitCost * 100) / 100)}`
}

export default function InventoryPicker({
  serverType,
  selectedKey,
  onPick,
  onManual,
  disabled = false
}: Props): ReactElement {
  const [rows, setRows] = useState<InventoryRow[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState('')
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')

  useEffect(() => {
    let alive = true
    setLoading(true)
    setFailed('')
    window.petApi
      .listInventory(serverType, false)
      .then((list) => {
        if (!alive) return
        setRows(Array.isArray(list) ? list : [])
      })
      .catch((err: unknown) => {
        if (!alive) return
        setRows([])
        setFailed((err as Error)?.message || '读不到库存')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [serverType])

  // 换服时把搜索词和展开态收回去，避免带着上一个服的过滤条件看空白列表
  useEffect(() => {
    setOpen(false)
    setQ('')
  }, [serverType])

  const selected = useMemo(
    () => rows.find((r) => r.itemKey === selectedKey) ?? null,
    [rows, selectedKey]
  )

  const filtered = useMemo(() => {
    const key = q.trim().toLowerCase()
    const base = key ? rows.filter((r) => r.displayName.toLowerCase().includes(key)) : rows
    return [...base].sort((a, b) => {
      // 数量多的排前面：一次卖光的可能性更大
      if (b.quantity !== a.quantity) return b.quantity - a.quantity
      return a.displayName.localeCompare(b.displayName, 'zh-CN')
    })
  }, [rows, q])

  // 还没选、但库存已经读出来 → 自动展开，省一次点击；这就是「干净的搜索框」
  const showList = open || (!selected && rows.length > 0)

  if (loading) {
    return <div className="invHint">正在读库存…</div>
  }

  if (rows.length === 0) {
    return (
      <div className="invWrap">
        <div className="invEmpty">
          {failed
            ? `读不到库存：${failed}`
            : `${serverLabelText(serverType)}库存还是空的——先记一笔收购或产出，卖的时候就能直接选。`}
        </div>
        <div className="invFoot">
          <span>库存为空也能手打入账</span>
          <button className="linkBtn" type="button" onClick={onManual} disabled={disabled}>
            没有想要的？手打品名
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="invWrap">
      {selected ? (
        <button
          type="button"
          className="invSelected"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={showList}
          disabled={disabled}
        >
          <span className="invName">{selected.displayName}</span>
          <span className="invQty" title={`${selected.quantity} 个`}>
            库存 ×{selected.quantity}
          </span>
          {avgText(selected) ? (
            <span className="invAvg" title={avgText(selected)}>
              {avgText(selected)}
            </span>
          ) : null}
          <span className={showList ? 'chevron open' : 'chevron'}>⌄</span>
        </button>
      ) : null}

      {showList ? (
        <div className="invDrop">
          <input
            className="invSearch"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜库存里的东西，如 金刚石 / 珍珠"
            aria-label="搜索库存"
            autoFocus={!selected}
            disabled={disabled}
          />
          {filtered.length === 0 ? (
            <div className="invHint">库存里没有匹配「{q.trim()}」的东西</div>
          ) : (
            <div className="invList" role="listbox" aria-label="库存物品">
              {filtered.map((r) => (
                <button
                  type="button"
                  key={r.itemKey}
                  className={r.itemKey === selectedKey ? 'invRow on' : 'invRow'}
                  role="option"
                  aria-selected={r.itemKey === selectedKey}
                  title={r.itemKey}
                  onClick={() => {
                    onPick(r)
                    setOpen(false)
                    setQ('')
                  }}
                  disabled={disabled}
                >
                  <span className="invRowName">{r.displayName}</span>
                  <span className="invRowMeta">
                    ×{r.quantity}
                    {avgText(r) ? ` · ${avgText(r)}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="invFoot">
            <span>按库存行匹配</span>
            <button className="linkBtn" type="button" onClick={onManual} disabled={disabled}>
              没有想要的？手打品名
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
