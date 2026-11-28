import { app, ipcMain } from 'electron'
import {
  getSetting,
  setSetting,
  isAvailable,
  getUnavailableReason,
  addTrade,
  listTrades,
  todaySummary,
  computeNetProfit,
  type TradeInput,
  type TradeSide,
  type TradeBasis
} from './store/wasmSqlite'
import {
  setIgnoreMouse,
  beginDrag,
  dragMove,
  endDrag,
  restoreFromSnap,
  isSnapped,
  popupPetMenu,
  setBubbleRect
} from './window'
import { setMood, setCard, getCardMood, getPetState } from './petLink'
import { openSettingsWindow, isSettingsWindowOpen, notifySettingsChanged } from './settingsWindow'
import { loadReminders, saveReminders, getTabReminder, setTabReminder } from './reminders'
import { getOnlineStats, manualToggle, setGameProcesses } from './online'
import {
  getOcrStatus,
  listOcrWindows,
  ocrOnce,
  previewOcrWindow,
  startOcrMonitor,
  stopOcrMonitor
} from './ocr'
import type { OcrStartInput } from '../shared/ocr'
import { hideQuickEntry, setQuickEntryHeight, toggleQuickEntry, showQuickEntry } from './quickEntryWindow'
import { getHotkeyStatus, setHotkey, probeHotkey, suspendHotkey, resumeHotkey } from './hotkey'

/** 最小 IPC 白名单，不做万能转发 */
export function registerIpc(): void {
  ipcMain.handle('db:status', () => ({
    available: isAvailable(),
    reason: getUnavailableReason()
  }))

  ipcMain.handle('settings:get', (_event, key: unknown) => {
    if (typeof key !== 'string' || key.length === 0 || key.length > 128) return null
    return getSetting(key)
  })

  ipcMain.handle('settings:set', (_event, key: unknown, value: unknown) => {
    if (typeof key !== 'string' || key.length === 0 || key.length > 128) return false
    if (typeof value !== 'string' || value.length > 4096) return false
    setSetting(key, value)
    return true
  })

  // 点击穿透：渲染层算出光标是否落在小驿身上，主进程据此开关穿透
  ipcMain.on('pet:set-ignore', (_event, ignore: unknown) => {
    setIgnoreMouse(Boolean(ignore))
  })

  ipcMain.on('pet:drag-start', () => {
    beginDrag()
  })

  ipcMain.on('pet:drag-move', () => {
    dragMove()
  })

  ipcMain.on('pet:drag-end', () => {
    endDrag()
  })

  ipcMain.on('pet:restore', () => {
    restoreFromSnap()
  })

  ipcMain.handle('pet:snap-state', () => isSnapped())

  /* ---------------- 设置窗口 / 右键菜单 ---------------- */
  ipcMain.handle('settings:open-window', () => {
    openSettingsWindow()
    return true
  })

  ipcMain.handle('settings:window-open', () => isSettingsWindowOpen())

  ipcMain.on('pet:menu', () => {
    const stats = getOnlineStats()
    popupPetMenu({
      manualActive: stats.manualActive,
      onSettings: () => openSettingsWindow(),
      onManualToggle: () => {
        manualToggle()
      },
      onQuit: () => {
        app.isQuitting = true
        app.quit()
      }
    })
  })

  /* ---------------- 提醒 ---------------- */
  ipcMain.handle('reminders:list', () => loadReminders())

  ipcMain.handle('reminders:save', (_event, list: unknown) => {
    const saved = saveReminders(list)
    return saved
  })

  ipcMain.handle('reminders:tab-get', () => getTabReminder())
  ipcMain.handle('reminders:tab-set', (_event, name: unknown) => {
    if (typeof name !== 'string') return false
    setTabReminder(name)
    return true
  })

  /* ---------------- 在线时长 ---------------- */
  ipcMain.handle('online:stats', () => getOnlineStats())
  ipcMain.handle('online:manual-toggle', () => manualToggle())

  ipcMain.handle('settings:game-processes-set', (_event, value: unknown) => {
    if (typeof value !== 'string' || value.length > 200) return false
    setGameProcesses(value)
    return true
  })

  /* ---------------- P1 本地账本（纯本地，不发网络、不碰云端） ---------------- */
  ipcMain.handle('trades:add', (_event, value: unknown) => {
    const input = cleanTradeInput(value)
    if (!input) throw new Error('入账参数无效')
    const id = addTrade(input)
    if (id === null) throw new Error('本地库不可用，未入账')
    // 入账成功：通知设置页刷新今日流水（若已打开）
    notifySettingsChanged()
    return { ok: true, id }
  })

  ipcMain.handle('trades:list', () => listTrades())

  ipcMain.handle('trades:today-summary', () => todaySummary())

  /* ---------------- 听市 OCR ---------------- */
  ipcMain.handle('ocr:list-windows', () => listOcrWindows())

  ipcMain.handle('ocr:preview-window', (_event, sourceId: unknown) => {
    if (typeof sourceId !== 'string' || sourceId.length === 0 || sourceId.length > 200) {
      throw new Error('窗口 ID 无效')
    }
    return previewOcrWindow(sourceId)
  })

  ipcMain.handle('ocr:status', () => getOcrStatus())

  ipcMain.handle('ocr:start', (_event, value: unknown) => startOcrMonitor(cleanOcrInput(value)))
  ipcMain.handle('ocr:stop', () => stopOcrMonitor())
  ipcMain.handle('ocr:once', (_event, value: unknown) => ocrOnce(cleanOcrInput(value)))

  /* ---------------- 速记（P0-D2 热键 / P0-D3 确认卡） ---------------- */
  // 关闭即无痕：只隐藏窗口 + 通知渲染层复位，不留下任何草稿
  ipcMain.on('quick:close', () => hideQuickEntry())

  // Esc 收起但留卡（气泡挂"X 笔待确认"，点气泡还能打开）
  ipcMain.on('quick:hide-soft', () => hideQuickEntry(true))

  // 解析出确认卡后窗口要长高；回到输入态再缩回去
  ipcMain.on('quick:resize', (_event, height: unknown) => {
    const n = Number(height)
    if (Number.isFinite(n)) setQuickEntryHeight(n)
  })

  /* ---------------- 灵宠表情 × 解析器（P0-D3 联动） ---------------- */
  // 解的快记框把心情推给主进程，主进程再转给小驿窗口
  ipcMain.on('pet:mood-set', (_event, mood: unknown) => {
    if (mood === 'cold' || mood === 'thinking' || mood === 'ok' || mood === 'warn') setMood(mood)
  })

  // 确认卡出现/消失：决定"还有几笔没处理"；卡处理掉就回待机·冷酷
  ipcMain.on('quick:card', (_event, payload: unknown) => {
    const p = (payload ?? {}) as { open?: unknown; mood?: unknown }
    const open = Boolean(p.open)
    setCard(open ? (p.mood === 'warn' ? 'warn' : 'ok') : null)
    if (!open) setMood('cold')
  })

  // 渲染层报气泡在窗口里的位置（主进程据此把气泡算进可点击区域）
  ipcMain.on('pet:bubble-rect', (_event, rect: unknown) => {
    if (!rect) {
      setBubbleRect(null)
      return
    }
    const r = rect as { x?: unknown; y?: unknown; w?: unknown; h?: unknown }
    const nums = [r.x, r.y, r.w, r.h].map((n) => Number(n))
    if (nums.some((n) => !Number.isFinite(n))) {
      setBubbleRect(null)
      return
    }
    if (nums[2] <= 0 || nums[3] <= 0) {
      setBubbleRect(null)
      return
    }
    setBubbleRect({ x: nums[0], y: nums[1], w: nums[2], h: nums[3] })
  })

  // 点气泡 → 把那张没处理的确认卡原样叫回来
  ipcMain.on('pet:open-pending', () => {
    if (!getCardMood()) return
    showQuickEntry(true)
  })

  ipcMain.handle('pet:state', () => getPetState())

  ipcMain.handle('hotkey:status', () => getHotkeyStatus())

  ipcMain.handle('hotkey:set', (_event, accelerator: unknown) => {
    if (typeof accelerator !== 'string' || accelerator.length === 0 || accelerator.length > 40) {
      return getHotkeyStatus()
    }
    return setHotkey(accelerator, () => toggleQuickEntry())
  })

  // 试按：只回答"能不能用"，不动正在生效的热键
  ipcMain.handle('hotkey:probe', (_event, accelerator: unknown) => {
    if (typeof accelerator !== 'string' || accelerator.length === 0 || accelerator.length > 40) {
      return { accelerator: '', registered: false, reason: '格式不对' }
    }
    return probeHotkey(accelerator)
  })

  // 录制期间让路 / 录完恢复
  ipcMain.handle('hotkey:suspend', () => {
    suspendHotkey()
    return true
  })

  ipcMain.handle('hotkey:resume', () => resumeHotkey(() => toggleQuickEntry()))
}

/** 账本入账入参清洗：类型 / 范围 / 长度逐字段校验，非法直接拒绝，不做万能转发 */
function cleanTradeInput(value: unknown): TradeInput | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>

  const side = v.side
  if (side !== 'buy' && side !== 'sell') return null

  const itemName = typeof v.itemName === 'string' ? v.itemName.trim() : ''
  if (!itemName || itemName.length > 120) return null

  const basis = v.priceBasis
  if (basis !== 'unit' && basis !== 'package' && basis !== 'unknown') return null

  const num = (x: unknown): number | null => {
    const n = Number(x)
    return Number.isFinite(n) ? n : null
  }
  const unitPrice = num(v.unitPrice)
  const totalPrice = num(v.totalPrice)
  const quantity = num(v.quantity)
  const cost = side === 'sell' ? num(v.cost) : null
  const feeRate = side === 'sell' ? num(v.feeRate) : null
  const channel = typeof v.channel === 'string' && v.channel.trim() ? v.channel.trim().slice(0, 40) : null
  const role = typeof v.role === 'string' && v.role.trim() ? v.role.trim().slice(0, 40) : null
  const raw = typeof v.raw === 'string' ? v.raw.trim().slice(0, 1000) : ''
  if (!raw) return null

  const netProfit = computeNetProfit(side as TradeSide, totalPrice, cost, feeRate)

  return {
    side: side as TradeSide,
    itemName,
    priceBasis: basis as TradeBasis,
    unitPrice,
    totalPrice,
    quantity,
    cost,
    feeRate,
    netProfit,
    channel,
    role,
    raw
  }
}

function cleanOcrInput(value: unknown): OcrStartInput {
  if (!value || typeof value !== 'object') throw new Error('OCR 参数无效')
  const v = value as Partial<OcrStartInput>
  if (typeof v.sourceId !== 'string' || v.sourceId.length === 0 || v.sourceId.length > 200) {
    throw new Error('请先选择一个游戏窗口')
  }
  if (typeof v.sourceName !== 'string' || v.sourceName.length > 200) {
    throw new Error('窗口名称无效')
  }
  if (typeof v.groupsText !== 'string' || v.groupsText.trim().length === 0) {
    throw new Error('关键词组不能为空')
  }
  if (!v.region || typeof v.region !== 'object') throw new Error('请先框选聊天窗口区域')

  const region = v.region as { x?: unknown; y?: unknown; w?: unknown; h?: unknown }
  const nums = [region.x, region.y, region.w, region.h].map((n) => Number(n))
  if (nums.some((n) => !Number.isFinite(n))) throw new Error('框选区域无效')

  return {
    sourceId: v.sourceId,
    sourceName: v.sourceName,
    region: {
      x: nums[0],
      y: nums[1],
      w: nums[2],
      h: nums[3]
    },
    groupsText: v.groupsText.slice(0, 4096),
    intervalMs: Number(v.intervalMs) || 1500
  }
}
