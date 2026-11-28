/**
 * 悬浮快捷输入框（P0-D2 / P0-D3）
 * 热键唤出 → 打一句话 → Enter 解析 → 确认卡
 * 截图识别：自动抓游戏窗口，后台 OCR；单件直接回填，多件由玩家选 A 逐件 / B 批量。
 * OCR 只生成草稿，最终仍由确认卡逐条 addTrade 写入。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent
} from 'react'
import { canConfirm, parseTrade, type ParsedTrade, type TradeSide } from '../../../shared/parse/tradeParser'
import {
  parseItemKey,
  profileItem,
  type ItemAttrs,
  type ItemProfile
} from '../../../shared/parse/itemAttributes'
import {
  parseOcrItemText,
  type OcrItemCandidate,
  type OcrItemDraft
} from '../../../shared/parse/ocrItem'
import {
  DEFAULT_OCR_MULTI_MODE,
  OCR_MULTI_SETTING_KEY,
  normalizeOcrMultiMode,
  type OcrItemShotResult,
  type OcrMultiMode
} from '../../../shared/ocr'
import {
  OCR_DROP_SUB,
  OCR_DROP_TITLE,
  OCR_SCOPE_NOTE,
  OCR_SCOPE_TITLE
} from '../../../shared/ocrCopy'
import { onActiveServerChange, readActiveServer } from '../serverStore'
import ConfirmCard from './ConfirmCard'
import BatchConfirmCard, { type BatchRow } from './BatchConfirmCard'
import ItemAttrPanel from './ItemAttrPanel'
import PearlLevelPanel from './PearlLevelPanel'
import { beginWindowDrag } from './windowDrag'
import { firstImageFromDataTransfer, stageDroppedImage } from './imageDrop'

type Phase = 'input' | 'confirm' | 'batch' | 'done'
type OcrStep = 'closed' | 'scanning' | 'result'

type OcrImageMeta = {
  preview: string
  width: number
  height: number
  origin: 'clipboard' | 'drag'
}

const THINKING_MS = 480

function genDraftToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `ocr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** OCR 草稿 → 确认卡入参；不再有背包/仓库分流，OCR 读到的属性全部保留但必须玩家复核 */
function buildOcrTrade(profile: ItemProfile, rawText: string): ParsedTrade {
  const parsed = parseTrade(profile.baseName, profile.attrs)
  return {
    ...parsed,
    raw: rawText,
    // 截图识别默认按商人最常见动作「收」；玩家仍可在确认卡切产出/卖
    side: parsed.side ?? 'buy',
    itemName: profile.displayName,
    itemBaseName: profile.baseName,
    itemCategory: profile.category,
    itemAttrs: profile.attrs,
    itemKey: profile.itemKey,
    itemMissing: profile.missing,
    itemAttrsConfirmed: profile.missing.length === 0,
    ocr: { source: 'warehouse', rawText }
  }
}

/** 空回车也要出卡：给确认卡一张干净的“产出”空白表，不冒充任何解析结果 */
function emptyProduceTrade(): ParsedTrade {
  const base = parseTrade('')
  return {
    ...base,
    side: 'produce',
    priceBasis: 'package',
    missing: [],
    warnings: [],
    highlights: []
  }
}

function captureLabel(shot: OcrItemShotResult | null): string {
  if (!shot) return '游戏窗口'
  if (shot.capture === 'clipboard') return '剪贴板图片'
  if (shot.capture === 'drag') return '拖拽图片'
  if (shot.capture === 'fullscreen') return '全屏兜底'
  return shot.targetTitle ? `游戏窗口 · ${shot.targetTitle}` : '游戏窗口'
}

function candidateProfile(c: OcrItemCandidate): ItemProfile | null {
  const parsed = parseItemKey(c.itemKey)
  if (parsed) return parsed
  const fallback = profileItem(c.displayName)
  return fallback.itemKey ? fallback : null
}

export default function QuickEntryView() {
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>('input')
  const [parsed, setParsed] = useState<ParsedTrade | null>(null)
  const [confirmNote, setConfirmNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [hotkey, setHotkey] = useState('Ctrl+Alt+M')
  const [fromClipboard, setFromClipboard] = useState(false)
  const [flash, setFlash] = useState('')
  const flashTimer = useRef<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const thinkTimer = useRef<number | null>(null)
  const prefilledRef = useRef('')
  const [attrs, setAttrs] = useState<Partial<ItemAttrs>>({})
  const attrSyncRef = useRef('')
  /** OCR 回填的默认方向：输入框只有品名时按“收”走，玩家手打卖/产出则覆盖 */
  const ocrDefaultSideRef = useRef<TradeSide | null>(null)

  /* ---------------- 截图 OCR：只认游戏窗口 ---------------- */
  const [ocrStep, setOcrStep] = useState<OcrStep>('closed')
  const [ocrShot, setOcrShot] = useState<OcrItemShotResult | null>(null)
  const [ocrDraft, setOcrDraft] = useState<OcrItemDraft | null>(null)
  const [ocrError, setOcrError] = useState('')
  const [ocrImage, setOcrImage] = useState<OcrImageMeta | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [dropMsg, setDropMsg] = useState('')
  const dragDepth = useRef(0)
  const ocrRunId = useRef(0)

  /** A 方案逐件队列；confirm 阶段按这个顺序自动带下一件 */
  const [ocrQueue, setOcrQueue] = useState<ItemProfile[]>([])
  const [ocrQueueIndex, setOcrQueueIndex] = useState(0)
  const [batchRows, setBatchRows] = useState<BatchRow[]>([])
  /** 设置页定的多件默认方案；只影响默认主按钮，不剥夺临时切换 */
  const [ocrMultiMode, setOcrMultiMode] = useState<OcrMultiMode>(DEFAULT_OCR_MULTI_MODE)

  /** 当前服务器：与设置窗共享 localStorage，切服时快速录入同步切换 */
  const [serverType, setServerType] = useState(readActiveServer)
  useEffect(() => onActiveServerChange(setServerType), [])

  const resetOcrFields = (): void => {
    ocrRunId.current += 1
    setOcrStep('closed')
    setOcrShot(null)
    setOcrDraft(null)
    setOcrError('')
    setDropMsg('')
    setOcrQueue([])
    setOcrQueueIndex(0)
  }

  const resetOcr = (): void => {
    resetOcrFields()
    setOcrImage(null)
    setDragActive(false)
    dragDepth.current = 0
    window.petApi.clearOcrImageStage()
  }

  /** 只看文本的轻量预览：用来决定要不要弹属性面板，不用等回车 */
  const preview = useMemo<ParsedTrade | null>(() => {
    const t = text.trim()
    if (!t) return null
    return parseTrade(t)
  }, [text])

  useEffect(() => {
    if (!preview) {
      attrSyncRef.current = ''
      return
    }
    const syncKey = [preview.itemCategory, preview.itemBaseName].join('|')
    if (syncKey === attrSyncRef.current) return
    attrSyncRef.current = syncKey
    setAttrs({})
  }, [preview])

  /** 珍珠等级 UI 使用：50–150 级，等级只回写品名；不新增数据库类别 */
  const pearlLevel = useMemo(() => {
    if (!preview || !/珍珠/.test(preview.itemBaseName)) return null
    const m = /(\d{2,3})\s*珍珠|珍珠\s*(\d{2,3})/.exec(text)
    const n = m ? Number(m[1] ?? m[2]) : null
    return n !== null && Number.isFinite(n) && n >= 50 && n <= 150 ? n : null
  }, [preview, text])

  const setPearlLevel = (level: number): void => {
    const n = Math.max(50, Math.min(150, Math.round(level)))
    setText((t) => {
      if (/(\d{2,3})\s*珍珠|珍珠\s*(\d{2,3})/.test(t)) {
        return t.replace(/(\d{2,3})\s*珍珠|珍珠\s*(\d{2,3})/g, `${n}珍珠`)
      }
      if (/珍珠/.test(t)) return t.replace(/珍珠/g, `${n}珍珠`)
      return `${t}${t ? ' ' : ''}${n}珍珠`.trim()
    })
  }

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const sync = (): void => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 12
      window.petApi.quickResize(h)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [phase, ocrStep, batchRows.length])

  useEffect(() => {
    window.petApi.onQuickReset(() => {
      if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
      if (flashTimer.current) window.clearTimeout(flashTimer.current)
      prefilledRef.current = ''
      attrSyncRef.current = ''
      ocrDefaultSideRef.current = null
      setText('')
      setFromClipboard(false)
      setAttrs({})
      setParsed(null)
      setConfirmNote('')
      setFlash('')
      setPhase('input')
      resetOcrFields()
      setOcrImage(null)
      setDragActive(false)
      dragDepth.current = 0
      setTimeout(() => inputRef.current?.focus(), 30)
    })
    // 剪贴板 / 拖拽图片：不再问来源，直接走同一次游戏窗口 OCR
    window.petApi.onOcrImage((meta) => {
      if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
      prefilledRef.current = ''
      attrSyncRef.current = ''
      ocrDefaultSideRef.current = null
      setText('')
      setFromClipboard(false)
      setAttrs({})
      setParsed(null)
      setConfirmNote('')
      setSaveError('')
      setPhase('input')
      resetOcrFields()
      setOcrImage(meta)
      setOcrStep('scanning')
      window.petApi.setPetMood('thinking')
      setTimeout(() => inputRef.current?.focus(), 30)
      void runOcrShot()
    })
    window.petApi.onQuickPrefill(({ text }) => {
      if (!text) return
      if (prefilledRef.current === text) return
      prefilledRef.current = text
      setText(text)
      setFromClipboard(true)
      submit(text, {})
    })
    window.petApi.onQuickReshow(() => {
      const el = rootRef.current
      if (!el) return
      window.petApi.quickResize(Math.ceil(el.getBoundingClientRect().height) + 12)
    })
    window.petApi.getHotkeyStatus().then((s) => {
      if (s?.accelerator) setHotkey(s.accelerator)
    })
    const loadOcrMultiMode = (): void => {
      void window.petApi.getSetting(OCR_MULTI_SETTING_KEY).then((raw) => {
        setOcrMultiMode(normalizeOcrMultiMode(raw))
      })
    }
    loadOcrMultiMode()
    window.petApi.onSettingsChanged?.(loadOcrMultiMode)
    inputRef.current?.focus()
  }, [])

  const close = (): void => {
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    window.petApi.quickCard(false)
    window.petApi.quickClose()
    setText('')
    setAttrs({})
    setParsed(null)
    setConfirmNote('')
    setSaveError('')
    setSaving(false)
    setFlash('')
    setPhase('input')
    ocrDefaultSideRef.current = null
    resetOcr()
  }

  /** 只关闭 OCR 结果/扫描面板，保留速记输入框和已输入草稿。 */
  const closeOcrPanel = (): void => {
    ocrRunId.current += 1
    resetOcrFields()
    setOcrImage(null)
    window.petApi.clearOcrImageStage()
    inputRef.current?.focus()
  }

  // ESC 不能只绑在输入框上：焦点在确认卡、批量卡或按钮上时也要能关闭/收起。
  // 输入态保持“关闭并清草稿”；确认/批量态按界面提示“收起但保留待确认卡”。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      if (phase === 'confirm' || phase === 'batch') {
        window.petApi.quickHideSoft()
        return
      }
      if (ocrStep !== 'closed') {
        closeOcrPanel()
        return
      }
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [phase, close, closeOcrPanel, ocrStep])

  const submit = (rawArg?: string, attrPatch: Partial<ItemAttrs> = {}): void => {
    const raw = (rawArg ?? text).trim()
    if (!raw) {
      if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
      setParsed(emptyProduceTrade())
      setAttrs({})
      setConfirmNote('')
      setSaveError('')
      setSaving(false)
      setPhase('confirm')
      window.petApi.setPetMood('warn')
      window.petApi.quickCard(true, 'warn')
      return
    }

    const result = parseTrade(raw, attrPatch)
    if (result.side === null && ocrDefaultSideRef.current) {
      result.side = ocrDefaultSideRef.current
    }
    window.petApi.setPetMood('thinking')
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    thinkTimer.current = window.setTimeout(() => {
      const gate = canConfirm(result)
      const mood = gate.ok ? 'ok' : 'warn'
      setParsed(result)
      setPhase('confirm')
      window.petApi.setPetMood(mood)
      window.petApi.quickCard(true, mood)
    }, THINKING_MS)
  }

  /** 单件：直接回填输入框，不自动提交；缺失属性让 ItemAttrPanel 继续拦 */
  const applyProfileToInput = (profile: ItemProfile, rawText: string): void => {
    const syncKey = [profile.category, profile.baseName].join('|')
    attrSyncRef.current = syncKey
    ocrDefaultSideRef.current = 'buy'
    setText(profile.displayName || profile.baseName)
    setAttrs({ ...profile.attrs })
    setOcrShot((s) => s ?? null)
    setFromClipboard(false)
    setOcrDraft(null)
    setOcrStep('closed')
    setOcrImage(null)
    setOcrQueue([])
    setConfirmNote('')
    setSaveError('')
    window.petApi.setPetMood(profile.missing.length === 0 ? 'ok' : 'warn')
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    setFlash(
      profile.missing.length === 0
        ? `已回填「${profile.displayName}」，核对后按 Enter`
        : `已识别「${profile.displayName}」，请补 ${profile.missing.join(' / ')}`
    )
    flashTimer.current = window.setTimeout(() => setFlash(''), 3200)
    setTimeout(() => inputRef.current?.focus(), 30)
  }

  /** 点击截图：不再打开来源面板，直接抓游戏窗口并静默 OCR */
  const startOcrShot = (): void => {
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    // 重拍/主动截图时不沿用上一张外部图
    window.petApi.clearOcrImageStage()
    setOcrImage(null)
    setOcrStep('scanning')
    setOcrShot(null)
    setOcrDraft(null)
    setOcrError('')
    setDropMsg('')
    setOcrQueue([])
    window.petApi.setPetMood('thinking')
    void runOcrShot()
  }

  const runOcrShot = async (): Promise<void> => {
    const runId = ++ocrRunId.current
    try {
      const shot = (await window.petApi.ocrItemShot()) as OcrItemShotResult
      if (runId !== ocrRunId.current) return
      setOcrShot(shot)
      const draft = parseOcrItemText(shot.text, 'warehouse')
      setOcrDraft(draft)
      setOcrStep('result')

      if (!shot.text.trim()) {
        setOcrError(
          shot.capture === 'fullscreen'
            ? '全屏兜底也没有识别到文字；请直接在上方输入品名。'
            : '游戏窗口里没有识别到物品文字；请确认游戏画面/背包已经打开，或直接手填。'
        )
        window.petApi.setPetMood('warn')
        return
      }

      // 多件：只展示候选，由玩家自己选 A 逐件 / B 批量，绝不自动批量入账
      if (draft.mode === 'ambiguous' || draft.candidates.length > 1) {
        window.petApi.setPetMood('warn')
        return
      }

      if (draft.item) {
        if (shot.capture === 'fullscreen') {
          // 全屏兜底结果不自动回填：避免把桌面/控制面板文字当物品
          setOcrDraft(draft)
          setOcrStep('result')
          setOcrError(shot.warning ?? '全屏兜底结果未自动回填，请核对。')
          window.petApi.setPetMood('warn')
          return
        }
        applyProfileToInput(draft.item, shot.text)
        return
      }

      // empty：上方输入框留给玩家手填，OCR 原文只折叠排查
      setOcrError('没有命中已知物品；请在上方直接输入品名，或从下方词典候选里点一个。')
      window.petApi.setPetMood('warn')
    } catch (err) {
      if (runId !== ocrRunId.current) return
      setOcrStep('result')
      setOcrError(`截图识别失败：${(err as Error).message}`)
      window.petApi.setPetMood('warn')
    }
  }

  /** A 方案：把多件候选变成逐件队列，从第一件开始打开确认卡 */
  const startQueue = (profiles: ItemProfile[], startIndex = 0): void => {
    if (profiles.length === 0) return
    window.petApi.clearOcrImageStage()
    const index = Math.max(0, Math.min(startIndex, profiles.length - 1))
    setOcrQueue(profiles)
    setOcrQueueIndex(index)
    setAttrs({ ...profiles[index].attrs })
    attrSyncRef.current = ''
    setParsed(buildOcrTrade(profiles[index], ocrShot?.text ?? ''))
    setConfirmNote('')
    setSaveError('')
    setPhase('confirm')
    setOcrStep('closed')
    window.petApi.setPetMood(profiles[index].missing.length === 0 ? 'ok' : 'warn')
    window.petApi.quickCard(true, profiles[index].missing.length === 0 ? 'ok' : 'warn')
  }

  /** B 方案：把多件候选放进批量表格，全部填齐后才允许逐条写入 */
  const startBatch = (profiles: ItemProfile[]): void => {
    if (profiles.length === 0) return
    window.petApi.clearOcrImageStage()
    setBatchRows(
      profiles.map((profile) => ({
        profile,
        quantity: '',
        cost: ''
      }))
    )
    setPhase('batch')
    setOcrStep('closed')
    setSaveError('')
    setSaving(false)
    window.petApi.setPetMood('warn')
    window.petApi.quickCard(true, 'warn')
  }

  const candidateProfiles = useMemo(() => {
    if (!ocrDraft) return []
    return ocrDraft.candidates
      .map(candidateProfile)
      .filter((p): p is ItemProfile => p !== null)
  }, [ocrDraft])

  const buildBatchTrade = (row: BatchRow): ParsedTrade => {
    const qty = Number(row.quantity)
    const cost = Number(row.cost)
    const profile = profileItem(row.profile.baseName, row.profile.attrs)
    const base = parseTrade(profile.baseName, profile.attrs)
    return {
      ...base,
      raw: `OCR 批量：${profile.displayName} ${qty}个 ${cost}`,
      side: 'buy',
      quantity: qty,
      amount: cost,
      priceBasis: 'package',
      unitPrice: qty > 0 ? cost / qty : null,
      totalPrice: cost,
      cost: null,
      feeRate: null,
      channel: null,
      source: null,
      role: null,
      itemName: profile.displayName,
      itemBaseName: profile.baseName,
      itemCategory: profile.category,
      itemAttrs: profile.attrs,
      itemKey: profile.itemKey,
      itemMissing: profile.missing,
      itemAttrsConfirmed: profile.missing.length === 0,
      missing: [],
      warnings: []
    }
  }

  const saveTrade = async (trade: ParsedTrade, draftToken = genDraftToken()): Promise<void> => {
    await window.petApi.addTrade({
      draftToken,
      occurredAt: null,
      side: trade.side,
      serverType,
      itemName: trade.itemName,
      itemCategory: trade.itemCategory,
      itemAttrs: trade.itemAttrs,
      itemKey: trade.itemKey,
      displayName: trade.itemName,
      priceBasis: trade.priceBasis,
      unitPrice: trade.unitPrice,
      totalPrice: trade.totalPrice,
      quantity: trade.quantity,
      cost: trade.cost,
      feeRate: trade.feeRate,
      channel: trade.channel,
      source: trade.source,
      role: trade.role,
      raw: trade.raw
    })
  }

  const finishToInput = (message: string): void => {
    window.petApi.setPetMood('ok')
    window.petApi.quickCard(false)
    setText('')
    setAttrs({})
    setParsed(null)
    setConfirmNote('')
    setSaveError('')
    setSaving(false)
    setPhase('input')
    resetOcr()
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    setFlash(message)
    flashTimer.current = window.setTimeout(() => setFlash(''), 3200)
    setTimeout(() => inputRef.current?.focus(), 30)
  }

  const handleConfirm = async (
    finalTrade: ParsedTrade,
    draftToken: string,
    _occurredAt: string | null
  ): Promise<void> => {
    setSaving(true)
    setSaveError('')
    try {
      await saveTrade(finalTrade, draftToken)
      // A 队列：还有下一件就自动带出，不批量合并；最后一件才回输入框
      if (ocrQueue.length > 0 && ocrQueueIndex + 1 < ocrQueue.length) {
        const nextIndex = ocrQueueIndex + 1
        const next = ocrQueue[nextIndex]
        setOcrQueueIndex(nextIndex)
        setParsed(buildOcrTrade(next, ocrShot?.text ?? ''))
        setAttrs({ ...next.attrs })
        setConfirmNote('')
        setSaveError('')
        setSaving(false)
        window.petApi.setPetMood(next.missing.length === 0 ? 'ok' : 'warn')
        setFlash(`已记入 ${ocrQueueIndex + 1}/${ocrQueue.length} · ${finalTrade.itemName}`)
        return
      }
      const doneCount = ocrQueue.length > 0 ? ocrQueue.length : 1
      finishToInput(
        ocrQueue.length > 0
          ? `已逐件记入 ${doneCount} 件`
          : `已记入 · ${finalTrade.itemName}${(finalTrade.quantity ?? 0) > 1 ? ` ×${finalTrade.quantity}` : ''}`
      )
    } catch (err) {
      setSaveError(`入账失败：${(err as Error).message}`)
      window.petApi.setPetMood('warn')
      setSaving(false)
    }
  }

  const handleBatchConfirm = async (rows: BatchRow[]): Promise<void> => {
    setSaving(true)
    setSaveError('')
    let done = 0
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      try {
        await saveTrade(buildBatchTrade(row))
        done += 1
      } catch (err) {
        // 不假装全成功：第 N 件失败立即停，并明确告诉玩家已入账多少
        setSaveError(
          `已入账 ${done} 件，第 ${i + 1} 件「${row.profile.displayName}」失败：${
            (err as Error).message
          }`
        )
        setSaving(false)
        window.petApi.setPetMood('warn')
        return
      }
    }
    finishToInput(`已批量记入 ${done} 件`)
  }

  /* ---------------- 拖拽图片：松手后直接 OCR ---------------- */
  const dragHasFiles = (e: ReactDragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')

  const onDragEnter = (e: ReactDragEvent): void => {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    dragDepth.current += 1
    if (phase === 'input' && ocrStep !== 'scanning') setDragActive(true)
  }

  const onDragOver = (e: ReactDragEvent): void => {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    if (phase === 'input' && ocrStep !== 'scanning') setDragActive(true)
  }

  const onDragLeave = (e: ReactDragEvent): void => {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
  }

  const onDrop = async (e: ReactDragEvent): Promise<void> => {
    e.preventDefault()
    dragDepth.current = 0
    setDragActive(false)
    const file = firstImageFromDataTransfer(e.dataTransfer)
    if (!file) {
      setDropMsg('只支持 png / jpg / webp 图片')
      return
    }
    if (phase !== 'input' || ocrStep === 'scanning') {
      setDropMsg('先把当前确认卡处理完，再拖下一张图')
      return
    }
    setDropMsg('')
    try {
      await stageDroppedImage(file)
    } catch (err) {
      setDropMsg((err as Error)?.message ?? '图片读取失败')
    }
  }

  /** 仅拦截显式粘贴的图片；普通文本粘贴保持浏览器默认行为。 */
  const onPaste = async (e: ReactClipboardEvent): Promise<void> => {
    const file = firstImageFromDataTransfer(e.clipboardData)
    if (!file) return
    e.preventDefault()
    if (phase !== 'input' || ocrStep === 'scanning') {
      setDropMsg('先把当前确认卡处理完，再粘贴图片')
      return
    }
    setDropMsg('')
    try {
      await stageDroppedImage(file, 'clipboard')
    } catch (err) {
      setDropMsg((err as Error)?.message ?? '图片读取失败')
    }
  }

  useEffect(() => {
    const prevent = (e: DragEvent): void => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
      }
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  const activeProfile = useMemo(() => {
    if (ocrDraft?.item) return ocrDraft.item
    return null
  }, [ocrDraft])

  const showAttrPanel =
    phase === 'input' &&
    ocrStep === 'closed' &&
    preview &&
    preview.itemCategory !== 'simple' &&
    preview.itemBaseName.length > 0
  const showPearlPanel =
    phase === 'input' && ocrStep === 'closed' && preview && /珍珠/.test(preview.itemBaseName)

  return (
    <div
      className="qe"
      ref={rootRef}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
      onPaste={(e) => void onPaste(e)}
    >
      {dragActive ? (
        <div className="qeDropMask" aria-live="polite">
          <span className="qeDropTitle">{OCR_DROP_TITLE}</span>
          <span className="qeDropSub">{OCR_DROP_SUB} · 只在本机内存识别，不落盘</span>
        </div>
      ) : null}

      {phase === 'confirm' || phase === 'batch' ? (
        <div className="qe-compactbar" onMouseDown={beginWindowDrag}>
          <span className="qe-brand">小驿速记</span>
          <span className="qe-compactHint">
            {phase === 'batch'
              ? 'B 批量确认 · Esc 收起（卡片留着）'
              : ocrQueue.length > 0
                ? `A 逐件 ${ocrQueueIndex + 1}/${ocrQueue.length} · Esc 收起`
                : 'Esc 收起（卡片留着）'}
          </span>
          <button
            type="button"
            className="qe-mini qe-close"
            onClick={() => void window.petApi.quickHideSoft()}
            aria-label="收起速记窗"
            title="收起（Esc）"
          >
            ×
          </button>
        </div>
      ) : (
        <div className="qe-inputbar" onMouseDown={beginWindowDrag}>
          <div className="qe-cap">
            小驿速记 <span className="qe-key">{hotkey}</span>
            {fromClipboard ? <span className="qe-clip">已从剪贴板带入</span> : null}
          </div>
          {phase === 'done' ? (
            <div className="qe-done">{confirmNote}</div>
          ) : (
            <input
              ref={inputRef}
              className="qe-input"
              value={text}
              placeholder="一句话：收 3段红玛瑙 20个 28万 单价"
              title="可直接粘贴截图，或点击右侧「截图」按钮"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && phase === 'input') {
                  e.preventDefault()
                  submit(undefined, attrs)
                }
              }}
            />
          )}
          <div className="qe-tips">
            {phase === 'done' ? (
              <button className="qe-mini" onClick={close}>
                关闭
              </button>
            ) : (
              <>
                <button
                  className={ocrStep === 'closed' ? 'qe-shot' : 'qe-shot on'}
                  onClick={startOcrShot}
                  disabled={ocrStep === 'scanning'}
                  title="截图识别：自动抓当前游戏窗口，不再截全屏"
                >
                  {ocrStep === 'scanning' ? '识别中…' : '截图'}
                </button>
                <span>Enter 解析</span>
                <span>Esc 关闭</span>
              </>
            )}
          </div>
          <button
            type="button"
            className="qe-mini qe-close"
            onClick={close}
            aria-label="关闭速记窗"
            title="关闭（Esc）"
          >
            ×
          </button>
        </div>
      )}

      {flash ? <div className="qe-flash">{flash}</div> : null}
      {dropMsg ? <div className="qeDropMsg">{dropMsg}</div> : null}

      {showAttrPanel && preview ? (
        <ItemAttrPanel
          category={preview.itemCategory}
          baseName={preview.itemBaseName}
          attrs={{ ...attrs } as ItemAttrs}
          onChange={(p) => setAttrs((a) => ({ ...a, ...p }))}
        />
      ) : null}

      {showPearlPanel && preview ? (
        <PearlLevelPanel value={pearlLevel} onChange={setPearlLevel} />
      ) : null}

      {phase === 'input' && ocrStep !== 'closed' ? (
        <div className="ocrPanel">
          {ocrStep === 'scanning' ? (
            <>
              <div className="ocrPanelHead">
                <span className="ocrPanelTitle">
                  {ocrImage ? '正在识别这张图片…' : '正在识别游戏窗口…'}
                </span>
                <span className="ocrPanelBadge">
                  {ocrImage
                    ? ocrImage.origin === 'clipboard'
                      ? '剪贴板图片'
                      : '拖拽图片'
                    : '游戏窗口'}
                </span>
              </div>
              <div className="ocrScanning">
                只抓游戏窗口矩形，后台静默识别；速记框会暂时透明，不会把自己的界面拍进 OCR。
              </div>
              <div className="ocrPanelFoot">
                <span className="ocrPanelHint">
                  单次轻量预处理，不发网络请求；没有游戏窗口才回退剪贴板 / 全屏并提示。
                </span>
                <div className="ocrPanelActions">
                  <button type="button" className="qe-mini" onClick={closeOcrPanel}>
                    取消识别
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {ocrStep === 'result' ? (
            <>
              <div className="ocrPanelHead">
                <span className="ocrPanelTitle">
                  {candidateProfiles.length > 1
                    ? `识别到 ${candidateProfiles.length} 件物品`
                    : activeProfile
                      ? '已识别 1 件'
                      : '没有认出物品'}
                </span>
                <span className="ocrPanelBadge">{captureLabel(ocrShot)}</span>
                {ocrShot ? (
                  <span className="ocrPanelHint">
                    {ocrShot.engine} · {ocrShot.durationMs}ms
                  </span>
                ) : null}
              </div>

              <div className="ocrCapability">
                <b>{OCR_SCOPE_TITLE}</b>
                <span>{OCR_SCOPE_NOTE}</span>
              </div>

              {ocrShot?.capture === 'fullscreen' ? (
                <div className="ocrError">
                  {ocrShot.warning ?? '没有找到游戏窗口，已退回全屏；结果不会自动回填。'}
                </div>
              ) : null}
              {ocrError ? <div className="ocrError">{ocrError}</div> : null}

              {ocrShot?.preview.dataUrl ? (
                <div className="ocrBody">
                  <img className="ocrThumb" src={ocrShot.preview.dataUrl} alt="OCR 截图预览" />
                  <div className="ocrTextWrap">
                    <label className="ocrTextLabel">图上识别到的文字</label>
                    <div className="ocrRawText">{ocrShot.text.trim() || '（空）'}</div>
                  </div>
                </div>
              ) : null}

              {candidateProfiles.length > 1 ? (
                <>
                  <div className="ocrCandidates">
                    {candidateProfiles.map((profile, index) => (
                      <div className="ocrCandidateRow" key={`${profile.itemKey}-${index}`}>
                        <span className="ocrCandidateName">{profile.displayName}</span>
                        <span className="ocrCandidateMeta">
                          {profile.missing.length === 0
                            ? '属性齐全，可带入'
                            : `还差 ${profile.missing.join(' / ')}`}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="ocrModeChoice">
                    <button
                      className={`btn${ocrMultiMode === 'A' ? ' primary' : ''}`}
                      onClick={() => startQueue(candidateProfiles, 0)}
                    >
                      A 逐件确认
                    </button>
                    <button
                      className={`btn${ocrMultiMode === 'B' ? ' primary' : ''}`}
                      onClick={() => startBatch(candidateProfiles)}
                    >
                      B 批量确认
                    </button>
                  </div>
                  <div className="ocrPanelHint">
                    A：每件单独确认，确认后自动带下一件；B：同屏补成本，逐条写入，不合并流水。
                  </div>
                  <div className="ocrPanelHint">
                    默认方案：{ocrMultiMode === 'A' ? 'A 逐件确认' : 'B 批量确认'} · 可在「设置 → 识别与监控 → 多件识别方案」修改。
                  </div>
                  <div className="ocrPanelFoot">
                    <span className="ocrPanelHint">选择候选后进入确认卡；也可关闭面板继续手填。</span>
                    <div className="ocrPanelActions">
                      <button type="button" className="qe-mini" onClick={closeOcrPanel}>
                        关闭结果
                      </button>
                    </div>
                  </div>
                </>
              ) : activeProfile ? (
                <div className="ocrPanelFoot">
                  <button className="btn primary" onClick={() => startQueue([activeProfile], 0)}>
                    带入确认卡
                  </button>
                  <div className="ocrPanelActions">
                    <button type="button" className="qe-mini" onClick={closeOcrPanel}>
                      关闭结果
                    </button>
                    <button type="button" className="qe-mini" onClick={startOcrShot}>
                      重拍
                    </button>
                  </div>
                </div>
              ) : (
                <div className="ocrPanelFoot">
                  <span className="ocrPanelHint">
                    OCR 原文只用于排查，上方输入框可直接手填；词典候选没有命中时不要硬猜。
                  </span>
                  <div className="ocrPanelActions">
                    <button type="button" className="qe-mini" onClick={closeOcrPanel}>
                      关闭结果
                    </button>
                    <button type="button" className="qe-mini" onClick={startOcrShot}>
                      重拍
                    </button>
                  </div>
                </div>
              )}

              {candidateProfiles.length <= 1 && activeProfile?.missing.length ? (
                <div className="ocrWarns">
                  {activeProfile.missing.map((m) => (
                    <span key={m}>还差：{m}</span>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {phase === 'confirm' && parsed ? (
        <ConfirmCard
          key={`ocr-${ocrQueueIndex}-${parsed.itemKey}`}
          parsed={parsed}
          serverType={serverType}
          saving={saving}
          saveError={saveError}
          onCancel={close}
          onConfirm={handleConfirm}
        />
      ) : null}

      {phase === 'batch' ? (
        <BatchConfirmCard
          rows={batchRows}
          serverType={serverType}
          saving={saving}
          saveError={saveError}
          onCancel={close}
          onConfirm={handleBatchConfirm}
          onRowsChange={setBatchRows}
        />
      ) : null}
    </div>
  )
}
