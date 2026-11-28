/**
 * 今日战报（P2）
 *
 * 玩家下线时的"仪式感"：一天搬砖的总买入、总卖出、净收益、利润率，
 * 外加灵宠一句台词。数据全部来自本地账本（trades:day-report），不联网。
 */

import { useEffect, useState } from 'react'
import { getPetConfig, DEFAULT_PET_ID } from './pet-config'
import { formatMoney, trimNum } from '../../shared/parse/money'
import type { DayReport } from './env'
import { readActiveServer } from './serverStore'
import { serverLabel } from '../../shared/parse/serverType'

const EMPTY: DayReport = {
  day: '',
  serverType: 'time',
  buyCount: 0,
  sellCount: 0,
  produceCount: 0,
  buyTotal: 0,
  sellTotal: 0,
  sellProfit: 0,
  net: 0,
  margin: null,
  topItems: []
}

function marginText(m: number | null): string {
  if (m === null) return '未投入'
  const pct = m * 100
  const sign = pct > 0 ? '+' : ''
  return `${sign}${trimNum(pct)}%`
}

export default function ReportView() {
  const [rep, setRep] = useState<DayReport>(EMPTY)
  const [skinId, setSkinId] = useState(DEFAULT_PET_ID)
  const [loaded, setLoaded] = useState(false)
  const [server, setServer] = useState(readActiveServer)
  /** 出图状态：主进程截图是异步的，要点一次防重复点击，也要告诉用户成了没成 */
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState('')
  const [exportOk, setExportOk] = useState(false)

  useEffect(() => {
    const load = async (): Promise<void> => {
      const current = readActiveServer()
      setServer(current)
      const data = (await window.petApi.dayReport(current)) as DayReport
      setRep(data ?? EMPTY)
      setLoaded(true)
      const skin = await window.petApi.getPetSkin()
      if (skin) setSkinId(skin)
    }
    void load()
    window.petApi.onReportTriggered(() => void load())
  }, [])

  // 战报是独立无边框窗：除右上角 × 和底部按钮外，Esc 也必须能关闭，避免被其他置顶窗遮挡时无路可退。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') window.petApi.closeReport()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const pet = getPetConfig(skinId)
  const hasData = rep.buyCount + rep.sellCount > 0
  const net = rep.net
  const speech = !hasData
    ? '今天还没开张，明天我们抢个头彩。'
    : net >= 0
      ? `今天搬砖辛苦了，净赚 ${formatMoney(net)}！`
      : rep.sellProfit > 0
        ? `卖出净赚 ${formatMoney(rep.sellProfit)}，囤货压了 ${formatMoney(rep.buyTotal)}，账我都记好了。`
        : `今天现金净流 -${formatMoney(Math.abs(net))}，明天我盯着你别再手滑。`

  return (
    <div className="rp">
      <div className="rpCard">
        <div className="rpTop">
          <span className="rpBadge">今日战报</span>
          <span className="rpDay">
            {serverLabel(server)} · {rep.day || '——'}
          </span>
          <button
            className="rpClose"
            aria-label="关闭"
            onClick={() => window.petApi.closeReport()}
          >
            ×
          </button>
        </div>

        <div className="rpHero">
          <div className="rpPetWrap">
            <img className="rpPet" src={pet.main} alt={pet.name} draggable={false} />
          </div>
          <div className={`rpNet ${net > 0 ? 'up' : net < 0 ? 'down' : 'flat'}`}>
            <div className="rpNetLabel">今日现金净流</div>
            <div className="rpNetNum">
              {net > 0 ? '+' : net < 0 ? '-' : ''}
              {formatMoney(Math.abs(net))}
            </div>
            <div className="rpNetSub">
              {rep.buyCount} 收 · {rep.sellCount} 卖
              {rep.produceCount > 0 ? ` · ${rep.produceCount} 产` : ''}
            </div>
          </div>
        </div>

        <div className="rpBubble">
          <span className="rpBubbleName">小驿</span>
          {speech}
        </div>

        <div className="rpGrid">
          <div className="rpCell">
            <div className="rpCellLabel">总买入</div>
            <div className="rpCellNum buy">-{formatMoney(rep.buyTotal)}</div>
            <div className="rpCellSub">{rep.buyCount} 笔</div>
          </div>
          <div className="rpCell">
            <div className="rpCellLabel">总卖出</div>
            <div className="rpCellNum sell">{formatMoney(rep.sellTotal)}</div>
            <div className="rpCellSub">净利 {formatMoney(rep.sellProfit)}</div>
          </div>
          <div className="rpCell">
            <div className="rpCellLabel">利润率</div>
            <div className={`rpCellNum ${rep.margin !== null && rep.margin < 0 ? 'down' : 'sell'}`}>
              {marginText(rep.margin)}
            </div>
            <div className="rpCellSub">现金净流 / 买入支出</div>
          </div>
        </div>

        <div className="rpFootNote">
          口径：卖出净利已扣成本与手续费；买入支出按今日实际付出计，未售出的库存算"占用"不算亏损。
        </div>

        {rep.topItems.length > 0 ? (
          <div className="rpTop3">
            <div className="rpTop3Title">今天流水最大的三样</div>
            {rep.topItems.map((t, i) => (
              <div className="rpTop3Row" key={t.itemName}>
                <span className="rpTop3Idx">{i + 1}</span>
                <span className="rpTop3Name">{t.itemName}</span>
                <span className="rpTop3Count">×{t.count}</span>
                <span className="rpTop3Amt">{formatMoney(t.amount)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="rpEmpty">{loaded ? '今天还没有记账，热键记一笔就能看到战报。' : '算账中…'}</div>
        )}

        <div className="rpFoot">
          <button
            className="rpBtn share"
            disabled={exporting}
            onClick={() => {
              if (exporting) return
              setExporting(true)
              void window.petApi
                .exportReport()
                .then((r) => {
                  setExportMsg(r.ok ? r.message ?? '已导出' : r.message ?? '导出失败')
                  if (r.ok) setExportOk(true)
                })
                .catch((err: Error) => setExportMsg(`导出失败：${err.message}`))
                .finally(() => setExporting(false))
            }}
          >
            {exporting ? '生成中…' : '存成图片'}
          </button>
          <button
            className="rpBtn"
            onClick={() => {
              window.petApi.closeReport()
            }}
          >
            收工，明天见
          </button>
        </div>
        {exportMsg ? (
          <div className={exportOk ? 'rpExportTip ok' : 'rpExportTip'}>{exportMsg}</div>
        ) : null}
      </div>
    </div>
  )
}
