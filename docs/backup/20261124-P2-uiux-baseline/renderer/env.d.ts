/// <reference types="vite/client" />

import type {
  OcrMatch,
  OcrPreview,
  OcrStartInput,
  OcrStatus,
  OcrWindowInfo
} from '../../shared/ocr'

export type Reminder = {
  id: string
  name: string
  hhmm: string
  days: number[]
  enabled: boolean
  repeat: 'daily' | 'hourly'
  voice?: string
}

export type TradeSide = 'buy' | 'sell'
export type TradeBasis = 'unit' | 'package' | 'unknown'

export type TradeRow = {
  id: number
  side: TradeSide
  itemName: string
  priceBasis: TradeBasis
  unitPrice: number | null
  totalPrice: number | null
  quantity: number | null
  cost: number | null
  feeRate: number | null
  netProfit: number
  channel: string | null
  role: string | null
  raw: string
  createdAt: string
}

export type TradeSummary = {
  buyCount: number
  sellCount: number
  buyCost: number
  sellProfit: number
}

export type OnlineStats = {
  day: string
  total: number
  auto: number
  manual: number
  autoActive: boolean
  manualActive: boolean
  recent: { day: string; ms: number }[]
}

export type PetEvent =
  | { kind: 'reminder'; id: string; name: string; voice?: string; at: string }
  | { kind: 'hourly'; hour: number; at: string }
  | { kind: 'tab'; name: string; at: string }
  | { kind: 'ocr-match'; group: string; phrase: string; line: string; at: number }

export type PetMood = 'cold' | 'thinking' | 'ok' | 'warn'

export interface PetApi {
  getDbStatus(): Promise<{ available: boolean; reason: string }>
  getSetting(key: string): Promise<string | null>
  setSetting(key: string, value: string): Promise<boolean>

  setIgnoreMouse(ignore: boolean): void
  dragStart(): void
  dragMove(): void
  dragEnd(): void
  requestRestore(): void
  isSnapped(): Promise<boolean>
  openSettings(): Promise<boolean>
  isSettingsOpen(): Promise<boolean>
  showMenu(): void
  onSnapChange(
    cb: (snapped: boolean, side: 'left' | 'right' | null, visible: number) => void
  ): void

  listReminders(): Promise<Reminder[]>
  saveReminders(list: Reminder[]): Promise<Reminder[]>
  getTabReminder(): Promise<string>
  setTabReminder(name: string): Promise<boolean>

  getOnlineStats(): Promise<OnlineStats>
  toggleManualOnline(): Promise<{ active: boolean }>
  setGameProcesses(value: string): Promise<boolean>

  addTrade(input: unknown): Promise<{ ok: boolean; id: number }>
  listTrades(): Promise<TradeRow[]>
  todayTradeSummary(): Promise<TradeSummary>

  listOcrWindows(): Promise<OcrWindowInfo[]>
  previewOcrWindow(sourceId: string): Promise<OcrPreview>
  getOcrStatus(): Promise<OcrStatus>
  startOcr(input: OcrStartInput): Promise<OcrStatus>
  stopOcr(): Promise<OcrStatus>
  ocrOnce(input: OcrStartInput): Promise<{
    status: OcrStatus
    preview: OcrPreview
    match: OcrMatch | null
  }>
  onOcrUpdate(cb: (status: OcrStatus) => void): void

  onPetEvent(cb: (payload: PetEvent) => void): void
  onOnlineChanged(cb: (stats: OnlineStats) => void): void
  onSettingsChanged(cb: () => void): void

  /** 速记窗口（P0-D2）：Esc/取消关闭即隐藏，草稿不留痕 */
  quickClose(): void
  quickHideSoft(): void
  quickResize(height: number): void
  quickCard(open: boolean, mood?: 'ok' | 'warn'): void
  onQuickShow(cb: () => void): void
  onQuickReset(cb: () => void): void
  onQuickReshow(cb: () => void): void

  /** 灵宠表情状态机（P0-D3）：解析器 → 表情 / 待确认气泡 */
  setPetMood(mood: PetMood): void
  getPetState(): Promise<{ mood: PetMood; pending: number }>
  onPetMood(cb: (mood: PetMood) => void): void
  onPetPending(cb: (count: number) => void): void
  reportBubbleRect(rect: { x: number; y: number; w: number; h: number } | null): void
  openPendingCard(): void
  getHotkeyStatus(): Promise<HotkeyStatus>
  setHotkey(accelerator: string): Promise<HotkeyStatus>
  probeHotkey(accelerator: string): Promise<HotkeyStatus>
  suspendHotkey(): Promise<boolean>
  resumeHotkey(): Promise<HotkeyStatus>
}

export type HotkeyStatus = {
  accelerator: string
  registered: boolean
  reason: string
}

declare global {
  interface Window {
    petApi: PetApi
  }
}
