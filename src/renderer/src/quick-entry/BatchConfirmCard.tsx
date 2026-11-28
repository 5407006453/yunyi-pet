/**
 * B 批量确认卡
 *
 * 规则：
 * - 3 件同屏，品名/属性/数量/成本都能核对；
 * - 全部填齐才允许点“确认 N 件入账”；
 * - 底层仍由 QuickEntryView 逐条 addTrade，绝不合并成一条流水；
 * - 第 N 件失败立即停止并如实显示已入账数量（由父组件处理）。
 */
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  profileItem,
  type ItemAttrs,
  type ItemProfile
} from '../../../shared/parse/itemAttributes'
import type { ServerType } from '../../../shared/parse/serverType'
import { serverLabel } from '../../../shared/parse/serverType'
import { formatMoney, parseMoney } from '../../../shared/parse/money'
import { beginWindowDrag } from './windowDrag'

export type BatchRow = {
  profile: ItemProfile
  quantity: string
  cost: string
}

type Props = {
  rows: BatchRow[]
  serverType: ServerType
  saving?: boolean
  saveError?: string
  onCancel: () => void
  onConfirm: (rows: BatchRow[]) => void | Promise<void>
  onRowsChange?: (rows: BatchRow[]) => void
}

const GEM_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]
const BOOK_LEVELS = [60, 70, 80, 90, 100, 110, 120, 130, 140, 150]
const BOOK_PARTS = ['头盔', '衣服', '鞋子', '腰带', '项链', '武器']
const MEDICINE_QUALITIES = [60, 80, 100, 110, 120, 130, 140, 150]
const PEARL_LEVELS = Array.from({ length: 101 }, (_, i) => 50 + i)

function pearlLevel(name: string): number | null {
  const match = name.match(/(\d{2,3})\s*珍珠/)
  if (!match) return null
  const n = Number(match[1])
  return Number.isFinite(n) ? n : null
}

function numberText(value: string): number | null {
  if (!value.trim()) return null
  const n = parseMoney(value)
  return n !== null && Number.isFinite(n) ? n : null
}

function rowProfile(row: BatchRow): ItemProfile {
  return profileItem(row.profile.baseName, row.profile.attrs)
}

function rowValid(row: BatchRow): boolean {
  const profile = rowProfile(row)
  const qty = numberText(row.quantity)
  const cost = numberText(row.cost)
  return profile.missing.length === 0 && qty !== null && qty > 0 && cost !== null && cost >= 0
}

function RowAttrControl({
  profile,
  onChange
}: {
  profile: ItemProfile
  onChange: (attrs: ItemAttrs) => void
}): ReactElement | null {
  const p = profile
  if (p.category === 'gem') {
    return (
      <select
        className="batchAttr"
        value={p.attrs.level ?? ''}
        onChange={(e) => onChange({ ...p.attrs, level: Number(e.target.value) || null })}
      >
        <option value="">段数</option>
        {GEM_LEVELS.map((n) => (
          <option key={n} value={n}>
            {n}段
          </option>
        ))}
      </select>
    )
  }
  if (p.category === 'book') {
    return (
      <div className="batchAttrGroup">
        <select
          className="batchAttr"
          value={p.attrs.level ?? ''}
          onChange={(e) => onChange({ ...p.attrs, level: Number(e.target.value) || null })}
        >
          <option value="">等级</option>
          {BOOK_LEVELS.map((n) => (
            <option key={n} value={n}>
              {n}级
            </option>
          ))}
        </select>
        {/指南书/.test(p.baseName) ? (
          <select
            className="batchAttr"
            value={p.attrs.part ?? ''}
            onChange={(e) => onChange({ ...p.attrs, part: e.target.value || null })}
          >
            <option value="">部位</option>
            {BOOK_PARTS.map((part) => (
              <option key={part} value={part}>
                {part}
              </option>
            ))}
          </select>
        ) : null}
      </div>
    )
  }
  if (p.category === 'medicine') {
    return (
      <select
        className="batchAttr"
        value={p.attrs.quality ?? ''}
        onChange={(e) => onChange({ ...p.attrs, quality: Number(e.target.value) || null })}
      >
        <option value="">品质</option>
        {MEDICINE_QUALITIES.map((n) => (
          <option key={n} value={n}>
            {n}品
          </option>
        ))}
      </select>
    )
  }
  if (p.category === 'neidan') {
    return (
      <div className="batchAttrGroup">
        <select
          className="batchAttr"
          value={p.attrs.layer ?? ''}
          onChange={(e) => onChange({ ...p.attrs, layer: Number(e.target.value) || null })}
        >
          <option value="">层数</option>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}层
            </option>
          ))}
        </select>
        <select
          className="batchAttr"
          value={p.attrs.neidanType ?? ''}
          onChange={(e) =>
            onChange({
              ...p.attrs,
              neidanType: e.target.value === '高级' || e.target.value === '低级' ? e.target.value : null
            })
          }
        >
          <option value="">类型</option>
          <option value="高级">高级</option>
          <option value="低级">低级</option>
        </select>
      </div>
    )
  }
  return null
}

export default function BatchConfirmCard({
  rows,
  serverType,
  saving = false,
  saveError = '',
  onCancel,
  onConfirm
}: Props): ReactElement {
  const [local, setLocal] = useState<BatchRow[]>(rows)

  useEffect(() => {
    setLocal(rows)
  }, [rows])

  const summaries = useMemo(
    () =>
      local.map((row) => {
        const profile = rowProfile(row)
        return {
          profile,
          qty: numberText(row.quantity),
          cost: numberText(row.cost),
          valid: rowValid(row)
        }
      }),
    [local]
  )

  const ready = summaries.every((s) => s.valid)
  const total = summaries.reduce((sum, s) => sum + (s.cost ?? 0), 0)
  const missingLabel = summaries
    .map((s, i) => (s.valid ? null : `第 ${i + 1} 件`))
    .filter(Boolean)
    .join('、')

  const update = (index: number, patch: Partial<BatchRow>): void => {
    setLocal((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  return (
    <div className="card qeCard batchCard">
      <div className="card-top" onMouseDown={beginWindowDrag}>
        <span className="batchTitle">批量确认 · B</span>
        <span className="serverTag" title="切换服务器请在设置页顶部操作">
          {serverLabel(serverType)}
        </span>
      </div>

      <div className="batchHint">
        全部填齐才可入账；底层逐条写入，不合并成一条流水。失败立即停止并如实显示已入账数量。
      </div>

      <div className="batchTable">
        <div className="batchHead">
          <span>品名 / 属性</span>
          <span>数量</span>
          <span>成本（整笔）</span>
        </div>
        {local.map((row, index) => {
          const profile = summaries[index].profile
          const pearl = /珍珠/.test(profile.baseName)
          return (
            <div className="batchRow" key={`${profile.itemKey}-${index}`}>
              <div className="batchItem">
                <span className="batchName">{profile.displayName || profile.baseName}</span>
                {pearl ? (
                  <select
                    className="batchAttr"
                    value={pearlLevel(profile.baseName) ?? ''}
                    onChange={(e) => {
                      const level = Number(e.target.value)
                      if (!Number.isFinite(level) || level <= 0) return
                      update(index, {
                        profile: profileItem(`${level}珍珠`, profile.attrs)
                      })
                    }}
                  >
                    <option value="">等级</option>
                    {PEARL_LEVELS.map((n) => (
                      <option key={n} value={n}>
                        {n}级
                      </option>
                    ))}
                  </select>
                ) : (
                  <RowAttrControl
                    profile={profile}
                    onChange={(attrs) =>
                      update(index, {
                        profile: profileItem(profile.baseName, attrs)
                      })
                    }
                  />
                )}
              </div>
              <input
                className="batchInput"
                inputMode="decimal"
                value={row.quantity}
                placeholder="数量"
                onChange={(e) => update(index, { quantity: e.target.value })}
              />
              <input
                className="batchInput"
                inputMode="decimal"
                value={row.cost}
                placeholder="成本"
                onChange={(e) => update(index, { cost: e.target.value })}
              />
            </div>
          )
        })}
      </div>

      {!ready ? (
        <div className="batchFooterHint">
          还差：{missingLabel || '数量 / 成本'}；当前合计 {total > 0 ? formatMoney(total) : '—'}
        </div>
      ) : (
        <div className="batchFooterHint ok">
          {local.length} 件可入账，合计 {formatMoney(total)}；逐条写入
        </div>
      )}

      {saveError ? <div className="ocrError">{saveError}</div> : null}

      <div className="batchActions">
        <button className="qe-mini" onClick={onCancel} disabled={saving}>
          取消
        </button>
        <button
          className={ready ? 'btn primary' : 'btn primary off'}
          disabled={!ready || saving}
          onClick={() => void onConfirm(local)}
        >
          {saving ? '写入中…' : `确认 ${local.length} 件入账`}
        </button>
      </div>
    </div>
  )
}
