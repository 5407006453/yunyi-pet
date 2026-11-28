/**
 * 确认卡（P0-D3）
 *
 * 规矩：
 * - 未识别项一律高亮，不替站长猜
 * - 价格口径必须他二选一（单价 / 整单），不选就不给确认
 * - 数量空着就是空着，绝不补 1
 * - 卖出没填成本 / 费率，"确认"永远是灰的
 * - 本阶段只到这张卡：不发网络、不写库、不落 outbox
 */

import { useEffect, useMemo, useState } from 'react'
import { canConfirm, type ParsedTrade, type TradeSide } from '../../../shared/parse/tradeParser'
import { formatFeeRate, formatMoney, parseMoney } from '../../../shared/parse/money'
import { sanitizeNumber } from './num'
import UnrecognizedBadge from './UnrecognizedBadge'

type Props = {
  parsed: ParsedTrade
  onCancel: () => void
  onConfirm: (finalTrade: ParsedTrade) => void
}

type Form = {
  side: TradeSide | null
  itemName: string
  useRawName: boolean
  quantity: string
  amount: string
  basis: 'unit' | 'package' | 'unknown'
  cost: string
  feeRate: string
  channel: string
  role: string
}

function toNum(text: string): number | null {
  if (!text.trim()) return null
  const v = parseMoney(text)
  return v !== null && Number.isFinite(v) ? v : null
}

function moneyText(v: number | null): string {
  return v === null ? '' : formatMoney(v)
}

export default function ConfirmCard({ parsed, onCancel, onConfirm }: Props) {
  const [form, setForm] = useState<Form>({
    side: parsed.side,
    itemName: parsed.itemName,
    useRawName: false,
    quantity: parsed.quantity === null ? '' : String(parsed.quantity),
    amount: parsed.amount === null ? '' : String(parsed.amount),
    basis: parsed.priceBasis,
    cost: parsed.cost === null ? '' : String(parsed.cost),
    feeRate: parsed.feeRate === null ? '' : String(parsed.feeRate * 100),
    channel: parsed.channel ?? '',
    role: parsed.role ?? ''
  })

  useEffect(() => {
    setForm({
      side: parsed.side,
      itemName: parsed.itemName,
      useRawName: false,
      quantity: parsed.quantity === null ? '' : String(parsed.quantity),
      amount: parsed.amount === null ? '' : String(parsed.amount),
      basis: parsed.priceBasis,
      cost: parsed.cost === null ? '' : String(parsed.cost),
      feeRate: parsed.feeRate === null ? '' : String(parsed.feeRate * 100),
      channel: parsed.channel ?? '',
      role: parsed.role ?? ''
    })
  }, [parsed])

  const patch = (p: Partial<Form>): void => setForm((f) => ({ ...f, ...p }))

  /** 把表单回填成 ParsedTrade，让 canConfirm 用同一套规则判 */
  const trade: ParsedTrade = useMemo(() => {
    const quantity = toNum(form.quantity)
    const amount = toNum(form.amount)
    const cost = form.side === 'sell' ? toNum(form.cost) : null
    const feePct = form.side === 'sell' ? toNum(form.feeRate) : null
    const feeRate = feePct === null ? null : feePct / 100

    let unitPrice: number | null = null
    let totalPrice: number | null = null
    if (amount !== null && form.basis === 'unit') {
      unitPrice = amount
      totalPrice = quantity !== null ? amount * quantity : null
    } else if (amount !== null && form.basis === 'package') {
      totalPrice = amount
      unitPrice = quantity !== null && quantity !== 0 ? amount / quantity : null
    }

    const nameTrimmed = form.itemName.trim()
    const nameKnown = parsed.nameKnown && nameTrimmed === parsed.itemName

    return {
      ...parsed,
      side: form.side,
      itemName: nameTrimmed,
      nameKnown,
      quantity,
      amount,
      priceBasis: form.basis,
      unitPrice,
      totalPrice,
      cost,
      feeRate,
      channel: form.channel.trim() || null,
      role: form.role.trim() || null,
      unitText: unitPrice === null ? '' : formatMoney(unitPrice),
      totalText: totalPrice === null ? '' : formatMoney(totalPrice),
      costText: cost === null ? '' : formatMoney(cost),
      feeText: formatFeeRate(feeRate)
    }
  }, [form, parsed])

  const gate = canConfirm(trade, { useRawName: form.useRawName })

  const highlightRaw = useMemo(() => {
    if (!parsed.highlights.length) return [{ text: parsed.raw, kind: 'plain' as const }]
    const parts: Array<{ text: string; kind: 'plain' | 'unknown-name' | 'unrecognized' }> = []
    let at = 0
    for (const h of [...parsed.highlights].sort((a, b) => a.start - b.start)) {
      if (h.start > at) parts.push({ text: parsed.raw.slice(at, h.start), kind: 'plain' })
      parts.push({ text: parsed.raw.slice(h.start, h.end), kind: h.kind })
      at = h.end
    }
    if (at < parsed.raw.length) parts.push({ text: parsed.raw.slice(at), kind: 'plain' })
    return parts
  }, [parsed])

  return (
    <div className="card">
      <div className="card-top">
        <div className="seg">
          <button
            className={form.side === 'buy' ? 'seg-btn on' : 'seg-btn'}
            onClick={() => patch({ side: 'buy' })}
          >
            收
          </button>
          <button
            className={form.side === 'sell' ? 'seg-btn on sell' : 'seg-btn'}
            onClick={() => patch({ side: 'sell' })}
          >
            卖
          </button>
        </div>
        <div className="card-title">
          {form.side === 'sell' ? '这一笔是卖出' : form.side === 'buy' ? '这一笔是收购' : '先告诉我是收还是卖'}
        </div>
      </div>

      <div className="row">
        <label className="lab">品名</label>
        <div className="field grow">
          <input
            value={form.itemName}
            onChange={(e) => patch({ itemName: e.target.value })}
            placeholder="例如 金刚石 / 130珍珠"
          />
          {form.itemName && !trade.nameKnown ? <UnrecognizedBadge candidates={parsed.nameCandidates} /> : null}
        </div>
      </div>

      {form.itemName && !trade.nameKnown ? (
        <div className="row">
          <label className="lab" />
          <label className="chk">
            <input
              type="checkbox"
              checked={form.useRawName}
              onChange={(e) => patch({ useRawName: e.target.checked })}
            />
            就按原文「{form.itemName}」入账
            {parsed.nameCandidates.length > 0 ? (
              <span className="chips">
                {parsed.nameCandidates.slice(0, 3).map((c) => (
                  <button key={c} className="chip" onClick={() => patch({ itemName: c, useRawName: false })}>
                    {c}
                  </button>
                ))}
              </span>
            ) : null}
          </label>
        </div>
      ) : null}

      <div className="row">
        <label className="lab">价格口径</label>
        <div className="field grow basis">
          <button
            className={form.basis === 'unit' ? 'pill on' : 'pill'}
            onClick={() => patch({ basis: 'unit' })}
          >
            按单价
          </button>
          <button
            className={form.basis === 'package' ? 'pill on' : 'pill'}
            onClick={() => patch({ basis: 'package' })}
          >
            按整单
          </button>
          {form.basis === 'unknown' ? <span className="hit-warn">你还没选（不会替你猜）</span> : null}
        </div>
      </div>

      <div className="row three">
        <div className="field">
          <label className="lab-sm">{form.basis === 'package' ? '整单金额' : form.basis === 'unit' ? '单价' : '金额（先选口径）'}</label>
          <input
            value={form.amount}
            onChange={(e) => patch({ amount: sanitizeNumber(e.target.value) })}
            placeholder="只收数字，如 280000"
            className={form.amount.trim() === '' ? 'miss' : ''}
          />
          <div className="hint">{form.amount.trim() ? `= ${moneyText(toNum(form.amount)) || '看不懂'}` : '写 28万 会自动换成 280000'}</div>
        </div>
        <div className="x">×</div>
        <div className="field">
          <label className="lab-sm">数量</label>
          <input
            value={form.quantity}
            onChange={(e) => patch({ quantity: sanitizeNumber(e.target.value, { decimal: false }) })}
            placeholder="几个"
            className={form.quantity.trim() === '' ? 'miss' : ''}
          />
          <div className="hint">{form.quantity.trim() ? '' : '空着就是空着，不按 1 算'}</div>
        </div>
        <div className="eq">=</div>
        <div className="field">
          <label className="lab-sm">整笔</label>
          <div className={trade.totalPrice === null ? 'total miss' : 'total'}>
            {trade.totalPrice === null ? '待填' : formatMoney(trade.totalPrice)}
          </div>
          <div className="hint">
            {form.basis === 'unknown'
              ? '口径未选，先不算'
              : trade.unitPrice === null
                ? ''
                : `单价 ${formatMoney(trade.unitPrice)}`}
          </div>
        </div>
      </div>

      {form.side === 'sell' ? (
        <div className="row three sell-extra">
          <div className="field">
            <label className="lab-sm">成本总额</label>
            <input
              value={form.cost}
              onChange={(e) => patch({ cost: sanitizeNumber(e.target.value) })}
              placeholder="必填，不填 0"
              className={form.cost.trim() === '' ? 'miss' : ''}
            />
            <div className="hint">{form.cost.trim() ? `= ${moneyText(toNum(form.cost))}` : '卖出必须写成本'}</div>
          </div>
          <div className="field">
            <label className="lab-sm">费率 %</label>
            <input
              value={form.feeRate}
              onChange={(e) => patch({ feeRate: sanitizeNumber(e.target.value, { max: 100 }) })}
              placeholder="必填，如 3"
              className={form.feeRate.trim() === '' ? 'miss' : ''}
            />
            <div className="hint">{form.feeRate.trim() ? formatFeeRate(Number(form.feeRate) / 100) : '不会默认 1%'}</div>
          </div>
          <div className="field">
            <label className="lab-sm">净收（参考）</label>
            <div className={trade.totalPrice === null || trade.cost === null || trade.feeRate === null ? 'total miss' : 'total'}>
              {trade.totalPrice === null || trade.cost === null || trade.feeRate === null
                ? '待填'
                : formatMoney(trade.totalPrice * (1 - trade.feeRate) - trade.cost)}
            </div>
            <div className="hint">整笔 ×(1-费率) − 成本</div>
          </div>
        </div>
      ) : null}

      <div className="row">
        <label className="lab">渠道</label>
        <div className="field grow">
          <input
            value={form.channel}
            onChange={(e) => patch({ channel: e.target.value })}
            placeholder="摆摊 / 藏宝阁（选填）"
          />
        </div>
        <label className="lab">角色</label>
        <div className="field grow">
          <input
            value={form.role}
            onChange={(e) => patch({ role: e.target.value })}
            placeholder="哪个号（选填）"
          />
        </div>
      </div>

      <div className="raw">
        <div className="raw-label">原话</div>
        <div className="raw-text">
          {highlightRaw.map((p, i) =>
            p.kind === 'plain' ? (
              <span key={i}>{p.text}</span>
            ) : (
              <span key={i} className={p.kind === 'unknown-name' ? 'hl-name' : 'hl-unknown'}>
                {p.text}
              </span>
            )
          )}
        </div>
      </div>

      {parsed.warnings.length > 0 ? (
        <ul className="warns">
          {parsed.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}

      <div className="foot">
        <div className="gate">
          {gate.ok ? (
            <span className="ok">可以确认</span>
          ) : (
            <span className="blockers">还差：{gate.blockers.join('、')}</span>
          )}
        </div>
        <button className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button
          className={gate.ok ? 'btn primary' : 'btn primary off'}
          disabled={!gate.ok}
          onClick={() => onConfirm(trade)}
        >
          确认
        </button>
      </div>
      <div className="meta">本阶段只到这张卡：不发网络、不写数据库、不记 outbox</div>
    </div>
  )
}
