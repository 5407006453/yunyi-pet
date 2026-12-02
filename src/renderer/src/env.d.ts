/// <reference types="vite/client" />

import type {
  OcrItemShotResult,
  OcrMatch,
  OcrPreview,
  OcrStartInput,
  OcrStatus,
  OcrWindowInfo
} from '../../shared/ocr'
import type { ItemAttrs, ItemCategory } from '../../shared/parse/itemAttributes'
import type { StockCheck } from '../../shared/parse/inventoryGuard'
import type { ServerType } from '../../shared/parse/serverType'
import type { RoleOption, RoleOptionGroup } from '../../shared/parse/roles'
import type { PetLayout } from '../../shared/petLayout'
import type { LoginResult, WebAuthConfig, WebAuthStatus } from '../../shared/webAuth'
import type { SyncRunResult, SyncStats, SyncStatus } from '../../shared/sync'
import type {
  OnboardingCompleteInput,
  OnboardingCompleteResult,
  OnboardingHotkeyStatus,
  OnboardingState
} from '../../shared/onboarding'
import type { UpdateStatus } from '../../shared/updates'
import type { ReleaseNotesPayload } from '../../shared/releaseNotes'

export type Reminder = {
  id: string
  name: string
  hhmm: string
  days: number[]
  enabled: boolean
  repeat: 'daily' | 'hourly'
  voice?: string
}

export type TradeSide = 'buy' | 'sell' | 'produce'
export type TradeBasis = 'unit' | 'package' | 'unknown'

export type TradeRow = {
  id: number
  side: TradeSide
  serverType: ServerType
  itemName: string
  itemCategory: ItemCategory
  itemAttrs: ItemAttrs
  itemKey: string
  displayName: string
  priceBasis: TradeBasis
  unitPrice: number | null
  totalPrice: number | null
  quantity: number | null
  cost: number | null
  feeRate: number | null
  netProfit: number
  channel: string | null
  /** 产出渠道：抓鬼/封妖等；买/卖为 null */
  source: string | null
  role: string | null
  raw: string
  createdAt: string
  syncStatus: SyncStatus
}

export type TradeSummary = {
  buyCount: number
  sellCount: number
  produceCount: number
  buyCost: number
  sellProfit: number
}

/** 今日战报（P2）：全部来自本地账本，不联网 */
export type DayReport = {
  day: string
  serverType: ServerType
  buyCount: number
  sellCount: number
  /** 今日产出笔数：只记数量，不计现金流 */
  produceCount: number
  /** 今日买入支出合计（正数） */
  buyTotal: number
  /** 今日卖出成交额合计（未扣成本/手续费） */
  sellTotal: number
  /** 今日卖出净收益（扣成本与手续费后） */
  sellProfit: number
  /** 今日净收益 = 卖出净收益 - 买入支出 */
  net: number
  /** 利润率 = 净收益 / 买入支出（买入为 0 时返回 null，不瞎算） */
  margin: number | null
  topItems: { itemName: string; count: number; amount: number }[]
}

/** 某服库存行：买入池与产出池分开，卖出成本按池结转 */
export type InventoryRow = {
  serverType: ServerType
  itemKey: string
  displayName: string
  quantity: number
  purchaseQty: number
  avgPurchaseCost: number
  purchaseCostTotal: number
  produceQty: number
  avgProduceCost: number
  produceCostTotal: number
  unitCost: number
  /** 成本占用 = 买入池总成本 + 产出池总成本 */
  costOccupied: number
  updatedAt: string
}

/** 形象元信息（换装 UI 用） */
export type PetSkinMeta = {
  id: string
  name: string
  tag: string
  thumbs: string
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
  | {
      kind: 'reminder'
      id: string
      name: string
      voice?: string
      repeat: 'daily' | 'hourly'
      hour: number
      at: string
    }
  | { kind: 'tab'; name: string; at: string }
  | {
      kind: 'ocr-match'
      group: string
      phrase: string
      line: string
      at: number
      scenes?: string[]
      /** 语音提示：地点名 / 场景 id / alert_generic；优先于 scenes[0] */
      voice?: string
      /** 封妖地点模式下合并出的完整地名 */
      locations?: string[]
    }
  | {
      kind: 'sync'
      phase: 'start' | 'done' | 'auto'
      text: string
      ok?: boolean
      at: number
    }

export type PetMood = 'cold' | 'thinking' | 'ok' | 'warn'

export interface PetApi {
  getDbStatus(): Promise<{ available: boolean; reason: string }>
  getSetting(key: string): Promise<string | null>
  setSetting(key: string, value: string): Promise<boolean>

  loginWebAccount(input: { account: string; password: string }): Promise<LoginResult>
  getWebAuthStatus(): Promise<WebAuthStatus>
  logoutWebAccount(): Promise<WebAuthStatus>
  getWebAuthConfig(): Promise<WebAuthConfig>

  setIgnoreMouse(ignore: boolean): void
  dragStart(): void
  dragMove(): void
  dragEnd(): void
  requestRestore(): void
  isSnapped(): Promise<boolean>
  getPetSide(): Promise<'left' | 'right'>
  setPetSide(side: 'left' | 'right'): Promise<boolean>
  openSettings(): Promise<boolean>
  isSettingsOpen(): Promise<boolean>
  showMenu(): void
  onSnapChange(
    cb: (snapped: boolean, side: 'left' | 'right' | null, visible: number, expanded: boolean) => void
  ): void

  listReminders(): Promise<Reminder[]>
  saveReminders(list: Reminder[]): Promise<Reminder[]>
  getTabReminder(): Promise<string>
  setTabReminder(name: string): Promise<boolean>

  getOnlineStats(): Promise<OnlineStats>
  toggleManualOnline(): Promise<{ active: boolean }>
  setGameProcesses(value: string): Promise<boolean>

  addTrade(input: unknown): Promise<{ ok: boolean; id: number; queued?: boolean; deduped?: boolean }>
  listTrades(serverType?: ServerType): Promise<TradeRow[]>
  todayTradeSummary(serverType?: ServerType): Promise<TradeSummary>
  listInventory(serverType?: ServerType, includeZero?: boolean): Promise<InventoryRow[]>
  getSyncStats(): Promise<SyncStats>
  syncUnsyncedTrades(): Promise<SyncRunResult>
  /** 卡十六：同步开关生效值 + 待发笔数 + 上次成功时间（读 outbox 表实时算） */
  getOutboxSendState(): Promise<{
    sendEnabled: boolean
    source: 'settings' | 'env' | 'default'
    ok: boolean
    pending: number
    lastSentAt: string | null
  }>
  /** 卡十六：静态图调试配置；未设 YUNYI_OCR_FILE_SOURCE=1 时为 null（整块不渲染） */
  getOcrFileDebugConfig(): Promise<{
    title: string
    placeholder: string
    button: string
    hint: string
    ariaLabel: string
  } | null>
  runOcrFileDebug(filePath: string): Promise<{
    ok: boolean
    reason?: string
    matched?: boolean
    keyword?: string | null
    group?: string | null
    confidence?: number | null
    textHead?: string
    engine?: string | null
    sourcePath?: string
  }>
  /** P0-D4 发件箱：待同步/已同步/永久失败/需告警 全部读自本地 outbox 表 */
  getOutboxStats(): Promise<{
    pending: number
    sending: number
    sent: number
    dead: number
    alerted: number
    channelRejected: number
    total: number
  }>
  resetOutboxDead(): Promise<{ ok: boolean; reset: number; message?: string }>
  backfillOutbox(): Promise<{ ok: boolean; enqueued: number; failed: number; message?: string }>
  checkSellStock(input: {
    serverType: ServerType
    itemKey: string
    itemName: string
    itemAttrs?: ItemAttrs
    quantity: number | null
  }): Promise<StockCheck>

  /** 角色档案：真源在云端 user_settings.roles_json，本地只是缓存 */
  listRoles(serverType?: ServerType): Promise<{
    roles: RoleOption[]
    /** 下拉分组：当前服在前，另一个服在后（避免切服后无号可选） */
    groups: RoleOptionGroup[]
    /** cloud=云端为准；local=离线/未登录用本地缓存；pushed=云端为空，本地已推上去 */
    source: 'cloud' | 'local' | 'pushed'
    message?: string
  }>
  addRole(
    serverType: ServerType,
    name: string
  ): Promise<{ ok: boolean; roles: RoleOption[]; groups: RoleOptionGroup[]; message?: string }>

  listOcrWindows(): Promise<OcrWindowInfo[]>
  previewOcrWindow(sourceId: string): Promise<OcrPreview>
  getOcrStatus(): Promise<OcrStatus>
  startOcr(input: OcrStartInput): Promise<OcrStatus>
  stopOcr(): Promise<OcrStatus>
  clearOcrSource(): Promise<OcrStatus>
  ocrOnce(input: OcrStartInput): Promise<{
    status: OcrStatus
    preview: OcrPreview
    match: OcrMatch | null
  }>
  /** 物品截图识别：自动抓游戏窗口并 OCR，返回原文、预览与实际捕获来源 */
  ocrItemShot(): Promise<OcrItemShotResult>
  /** 剪贴板 / 拖拽图片交给主进程内存暂存，并唤出速记框来源面板 */
  stageOcrImage(
    dataUrl: string,
    origin: 'clipboard' | 'drag'
  ): Promise<{ ok: boolean; reason?: string; meta?: { preview: string; width: number; height: number } }>
  clearOcrImageStage(): void
  onOcrImage(
    cb: (meta: {
      preview: string
      width: number
      height: number
      origin: 'clipboard' | 'drag'
    }) => void
  ): void
  onOcrUpdate(cb: (status: OcrStatus) => void): void

  onPetEvent(cb: (payload: PetEvent) => void): void
  onOnlineChanged(cb: (stats: OnlineStats) => void): void
  onSettingsChanged(cb: () => void): void

  /** 速记窗口（P0-D2）：Esc/取消关闭即隐藏，草稿不留痕 */
  quickClose(): void
  quickHideSoft(): void
  quickResize(height: number): void
  quickDragStart(x: number, y: number): void
  quickDragMove(x: number, y: number): void
  quickDragEnd(): void
  quickCard(open: boolean, mood?: 'ok' | 'warn'): void
  onQuickShow(cb: () => void): void
  onQuickReset(cb: () => void): void
  onQuickReshow(cb: () => void): void
  /** 剪贴板带入（P2）：主进程识别出交易喊话后塞进来 */
  onQuickPrefill(cb: (payload: { text: string }) => void): void

  /** 多形象换装（P2） */
  getPetSkin(): Promise<string>
  setPetSkin(skinId: string): Promise<{ skinId: string; ok: boolean; reason: string }>
  listPetSkins(): Promise<{ skins: PetSkinMeta[]; current: string }>
  onPetSkin(cb: (skinId: string) => void)

  /** 站姿变体（同一皮肤下的不同全身动作） */
  getPetStand(): Promise<string>
  setPetStand(standId: string): Promise<{ standId: string; ok: boolean; reason: string }>
  onPetStand(cb: (standId: string) => void): void

  /** 立绘形态与大小（半身胸像 / 全身立绘 · 各带尺寸档，即时生效） */
  getPetLayout(): Promise<PetLayout>
  setPetFrame(frame: 'bust' | 'full'): Promise<{ ok: boolean; layout: PetLayout }>
  setPetScale(scale: number): Promise<{ ok: boolean; layout: PetLayout }>
  /** 姿态切换：站姿 ⇄ 坐凳子翘二郎腿（主进程重排窗口几何，不落盘） */
  setPetPose(pose: 'stand' | 'sit'): Promise<{ ok: boolean; layout: PetLayout }>
  onPetLayout(cb: (layout: PetLayout) => void): void

  /** 今日战报（P2） */
  dayReport(serverType?: ServerType): Promise<DayReport>
  openReport(): Promise<boolean>
  closeReport(): void
  /** 战报出图：写 PNG 到 图片\云驿灵宠，并复制到剪贴板 */
  exportReport(): Promise<{ ok: boolean; file?: string; message?: string }>
  onReportTriggered(cb: () => void): void
  onPetPeek(cb: (on: boolean) => void): void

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

  /** P0-D7 首启引导 */
  getOnboardingState(): Promise<OnboardingState>
  completeOnboarding(input: OnboardingCompleteInput): Promise<OnboardingCompleteResult>
  openOnboardingWeb(): Promise<{ ok: boolean; url: string; reason?: string }>
  startOnboardingHotkey(accelerator: string): Promise<OnboardingHotkeyStatus>
  cancelOnboardingHotkey(): Promise<OnboardingHotkeyStatus>
  onOnboardingHotkeyResult(cb: (status: OnboardingHotkeyStatus) => void): () => void
  exportDiagnostics(): Promise<{
    ok: boolean
    canceled?: boolean
    path?: string
    bytes?: number
    reason?: string
  }>

  /** 版本信息：设置页「关于」用 */
  getAppInfo(): Promise<{ version: string; electron: string; platform: string }>

  /** electron-updater 自动更新 */
  getUpdateStatus(): Promise<UpdateStatus | null>
  checkForUpdates(): Promise<{
    ok: boolean
    available?: boolean
    version?: string
    reason?: string
  }>
  installUpdate(): Promise<{ ok: boolean; reason?: string }>
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void

  /** 更新说明窗口 */
  getReleaseNotes(): Promise<ReleaseNotesPayload | null>
  ackReleaseNotes(version: string): Promise<{ ok: boolean; reason?: string }>
  closeReleaseNotes(): void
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
