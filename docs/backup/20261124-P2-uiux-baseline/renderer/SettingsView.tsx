import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { AI_ALERT_VOICE_NAME, playAiAlert, playVoice } from './voice'
import type { OnlineStats, Reminder, TradeRow, TradeSummary } from './env'
import { formatMoney, formatFeeRate } from '../../shared/parse/money'
import type { OcrPreview, OcrRegion, OcrStatus, OcrWindowInfo } from '../../shared/ocr'

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
const DEFAULT_PROCESSES = 'my.exe,梦幻西游.exe,xyq.exe,xyqfree.exe'
const DEFAULT_OCR_GROUPS = '蓬莱仙岛=蓬莱,仙岛'

function fmtMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 分'
  const totalMin = Math.floor(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h <= 0) return `${m} 分`
  return `${h} 小时 ${m} 分`
}

function daysText(days: number[]): string {
  if (days.length === 0) return '每天'
  return '每周 ' + days.map((d) => DAY_LABEL[d]).join('、')
}

/** 流水行金额展示：买入带负号标红，卖出净收益带正号标绿；空值留空 */
function signedMoney(value: number | null, side: 'buy' | 'sell'): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (side === 'buy') return `-${formatMoney(value)}`
  return value >= 0 ? `+${formatMoney(value)}` : formatMoney(value)
}

function timeText(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function repeatText(r: Reminder): string {
  if (r.repeat === 'hourly') {
    const minute = r.hhmm.slice(3, 5) || '00'
    return `每小时 · 第 ${minute} 分`
  }
  return daysText(r.days)
}

/** 独立的设置窗口（正常字号，不再是小屏面板） */
export default function SettingsView() {
  const [reminders, setReminders] = useState<Reminder[]>([])
  const [online, setOnline] = useState<OnlineStats | null>(null)
  const [voiceOn, setVoiceOn] = useState(true)
  const [voiceVol, setVoiceVol] = useState(0.9)
  const [procs, setProcs] = useState(DEFAULT_PROCESSES)
  const [dbReady, setDbReady] = useState<boolean | null>(null)
  const [trades, setTrades] = useState<TradeRow[]>([])
  const [tradeSummary, setTradeSummary] = useState<TradeSummary>({
    buyCount: 0,
    sellCount: 0,
    buyCost: 0,
    sellProfit: 0
  })
  const [savedTip, setSavedTip] = useState('')
  const saveTimer = useRef<number | null>(null)
  const listRef = useRef<Reminder[]>([])

  const [ocrWindows, setOcrWindows] = useState<OcrWindowInfo[]>([])
  const [ocrListOpen, setOcrListOpen] = useState(false)
  const [ocrSource, setOcrSource] = useState<{
    id: string
    name: string
    kind?: 'window' | 'native' | 'screen'
  } | null>(null)
  const [ocrPreview, setOcrPreview] = useState<OcrPreview | null>(null)
  const [ocrCrop, setOcrCrop] = useState<OcrPreview | null>(null)
  const [ocrRegion, setOcrRegion] = useState<OcrRegion | null>(null)
  const [ocrGroups, setOcrGroups] = useState(DEFAULT_OCR_GROUPS)
  const [ocrInterval, setOcrInterval] = useState(1500)
  const [ocrStatus, setOcrStatus] = useState<OcrStatus | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrMsg, setOcrMsg] = useState('')
  /** 速记热键：录制、试按、立即生效 */
  const [hotkey, setHotkey] = useState('Ctrl+Alt+M')
  const [hotkeyRecording, setHotkeyRecording] = useState(false)
  const [hotkeyMsg, setHotkeyMsg] = useState('')
  const [hotkeyOk, setHotkeyOk] = useState(true)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const selectStart = useRef<{ x: number; y: number; active: boolean } | null>(null)

  /** 打字时不要每敲一个字都写库：停手 400ms 再存一次 */
  const saveDebounced = (list: Reminder[]) => {
    listRef.current = list
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void window.petApi.saveReminders(listRef.current)
    }, 400)
  }

  /** 拉取今日流水与汇总（只读） */
  const refreshTrades = async (): Promise<void> => {
    try {
      const [list, summary] = await Promise.all([
        window.petApi.listTrades(),
        window.petApi.todayTradeSummary()
      ])
      setTrades(list ?? [])
      setTradeSummary(summary ?? { buyCount: 0, sellCount: 0, buyCost: 0, sellProfit: 0 })
    } catch {
      // 流水读取失败不打断设置页；保持上次数据
    }
  }

  /** 立刻落盘：关窗口/输入框失焦时调用，别让最后几个字丢了 */
  const flushSave = () => {
    if (!saveTimer.current) return
    window.clearTimeout(saveTimer.current)
    saveTimer.current = null
    void window.petApi.saveReminders(listRef.current)
  }

  useEffect(() => {
    const onUnload = () => flushSave()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      flushSave()
    }
  }, [])

  useEffect(() => {
    void (async () => {
      const status = await window.petApi.getDbStatus()
      setDbReady(status.available)
      setReminders(await window.petApi.listReminders())
      setOnline(await window.petApi.getOnlineStats())
      const vOn = await window.petApi.getSetting('voice_enabled')
      setVoiceOn(vOn === null ? true : vOn === '1')
      const vVol = await window.petApi.getSetting('voice_volume')
      if (vVol !== null && Number(vVol) > 0) setVoiceVol(Math.min(1, Number(vVol)))
      const gp = await window.petApi.getSetting('game_processes')
      if (gp) setProcs(gp)

      const st = await window.petApi.getOcrStatus()
      setOcrStatus(st)
      if (st.sourceId) setOcrSource({ id: st.sourceId, name: st.sourceName })
      if (st.region) setOcrRegion(st.region)
      setOcrGroups((await window.petApi.getSetting('ocr_groups')) || DEFAULT_OCR_GROUPS)
      const interval = await window.petApi.getSetting('ocr_interval_ms')
      if (interval && Number(interval) >= 500) setOcrInterval(Number(interval))

      const hk = await window.petApi.getHotkeyStatus()
      setHotkey(hk.accelerator)
      setHotkeyOk(hk.registered)
      setHotkeyMsg(hk.registered ? '当前生效中' : hk.reason)
      void refreshTrades()
    })()

    const t = window.setInterval(() => {
      void window.petApi.getOnlineStats().then(setOnline)
      void refreshTrades()
    }, 10_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    window.petApi.onOcrUpdate((next) => setOcrStatus(next))
  }, [])

  // 入账成功后设置页即时刷新流水（不必等 10 秒轮询）
  useEffect(() => {
    window.petApi.onSettingsChanged(() => void refreshTrades())
  }, [])

  const tip = (text: string) => {
    setSavedTip(text)
    window.setTimeout(() => setSavedTip(''), 1600)
  }

  const persist = (list: Reminder[]) => {
    // 以界面上的列表为准：主进程返回的规范化结果不回灌，
    // 否则边打字边被主进程的结果覆盖，光标会跳、条目还会"莫名消失"。
    setReminders(list)
    void saveDebounced(list)
  }

  const patch = (id: string, next: Partial<Reminder>) =>
    persist(reminders.map((r) => (r.id === id ? { ...r, ...next } : r)))

  const toggleDay = (id: string, day: number) =>
    persist(
      reminders.map((r) => {
        if (r.id !== id) return r
        const has = r.days.includes(day)
        return { ...r, days: has ? r.days.filter((d) => d !== day) : [...r.days, day].sort() }
      })
    )

  const setRepeat = (id: string, repeat: Reminder['repeat']) =>
    persist(
      reminders.map((r) => {
        if (r.id !== id) return r
        const minute = r.hhmm.length === 5 ? r.hhmm.slice(3, 5) : '00'
        return {
          ...r,
          repeat,
          hhmm: repeat === 'hourly' ? `00:${minute}` : r.hhmm,
          days: repeat === 'hourly' ? [] : r.days
        }
      })
    )

  const add = () => {
    const now = new Date()
    const hh = String((now.getHours() + 1) % 24).padStart(2, '0')
    persist([
      ...reminders,
      {
        id: `r-${Date.now()}`,
        name: '新提醒',
        hhmm: `${hh}:00`,
        days: [],
        enabled: true,
        repeat: 'daily'
      }
    ])
    tip('已添加，记得改名字和时间')
  }

  const remove = (id: string) => persist(reminders.filter((r) => r.id !== id))

  const refreshWindows = async () => {
    setOcrBusy(true)
    setOcrMsg('正在扫描窗口…独立聊天窗口需要约 2–4 秒，扫到后会加进列表。')
    try {
      const list = await window.petApi.listOcrWindows()
      setOcrWindows(list)
      setOcrMsg('')
      setOcrListOpen(true)
    } catch (err) {
      setOcrMsg(`窗口列表读取失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const chooseWindow = async (win: OcrWindowInfo) => {
    const nextRegion =
      win.kind === 'native'
        ? { x: 0, y: 0.78, w: 1, h: 0.18 }
        : null
    setOcrSource({ id: win.id, name: win.name, kind: win.kind })
    setOcrPreview(null)
    setOcrCrop(null)
    setOcrRegion(nextRegion)
    void window.petApi.setSetting('ocr_source_id', win.id)
    void window.petApi.setSetting('ocr_source_name', win.name)
    void window.petApi.setSetting('ocr_region', nextRegion ? JSON.stringify(nextRegion) : '')
    setOcrListOpen(false)
    setOcrBusy(true)
    setOcrMsg('')
    try {
      const preview = await window.petApi.previewOcrWindow(win.id)
      setOcrPreview(preview)
      if (win.kind === 'native') {
        setOcrMsg('已选中独立聊天窗口，默认框住底部最新 5 行左右；不够就往上拉高一点，不要整窗识别。')
      } else if (win.kind === 'screen') {
        setOcrMsg('已选中整个屏幕。请在预览里框住独立聊天窗口或摊位记录区。')
      } else {
        setOcrMsg('游戏主窗口已选中。请在预览图上框聊天窗口的最新消息区，不要框右侧任务追踪栏。')
      }
    } catch (err) {
      setOcrMsg(`预览失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const refreshPreview = async () => {
    if (!ocrSource) return
    setOcrBusy(true)
    setOcrMsg('')
    try {
      const preview = await window.petApi.previewOcrWindow(ocrSource.id)
      setOcrPreview(preview)
      setOcrMsg('预览已刷新。')
    } catch (err) {
      setOcrMsg(`预览失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const clearRegion = () => {
    setOcrRegion(null)
    setOcrCrop(null)
    void window.petApi.setSetting('ocr_region', '')
    setOcrMsg('已清空框选。请重新框聊天窗口里的最新消息区，不要框任务追踪栏。')
  }

  const buildOcrInput = () => {
    if (!ocrSource) throw new Error('请先选择一个截图源')
    if (!ocrRegion) throw new Error('请先在预览图上框选聊天窗口区域')
    return {
      sourceId: ocrSource.id,
      sourceName: ocrSource.name,
      region: ocrRegion,
      groupsText: ocrGroups,
      intervalMs: ocrInterval
    }
  }

  const runOnce = async () => {
    setOcrBusy(true)
    setOcrMsg('')
    try {
      const result = await window.petApi.ocrOnce(buildOcrInput())
      setOcrStatus(result.status)
      setOcrCrop(result.preview)
      const match = result.match ? ` · 命中「${result.match.group}」` : ' · 未命中关键词'
      setOcrMsg(
        `识别完成：${result.status.lastDurationMs ?? 0}ms · 置信度 ${result.status.lastConfidence ?? 0}%${match}`
      )
    } catch (err) {
      setOcrMsg(`识别失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const startMonitor = async () => {
    setOcrBusy(true)
    setOcrMsg('')
    try {
      const next = await window.petApi.startOcr(buildOcrInput())
      setOcrStatus(next)
      setOcrMsg('监控已开始。命中关键词后小驿会语音播报。')
    } catch (err) {
      setOcrMsg(`启动失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const stopMonitor = async () => {
    setOcrBusy(true)
    setOcrMsg('')
    try {
      const next = await window.petApi.stopOcr()
      setOcrStatus(next)
      setOcrMsg('监控已停止，OCR 工作线程已释放。')
    } catch (err) {
      setOcrMsg(`停止失败：${(err as Error).message}`)
    } finally {
      setOcrBusy(false)
    }
  }

  const pointAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = previewRef.current
    if (!el) return null
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return null
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    }
  }

  const onPreviewDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!ocrPreview) return
    const p = pointAt(e)
    if (!p) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    selectStart.current = { ...p, active: true }
    setOcrRegion({ x: p.x, y: p.y, w: 0, h: 0 })
  }

  const onPreviewMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = selectStart.current
    if (!start?.active) return
    const p = pointAt(e)
    if (!p) return
    const x = Math.min(start.x, p.x)
    const y = Math.min(start.y, p.y)
    setOcrRegion({
      x,
      y,
      w: Math.abs(p.x - start.x),
      h: Math.abs(p.y - start.y)
    })
  }

  const onPreviewUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = selectStart.current
    if (!start?.active) return
    selectStart.current = { ...start, active: false }
    const p = pointAt(e)
    if (!p) return
    const x = Math.min(start.x, p.x)
    const y = Math.min(start.y, p.y)
    const w = Math.abs(p.x - start.x)
    const h = Math.abs(p.y - start.y)
    if (w < 0.02 || h < 0.02) {
      setOcrRegion(null)
      void window.petApi.setSetting('ocr_region', '')
      setOcrMsg('框选太小了，请重新拖拽。')
      return
    }
    const nextRegion = { x, y, w, h }
    setOcrRegion(nextRegion)
    void window.petApi.setSetting('ocr_region', JSON.stringify(nextRegion))
    if (ocrSource?.kind === 'window' && x > 0.60 && y < 0.55) {
      setOcrMsg('这个位置更像任务追踪栏/右侧面板；封妖请框聊天窗口（主窗口里通常左下角）的最新消息区。')
      return
    }
    setOcrMsg('区域已框选，可以点「识别一次」看效果。')
  }

  const previewVoice = (group: string) => {
    if (!voiceOn) {
      tip('语音开关没有打开，先勾选「开启语音」再试听')
      return
    }
    playAiAlert(group, voiceOn, voiceVol)
  }

  const ocrRunning = Boolean(ocrStatus?.running)
  const lastScanMs = ocrStatus?.lastDurationMs ?? 0
  // 首次扫描包含 OCR 引擎冷启动，偶发一次偏慢不算“间隔太短”；连续明显超时才提示。
  const intervalTooShort =
    (ocrStatus?.scans ?? 0) >= 2 && lastScanMs > Math.max(1000, ocrInterval * 2)
  const suggestedInterval = Math.max(500, Math.ceil((lastScanMs * 1.2) / 500) * 500)

  const maxRecent = Math.max(1, ...(online?.recent ?? []).map((x) => x.ms))

  /* ---------------- 速记热键：录制 → 试按 → 立即生效 ---------------- */
  const comboFromKey = (e: ReactKeyboardEvent<HTMLInputElement>): string | null => {
    const mods: string[] = []
    if (e.ctrlKey) mods.push('Ctrl')
    if (e.altKey) mods.push('Alt')
    if (e.shiftKey) mods.push('Shift')
    const key = e.key
    const main = /^[a-zA-Z0-9]$/.test(key)
      ? key.toUpperCase()
      : /^F([1-9]|1[0-2])$/.test(key)
        ? key
        : null
    if (!main || mods.length === 0) return null
    return [...mods, main].join('+')
  }

  const startHotkeyRecord = async (): Promise<void> => {
    setHotkeyRecording(true)
    setHotkeyMsg('按下你想用的组合键…')
    setHotkeyOk(true)
    // 录制期间先把旧热键让出来，否则按到旧组合会直接把速记框弹出来
    await window.petApi.suspendHotkey()
  }

  const stopHotkeyRecord = async (): Promise<void> => {
    setHotkeyRecording(false)
    await window.petApi.resumeHotkey()
  }

  const onHotkeyKeyDown = async (e: ReactKeyboardEvent<HTMLInputElement>): Promise<void> => {
    if (!hotkeyRecording) return
    e.preventDefault()
    e.stopPropagation()

    if (e.key === 'Escape') {
      setHotkeyMsg('已取消录制')
      setHotkeyOk(true)
      await stopHotkeyRecord()
      return
    }

    const combo = comboFromKey(e)
    if (!combo) {
      // 只按了一个字母：明确说清楚，不静默吞掉
      setHotkeyOk(false)
      setHotkeyMsg('要带 Ctrl / Alt / Shift 其中一个，例如 Ctrl+Alt+M')
      return
    }

    // 先试按：只问"能不能用"，不动正在生效的旧热键
    const probe = await window.petApi.probeHotkey(combo)
    if (!probe.registered) {
      setHotkeyOk(false)
      setHotkeyMsg(probe.reason)
      return
    }

    const applied = await window.petApi.setHotkey(combo)
    setHotkey(applied.accelerator)
    setHotkeyOk(applied.registered)
    setHotkeyMsg(applied.registered ? '已生效，不用重启软件' : applied.reason)
    setHotkeyRecording(false)
    await window.petApi.resumeHotkey()
  }

  const resetHotkey = async (): Promise<void> => {
    const applied = await window.petApi.setHotkey('Ctrl+Alt+M')
    setHotkey(applied.accelerator)
    setHotkeyOk(applied.registered)
    setHotkeyMsg(applied.registered ? '已恢复默认，立刻生效' : applied.reason)
  }

  return (
    <div className="sw">
      <header className="swHead">
        <div>
          <div className="swTitle">云驿灵宠 · 设置</div>
          <div className="swSub">改完立即生效，不用重启。这个窗口关掉后，小驿会回到桌面。</div>
        </div>
        <div className={dbReady ? 'swBadge ok' : 'swBadge'}>
          {dbReady === null ? '本地库检测中' : dbReady ? '本地库已就绪' : '本地库不可用'}
        </div>
      </header>

      <section className="swSec swOcrSec">
        <h2>封妖 · 聊天窗口 OCR</h2>
        <div className="swHint">
          封妖不是固定任务，任务追踪栏没有用。聊天窗口有两种形态：独立「梦幻西游 聊天窗口」选它后自动框底部最新几行；嵌在游戏主窗口里的，选游戏主窗口后手动框左下角最新 3–5 行。抓鬼、师门这类固定循环任务不要从这里判断。
        </div>
        <div className="swOcrNotice">
          识别对象是「聊天窗口」，不是游戏主画面，也不是右上角任务栏。独立聊天窗口可能出现在屏幕右侧，不要被“左下角”规则限制；只框消息区，框得越窄越快、越省内存。
        </div>

        <div className="swRow">
          <button className="swBtn" onClick={() => void refreshWindows()} disabled={ocrBusy}>
            选择截图源
          </button>
          <button
            className="swBtn ghost"
            onClick={() => void refreshPreview()}
            disabled={!ocrSource || ocrBusy}
          >
            刷新预览
          </button>
          <button
            className="swBtn ghost"
            onClick={clearRegion}
            disabled={!ocrRegion || ocrBusy}
          >
            清空框选
          </button>
          <span className="swOcrSource">
            {ocrSource ? `截图源：${ocrSource.name}` : '未选择截图源（游戏窗口或独立聊天窗口）'}
          </span>
        </div>

        {ocrListOpen ? (
          <div className="swOcrWindows">
            {ocrWindows.length === 0 ? (
              <div className="swHint">没有找到可见窗口。请先把游戏窗口或独立聊天窗口恢复出来，再点“选择截图源”。</div>
            ) : (
              ocrWindows.map((w) => (
                <button
                  className="swOcrWin"
                  key={w.id}
                  onClick={() => void chooseWindow(w)}
                  title={w.name}
                >
                  <img src={w.thumbnail} alt="" />
                  <span>{w.name}</span>
                </button>
              ))
            )}
          </div>
        ) : null}

        <div className="swOcrPreviewBox">
          {ocrPreview ? (
            <div
              className="swOcrPreview"
              ref={previewRef}
              onPointerDown={onPreviewDown}
              onPointerMove={onPreviewMove}
              onPointerUp={onPreviewUp}
              onPointerCancel={onPreviewUp}
            >
              <img src={ocrPreview.dataUrl} alt="聊天区域预览" draggable={false} />
              {ocrRegion && ocrRegion.w > 0 && ocrRegion.h > 0 ? (
                <div
                  className="swOcrSel"
                  style={{
                    left: `${ocrRegion.x * 100}%`,
                    top: `${ocrRegion.y * 100}%`,
                    width: `${ocrRegion.w * 100}%`,
                    height: `${ocrRegion.h * 100}%`
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="swOcrEmpty">
              选择截图源后，这里会显示预览；独立聊天窗口选「梦幻西游 聊天窗口」会自动框底部最新几行，游戏主窗口才需要手动框左下角聊天区。
            </div>
          )}
        </div>

        {ocrPreview ? (
          <div className="swHint">
            预览 {ocrPreview.width}×{ocrPreview.height}
            {ocrRegion
              ? ` · 已框选 ${Math.round(ocrRegion.w * 100)}% × ${Math.round(ocrRegion.h * 100)}%`
              : ' · 还没有框选聊天窗口'}
          </div>
        ) : null}
        <div className="swHint">
          预览是静态截图，不会跟着聊天滚动；监控是在后台每隔一段时间重新截图，只有聊天里出现新消息时才会识别到新文字。
        </div>

        <div className="swRow">
          <button
            className="swBtn"
            onClick={() => void runOnce()}
            disabled={!ocrSource || !ocrRegion || ocrBusy || ocrRunning}
          >
            识别一次
          </button>
          {ocrRunning ? (
            <button className="swBtn warn" onClick={() => void stopMonitor()} disabled={ocrBusy}>
              停止监控
            </button>
          ) : (
            <button
              className="swBtn"
              onClick={() => void startMonitor()}
              disabled={!ocrSource || !ocrRegion || ocrBusy}
            >
              开始监控
            </button>
          )}
          <span className="swLabel">间隔</span>
          <input
            className="swOcrNum"
            type="number"
            min={500}
            max={10000}
            step={100}
            value={ocrInterval}
            onChange={(e) => setOcrInterval(Number(e.target.value))}
            onBlur={() => void window.petApi.setSetting('ocr_interval_ms', String(ocrInterval))}
          />
          <span className="swHint" style={{ margin: 0 }}>
            毫秒
          </span>
        </div>

        <div className="swOcrStats">
          <span className={ocrRunning ? 'swOcrBadge on' : 'swOcrBadge'}>
            {ocrRunning ? '监控中' : '已停止'}
          </span>
          <span>扫描 {ocrStatus?.scans ?? 0} 次</span>
          <span>跳过 {ocrStatus?.skipped ?? 0} 次</span>
          <span>最近 {ocrStatus?.lastDurationMs ?? 0}ms</span>
          {ocrStatus?.engine ? (
            <span>{ocrStatus.engine === 'windows' ? 'Windows OCR 引擎' : 'Tesseract 兜底'}</span>
          ) : null}
          <span>置信度 {ocrStatus?.lastConfidence ?? 0}%</span>
          <span>
            内存 RSS {ocrStatus?.memory.rssMB ?? 0}MB · 系统占用{' '}
            {ocrStatus?.memory.systemPercent ?? 0}%
          </span>
        </div>

        {intervalTooShort ? (
          <div className="swOcrErr">
            单次识别约 {lastScanMs}ms，间隔 {ocrInterval}ms 会一直跳过；建议调到{' '}
            {suggestedInterval}ms 以上，或改选「梦幻西游 聊天窗口（独立窗口）」并只框底部。
          </div>
        ) : null}

        {ocrStatus?.lastMatch ? (
          <div className="swOcrMatch">
            命中「{ocrStatus.lastMatch.group}」 · 匹配词「{ocrStatus.lastMatch.alias}」
          </div>
        ) : null}
        {ocrMsg ? <div className="swOcrMsg">{ocrMsg}</div> : null}
        {ocrStatus?.error ? <div className="swOcrErr">错误：{ocrStatus.error}</div> : null}

        <div className="swOcrTwo">
          <label className="swOcrField">
            <span>关键词组（每行一组，播报名=匹配词）</span>
            <textarea
              className="swOcrTextarea"
              value={ocrGroups}
              onChange={(e) => setOcrGroups(e.target.value)}
              onBlur={() => void window.petApi.setSetting('ocr_groups', ocrGroups)}
              spellCheck={false}
            />
          </label>
          <label className="swOcrField">
            <span>最近识别原文</span>
            <textarea
              className="swOcrTextarea"
              value={ocrStatus?.lastText ?? ''}
              readOnly
              placeholder="识别一次后，这里会出现 OCR 原文"
            />
          </label>
        </div>

        {ocrCrop ? (
          <div className="swOcrCrop">
            <div className="swHint" style={{ margin: '0 0 6px' }}>
              本次 OCR 实际画面 {ocrCrop.width}×{ocrCrop.height}（就是送去识别的图，不是整窗预览）
            </div>
            <img src={ocrCrop.dataUrl} alt="本次 OCR 实际画面" />
          </div>
        ) : null}

        <div className="swRow swAiVoiceRow">
          <span className="swLabel">播报音色</span>
          <div className="swAiVoiceBadge">
            <span className="swAiDot" />
            {AI_ALERT_VOICE_NAME}
          </div>
          <button className="swBtn ghost" onClick={() => previewVoice('蓬莱仙岛')}>
            试听「蓬莱仙岛」
          </button>
          <button className="swBtn ghost" onClick={() => previewVoice('')}>
            试听「通用提醒」
          </button>
        </div>
        <div className="swHint">
          听市命中后播放内置 AI 语音，不再调用 Windows 系统 TTS。已预置蓬莱仙岛、北俱芦洲、麒麟山、碗子山、波月洞、盘丝洞、傲来国、女儿国；其他地点先用通用「有妖怪啦」AI 语音兜底。
        </div>
      </section>

      <section className="swSec">
        <h2>今日在线</h2>
        <div className="swBig">
          <div className="swBigNum">{fmtMs(online?.total ?? 0)}</div>
          <div className="swBigSplit">
            自动检测 {fmtMs(online?.auto ?? 0)} · 手动记录 {fmtMs(online?.manual ?? 0)}
            {online?.autoActive ? ' · 游戏在线中' : ''}
          </div>
        </div>

        <div className="swBars">
          {(online?.recent ?? []).map((d) => (
            <div className="swBarCol" key={d.day}>
              <div className="swBarTrack">
                <i style={{ height: `${Math.max(4, Math.round((d.ms / maxRecent) * 100))}%` }} />
              </div>
              <div className="swBarLabel">{d.day.slice(5)}</div>
              <div className="swBarMs">{fmtMs(d.ms)}</div>
            </div>
          ))}
        </div>

        <div className="swRow">
          <button
            className={online?.manualActive ? 'swBtn warn' : 'swBtn'}
            onClick={() =>
              void window.petApi.toggleManualOnline().then(() => {
                void window.petApi.getOnlineStats().then(setOnline)
                tip('手动计时已切换')
              })
            }
          >
            {online?.manualActive ? '结束手动计时' : '手动开始计时'}
          </button>
          <span className="swHint">
            自动检测按游戏进程名判断；手动计时适合"我人不在电脑前但还在挂机"这种。
          </span>
        </div>
      </section>

      <section className="swSec">
        <h2>今日流水</h2>
        <div className="swHint">
          只显示今天记的账，按时间倒序。买入支出标红、卖出净利标绿；汇总把「买入总支出」和「卖出总净利」分开算，不混在一起。
        </div>

        <div className="tradeSummary">
          <div className="tradeSumCard">
            <div className="tradeSumLabel">今日总支出（买入）</div>
            <div className="tradeSumNum buy">-{formatMoney(tradeSummary.buyCost)}</div>
            <div className="tradeSumSub">{tradeSummary.buyCount} 笔收购</div>
          </div>
          <div className="tradeSumCard">
            <div className="tradeSumLabel">今日总净利（卖出结算后）</div>
            <div className="tradeSumNum sell">
              {tradeSummary.sellProfit >= 0 ? `+${formatMoney(tradeSummary.sellProfit)}` : formatMoney(tradeSummary.sellProfit)}
            </div>
            <div className="tradeSumSub">{tradeSummary.sellCount} 笔卖出</div>
          </div>
        </div>

        <div className="swList tradeList">
          {trades.length === 0 ? (
            <div className="swHint">今天还没有记账。用速记热键记下一笔买卖，这里会自动出现。</div>
          ) : (
            trades.map((t) => (
              <div className={t.side === 'sell' ? 'tradeCard sell' : 'tradeCard buy'} key={t.id}>
                <div className="tradeCardTop">
                  <span className={t.side === 'sell' ? 'tradeTag sell' : 'tradeTag buy'}>
                    {t.side === 'sell' ? '卖' : '收'}
                  </span>
                  <span className="tradeName">{t.itemName}</span>
                  <span className="tradeTime">{timeText(t.createdAt)}</span>
                </div>
                <div className="tradeCardMid">
                  <span className="tradeCell">
                    {t.priceBasis === 'unit' ? '单价' : t.priceBasis === 'package' ? '整单' : '口径待定'}
                    {t.unitPrice !== null ? ` · ${formatMoney(t.unitPrice)}` : ''}
                  </span>
                  <span className="tradeCell">数量 {t.quantity === null ? '—' : formatMoney(t.quantity)}</span>
                  <span className="tradeCell">总价 {t.totalPrice === null ? '—' : formatMoney(t.totalPrice)}</span>
                  {t.side === 'sell' ? (
                    <>
                      <span className="tradeCell">成本 {t.cost === null ? '—' : formatMoney(t.cost)}</span>
                      <span className="tradeCell">费率 {formatFeeRate(t.feeRate)}</span>
                    </>
                  ) : null}
                </div>
                <div className="tradeCardBottom">
                  <span className={t.side === 'sell' ? 'tradeNet sell' : 'tradeNet buy'}>
                    {signedMoney(t.side === 'sell' ? t.netProfit : t.totalPrice, t.side)}
                  </span>
                  <span className="tradeMeta">
                    {t.channel ? `渠道 ${t.channel}` : ''}
                    {t.role ? `${t.channel ? ' · ' : ''}角色 ${t.role}` : ''}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="swSec">
        <h2>提醒</h2>
        <div className="swHint">
          时间按你服里的真实活动时间改；星期不选 = 每天。选「每小时」后，每天按这个分钟循环，例如帮派资材可设为 00 分。
        </div>

        <div className="swList">
          {reminders.map((r) => (
            <div className={r.enabled ? 'swCard' : 'swCard off'} key={r.id}>
              <div className="swCardTop">
                <input
                  className="swTime"
                  type="time"
                  value={r.hhmm}
                  aria-label={r.repeat === 'hourly' ? '每小时提醒的分钟' : '提醒时间'}
                  title={r.repeat === 'hourly' ? '每小时模式只使用分钟，小时部分会自动归零' : undefined}
                  onChange={(e) => {
                    const value = e.target.value
                    const next =
                      r.repeat === 'hourly' && value.length === 5
                        ? `00:${value.slice(3, 5)}`
                        : value
                    patch(r.id, { hhmm: next })
                  }}
                  onBlur={flushSave}
                />
                <input
                  className="swName"
                  value={r.name}
                  placeholder="提醒名称（带“帮战”会自动播上号语音）"
                  onChange={(e) => patch(r.id, { name: e.target.value })}
                  onBlur={flushSave}
                />
                <label className="swSwitch">
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    onChange={(e) => patch(r.id, { enabled: e.target.checked })}
                  />
                  <span>启用</span>
                </label>
                <button className="swX" title="删除" onClick={() => remove(r.id)}>
                  ×
                </button>
              </div>
              <div className="swCardBottom">
                <div className="swRepeat">
                  <button
                    type="button"
                    className="swDay swRepeatBtn"
                    data-on={r.repeat === 'daily'}
                    aria-pressed={r.repeat === 'daily'}
                    onClick={() => setRepeat(r.id, 'daily')}
                  >
                    每天
                  </button>
                  <button
                    type="button"
                    className="swDay swRepeatBtn"
                    data-on={r.repeat === 'hourly'}
                    aria-pressed={r.repeat === 'hourly'}
                    onClick={() => setRepeat(r.id, 'hourly')}
                  >
                    每小时
                  </button>
                </div>
                {r.repeat === 'daily' ? (
                  <>
                    {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                      <button
                        key={d}
                        className="swDay"
                        data-on={r.days.includes(d)}
                        onClick={() => toggleDay(r.id, d)}
                      >
                        {DAY_LABEL[d]}
                      </button>
                    ))}
                    <span className="swDaysText">{daysText(r.days)}</span>
                  </>
                ) : (
                  <span className="swDaysText">{repeatText(r)} · 每天循环</span>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="swRow">
          <button className="swBtn" onClick={add}>
            ＋ 加一条提醒
          </button>
        </div>
      </section>

      <section className="swSec">
        <h2>速记热键（P0-D2）</h2>
        <div className="swHint">
          点一下输入框，直接按你想用的组合键（要带 Ctrl / Alt / Shift）。按下就试注册，被别的软件占了会当场红字告诉你；能用就立刻生效，不用重启。
        </div>
        <div className="swRow">
          <span className="swLabel">热键</span>
          <input
            className={hotkeyRecording ? 'swInput swKeyRec' : 'swInput swKey'}
            value={hotkeyRecording ? hotkeyMsg : hotkey}
            readOnly
            onFocus={() => void startHotkeyRecord()}
            onBlur={() => void stopHotkeyRecord()}
            onKeyDown={(e) => void onHotkeyKeyDown(e)}
            title="点这里然后按组合键"
          />
          <button className="swBtn ghost" onClick={() => void resetHotkey()}>
            恢复默认
          </button>
        </div>
        <div className={hotkeyOk ? 'swHotkeyMsg ok' : 'swHotkeyMsg err'} data-testid="hotkey-msg">
          {hotkeyOk ? `当前生效：${hotkey}${hotkeyMsg ? `（${hotkeyMsg}）` : ''}` : hotkeyMsg}
        </div>
      </section>

      <section className="swSec">
        <h2>语音</h2>
        <div className="swRow">
          <label className="swSwitch">
            <input
              type="checkbox"
              checked={voiceOn}
              onChange={(e) => {
                setVoiceOn(e.target.checked)
                void window.petApi.setSetting('voice_enabled', e.target.checked ? '1' : '0')
                tip('语音开关已保存')
              }}
            />
            <span>开启语音</span>
          </label>
          <button className="swBtn ghost" onClick={() => playVoice('happy', voiceOn, voiceVol)}>
            试听 · 开心
          </button>
          <button className="swBtn ghost" onClick={() => playVoice('war', voiceOn, voiceVol)}>
            试听 · 帮战
          </button>
          <button className="swBtn ghost" onClick={() => playVoice('proud', voiceOn, voiceVol)}>
            试听 · 得意
          </button>
        </div>
        <div className="swRow">
          <span className="swLabel">音量</span>
          <input
            className="swRange"
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={voiceVol}
            onChange={(e) => {
              const v = Number(e.target.value)
              setVoiceVol(v)
              void window.petApi.setSetting('voice_volume', String(v))
            }}
          />
          <span className="swNum">{Math.round(voiceVol * 100)}%</span>
        </div>
      </section>

      <section className="swSec">
        <h2>游戏进程名（自动计时用）</h2>
        <div className="swHint">
          默认填的是几个常见名字，不一定对。游戏开着的状态下如果"自动检测"一直是 0 分，就把这里改成你任务管理器里看到的真实进程名（多个用英文逗号隔开）。
        </div>
        <div className="swRow">
          <input className="swInput" value={procs} onChange={(e) => setProcs(e.target.value)} />
          <button
            className="swBtn"
            onClick={() =>
              void window.petApi.setGameProcesses(procs).then(() => tip('进程名已保存'))
            }
          >
            保存
          </button>
        </div>
      </section>

      <footer className="swFoot">
        <span>提示：右键点小驿也能打开这个窗口；双击小驿同样可以。</span>
        {savedTip ? <span className="swTip">{savedTip}</span> : null}
      </footer>
    </div>
  )
}
