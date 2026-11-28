import { contextBridge, ipcRenderer } from 'electron'

/** 渲染进程只能通过这些方法碰到主进程，没有通用 invoke */
const petApi = {
  getDbStatus: (): Promise<{ available: boolean; reason: string }> => ipcRenderer.invoke('db:status'),
  getSetting: (key: string): Promise<string | null> => ipcRenderer.invoke('settings:get', key),
  setSetting: (key: string, value: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:set', key, value),

  // 点击穿透：true = 整窗不吃鼠标
  setIgnoreMouse: (ignore: boolean): void => ipcRenderer.send('pet:set-ignore', ignore),

  dragStart: (): void => ipcRenderer.send('pet:drag-start'),
  dragMove: (): void => ipcRenderer.send('pet:drag-move'),
  dragEnd: (): void => ipcRenderer.send('pet:drag-end'),

  // 贴边隐藏后，光标碰到露出的部分就请求滑回来
  requestRestore: (): void => ipcRenderer.send('pet:restore'),
  isSnapped: (): Promise<boolean> => ipcRenderer.invoke('pet:snap-state'),

  // 独立设置窗口 + 右键菜单（菜单由主进程弹，穿透状态下也能用）
  openSettings: (): Promise<boolean> => ipcRenderer.invoke('settings:open-window'),
  isSettingsOpen: (): Promise<boolean> => ipcRenderer.invoke('settings:window-open'),
  showMenu: (): void => ipcRenderer.send('pet:menu'),
  onSnapChange: (
    cb: (snapped: boolean, side: 'left' | 'right' | null, visible: number) => void
  ): void => {
    ipcRenderer.on(
      'pet:snapped',
      (_e, payload: { snapped: boolean; side: 'left' | 'right' | null; visible: number }) => {
        cb(Boolean(payload?.snapped), payload?.side ?? null, Number(payload?.visible ?? 200))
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
  addTrade: (input: unknown): Promise<{ ok: boolean; id: number }> =>
    ipcRenderer.invoke('trades:add', input),
  listTrades: (): Promise<unknown> => ipcRenderer.invoke('trades:list'),
  todayTradeSummary: (): Promise<unknown> => ipcRenderer.invoke('trades:today-summary'),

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
  ocrOnce: (input: unknown): Promise<unknown> => ipcRenderer.invoke('ocr:once', input),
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
    ipcRenderer.invoke('hotkey:resume')
}

contextBridge.exposeInMainWorld('petApi', petApi)

export type PetApi = typeof petApi
