import { useEffect, useRef, useState } from 'react'
import type {
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import { AI_ALERT_VOICE_NAME, playAiAlert, playVoice } from './voice'
import { petSkinList } from './pet-config'
import type { InventoryRow, OnlineStats, Reminder, TradeRow, TradeSide, TradeSummary } from './env'
import type { LoginResult, WebAuthConfig, WebAuthStatus } from '../../shared/webAuth'
import type { SyncRunResult, SyncStats, SyncStatus } from '../../shared/sync'
import { readActiveServer, writeActiveServer } from './serverStore'
import { serverLabel, type ServerType } from '../../shared/parse/serverType'
import { formatMoney, formatFeeRate } from '../../shared/parse/money'
import type {
  OcrMonitoredWindow,
  OcrPreview,
  OcrRegion,
  OcrStatus,
  OcrWindowInfo,
  OcrMonitorScope
} from '../../shared/ocr'
import {
  DEFAULT_OCR_MULTI_MODE,
  OCR_MULTI_SETTING_KEY,
  normalizeOcrMultiMode,
  type OcrMultiMode
} from '../../shared/ocr'
import { OCR_DROP_SUB, OCR_DROP_TITLE, OCR_SCOPE_NOTE } from '../../shared/ocrCopy'
import { OCR_SCENES, type OcrScene } from '../../config/ocrScenes'

function groupLineName(line: string): string {
  const index = line.indexOf('=')
  return (index < 0 ? line : line.slice(0, index)).trim()
}

/** 登录失败文案：配置类错误只提示“服务不可用”，不回显环境、地址或密钥细节。 */
function publicAuthFailure(result: LoginResult): string {
  if (!result.ok) {
    if (result.code === 'CONFIG_MISSING' || result.code === 'PRODUCTION_BLOCKED') {
      return '账号服务暂不可用，请稍后重试'
    }
    return result.message
  }
  return ''
}

function sceneForGroupLine(line: string): OcrScene | null {
  const name = groupLineName(line)
  return OCR_SCENES.find((scene) => scene.name === name) ?? null
}

/** 换装卡片数据（与主进程 PET_CONFIGS 一一对应，只用来展示） */
const SKINS = petSkinList()

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
const DEFAULT_PROCESSES = 'my.exe,梦幻西游.exe,xyq.exe,xyqfree.exe'
const DEFAULT_OCR_GROUPS = '蓬莱仙岛=蓬莱,仙岛'
/** 多窗口监测时，每个额外窗口的本地估算内存；第一批只给估算口径，不做精确采样。 */
const ESTIMATED_WINDOW_MEMORY_MB = 18

const SETTINGS_TABS = [
  { id: 'dashboard', label: '账本' },
  { id: 'ocr', label: '识别与监控' },
  { id: 'tools', label: '提醒与工具' },
  { id: 'account', label: '账号与云同步' },
  { id: 'companion', label: '小驿与语音' }
] as const
type SettingsTab = (typeof SETTINGS_TABS)[number]['id']

function syncStatusText(status: SyncStatus): string {
  if (status === 'synced') return '已同步'
  if (status === 'local_only') return '仅本地'
  if (status === 'failed') return '失败'
  return '未同步'
}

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

/** 流水行金额展示：买入带负号标红，卖出净收益带正号标绿；产出不计现金流 */
function signedMoney(value: number | null, side: TradeSide): string {  if (side === 'produce') return '不计现金'
  if (value === null || !Number.isFinite(value)) return '—'
  if (side === 'buy') return `-${formatMoney(value)}`
  return value >= 0 ? `+${formatMoney(value)}` : formatMoney(value)
}

function sideText(side: TradeSide): string {
  return side === 'sell' ? '卖' : side === 'produce' ? '产' : '收'
}

function timeText(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/** 上次成功同步 → 人话；没有成功过、或时间不可解析时给出明确文案 */
function lastSyncText(iso: string | null, ok: boolean): string {
  if (!ok) return '状态未知'
  if (!iso) return '还没有成功发送过'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '还没有成功发送过'
  const diffMs = Date.now() - d.getTime()
  if (diffMs < 0) return '刚刚'
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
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
  /** 版本信息（设置页页脚「关于」）：报问题时能说清是哪个包 */
  const [appInfo, setAppInfo] = useState<{ version: string; electron: string; platform: string } | null>(
    null
  )
  const [updateCheckBusy, setUpdateCheckBusy] = useState(false)
  const [updateCheckMsg, setUpdateCheckMsg] = useState('')
  const [diagnosticBusy, setDiagnosticBusy] = useState(false)
  const [diagnosticMsg, setDiagnosticMsg] = useState('')
  const [diagnosticOk, setDiagnosticOk] = useState(true)
  const [petSide, setPetSide] = useState<'left' | 'right'>('right')
  const [petSkin, setPetSkin] = useState<string>('xiaoyi')
  const [skinMsg, setSkinMsg] = useState('')
  const [procs, setProcs] = useState(DEFAULT_PROCESSES)
  const [dbReady, setDbReady] = useState<boolean | null>(null)
  const [trades, setTrades] = useState<TradeRow[]>([])
  const [inventory, setInventory] = useState<InventoryRow[]>([])
  /** 账本表格：搜索 / 排序 / 是否显示 0 库存（默认都不影响账面数据，只影响展示） */
  const [ledgerQuery, setLedgerQuery] = useState('')
  const [ledgerSortKey, setLedgerSortKey] = useState<'name' | 'quantity' | 'costOccupied'>('costOccupied')
  const [ledgerSortDir, setLedgerSortDir] = useState<'asc' | 'desc'>('desc')
  const [showZeroStock, setShowZeroStock] = useState(false)
  /** 同步开关的真实生效状态（主进程实时算，读失败时 ok=false → 界面显示「状态未知」） */
  const [sendState, setSendState] = useState<{
    sendEnabled: boolean
    source: 'settings' | 'env' | 'default'
    ok: boolean
    pending: number
    lastSentAt: string | null
  } | null>(null)
  /** 静态图调试条：主进程没下发配置（未设 YUNYI_OCR_FILE_SOURCE=1）时保持 null，整块不渲染 */
  const [ocrFileDebug, setOcrFileDebug] = useState<{
    title: string
    placeholder: string
    button: string
    hint: string
    ariaLabel: string
  } | null>(null)
  const [ocrFileDebugPath, setOcrFileDebugPath] = useState('')
  const [ocrFileDebugBusy, setOcrFileDebugBusy] = useState(false)
  const [ocrFileDebugResult, setOcrFileDebugResult] = useState<{
    ok: boolean
    reason?: string
    matched?: boolean
    keyword?: string | null
    group?: string | null
    confidence?: number | null
    textHead?: string
    engine?: string | null
    sourcePath?: string
  } | null>(null)
  /** 当前服：所有流水/库存/汇总查询都带它，切换时立刻重拉 */
  const [server, setServer] = useState<ServerType>(readActiveServer)
  const serverRef = useRef<ServerType>(server)
  const [tradeSummary, setTradeSummary] = useState<TradeSummary>({
    buyCount: 0,
    sellCount: 0,
    produceCount: 0,
    buyCost: 0,
    sellProfit: 0
  })
  const [savedTip, setSavedTip] = useState('')
  const saveTimer = useRef<number | null>(null)
  const listRef = useRef<Reminder[]>([])

  /* ---------------- Web 账号登录（staging） ---------------- */
  const [webAuth, setWebAuth] = useState<WebAuthStatus | null>(null)
  const [webAuthCfg, setWebAuthCfg] = useState<WebAuthConfig | null>(null)
  const [authOpen, setAuthOpen] = useState(false)
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [authMsg, setAuthMsg] = useState('')
  const [syncStats, setSyncStats] = useState<SyncStats>({
    unsynced: 0,
    synced: 0,
    localOnly: 0,
    failed: 0,
    total: 0
  })
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')
  const [syncTone, setSyncTone] = useState<'idle' | 'busy' | 'ok' | 'warn'>('idle')
  /**
   * P0-D4：待同步数字的唯一来源 = 本地 outbox 表。
   * 不再读 trades.sync_status（那是账本，不是队列）。
   */
  const [outboxStats, setOutboxStats] = useState<{
    pending: number
    sending: number
    sent: number
    dead: number
    alerted: number
    channelRejected: number
    total: number
  }>({ pending: 0, sending: 0, sent: 0, dead: 0, alerted: 0, channelRejected: 0, total: 0 })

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
  const [ocrScope, setOcrScope] = useState<OcrMonitorScope>('single')
  const [ocrBackgroundBroadcast, setOcrBackgroundBroadcast] = useState(false)
  const [ocrNameEvidence, setOcrNameEvidence] = useState(false)
  const [ocrWindowType, setOcrWindowType] = useState<'chat' | 'main'>('main')
  /** 多件识别默认方案：A 逐件 / B 批量，默认 A；速记框读同一个设置 */
  const [ocrMultiMode, setOcrMultiMode] = useState<OcrMultiMode>(DEFAULT_OCR_MULTI_MODE)
  const [monitoredWindows, setMonitoredWindows] = useState<OcrMonitoredWindow[]>([])
  const [chipFlashId, setChipFlashId] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  /** 速记热键：录制、试按、立即生效 */
  const [hotkey, setHotkey] = useState('Ctrl+Alt+M')
  const [hotkeyRecording, setHotkeyRecording] = useState(false)
  const [hotkeyMsg, setHotkeyMsg] = useState('')
  const [hotkeyOk, setHotkeyOk] = useState(true)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const selectStart = useRef<{ x: number; y: number; active: boolean } | null>(null)

  /* ---------------- 设置页 Tab：纯 UI 状态，不参与任何业务数据 ---------------- */
  const [activeTab, setActiveTab] = useState<SettingsTab>('dashboard')
  const panelRefs = useRef<Record<SettingsTab, HTMLDivElement | null>>({
    dashboard: null,
    ocr: null,
    tools: null,
    account: null,
    companion: null
  })
  const scrollTops = useRef<Record<SettingsTab, number>>({
    dashboard: 0,
    ocr: 0,
    tools: 0,
    account: 0,
    companion: 0
  })

  const switchSettingsTab = (next: SettingsTab): void => {
    if (next === activeTab) return
    const current = panelRefs.current[activeTab]
    if (current) scrollTops.current[activeTab] = current.scrollTop
    setActiveTab(next)
  }

  const focusSettingsTab = (index: number): void => {
    const len = SETTINGS_TABS.length
    const next = SETTINGS_TABS[(index + len) % len]
    switchSettingsTab(next.id)
    window.requestAnimationFrame(() => {
      document.getElementById(`settings-tab-${next.id}`)?.focus()
    })
  }

  const onSettingsTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number
  ): void => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      focusSettingsTab(index - 1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      focusSettingsTab(index + 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusSettingsTab(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusSettingsTab(SETTINGS_TABS.length - 1)
    }
  }

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const panel = panelRefs.current[activeTab]
      if (panel) panel.scrollTop = scrollTops.current[activeTab]
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeTab])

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
      const current = serverRef.current
      const [list, summary, inv] = await Promise.all([
        window.petApi.listTrades(current),
        window.petApi.todayTradeSummary(current),
        // 账本表格要能勾选「显示 0 库存」，所以这里连 quantity<=0 的历史行一起取
        window.petApi.listInventory(current, true)
      ])
      const stats = await window.petApi.getSyncStats()
      const box = await window.petApi.getOutboxStats()
      try {
        setSendState(await window.petApi.getOutboxSendState())
      } catch {
        setSendState({ sendEnabled: false, source: 'default', ok: false, pending: 0, lastSentAt: null })
      }
      setTrades(list ?? [])
      setInventory(inv ?? [])
      setTradeSummary(summary ?? { buyCount: 0, sellCount: 0, produceCount: 0, buyCost: 0, sellProfit: 0 })
      setSyncStats(stats ?? { unsynced: 0, synced: 0, localOnly: 0, failed: 0, total: 0 })
      setOutboxStats(
        box ?? { pending: 0, sending: 0, sent: 0, dead: 0, alerted: 0, channelRejected: 0, total: 0 }
      )
    } catch {
      // 流水读取失败不打断设置页；保持上次数据
    }
  }

  /** 切服：先落 localStorage（快速录入窗共享），再清空旧服列表并重拉，避免串服闪现 */
  const switchServer = (next: ServerType) => {
    if (next === serverRef.current) return
    serverRef.current = next
    setServer(next)
    writeActiveServer(next)
    setTrades([])
    setInventory([])
    setTradeSummary({ buyCount: 0, sellCount: 0, produceCount: 0, buyCost: 0, sellProfit: 0 })
    void refreshTrades()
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
      try {
        setAppInfo(await window.petApi.getAppInfo())
      } catch {
        // 老 preload 没有这个方法时页脚不显示版本，不影响其他功能
        setAppInfo(null)
      }
      const side = await window.petApi.getPetSide()
      setPetSide(side === 'left' ? 'left' : 'right')
      const skin = await window.petApi.getPetSkin()
      if (skin) setPetSkin(skin)
      const gp = await window.petApi.getSetting('game_processes')
      if (gp) setProcs(gp)

      const st = await window.petApi.getOcrStatus()
      setOcrStatus(st)
      // 调试条只有主进程设了 YUNYI_OCR_FILE_SOURCE=1 才会下发；null 时整块不渲染
      try {
        setOcrFileDebug(await window.petApi.getOcrFileDebugConfig())
      } catch {
        setOcrFileDebug(null)
      }
      if (st.sourceId) setOcrSource({ id: st.sourceId, name: st.sourceName })
      if (st.region) setOcrRegion(st.region)
      setOcrGroups((await window.petApi.getSetting('ocr_groups')) || DEFAULT_OCR_GROUPS)
      const interval = await window.petApi.getSetting('ocr_interval_ms')
      if (interval && Number(interval) >= 500) setOcrInterval(Number(interval))
      const scopeRaw = (await window.petApi.getSetting('ocr_monitor_scope')) ?? st.scope ?? 'single'
      setOcrScope(scopeRaw === 'multi' ? 'multi' : 'single')
      setOcrMultiMode(normalizeOcrMultiMode(await window.petApi.getSetting(OCR_MULTI_SETTING_KEY)))
      const bgRaw = await window.petApi.getSetting('ocr_background_broadcast')
      setOcrBackgroundBroadcast(bgRaw === '1' || st.backgroundBroadcast === true)
      const evidenceRaw = await window.petApi.getSetting('ocr_name_evidence')
      setOcrNameEvidence(evidenceRaw === '1' || st.nameEvidence === true)
      const sourceTypeRaw = await window.petApi.getSetting('ocr_source_type')
      setOcrWindowType(sourceTypeRaw === 'chat' ? 'chat' : 'main')
      const monitoredRaw = await window.petApi.getSetting('ocr_monitored_windows')
      try {
        const parsed = monitoredRaw ? JSON.parse(monitoredRaw) : st.monitoredWindows ?? []
        setMonitoredWindows(Array.isArray(parsed) ? parsed : [])
      } catch {
        setMonitoredWindows([])
      }

      const hk = await window.petApi.getHotkeyStatus()
      setHotkey(hk.accelerator)
      setHotkeyOk(hk.registered)
      setHotkeyMsg(hk.registered ? '当前生效中' : hk.reason)
      try {
        const [authStatus, authCfg] = await Promise.all([
          window.petApi.getWebAuthStatus(),
          window.petApi.getWebAuthConfig()
        ])
        setWebAuth(authStatus)
        setWebAuthCfg(authCfg)
      } catch {
        // 登录状态读取失败不影响设置页其它功能
      }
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

  const exportDiagnostics = async (): Promise<void> => {
    if (diagnosticBusy) return
    setDiagnosticBusy(true)
    setDiagnosticMsg('正在打包最近运行日志…')
    setDiagnosticOk(true)
    try {
      const result = await window.petApi.exportDiagnostics()
      if (result.canceled) {
        setDiagnosticMsg('已取消导出')
        setDiagnosticOk(true)
      } else if (result.ok && result.path) {
        setDiagnosticMsg(`诊断日志已导出：${result.path}`)
        setDiagnosticOk(true)
        tip('诊断日志已导出')
      } else {
        setDiagnosticMsg(result.reason || '导出失败，请稍后重试')
        setDiagnosticOk(false)
      }
    } catch (err) {
      setDiagnosticMsg((err as Error)?.message ?? '导出失败，请稍后重试')
      setDiagnosticOk(false)
    } finally {
      setDiagnosticBusy(false)
    }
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
    const sourceType = win.kind === 'native' ? 'chat' : 'main'
    setOcrSource({ id: win.id, name: win.name, kind: win.kind })
    setOcrWindowType(sourceType)
    setOcrPreview(null)
    setOcrCrop(null)
    setOcrRegion(nextRegion)
    void window.petApi.setSetting('ocr_source_type', sourceType)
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

  const setOcrWindowTypePersist = (next: 'chat' | 'main'): void => {
    setOcrWindowType(next)
    void window.petApi.setSetting('ocr_source_type', next)
  }

  const setOcrMultiModePersist = (next: OcrMultiMode): void => {
    setOcrMultiMode(next)
    void window.petApi.setSetting(OCR_MULTI_SETTING_KEY, next)
    tip(next === 'A' ? '已设为默认 A：多件逐件确认' : '已设为默认 B：多件批量确认')
  }

  const applyScene = (scene: OcrScene): void => {
    if (!scene.enabled) return
    const existingLines = ocrGroups
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    const existingSceneNames = existingLines
      .map((line) => sceneForGroupLine(line)?.name)
      .filter((name): name is string => Boolean(name))

    if (existingSceneNames.length > 0 && !existingSceneNames.includes(scene.name)) {
      const label = existingSceneNames.join('、')
      const confirmed = window.confirm(`已启用「${label}」，切换为「${scene.name}」会关闭 ${label}。继续？`)
      if (!confirmed) return
    }

    const kept = existingLines.filter((line) => !OCR_SCENES.some((item) => item.name === groupLineName(line)))
    const nextGroups = [...kept, `${scene.name}=${scene.keywords.join(',')}`]
    setOcrGroups(nextGroups.join('\n'))
    setOcrWindowTypePersist(scene.window)
    setOcrInterval(1500)
    setChipFlashId(scene.id)
    void window.petApi.setSetting('ocr_interval_ms', '1500')
    void window.petApi.setSetting('ocr_groups', nextGroups.join('\n'))
    tip(`已应用「${scene.name}」场景`)
    window.setTimeout(() => {
      setChipFlashId((current) => (current === scene.id ? null : current))
    }, 3000)
  }

  const groupLines = ocrGroups
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const activeScenes = groupLines
    .map((line) => sceneForGroupLine(line))
    .filter((scene): scene is OcrScene => Boolean(scene))
  const customGroupCount = Math.max(0, groupLines.length - activeScenes.length)
  const monitoringLabel = activeScenes.map((scene) => scene.name).join('、')

  const persistMonitoredWindows = (next: OcrMonitoredWindow[]): void => {
    setMonitoredWindows(next)
    void window.petApi.setSetting('ocr_monitored_windows', JSON.stringify(next))
  }

  const addMonitoredSource = (): void => {
    if (!ocrSource) return
    if (monitoredWindows.some((w) => w.sourceId === ocrSource.id)) return
    persistMonitoredWindows([
      ...monitoredWindows,
      {
        sourceId: ocrSource.id,
        sourceName: ocrSource.name,
        kind: ocrSource.kind,
        memoryMB: ESTIMATED_WINDOW_MEMORY_MB
      }
    ])
  }

  const removeMonitoredWindow = (sourceId: string): void => {
    persistMonitoredWindows(monitoredWindows.filter((w) => w.sourceId !== sourceId))
  }

  const buildOcrInput = () => {
    if (!ocrSource) throw new Error('请先选择一个截图源')
    if (!ocrRegion) throw new Error('请先在预览图上框选聊天窗口区域')
    return {
      sourceId: ocrSource.id,
      sourceName: ocrSource.name,
      region: ocrRegion,
      groupsText: ocrGroups,
      intervalMs: ocrInterval,
      scope: ocrScope,
      monitoredWindows,
      backgroundBroadcast: ocrBackgroundBroadcast,
      nameEvidence: ocrNameEvidence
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

  const pickSide = async (side: 'left' | 'right'): Promise<void> => {
    if (side === petSide) return
    setPetSide(side)
    const ok = await window.petApi.setPetSide(side)
    tip(ok ? side === 'left' ? '已停靠左侧' : '已停靠右侧' : '切换失败，保持原位置')
  }

  /** 换装：即时生效，灵宠窗口自己换图，不用重启 */
  const pickSkin = async (id: string): Promise<void> => {
    if (id === petSkin) return
    const r = await window.petApi.setPetSkin(id)
    if (!r.ok) {
      setSkinMsg(r.reason || '切换失败')
      return
    }
    setPetSkin(r.skinId)
    setSkinMsg(`已换成「${SKINS.find((s) => s.id === r.skinId)?.name ?? r.skinId}」，立刻生效`)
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

  const closeAuthModal = () => {
    if (authBusy) return
    setAuthOpen(false)
    setAuthPassword('')
    setAuthMsg('')
  }

  const submitWebLogin = async (e: FormEvent) => {
    e.preventDefault()
    if (authBusy) return
    setAuthBusy(true)
    setAuthMsg('')
    try {
      const result: LoginResult = await window.petApi.loginWebAccount({
        account: authEmail.trim(),
        password: authPassword
      })
      if (result.ok) {
        setWebAuth(result.status)
        setAuthOpen(false)
        setAuthPassword('')
        setAuthMsg('')
        tip('Web 账号已登录：Token 已由系统加密保存')
        void refreshTrades()
      } else {
        setAuthMsg(publicAuthFailure(result))
      }
    } catch {
      setAuthMsg('登录失败：请稍后重试')
    } finally {
      setAuthBusy(false)
    }
  }

  const logoutWeb = async () => {
    const next = await window.petApi.logoutWebAccount()
    setWebAuth(next)
    tip('已退出 Web 账号，本地 Token 已清除')
  }

  /** 一键同步：登录、staging 配置、防重入都由主进程兜底；渲染层只展示结果 */
  const runWebSync = async (): Promise<void> => {
    if (syncBusy) return
    setSyncBusy(true)
    setSyncMsg(
      webAuth?.loggedIn ? `正在同步 ${syncStats.unsynced} 条数据...` : '正在检查登录状态...'
    )
    setSyncTone('busy')
    try {
      const result: SyncRunResult = await window.petApi.syncUnsyncedTrades()
      if (result.ok) {
        setSyncMsg(result.message)
      } else {
        setSyncMsg(
          result.failed > 0
            ? `同步未完成：${result.failed} 条未成功，请检查登录状态或网络后重试`
            : '同步未完成：请检查登录状态或网络后重试'
        )
      }
      setSyncTone(result.ok ? 'ok' : 'warn')
      await refreshTrades()
    } catch {
      setSyncMsg('同步失败：请检查登录状态或网络后重试')
      setSyncTone('warn')
    } finally {
      setSyncBusy(false)
    }
  }

  /** P0-D4：把永久失败的记录重投（dead → pending，次数清零），不删任何账 */
  const retryDead = async (): Promise<void> => {
    try {
      const r = (await window.petApi.resetOutboxDead()) as {
        ok?: boolean
        reset?: number
        message?: string
      }
      setSyncMsg(r?.ok ? `已重投 ${r.reset ?? 0} 条` : r?.message || '重投失败')
      setSyncTone(r?.ok ? 'ok' : 'warn')
      await refreshTrades()
    } catch (err) {
      setSyncMsg(`重投失败：${(err as Error).message}`)
      setSyncTone('warn')
    }
  }

  /* ---------------- 账本表格（纯展示层排序/过滤，账面数据不动） ---------------- */
  const ledgerRows = inventory
    .filter((row) => (showZeroStock ? true : row.quantity > 0))
    .filter((row) => {
      const q = ledgerQuery.trim().toLowerCase()
      if (!q) return true
      return row.displayName.toLowerCase().includes(q)
    })
    .sort((a, b) => {
      let diff = 0
      if (ledgerSortKey === 'name') diff = a.displayName.localeCompare(b.displayName, 'zh-CN')
      else if (ledgerSortKey === 'quantity') diff = a.quantity - b.quantity
      else diff = a.costOccupied - b.costOccupied
      if (diff === 0) diff = a.itemKey.localeCompare(b.itemKey, 'zh-CN')
      return ledgerSortDir === 'asc' ? diff : -diff
    })
  const ledgerTotalQty = ledgerRows.reduce((sum, row) => sum + row.quantity, 0)
  const ledgerTotalCost = ledgerRows.reduce((sum, row) => sum + row.costOccupied, 0)
  /** 整个库存为空 vs 被搜索过滤空：两种空态文案必须能区分 */
  const inventoryHasAny = inventory.some((row) => (showZeroStock ? true : row.quantity > 0))

  const toggleLedgerSort = (key: 'name' | 'quantity' | 'costOccupied'): void => {
    if (ledgerSortKey === key) {
      setLedgerSortDir(ledgerSortDir === 'asc' ? 'desc' : 'asc')
      return
    }
    setLedgerSortKey(key)
    setLedgerSortDir(key === 'name' ? 'asc' : 'desc')
  }
  const ledgerSortArrow = (key: 'name' | 'quantity' | 'costOccupied'): string =>
    ledgerSortKey === key ? (ledgerSortDir === 'asc' ? '▲' : '▼') : ''

  const toggleSyncSend = async (next: boolean): Promise<void> => {
    try {
      await window.petApi.setSetting('sync_send_enabled', next ? '1' : '0')
      setSendState(await window.petApi.getOutboxSendState())
      tip(next ? '自动同步已开启' : '自动同步已关闭：本地照常记账，不会上传')
    } catch (err) {
      setSyncMsg(`保存同步开关失败：${(err as Error).message}`)
      setSyncTone('warn')
    }
  }

  const runFileDebug = async (): Promise<void> => {
    if (ocrFileDebugBusy) return
    setOcrFileDebugBusy(true)
    setOcrFileDebugResult(null)
    try {
      const r = await window.petApi.runOcrFileDebug(ocrFileDebugPath)
      setOcrFileDebugResult(r)
    } catch (err) {
      setOcrFileDebugResult({ ok: false, reason: (err as Error).message })
    } finally {
      setOcrFileDebugBusy(false)
    }
  }

  const handleCheckUpdate = async (): Promise<void> => {
    if (updateCheckBusy) return
    setUpdateCheckBusy(true)
    setUpdateCheckMsg('正在检查更新...')
    try {
      const result = await window.petApi.checkForUpdates()
      if (result.ok) {
        setUpdateCheckMsg(
          result.available
            ? `发现新版本 v${result.version ?? ''}，已在更新卡片中显示`
            : '当前已是最新版本'
        )
      } else {
        setUpdateCheckMsg(`检查失败：${result.reason ?? '未知错误'}`)
      }
    } catch (err) {
      setUpdateCheckMsg(`检查失败：${(err as Error).message}`)
    } finally {
      setUpdateCheckBusy(false)
    }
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

      <nav className="swTabs" role="tablist" aria-label="设置模块">
        {SETTINGS_TABS.map((tab, index) => (
          <button
            key={tab.id}
            id={`settings-tab-${tab.id}`}
            type="button"
            role="tab"
            className={activeTab === tab.id ? 'swTab active' : 'swTab'}
            aria-selected={activeTab === tab.id}
            aria-controls={`settings-panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => switchSettingsTab(tab.id)}
            onKeyDown={(event) => onSettingsTabKeyDown(event, index)}
          >
            <span className="swTabIndex" aria-hidden="true">
              {index + 1}
            </span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <div className="swPanels">
        <div
          className="swPanel"
          id="settings-panel-account"
          role="tabpanel"
          aria-labelledby="settings-tab-account"
          data-testid="settings-panel-account"
          hidden={activeTab !== 'account'}
          ref={(element) => {
            panelRefs.current.account = element
          }}
          onScroll={(event) => {
            scrollTops.current.account = event.currentTarget.scrollTop
          }}
        >
      <section className="swServerBar" data-testid="server-switch">
        <div className="swServerTabs">
          {(['time', 'free'] as ServerType[]).map((s) => (
            <button
              key={s}
              className={server === s ? 'swServerTab active' : 'swServerTab'}
              onClick={() => switchServer(s)}
              aria-pressed={server === s}
            >
              {serverLabel(s)}
            </button>
          ))}
        </div>
        <span className="swServerHint">
          当前在 <b>{serverLabel(server)}</b>：库存、流水、统计、卖出校验都只看这个服，不会跨服串号。
        </span>
      </section>

      <section className="swSec swAuthSec" data-testid="web-auth">
        <div className="swSecHead">
          <h2>Web 账号</h2>
          <span className={webAuth?.loggedIn ? 'swBadge ok' : 'swBadge'}>
            {webAuth === null
              ? '检测中'
              : webAuth.loggedIn
                ? '已登录'
                : webAuth.reauthRequired
                  ? '登录已过期'
                  : '未登录'}
          </span>
        </div>
        <div className="swHint">
          登录后可将账本同步到云端账号。密码不落盘，Token 只由系统 safeStorage 加密保存。
        </div>
        <div className="swAuthCard">
          <div className="swAuthWho">
            <div className="swAuthEmail">
              {webAuth?.loggedIn
                ? webAuth.username || webAuth.email || '已登录账号'
                : '尚未登录 Web 账号'}
            </div>
            <div className="swAuthMeta">
              {webAuthCfg
                ? webAuthCfg.configured
                  ? '账号服务已就绪'
                  : '账号服务暂不可用'
                : '正在读取账号状态…'}
            </div>
          </div>
          <div className="swAuthActions">
            {webAuth?.loggedIn ? (
              <button type="button" className="swBtn ghost" onClick={() => void logoutWeb()}>
                退出登录
              </button>
            ) : null}
            <button
              type="button"
              className="swBtn"
              disabled={!webAuthCfg?.configured || authBusy}
              title={!webAuthCfg?.configured ? '账号服务暂不可用' : undefined}
              onClick={() => {
                setAuthMsg('')
                setAuthOpen(true)
              }}
            >
              登录 Web 账号
            </button>
          </div>
        </div>
        {webAuth?.reauthRequired ? (
          <div className="swAuthAlert">登录已过期，请重新登录 Web 账号后再同步。</div>
        ) : null}

        <div className="swSyncCard" data-testid="web-sync">
          <div className="swSyncTop">
            <div>
              <div className="swSyncTitle">云端同步</div>
              <div className="swSyncSub">
                登录后可同步账本 · Token 不出主进程
              </div>
            </div>
            <button
              type="button"
              className="swBtn swSyncBtn"
              disabled={syncBusy || !webAuthCfg?.configured}
              onClick={() => void runWebSync()}
              data-testid="web-sync-run"
            >
              {syncBusy ? '同步中…' : '一键同步到云端'}
            </button>
          </div>
          <div className="swSyncToggle" data-testid="sync-send-card">
            <label className="swSyncToggleLabel">
              <span className="swSyncToggleTitle">自动同步到云端</span>
              <input
                type="checkbox"
                className="swSwitchInput"
                data-testid="sync-send-toggle"
                aria-label="自动同步到云端"
                checked={sendState ? sendState.sendEnabled : true}
                onChange={(event) => void toggleSyncSend(event.target.checked)}
              />
              <span className={sendState?.sendEnabled ? 'swSyncToggleState on' : 'swSyncToggleState off'}>
                {sendState?.sendEnabled ? '开' : '关'}
              </span>
            </label>
            <div className="swSyncToggleReal" data-testid="sync-send-real">
              上次同步成功：
              {sendState ? lastSyncText(sendState.lastSentAt, sendState.ok) : '状态读取中'}
              <span className="swSyncToggleDot">·</span>
              待发送 {sendState ? (sendState.ok ? `${sendState.pending} 笔` : '状态未知') : '状态读取中'}
              {sendState?.source === 'env' ? ' · 已被环境变量急停' : ''}
            </div>
            {sendState && !sendState.sendEnabled ? (
              <div className="swSyncMsg warn" data-testid="sync-send-off-hint">
                关闭后本地照常记账，但不会上传到云端。
              </div>
            ) : null}
          </div>
          <div className="swSyncStats">
            <div className="swSyncStat">
              <b data-testid="outbox-pending">{outboxStats.pending + outboxStats.sending}</b>
              <span>待同步</span>
            </div>
            <div className="swSyncStat">
              <b data-testid="outbox-sent">{outboxStats.sent}</b>
              <span>已同步</span>
            </div>
            <div className="swSyncStat muted">
              <b>{syncStats.localOnly}</b>
              <span>仅本地</span>
            </div>
            <div className={outboxStats.dead > 0 ? 'swSyncStat warn' : 'swSyncStat'}>
              <b data-testid="outbox-dead">{outboxStats.dead}</b>
              <span>永久失败</span>
            </div>
            <div
              className={outboxStats.channelRejected > 0 ? 'swSyncStat warn' : 'swSyncStat muted'}
              title="渠道值被识别为来源标记/历史后缀时，按契约归 null 入库；原始值记在 outbox-scheduler.log"
            >
              <b data-testid="outbox-channel-rejected">{outboxStats.channelRejected}</b>
              <span>渠道拒绝值</span>
            </div>
          </div>
          {outboxStats.channelRejected > 0 ? (
            <div className="swSyncMsg warn" data-testid="outbox-channel-rejected-hint">
              有 {outboxStats.channelRejected} 条流水的渠道值是来源标记/历史后缀（如「自产入库」「绿通摊位出售」），
              已按渠道契约归 null 入库、不污染渠道统计；原始值留在 outbox-scheduler.log。
            </div>
          ) : null}
          {outboxStats.alerted > 0 ? (
            <div className="swSyncMsg warn" data-testid="outbox-alert">
              网络异常：{outboxStats.alerted} 条已连续重试 ≥10 次。账还在本地、正在退避重试，请检查网络或重新登录。
            </div>
          ) : null}
          {outboxStats.dead > 0 ? (
            <button type="button" className="swBtn swSyncBtn" onClick={() => void retryDead()}>
              重投 {outboxStats.dead} 条永久失败
            </button>
          ) : null}
          {syncMsg ? (
            <div className={syncTone === 'ok' ? 'swSyncMsg ok' : syncTone === 'warn' ? 'swSyncMsg warn' : 'swSyncMsg'}>
              {syncMsg}
            </div>
          ) : null}
          <div className="swHint">
            确认入账时只会写<b>本地账本 + 本地发件箱</b>（同一事务），一个网络请求都不发；
            之后由后台调度器按退避节奏从发件箱里捞，断网、关软件、重启都不会丢。
            产出流水暂不上传云端，统一标为<b>仅本地</b>。
          </div>
        </div>
      </section>
        </div>

        <div
          className="swPanel"
          id="settings-panel-ocr"
          role="tabpanel"
          aria-labelledby="settings-tab-ocr"
          data-testid="settings-panel-ocr"
          hidden={activeTab !== 'ocr'}
          ref={(element) => {
            panelRefs.current.ocr = element
          }}
          onScroll={(event) => {
            scrollTops.current.ocr = event.currentTarget.scrollTop
          }}
        >
      {ocrFileDebug ? (
        <section className="swSec swOcrDebugBar" data-testid="ocr-file-debug">
          <div className="swOcrDebugTitle">{ocrFileDebug.title}</div>
          <div className="swOcrDebugRow">
            <input
              type="text"
              className="swOcrDebugInput"
              data-testid="ocr-file-debug-path"
              placeholder={ocrFileDebug.placeholder}
              aria-label={ocrFileDebug.ariaLabel}
              value={ocrFileDebugPath}
              onChange={(event) => setOcrFileDebugPath(event.target.value)}
            />
            <button
              type="button"
              className="swBtn"
              data-testid="ocr-file-debug-run"
              disabled={ocrFileDebugBusy}
              onClick={() => void runFileDebug()}
            >
              {ocrFileDebugBusy ? '识别中…' : ocrFileDebug.button}
            </button>
          </div>
          <div className="swHint">{ocrFileDebug.hint}</div>
          {ocrFileDebugResult ? (
            <div className="swOcrDebugResult" data-testid="ocr-file-debug-result">
              {ocrFileDebugResult.ok ? (
                <>
                  <div>
                    命中：{ocrFileDebugResult.matched ? '是' : '否'}
                    {ocrFileDebugResult.matched
                      ? ` · 命中词 ${ocrFileDebugResult.keyword ?? '—'} · 组 ${ocrFileDebugResult.group ?? '—'}`
                      : ''}
                    {' · '}置信度 {ocrFileDebugResult.confidence ?? '—'}
                    {' · '}引擎 {ocrFileDebugResult.engine ?? '—'}
                  </div>
                  <div className="swOcrDebugText">
                    识别原文前 200 字：{ocrFileDebugResult.textHead || '（空）'}
                  </div>
                </>
              ) : (
                <div className="swSyncMsg warn">识别失败：{ocrFileDebugResult.reason ?? '未知原因'}</div>
              )}
            </div>
          ) : null}
        </section>
      ) : null}
      <section className="swSec swOcrEntrySec">
        <h2>截图识别入口</h2>
        <div className="swHint">
          除了速记框里的「截图」按钮，也可以把微信 Alt+A、Snipaste 等工具截取的图片直接粘贴或拖入小驿/速记框；后台不会自动监听剪贴板截图。
        </div>
        <div className="swOcrScope">
          <b>OCR 能力边界：</b>
          {OCR_SCOPE_NOTE} 游戏截图如果数字没识别出来，会自动进入属性补全面板，不按错误处理。
        </div>
        <div className="swHint">
          后台不再自动监听剪贴板截图；需要识别时，在速记框点击「截图」，或把图片拖入速记框。
        </div>
        <div className="swHint">
          拖拽识别默认可用：把图片拖到小驿身上或速记框，悬停会出现「{OCR_DROP_TITLE}」与「{OCR_DROP_SUB}」；松手后和截图、剪贴板共用同一套游戏窗口取图与 OCR，不再先选 [背包] / [仓库]。
        </div>
        <div className="swOcrStep">
          <div className="swOcrStepTitle">多件识别方案</div>
          <div className="swTypeSegment" role="radiogroup" aria-label="多件识别默认方案">
            <button
              type="button"
              role="radio"
              aria-checked={ocrMultiMode === 'A'}
              className={`swTypeOption${ocrMultiMode === 'A' ? ' active' : ''}`}
              onClick={() => setOcrMultiModePersist('A')}
            >
              A 逐件确认
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={ocrMultiMode === 'B'}
              className={`swTypeOption${ocrMultiMode === 'B' ? ' active' : ''}`}
              onClick={() => setOcrMultiModePersist('B')}
            >
              B 批量确认
            </button>
          </div>
          <div className="swHint">
            {ocrMultiMode === 'A'
              ? '默认走 A：多件时逐件确认，确认一件自动带下一件；速记框仍可临时切换 B。'
              : '默认走 B：多件时同屏补数量 / 成本，逐条写入、不合并流水；速记框仍可临时切换 A。'}
          </div>
        </div>
        <div className="swToggleRow">
          <label className="swToggle">
            <input
              type="checkbox"
              checked={ocrNameEvidence}
              onChange={(e) => {
                const on = e.target.checked
                setOcrNameEvidence(on)
                void window.petApi.setSetting('ocr_name_evidence', on ? '1' : '0')
                tip(on ? '已开启：名字标签临时取证只收集样本' : '已关闭名字标签取证')
              }}
            />
            <span className="swToggleTrack" aria-hidden="true">
              <span className="swToggleKnob" />
            </span>
            <span className="swToggleText">名字标签取证（临时）</span>
          </label>
          <span className={ocrNameEvidence ? 'swBadge ok' : 'swBadge'}>
            {ocrNameEvidence ? '取证中' : '默认关闭'}
          </span>
        </div>
        <div className="swHint">
          开启后只把战斗画面左右两侧亮色名字标签裁成 PNG、记录颜色与 OCR 文本到本机样本目录；这里不做宝宝种类、资质或稀有度判断。
        </div>
        {ocrStatus?.evidenceMsg ? <div className="swOcrMsg">{ocrStatus.evidenceMsg}</div> : null}
      </section>

      <section className="swSec swOcrSec" data-testid="ocr-monitor-panel">
        <h2>识别与监控 · 游戏窗口</h2>

        <div className="swOcrStep">
          <div className="swOcrStepTitle">① 识别哪类窗口</div>
          <div className="swTypeSegment" role="radiogroup" aria-label="识别窗口类型">
            <button
              type="button"
              role="radio"
              aria-checked={ocrWindowType === 'chat'}
              className={`swTypeOption${ocrWindowType === 'chat' ? ' active' : ''}`}
              onClick={() => setOcrWindowTypePersist('chat')}
            >
              聊天窗口
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={ocrWindowType === 'main'}
              className={`swTypeOption${ocrWindowType === 'main' ? ' active' : ''}`}
              onClick={() => setOcrWindowTypePersist('main')}
            >
              游戏主画面
            </button>
          </div>
          <div className="swHint">
            {ocrWindowType === 'chat'
              ? '只认聊天区最新几行喊话（封妖 / 夜叉 / 星宿）'
              : '认战斗画面与任务追踪（抓鬼 / 宝宝 / 答题）'}
          </div>
        </div>

        <div className="swOcrStep">
          <div className="swOcrStepTitle">② 框选区域</div>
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
                <img src={ocrPreview.dataUrl} alt="识别区域预览" draggable={false} />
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
                选择截图源后，这里会显示预览；聊天窗口默认框底部最新几行，游戏主画面请手动框选目标区域。
              </div>
            )}
          </div>

          {ocrPreview ? (
            <div className="swHint">
              预览 {ocrPreview.width}×{ocrPreview.height}
              {ocrRegion
                ? ` · 已框选 ${Math.round(ocrRegion.w * 100)}% × ${Math.round(ocrRegion.h * 100)}%`
                : ' · 还没有框选识别区域'}
            </div>
          ) : null}
          <div className="swHint">
            预览是静态截图，不会跟着画面滚动；监控在后台每隔一段时间重新截图，只有画面出现新文字时才会识别到新内容。
          </div>
        </div>

        <div className="swOcrStep">
          <div className="swOcrStepTitle">③ 关键词</div>
          <div className={`swMonitorStatus${activeScenes.length > 1 ? ' warning' : ''}`}>
            正在监测：{monitoringLabel || '未选择场景'}
          </div>
          <div className="swSceneChips" role="list">
            {OCR_SCENES.map((scene) => {
              const active = activeScenes.some((item) => item.id === scene.id)
              const flashing = chipFlashId === scene.id
              const title = `${scene.cropHint}；不适用：${scene.notFor.join('、')}`
              return (
                <button
                  key={scene.id}
                  type="button"
                  role="listitem"
                  className={`swSceneChip${active ? ' active' : ''}${flashing ? ' flashing' : ''}`}
                  title={title}
                  onClick={() => applyScene(scene)}
                >
                  {scene.name}{active ? ' ✓' : ''}
                </button>
              )
            })}
          </div>
          {activeScenes.length > 0 ? (
            <div className="swCurrentScene">
              当前场景：{activeScenes.map((scene) => scene.name).join('、')} · {activeScenes[0].cropHint}
              {customGroupCount > 0 ? ` · 另有 ${customGroupCount} 组自定义关键词同样生效` : ''}
            </div>
          ) : null}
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
        </div>

        <div className="swOcrStep">
          <div className="swOcrStepTitle">④ 监控状态</div>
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
        </div>

        <div className="swOcrStep">
          <div className="swOcrStepTitle">⑤ 播报音色</div>
          <div className="swRow swAiVoiceRow">
            <span className="swLabel">播报音色</span>
            <div className="swAiVoiceBadge">
              <span className="swAiDot" />
              {AI_ALERT_VOICE_NAME}
            </div>
            <button
              className="swBtn ghost"
              onClick={() => previewVoice('蓬莱仙岛')}
              title="小驿场景播报音（蓬莱仙岛）"
            >
              试听 · 小驿
            </button>
            <button
              className="swBtn ghost"
              onClick={() => previewVoice('')}
              title="通用提醒播报音"
            >
              试听 · 通用
            </button>
          </div>
          <div className="swHint">
            听市命中后播放内置 AI 语音，不再调用 Windows 系统 TTS。已预置蓬莱仙岛、北俱芦洲、麒麟山、碗子山、波月洞、盘丝洞、傲来国、女儿国；其他地点先用通用「有妖怪啦」AI 语音兜底。
          </div>
        </div>

        <section className="swAdvanced" data-testid="ocr-advanced">
          <button
            type="button"
            className="swAdvancedToggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <span>{advancedOpen ? '▾' : '▸'} 高级：多窗口监测</span>
            <span className="swHint" style={{ margin: 0 }}>
              {ocrScope === 'multi' ? '当前：多窗口' : '当前：单窗口（五开推荐只盯队长号）'}
            </span>
          </button>
          {advancedOpen ? (
            <div className="swAdvancedBody">
              <div className="swScopeOptions">
                <label className="swScopeOption">
                  <input
                    type="radio"
                    name="ocr-scope"
                    checked={ocrScope === 'single'}
                    onChange={() => {
                      setOcrScope('single')
                      void window.petApi.setSetting('ocr_monitor_scope', 'single')
                    }}
                  />
                  <span>单窗口（推荐）</span>
                </label>
                <label className="swScopeOption">
                  <input
                    type="radio"
                    name="ocr-scope"
                    checked={ocrScope === 'multi'}
                    onChange={() => {
                      setOcrScope('multi')
                      void window.petApi.setSetting('ocr_monitor_scope', 'multi')
                    }}
                  />
                  <span>多窗口</span>
                </label>
              </div>
              {ocrScope === 'single' ? (
                <div className="swHint">五开时推荐只盯队长号，其余可折叠。</div>
              ) : (
                <>
                  <div className="swHint">
                    每多监测一个窗口会增加内存；最小化/折叠的窗口可能无法识别，被其他窗口遮挡时可能只剩上一帧（见 0-1 结论），请保持可见。
                  </div>
                  <div className="swRow">
                    <button type="button" className="swBtn ghost" onClick={addMonitoredSource} disabled={!ocrSource}>
                      添加当前截图源
                    </button>
                    <span className="swHint" style={{ margin: 0 }}>
                      每个额外窗口内存约 +{ESTIMATED_WINDOW_MEMORY_MB} MB（本地估算）
                    </span>
                  </div>
                  {monitoredWindows.length > 0 ? (
                    <div className="swMonitoredList">
                      {monitoredWindows.map((windowItem) => (
                        <div className="swMonitoredRow" key={windowItem.sourceId}>
                          <span className="swMonitoredName" title={windowItem.sourceName}>
                            {windowItem.sourceName}
                          </span>
                          <span className="swHint" style={{ margin: 0 }}>
                            内存约 +{windowItem.memoryMB} MB
                          </span>
                          <button
                            type="button"
                            className="swBtn ghost"
                            onClick={() => removeMonitoredWindow(windowItem.sourceId)}
                          >
                            移除
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="swHint">多窗口模式下还没有添加额外窗口。</div>
                  )}
                  <div className="swToggleRow">
                    <label className="swToggle">
                      <input
                        type="checkbox"
                        checked={ocrBackgroundBroadcast}
                        onChange={(e) => {
                          const on = e.target.checked
                          setOcrBackgroundBroadcast(on)
                          void window.petApi.setSetting('ocr_background_broadcast', on ? '1' : '0')
                        }}
                      />
                      <span className="swToggleTrack" aria-hidden="true">
                        <span className="swToggleKnob" />
                      </span>
                      <span className="swToggleText">后台窗口也播报</span>
                    </label>
                    <span className={ocrBackgroundBroadcast ? 'swBadge ok' : 'swBadge'}>
                      {ocrBackgroundBroadcast ? '已开启' : '默认关闭'}
                    </span>
                  </div>
                  <div className="swHint">默认只播报当前前台窗口命中；开启后后台窗口命中也会播报。</div>
                </>
              )}
            </div>
          ) : null}
        </section>
      </section>
        </div>

        <div
          className="swPanel"
          id="settings-panel-dashboard"
          role="tabpanel"
          aria-labelledby="settings-tab-dashboard"
          data-testid="settings-panel-dashboard"
          hidden={activeTab !== 'dashboard'}
          ref={(element) => {
            panelRefs.current.dashboard = element
          }}
          onScroll={(event) => {
            scrollTops.current.dashboard = event.currentTarget.scrollTop
          }}
        >
      <div className="swPanelLead">
        当前服 <b>{serverLabel(server)}</b>
        <span>库存、流水和统计都按这个服隔离</span>
      </div>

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
        <div className="swSecHead">
          <h2>今日流水（{trades.length} 笔）</h2>
          <button
            className="swBtn ghost swReportBtn"
            onClick={() => void window.petApi.openReport()}
            data-testid="open-report"
          >
            看今日战报
          </button>
        </div>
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
              <div className={t.side === 'sell' ? 'tradeCard sell' : t.side === 'produce' ? 'tradeCard produce' : 'tradeCard buy'} key={t.id}>
                <div className="tradeCardTop">
                  <span className={t.side === 'sell' ? 'tradeTag sell' : t.side === 'produce' ? 'tradeTag produce' : 'tradeTag buy'}>
                    {sideText(t.side)}
                  </span>
                  <span className="tradeName">{t.displayName || t.itemName}</span>
                  <span className="tradeTime">{timeText(t.createdAt)}</span>
                </div>
                <div className="tradeCardMid">
                  <span className="tradeCell">
                    {t.priceBasis === 'unit' ? '单价' : t.priceBasis === 'package' ? '整单' : '算法待定'}
                    {t.unitPrice !== null ? ` · ${formatMoney(t.unitPrice)}` : ''}
                  </span>
                  <span className="tradeCell">数量 {t.quantity === null ? '—' : formatMoney(t.quantity)}</span>
                  <span className="tradeCell">
                    {t.side === 'produce' ? '产出 · 不计现金流' : `总价 ${t.totalPrice === null ? '—' : formatMoney(t.totalPrice)}`}
                  </span>
                  {t.side === 'sell' ? (
                    <>
                      <span className="tradeCell">成本 {t.cost === null ? '—' : formatMoney(t.cost)}</span>
                      <span className="tradeCell">费率 {formatFeeRate(t.feeRate)}</span>
                    </>
                  ) : t.side === 'produce' ? (
                    <span className="tradeCell">入库估值 {formatMoney(t.cost ?? 0)}</span>
                  ) : null}
                </div>
                <div className="tradeCardBottom">
                  <span className={t.side === 'sell' ? 'tradeNet sell' : 'tradeNet buy'}>
                    {signedMoney(t.side === 'sell' ? t.netProfit : t.totalPrice, t.side)}
                  </span>
                  <span className="tradeMeta">
                    {t.source ? `产出 ${t.source}` : ''}
                    {t.channel ? `${t.source ? ' · ' : ''}渠道 ${t.channel}` : ''}
                    {t.role ? `${t.source || t.channel ? ' · ' : ''}角色 ${t.role}` : ''}
                  </span>
                  <span className={`syncBadge ${t.syncStatus}`}>{syncStatusText(t.syncStatus)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="swSec" data-testid="inventory-panel">
        <div className="swSecHead">
          <h2>库存账本 · {serverLabel(server)}</h2>
          <div className="swLedgerTools">
            <label className="swLedgerSearch">
              <input
                type="text"
                className="swLedgerSearchInput"
                data-testid="ledger-search"
                placeholder="按物品名搜索"
                aria-label="按物品名搜索库存"
                value={ledgerQuery}
                onChange={(event) => setLedgerQuery(event.target.value)}
              />
              {ledgerQuery ? (
                <button
                  type="button"
                  className="swLedgerClear"
                  data-testid="ledger-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setLedgerQuery('')}
                >
                  ×
                </button>
              ) : null}
            </label>
            <label className="swLedgerZero">
              <input
                type="checkbox"
                data-testid="ledger-show-zero"
                checked={showZeroStock}
                onChange={(event) => setShowZeroStock(event.target.checked)}
              />
              显示 0 库存
            </label>
            <button className="swBtn ghost" onClick={() => void refreshTrades()}>
              刷新
            </button>
          </div>
        </div>
        <div className="swHint">
          买入池与产出池分开计价：产出入库默认成本 0，绝不平摊、拉低原有买入均价；卖出先结转买入池，再结转产出池。
        </div>
        <div className="swLedgerBody" data-testid="ledger-inventory">
        <div className="swLedgerSummary" data-testid="ledger-summary">
          共 {ledgerRows.length} 种 · {formatMoney(ledgerTotalQty)} 件 · 成本占用 {formatMoney(ledgerTotalCost)}
        </div>
        {!inventoryHasAny ? (
          <div className="swHint" data-testid="ledger-empty">
            当前服还没有库存。记一笔买入或产出后，这里会自动出现。
          </div>
        ) : ledgerRows.length === 0 ? (
          <div className="swHint" data-testid="ledger-empty-filtered">
            没有匹配的物品
          </div>
        ) : (
          <div className="swLedgerWrap" data-testid="ledger-table">
            <table className="swLedgerTable">
              <thead>
                <tr>
                  <th>
                    <button type="button" className="swLedgerThBtn" onClick={() => toggleLedgerSort('name')}>
                      物品 {ledgerSortArrow('name')}
                    </button>
                  </th>
                  <th className="num">
                    <button type="button" className="swLedgerThBtn" onClick={() => toggleLedgerSort('quantity')}>
                      数量 {ledgerSortArrow('quantity')}
                    </button>
                  </th>
                  <th>买入(件/均价)</th>
                  <th>产出(件/均价)</th>
                  <th className="num">综合成本</th>
                  <th className="num">
                    <button type="button" className="swLedgerThBtn" onClick={() => toggleLedgerSort('costOccupied')}>
                      成本占用 {ledgerSortArrow('costOccupied')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((row) => (
                  <tr key={`${row.serverType}|${row.itemKey}`} data-item-key={row.itemKey}>
                    <td>{row.displayName}</td>
                    <td className="num">{formatMoney(row.quantity)}</td>
                    <td>
                      {formatMoney(row.purchaseQty)} 件 / {formatMoney(row.avgPurchaseCost)}
                    </td>
                    <td>
                      {formatMoney(row.produceQty)} 件 / {formatMoney(row.avgProduceCost)}
                    </td>
                    <td className="num">{formatMoney(row.unitCost)}</td>
                    <td className="num swLedgerCost">{formatMoney(row.costOccupied)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </div>
      </section>
        </div>

        <div
          className="swPanel"
          id="settings-panel-tools"
          role="tabpanel"
          aria-labelledby="settings-tab-tools"
          data-testid="settings-panel-tools"
          hidden={activeTab !== 'tools'}
          ref={(element) => {
            panelRefs.current.tools = element
          }}
          onScroll={(event) => {
            scrollTops.current.tools = event.currentTarget.scrollTop
          }}
        >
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

      <section className="swSec" data-testid="diagnostics-panel">
        <h2>诊断与一键排障</h2>
        <div className="swHint">
          打包最近运行日志、系统信息和本地库/热键状态；日志会自动脱敏，不包含登录 Token、密码或聊天原文。
        </div>
        <div className="swRow">
          <button
            type="button"
            className="swBtn"
            data-testid="export-diagnostics"
            disabled={diagnosticBusy}
            onClick={() => void exportDiagnostics()}
          >
            {diagnosticBusy ? '正在打包…' : '导出诊断日志'}
          </button>
        </div>
        {diagnosticMsg ? (
          <div className={diagnosticOk ? 'swHotkeyMsg ok' : 'swHotkeyMsg err'} role="status">
            {diagnosticMsg}
          </div>
        ) : null}
      </section>

      <section className="swSec">
        <h2>悬浮窗位置</h2>
        <div className="swHint">
          灵宠和速记框默认贴屏幕边缘、只露半身体，不挡中间打怪区。切换停靠侧后立即生效，不用重启。
        </div>
        <div className="swRow">
          <span className="swLabel">停靠位置</span>
          <div className="swSeg" role="radiogroup" aria-label="悬浮窗停靠位置">
            <button
              type="button"
              className="swSegBtn"
              data-on={petSide === 'left'}
              aria-pressed={petSide === 'left'}
              onClick={() => void pickSide('left')}
            >
              左侧
            </button>
            <button
              type="button"
              className="swSegBtn"
              data-on={petSide === 'right'}
              aria-pressed={petSide === 'right'}
              onClick={() => void pickSide('right')}
            >
              右侧
            </button>
          </div>
          <span className="swHint" style={{ margin: 0 }}>默认右侧</span>
        </div>
      </section>
        </div>

        <div
          className="swPanel"
          id="settings-panel-companion"
          role="tabpanel"
          aria-labelledby="settings-tab-companion"
          data-testid="settings-panel-companion"
          hidden={activeTab !== 'companion'}
          ref={(element) => {
            panelRefs.current.companion = element
          }}
          onScroll={(event) => {
            scrollTops.current.companion = event.currentTarget.scrollTop
          }}
        >
      <section className="swSec">
        <h2>灵宠形象</h2>
        <div className="swHint">
          第二套皮肤走的是同一套表情状态机（待机 / 解析中 / 确认 / 警告），换装立刻生效，命中区跟着换，不用重启。
        </div>
        <div className="swSkinGrid">
          {SKINS.map((s) => (
            <button
              key={s.id}
              type="button"
              className="swSkinCard"
              data-on={petSkin === s.id}
              data-testid={`skin-${s.id}`}
              aria-pressed={petSkin === s.id}
              onClick={() => void pickSkin(s.id)}
            >
              <img className="swSkinThumb" src={s.thumb} alt={s.name} draggable={false} />
              <span className="swSkinName">{s.name}</span>
              <span className="swSkinTag">{s.tag}</span>
              {petSkin === s.id ? <span className="swSkinOn">使用中</span> : null}
            </button>
          ))}
        </div>
        {skinMsg ? <div className="swNote">{skinMsg}</div> : null}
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
        </div>
      </div>

      {authOpen ? (
        <div
          className="swModalMask"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeAuthModal()
          }}
        >
          <form
            className="swModal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="web-auth-title"
            onSubmit={(e) => void submitWebLogin(e)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeAuthModal()
            }}
          >
            <div className="swModalHead">
              <div>
                <div className="swModalTitle" id="web-auth-title">
                  登录 Web 账号
                </div>
                <div className="swModalSub">
                  使用网页版账号登录，账本会同步到你的云端账号
                </div>
              </div>
              <button
                type="button"
                className="swModalClose"
                aria-label="关闭"
                onClick={closeAuthModal}
                disabled={authBusy}
              >
                ×
              </button>
            </div>

            <label className="swFormField">
              <span>账号</span>
              <input
                className="swInput"
                type="text"
                autoComplete="username"
                autoFocus
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="网页版注册的用户名，如 ceshi"
                disabled={authBusy}
                required
              />
            </label>
            <div className="hint oneLine" style={{ marginTop: -6 }}>
              填网页版注册时的用户名即可，不用加 @；也可以用完整邮箱登录。
            </div>

            <label className="swFormField">
              <span>密码</span>
              <input
                className="swInput"
                type="password"
                autoComplete="current-password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="本次输入，不落盘"
                disabled={authBusy}
                required
              />
            </label>

            {authMsg ? <div className="swAuthAlert">{authMsg}</div> : null}

            <div className="swModalFoot">
              <div className="swModalSafe">密码只用于本次登录；Token 由 safeStorage 加密保存在本机。</div>
              <button type="submit" className="swBtn" disabled={authBusy}>
                {authBusy ? '登录中…' : '登录'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <footer className="swFoot">
        <span>提示：右键点小驿也能打开这个窗口；双击小驿同样可以。</span>
        <button
          type="button"
          className="swBtn ghost swUpdateBtn"
          disabled={updateCheckBusy}
          onClick={() => void handleCheckUpdate()}
        >
          {updateCheckBusy ? '检查中...' : '检查更新'}
        </button>
        {updateCheckMsg ? (
          <span className="swTip" role="status" data-testid="update-check-msg">
            {updateCheckMsg}
          </span>
        ) : null}
        {appInfo ? (
          <span className="swVer" data-testid="app-version" title={`Electron ${appInfo.electron} · ${appInfo.platform}`}>
            云驿灵宠 v{appInfo.version} · 内测版
          </span>
        ) : null}
        {savedTip ? <span className="swTip">{savedTip}</span> : null}
      </footer>
    </div>
  )
}

