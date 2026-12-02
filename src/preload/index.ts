import { contextBridge, ipcRenderer } from 'electron'
import type { LoginResult, WebAuthConfig, WebAuthStatus } from '../shared/webAuth'
import type { SyncRunResult, SyncStats } from '../shared/sync'
import type {
  OnboardingCompleteInput,
  OnboardingCompleteResult,
  OnboardingHotkeyStatus,
  OnboardingState
} from '../shared/onboarding'
import type { UpdateStatus } from '../shared/updates'
import type { ReleaseNotesPayload } from '../shared/releaseNotes'
import type { PetLayout } from '../shared/petLayout'

/** 诊断 API：仅开发环境（未打包）挂出来；生产构建既不注册也不暴露 */
const diagApi =
  process.env.PET_DIAG === '1'
    ? {
        getDiagBounds: (): Promise<unknown> => ipcRenderer.invoke('diag:bounds'),
        diagState: (): Promise<unknown> => ipcRenderer.invoke('diag:state')
      }
    : {}

/** 渲染进程只能通过这些方法碰到主进程，没有通用 invoke */
const petApi = {
  getDbStatus: (): Promise<{ available: boolean; reason: string }> => ipcRenderer.invoke('db:status'),
  getSetting: (key: string): Promise<string | null> => ipcRenderer.invoke('settings:get', key),
  setSetting: (key: string, value: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:set', key, value),

  // Web 账号：密码与 token 都不进渲染层；这里只拿登录状态
  // account 可以是网页版用户名（ceshi）也可以是完整邮箱
  loginWebAccount: (input: { account: string; password: string }): Promise<LoginResult> =>
    ipcRenderer.invoke('auth:login', input),
  getWebAuthStatus: (): Promise<WebAuthStatus> => ipcRenderer.invoke('auth:status'),
  logoutWebAccount: (): Promise<WebAuthStatus> => ipcRenderer.invoke('auth:logout'),
  getWebAuthConfig: (): Promise<WebAuthConfig> => ipcRenderer.invoke('auth:config'),

  // 本地 → staging 同步：token 只在主进程，渲染层只拿统计与结果
  getSyncStats: (): Promise<SyncStats> => ipcRenderer.invoke('sync:stats'),
  syncUnsyncedTrades: (): Promise<SyncRunResult> => ipcRenderer.invoke('sync:run'),

  // P0-D4 发件箱：待同步数字必须来自这里（读本地 outbox 表，不是交易表）
  getOutboxStats: (): Promise<{
    pending: number
    sending: number
    sent: number
    dead: number
    alerted: number
    channelRejected: number
    total: number
  }> => ipcRenderer.invoke('outbox:stats'),
  resetOutboxDead: (): Promise<unknown> => ipcRenderer.invoke('outbox:reset-dead'),
  backfillOutbox: (): Promise<unknown> => ipcRenderer.invoke('outbox:backfill'),
  /** 卡十六：同步开关生效值 + 待发笔数 + 上次成功时间（读 outbox 表实时算） */
  getOutboxSendState: (): Promise<{
    sendEnabled: boolean
    source: 'settings' | 'env' | 'default'
    ok: boolean
    pending: number
    lastSentAt: string | null
  }> => ipcRenderer.invoke('outbox:send-state'),

  // 点击穿透：true = 整窗不吃鼠标
  setIgnoreMouse: (ignore: boolean): void => ipcRenderer.send('pet:set-ignore', ignore),

  dragStart: (): void => ipcRenderer.send('pet:drag-start'),
  dragMove: (): void => ipcRenderer.send('pet:drag-move'),
  dragEnd: (): void => ipcRenderer.send('pet:drag-end'),

  // 贴边隐藏后，光标碰到露出的部分就请求滑回来
  requestRestore: (): void => ipcRenderer.send('pet:restore'),
  isSnapped: (): Promise<boolean> => ipcRenderer.invoke('pet:snap-state'),

  // 悬浮窗停靠位置：left / right，切换即时生效
  getPetSide: (): Promise<'left' | 'right'> => ipcRenderer.invoke('pet:side-get'),
  setPetSide: (side: 'left' | 'right'): Promise<boolean> =>
    ipcRenderer.invoke('pet:side-set', side),
  ...diagApi,

  // 独立设置窗口 + 右键菜单（菜单由主进程弹，穿透状态下也能用）
  openSettings: (): Promise<boolean> => ipcRenderer.invoke('settings:open-window'),
  isSettingsOpen: (): Promise<boolean> => ipcRenderer.invoke('settings:window-open'),
  showMenu: (): void => ipcRenderer.send('pet:menu'),
  onSnapChange: (
    cb: (snapped: boolean, side: 'left' | 'right' | null, visible: number, expanded: boolean) => void
  ): void => {
    ipcRenderer.on(
      'pet:snapped',
      (_e, payload: {
        snapped: boolean
        side: 'left' | 'right' | null
        visible: number
        expanded: boolean
      }) => {
        cb(
          Boolean(payload?.snapped),
          payload?.side ?? null,
          Number(payload?.visible ?? 200),
          Boolean(payload?.expanded)
        )
      }
    )
  },

  // 提醒清单（主进程负责校验和落盘）
  listReminders: (): Promise<unknown> => ipcRenderer.invoke('reminders:list'),
  saveReminders: (list: unknown): Promise<unknown> => ipcRenderer.invoke('reminders:save', list),
  getTabReminder: (): Promise<string> => ipcRenderer.invoke('reminders:tab-get'),
  setTabReminder: (name: string): Promise<boolean> =>
    ipcRenderer.invoke('reminders:tab-set', name),

  // P1 本地账本（纯本地）
  addTrade: (input: unknown): Promise<{ ok: boolean; id: number; queued?: boolean; deduped?: boolean }> =>
    ipcRenderer.invoke('trades:add', input),
  listTrades: (serverType?: string): Promise<unknown> => ipcRenderer.invoke('trades:list', serverType),
  todayTradeSummary: (serverType?: string): Promise<unknown> =>
    ipcRenderer.invoke('trades:today-summary', serverType),
  /** 当前服本地库存（双服隔离）；includeZero=true 连 0 库存历史行一起返回（账本表格用） */
  listInventory: (serverType?: string, includeZero?: boolean): Promise<unknown> =>
    ipcRenderer.invoke('trades:inventory', serverType, includeZero === true),
  /** 卖出前查本地库存：只读，不写库；必须带 serverType */
  checkSellStock: (input: unknown): Promise<unknown> => ipcRenderer.invoke('trades:check-stock', input),

  /**
   * 角色档案（2026-11-27）：真源是云端 user_settings.roles_json，本地只是缓存。
   * 桌面端只做「读 + 追加」，删除/改名/绿通/点卡一律在网页版改。
   */
  listRoles: (serverType?: string): Promise<unknown> => ipcRenderer.invoke('roles:list', serverType),
  addRole: (serverType: string, name: string): Promise<unknown> =>
    ipcRenderer.invoke('roles:add', serverType, name),

  // 在线时长
  getOnlineStats: (): Promise<unknown> => ipcRenderer.invoke('online:stats'),
  toggleManualOnline: (): Promise<{ active: boolean }> =>
    ipcRenderer.invoke('online:manual-toggle'),
  setGameProcesses: (value: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:game-processes-set', value),

  // 听市 OCR：窗口枚举、预览、试识别、监控
  listOcrWindows: (): Promise<unknown> => ipcRenderer.invoke('ocr:list-windows'),
  previewOcrWindow: (sourceId: string): Promise<unknown> =>
    ipcRenderer.invoke('ocr:preview-window', sourceId),
  getOcrStatus: (): Promise<unknown> => ipcRenderer.invoke('ocr:status'),
  startOcr: (input: unknown): Promise<unknown> => ipcRenderer.invoke('ocr:start', input),
  stopOcr: (): Promise<unknown> => ipcRenderer.invoke('ocr:stop'),
  clearOcrSource: (): Promise<unknown> => ipcRenderer.invoke('ocr:clear-source'),
  ocrOnce: (input: unknown): Promise<unknown> => ipcRenderer.invoke('ocr:once', input),
  /** 卡十六：静态图调试配置（未设 YUNYI_OCR_FILE_SOURCE=1 时返回 null） */
  getOcrFileDebugConfig: (): Promise<{
    title: string
    placeholder: string
    button: string
    hint: string
  } | null> => ipcRenderer.invoke('ocr:file-debug-config'),
  runOcrFileDebug: (filePath: string): Promise<unknown> =>
    ipcRenderer.invoke('ocr:file-debug-run', filePath),
  ocrItemShot: (): Promise<unknown> => ipcRenderer.invoke('ocr:item-shot'),
  /** 外部图片（剪贴板 / 拖拽）交给主进程内存暂存，并自动唤出速记框 */
  stageOcrImage: (dataUrl: string, origin: 'clipboard' | 'drag'): Promise<unknown> =>
    ipcRenderer.invoke('ocr:stage-image', dataUrl, origin),
  clearOcrImageStage: (): void => ipcRenderer.send('ocr:clear-stage'),
  onOcrImage: (
    cb: (meta: { preview: string; width: number; height: number; origin: 'clipboard' | 'drag' }) => void
  ): void => {
    ipcRenderer.on(
      'quick:ocr-image',
      (
        _e,
        payload: {
          preview?: string
          width?: number
          height?: number
          origin?: 'clipboard' | 'drag'
        }
      ) =>
        cb({
          preview: String(payload?.preview ?? ''),
          width: Number(payload?.width ?? 0),
          height: Number(payload?.height ?? 0),
          origin: payload?.origin === 'clipboard' ? 'clipboard' : 'drag'
        })
    )
  },
  onOcrUpdate: (cb: (status: unknown) => void): void => {
    ipcRenderer.on('ocr:update', (_e, status: unknown) => cb(status))
  },

  // 到点提醒 / 整点报时 / 在线状态变化
  onPetEvent: (cb: (payload: unknown) => void): void => {
    ipcRenderer.on('pet:event', (_e, payload: unknown) => cb(payload))
  },
  onOnlineChanged: (cb: (stats: unknown) => void): void => {
    ipcRenderer.on('online:changed', (_e, stats: unknown) => cb(stats))
  },
  onSettingsChanged: (cb: () => void): void => {
    ipcRenderer.on('settings:changed', () => cb())
  },

  // 速记（P0-D2）：Esc/取消关闭即隐藏，草稿不留痕
  quickClose: (): void => ipcRenderer.send('quick:close'),
  quickHideSoft: (): void => ipcRenderer.send('quick:hide-soft'),
  quickResize: (height: number): void => ipcRenderer.send('quick:resize', height),
  quickDragStart: (x: number, y: number): void => ipcRenderer.send('quick:drag-start', { x, y }),
  quickDragMove: (x: number, y: number): void => ipcRenderer.send('quick:drag-move', { x, y }),
  quickDragEnd: (): void => ipcRenderer.send('quick:drag-end'),
  quickCard: (open: boolean, mood: 'ok' | 'warn' = 'ok'): void =>
    ipcRenderer.send('quick:card', { open, mood }),

  // 灵宠表情状态机（P0-D3）：解析结果 → 表情
  setPetMood: (mood: 'cold' | 'thinking' | 'ok' | 'warn'): void =>
    ipcRenderer.send('pet:mood-set', mood),
  getPetState: (): Promise<{ mood: string; pending: number }> => ipcRenderer.invoke('pet:state'),
  onPetMood: (cb: (mood: 'cold' | 'thinking' | 'ok' | 'warn') => void): void => {
    ipcRenderer.on('pet:mood', (_e, payload: { mood?: string }) => {
      const m = payload?.mood
      if (m === 'cold' || m === 'thinking' || m === 'ok' || m === 'warn') cb(m)
    })
  },
  onPetPending: (cb: (count: number) => void): void => {
    ipcRenderer.on('pet:pending', (_e, payload: { count?: number }) => cb(Number(payload?.count ?? 0)))
  },
  // 气泡可点：把气泡位置报给主进程，点气泡把卡叫回来
  reportBubbleRect: (rect: { x: number; y: number; w: number; h: number } | null): void =>
    ipcRenderer.send('pet:bubble-rect', rect),
  openPendingCard: (): void => ipcRenderer.send('pet:open-pending'),
  onQuickReshow: (cb: () => void): void => {
    ipcRenderer.on('quick:reshow', () => cb())
  },
  onQuickShow: (cb: () => void): void => {
    ipcRenderer.on('quick:show', () => cb())
  },
  onQuickReset: (cb: () => void): void => {
    ipcRenderer.on('quick:reset', () => cb())
  },
  // 剪贴板带入：主进程识别出"交易喊话"就塞进来，渲染层直接解析
  onQuickPrefill: (cb: (payload: { text: string }) => void): void => {
    ipcRenderer.on('quick:prefill', (_e, payload: { text?: string }) => cb({ text: String(payload?.text ?? '') }))
  },

  /* ---------------- P2 多形象换装 ---------------- */
  getPetSkin: (): Promise<string> => ipcRenderer.invoke('pet:skin-get'),
  setPetSkin: (skinId: string): Promise<{ skinId: string; ok: boolean; reason: string }> =>
    ipcRenderer.invoke('pet:skin-set', skinId),
  listPetSkins: (): Promise<{ skins: { id: string; name: string; tag: string }[]; current: string }> =>
    ipcRenderer.invoke('pet:skin-list'),
  onPetSkin: (cb: (skinId: string) => void): void => {
    ipcRenderer.on('pet:skin', (_e, payload: { skinId?: string }) => cb(String(payload?.skinId ?? '')))
  },

  /** 站姿变体：同一皮肤下的不同全身动作 */
  getPetStand: (): Promise<string> => ipcRenderer.invoke('pet:stand-get'),
  setPetStand: (standId: string): Promise<{ standId: string; ok: boolean; reason: string }> =>
    ipcRenderer.invoke('pet:stand-set', standId),
  onPetStand: (cb: (standId: string) => void): void => {
    ipcRenderer.on('pet:stand', (_e, payload: { standId?: string }) => cb(String(payload?.standId ?? 'default')))
  },

  /* ---------------- 立绘形态与大小（半身 / 全身 · 多档） ---------------- */
  getPetLayout: (): Promise<PetLayout> => ipcRenderer.invoke('pet:layout-get'),
  setPetFrame: (
    frame: 'bust' | 'full'
  ): Promise<{ ok: boolean; layout: PetLayout }> => ipcRenderer.invoke('pet:frame-set', frame),
  setPetScale: (scale: number): Promise<{ ok: boolean; layout: PetLayout }> =>
    ipcRenderer.invoke('pet:scale-set', scale),
  /** 姿态切换（站姿 ⇄ 坐凳子），窗口几何由主进程重排 */
  setPetPose: (pose: 'stand' | 'sit'): Promise<{ ok: boolean; layout: PetLayout }> =>
    ipcRenderer.invoke('pet:pose-set', pose),
  onPetLayout: (cb: (layout: PetLayout) => void): void => {
    ipcRenderer.on('pet:layout', (_e, payload: PetLayout) => cb(payload))
  },

  /* ---------------- P2 今日战报 ---------------- */
  dayReport: (serverType?: string): Promise<unknown> =>
    ipcRenderer.invoke('trades:day-report', serverType),
  openReport: (): Promise<boolean> => ipcRenderer.invoke('report:open'),
  closeReport: (): void => ipcRenderer.send('report:close'),
  /** 战报出图：主进程截图 → 写 PNG 到「图片\云驿灵宠」→ 同时塞剪贴板 */
  exportReport: (): Promise<{ ok: boolean; file?: string; message?: string }> =>
    ipcRenderer.invoke('report:export'),
  onReportTriggered: (cb: () => void): void => {
    ipcRenderer.on('report:refresh', () => cb())
  },

  // 灵宠"滑回屏幕内说句话"的状态（气泡贴着边缘时用）
  onPetPeek: (cb: (on: boolean) => void): void => {
    ipcRenderer.on('pet:peek', (_e, payload: { on?: boolean }) => cb(Boolean(payload?.on)))
  },

  getHotkeyStatus: (): Promise<{ accelerator: string; registered: boolean; reason: string }> =>
    ipcRenderer.invoke('hotkey:status'),
  setHotkey: (
    accelerator: string
  ): Promise<{ accelerator: string; registered: boolean; reason: string }> =>
    ipcRenderer.invoke('hotkey:set', accelerator),
  probeHotkey: (
    accelerator: string
  ): Promise<{ accelerator: string; registered: boolean; reason: string }> =>
    ipcRenderer.invoke('hotkey:probe', accelerator),
  suspendHotkey: (): Promise<boolean> => ipcRenderer.invoke('hotkey:suspend'),
  resumeHotkey: (): Promise<{ accelerator: string; registered: boolean; reason: string }> =>
    ipcRenderer.invoke('hotkey:resume'),

  /* ---------------- P0-D7 首启引导 ---------------- */
  getOnboardingState: (): Promise<OnboardingState> => ipcRenderer.invoke('onboarding:get-state'),
  completeOnboarding: (input: OnboardingCompleteInput): Promise<OnboardingCompleteResult> =>
    ipcRenderer.invoke('onboarding:complete', input),
  openOnboardingWeb: (): Promise<{ ok: boolean; url: string; reason?: string }> =>
    ipcRenderer.invoke('onboarding:open-web'),
  startOnboardingHotkey: (accelerator: string): Promise<OnboardingHotkeyStatus> =>
    ipcRenderer.invoke('onboarding:hotkey-start', accelerator),
  cancelOnboardingHotkey: (): Promise<OnboardingHotkeyStatus> =>
    ipcRenderer.invoke('onboarding:hotkey-cancel'),
  onOnboardingHotkeyResult: (cb: (status: OnboardingHotkeyStatus) => void): (() => void) => {
    const listener = (_event: unknown, payload: OnboardingHotkeyStatus) => cb(payload)
    ipcRenderer.on('onboarding:hotkey-result', listener)
    return () => ipcRenderer.removeListener('onboarding:hotkey-result', listener)
  },

  /** P0-D7 任务 B：导出脱敏诊断日志 ZIP */
  exportDiagnostics: (): Promise<{
    ok: boolean
    canceled?: boolean
    path?: string
    bytes?: number
    reason?: string
  }> => ipcRenderer.invoke('diagnostics:export'),

  /** 版本信息：设置页「关于」用，报问题时也靠它说清是哪个包 */
  getAppInfo: (): Promise<{ version: string; electron: string; platform: string }> =>
    ipcRenderer.invoke('app:info'),

  // 自动更新：渲染层只能检查、安装和订阅状态，不能接触 token 或任意 URL
  getUpdateStatus: (): Promise<UpdateStatus | null> => ipcRenderer.invoke('update:get-status'),
  checkForUpdates: (): Promise<{
    ok: boolean
    available?: boolean
    version?: string
    reason?: string
  }> => ipcRenderer.invoke('update:check'),
  installUpdate: (): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_event: unknown, payload: UpdateStatus) => cb(payload)
    ipcRenderer.on('update:status', listener)
    return () => ipcRenderer.removeListener('update:status', listener)
  },

  // 更新说明：启动时拉取、用户确认后清缓存并更新 last_run_version
  getReleaseNotes: (): Promise<ReleaseNotesPayload | null> =>
    ipcRenderer.invoke('update:get-release-notes'),
  ackReleaseNotes: (version: string): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('update:ack-release-notes', version),
  closeReleaseNotes: (): void => ipcRenderer.send('release-notes:close')
}

contextBridge.exposeInMainWorld('petApi', petApi)

export type PetApi = typeof petApi
