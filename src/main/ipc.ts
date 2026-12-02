import { app, clipboard, ClipboardItem, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import {
  getSetting,
  setSetting,
  isAvailable,
  getUnavailableReason,
  addTrade,
  listTrades,
  todaySummary,
  dayReport,
  listInventory,
  computeNetProfit,
  checkSellStock,
  resetOutboxDead,
  backfillOutbox,
  getOutboxSendSnapshot,
  type TradeInput,
  type TradeSide,
  type TradeBasis
} from './store/wasmSqlite'
import {
  profileItem,
  requiredAttrKeys,
  type ItemAttrs
} from '../shared/parse/itemAttributes'
import type { ServerType } from '../shared/parse/serverType'
import { isServerType, normalizeServerType } from '../shared/parse/serverType'
import type { StockCheckInput } from '../shared/parse/inventoryGuard'
import {
  setIgnoreMouse,
  beginDrag,
  dragMove,
  endDrag,
  restoreFromSnap,
  isSnapped,
  popupPetMenu,
  setBubbleRect,
  getPreferredSide,
  setPreferredSide,
  getSkinId,
  setPetSkin,
  getStandId,
  setPetStand,
  getPetLayout,
  setPetFrame,
  setPetScale,
  setPetPose,
  getPetWindow,
  diagState
} from './window'
import { getQuickEntryWindow } from './quickEntryWindow'
import { openReportWindow, closeReportWindow, getReportWindow } from './reportWindow'
import { setMood, setCard, getCardMood, getPetState } from './petLink'
import { openSettingsWindow, isSettingsWindowOpen, notifySettingsChanged } from './settingsWindow'
import { completeOnboardingWindow, getOnboardingWindow } from './onboardingWindow'
import { readOnboardingState, saveOnboardingState } from './onboarding'
import type { OnboardingCompleteInput } from '../shared/onboarding'
import { exportDiagnosticBundle } from './diagnostics'
import { installIpcDbGuard } from './dbGuard'
import { loadReminders, saveReminders, getTabReminder, setTabReminder } from './reminders'
import { getOnlineStats, manualToggle, setGameProcesses } from './online'
import {
  getOcrStatus,
  listOcrWindows,
  ocrItemShot,
  ocrOnce,
  previewOcrWindow,
  startOcrMonitor,
  stopOcrMonitor,
  clearOcrSource
} from './ocr'
import type { OcrStartInput } from '../shared/ocr'
import {
  hideQuickEntry,
  setQuickEntryHeight,
  toggleQuickEntry,
  showQuickEntry,
  showQuickEntryWithStagedImage,
  repositionQuickEntry,
  beginQuickDrag,
  moveQuickDrag,
  endQuickDrag
} from './quickEntryWindow'
import {
  clearStagedOcrImage,
  stageImageDataUrl,
  type OcrImageOrigin
} from './ocrImageStage'
import { markClipboardImageAsSelf } from './clipboardOcr'
import {
  getHotkeyStatus,
  setHotkey,
  probeHotkey,
  suspendHotkey,
  resumeHotkey,
  beginHotkeyTest,
  cancelHotkeyTest
} from './hotkey'
import {
  loginWebAccount,
  logoutWebAccount,
  getWebAuthStatus,
  getWebAuthConfig
} from './auth'
import { getLocalOutboxStats, getLocalSyncStats, syncUnsyncedTrades } from './sync/syncService'
import { getSendSwitch, kickOutboxTick } from './sync/outboxScheduler'
import { SEND_SWITCH_KEY } from './sync/sendSwitch'
import { SETTING_PET_ACTIONS, SETTING_PET_SIT } from '../shared/petAction'
import { PET_SKINS, PET_STANDS, type PetSkinId, type PetStandId } from '../shared/petConfig'
import { addRole, getRolesCacheSummary, loadRoles } from './sync/roles'
import { getOcrFileDebugConfig, runOcrFileDebug } from './ocrDebug'
import { checkForUpdatesWithFeedback } from './updater'

/**
 * 三层防双击 · 第 2 层（IPC 层一次性令牌）
 *
 * 渲染层 useRef 是同步锁，但 React 状态更新是异步的，极端连击仍可能穿透；
 * 这里用"确认卡打开时生成的 draftToken"做一次性凭证：
 * 同一个 token 第二次进来，直接返回第一笔的 id，**不新建任何行**。
 * 30 秒后过期（超过 30 秒还没关的卡，用户是真的想记第二笔）。
 */
const DRAFT_TOKEN_TTL_MS = 30_000
const draftTokens = new Map<string, { id: number; at: number }>()

function hitDraftToken(token: string): number | null {
  const now = Date.now()
  for (const [k, v] of draftTokens) {
    if (now - v.at > DRAFT_TOKEN_TTL_MS) draftTokens.delete(k)
  }
  const hit = draftTokens.get(token)
  return hit && now - hit.at <= DRAFT_TOKEN_TTL_MS ? hit.id : null
}

function rememberDraftToken(token: string, id: number): void {
  if (!token) return
  draftTokens.set(token, { id, at: Date.now() })
}

/** 最小 IPC 白名单，不做万能转发 */
export function registerIpc(): void {
  installIpcDbGuard()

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
    // 同步开关 / 称呼 / 语音 / 气泡字号改完立刻让各渲染窗重算，不需要重启。
    if (
      key === SEND_SWITCH_KEY ||
      key === 'pet_user_title' ||
      key === 'voice_enabled' ||
      key === 'voice_volume' ||
      key === 'ocr_bubble_font_size' ||
      key === SETTING_PET_ACTIONS ||
      key === SETTING_PET_SIT
    ) {
      notifySettingsChanged()
    }
    return true
  })

  /* ---------------- Web 账号（staging 安全登录，token 不出主进程） ---------------- */
  ipcMain.handle('auth:login', async (_event, payload: unknown) => {
    const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    // account 兼容旧字段 email：老版渲染层还在传 email
    return loginWebAccount(obj.account ?? obj.email, obj.password)
  })

  ipcMain.handle('auth:status', () => getWebAuthStatus())

  ipcMain.handle('auth:logout', () => logoutWebAccount())

  ipcMain.handle('auth:config', () => getWebAuthConfig())

  /* ---------------- 本地 → staging 云端同步（token 只在主进程） ---------------- */
  ipcMain.handle('sync:stats', () => getLocalSyncStats())

  ipcMain.handle('sync:run', async () => {
    // P0-D4：这里不再直接发网，只跑一轮本地 outbox 扫描（受 NETWORK_SEND_ENABLED 约束）
    const result = await syncUnsyncedTrades('manual')
    notifySettingsChanged()
    return result
  })

  /* ---------------- P0-D4 发件箱 ---------------- */
  ipcMain.handle('outbox:stats', () => getLocalOutboxStats())

  // 卡十六：设置页同步卡片的实时状态（开关生效值 + 待发笔数 + 上次成功时间）
  ipcMain.handle('outbox:send-state', () => {
    const sw = getSendSwitch()
    const snap = getOutboxSendSnapshot()
    return {
      sendEnabled: sw.sendEnabled,
      source: sw.source,
      ok: snap.ok,
      pending: snap.pending,
      lastSentAt: snap.lastSentAt
    }
  })

  ipcMain.handle('outbox:reset-dead', () => {
    const result = resetOutboxDead()
    if (result.ok && result.reset > 0) {
      notifySettingsChanged()
      kickOutboxTick()
    }
    return result
  })

  ipcMain.handle('outbox:backfill', async () => {
    // 回填的是账本快照，未登录也照搬；登录身份只是先记进快照，不阻断
    const auth = await getWebAuthStatus()
    const result = backfillOutbox(auth.userId ?? null)
    if (result.ok && result.enqueued > 0) {
      notifySettingsChanged()
      kickOutboxTick()
    }
    return result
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

  /* ---------------- P0-D7 首启引导 ---------------- */
  ipcMain.handle('onboarding:get-state', () => readOnboardingState())

  ipcMain.handle('onboarding:open-web', async () => {
    const url = 'https://myzxqy.net/'
    try {
      await shell.openExternal(url)
      return { ok: true, url }
    } catch (err) {
      return { ok: false, url, reason: (err as Error)?.message ?? String(err) }
    }
  })

  ipcMain.handle('onboarding:complete', (_event, payload: unknown) => {
    const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const hotkeyRaw =
      obj.hotkey && typeof obj.hotkey === 'object' ? (obj.hotkey as Record<string, unknown>) : null
    const input: OnboardingCompleteInput = {
      privacyAcceptedAt:
        typeof obj.privacyAcceptedAt === 'string' && obj.privacyAcceptedAt
          ? obj.privacyAcceptedAt
          : new Date().toISOString(),
      loginSkipped: Boolean(obj.loginSkipped),
      hotkey: {
        accelerator:
          typeof hotkeyRaw?.accelerator === 'string'
            ? hotkeyRaw.accelerator.slice(0, 40)
            : 'Ctrl+Alt+M',
        testedAt:
          typeof hotkeyRaw?.testedAt === 'string' && hotkeyRaw.testedAt
            ? hotkeyRaw.testedAt
            : new Date().toISOString(),
        registered: Boolean(hotkeyRaw?.registered),
        skipped: Boolean(hotkeyRaw?.skipped)
      }
    }
    // 即使渲染层异常未走取消按钮，完成引导时也不能遗留一次性全局热键测试。
    cancelHotkeyTest()
    const result = saveOnboardingState(input)
    completeOnboardingWindow()
    return result
  })

  ipcMain.handle('onboarding:hotkey-start', (_event, accelerator: unknown) => {
    if (typeof accelerator !== 'string' || accelerator.length === 0 || accelerator.length > 40) {
      return { accelerator: '', registered: false, reason: '热键格式不对' }
    }
    return beginHotkeyTest(accelerator, (status) => {
      const win = getOnboardingWindow()
      if (win && !win.isDestroyed()) win.webContents.send('onboarding:hotkey-result', status)
    })
  })

  ipcMain.handle('onboarding:hotkey-cancel', () => {
    cancelHotkeyTest()
    return resumeHotkey(() => toggleQuickEntry())
  })

  ipcMain.on('pet:menu', () => {
    const stats = getOnlineStats()
    popupPetMenu({
      manualActive: stats.manualActive,
      onSettings: () => openSettingsWindow(),
      onReport: () => openReportWindow(),
      onCheckUpdate: () => {
        void checkForUpdatesWithFeedback().catch((error) => {
          console.error('[updater] pet menu check failed:', error)
        })
      },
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
  ipcMain.handle('trades:add', async (_event, value: unknown) => {
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const token = typeof raw.draftToken === 'string' ? raw.draftToken.trim().slice(0, 64) : ''

    // 第 2 层防重：同一次确认卡的重复提交 → 直接返回第一笔，不新建行
    if (token) {
      const hit = hitDraftToken(token)
      if (hit !== null) return { ok: true, id: hit, deduped: true, queued: true }
    }

    const cleaned = cleanTradeInput(value)
    if (!cleaned.ok) throw new Error(`入账参数无效：${cleaned.reason}`)
    const input = cleaned.input

    // 只有登录态才生成可同步 payload；未登录照旧本地入账，但不进发件箱
    const auth = await getWebAuthStatus()
    const userId = auth.loggedIn && auth.userId ? auth.userId : null

    const result = addTrade(input, {
      userId,
      draftToken: token || null,
      // 补录：界面上填的是「这笔账是哪天的」，主进程不校验格式（解析不出就当现在），
      // 但界面上必须先自己校验一次，别把 2 月 30 日这种日期带到库里。
      occurredAt: typeof raw.occurredAt === 'string' ? raw.occurredAt : null
    })
    if (!result.ok) throw new Error(result.message)

    if (token) rememberDraftToken(token, result.id)
    // 入账成功：通知设置页刷新今日流水（若已打开）
    notifySettingsChanged()
    // P0-D4：只催一次本地扫描，全程不联网（旧版 scheduleAutoSync 的 3 秒直连已摘除）
    if (result.queued) kickOutboxTick()
    return { ok: true, id: result.id, queued: result.queued, deduped: false }
  })

  ipcMain.handle('trades:check-stock', (_event, value: unknown) => {
    const input = cleanStockCheckInput(value)
    if (!input) throw new Error('库存校验参数无效：品名/属性/数量必须完整')
    return checkSellStock(input)
  })

  // 角色档案（2026-11-27）：下拉列表的真源是云端 user_settings.roles_json，
  // 本地只做缓存。桌面端只读 + 追加，删除/改名等一律在网页版改。
  ipcMain.handle('roles:list', (_event, server: unknown) => loadRoles(cleanServer(server)))

  ipcMain.handle('roles:add', (_event, server: unknown, name: unknown) =>
    addRole(cleanServer(server), name)
  )

  ipcMain.handle('roles:cache-summary', () => getRolesCacheSummary())

  ipcMain.handle('trades:list', (_event, server: unknown) => listTrades(cleanServer(server)))

  ipcMain.handle('trades:today-summary', (_event, server: unknown) =>
    todaySummary(cleanServer(server))
  )

  // includeZero：账本表格要展示 quantity<=0 的历史行；默认 false 保持旧行为
  ipcMain.handle('trades:inventory', (_event, server: unknown, includeZero: unknown) =>
    listInventory(cleanServer(server), includeZero === true)
  )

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
  ipcMain.handle('ocr:clear-source', () => clearOcrSource())
  ipcMain.handle('ocr:once', (_event, value: unknown) => ocrOnce(cleanOcrInput(value)))

  // 卡十六：静态图识别调试（仅 YUNYI_OCR_FILE_SOURCE=1 时有内容；否则返回 null / 拒绝）
  ipcMain.handle('ocr:file-debug-config', () => getOcrFileDebugConfig())
  ipcMain.handle('ocr:file-debug-run', (_event, filePath: unknown) => runOcrFileDebug(filePath))
  // 物品截图识别：截当前游戏窗口，后台 OCR；不再要求先选背包/仓库
  ipcMain.handle('ocr:item-shot', () => ocrItemShot())

  /**
   * 外部图片（剪贴板 / 拖拽）暂存入口。
   * 只允许灵宠窗口或速记框调用；图片留在主进程内存，不写磁盘。
   */
  ipcMain.handle('ocr:stage-image', async (event, dataUrl: unknown, origin: unknown) => {
    const fromQuick = getQuickEntryWindow()?.webContents === event.sender
    const fromPet = getPetWindow()?.webContents === event.sender
    if (!fromQuick && !fromPet) return { ok: false, reason: '非法来源窗口' }
    if (origin !== 'clipboard' && origin !== 'drag') return { ok: false, reason: '未知图片来源' }
    if (typeof dataUrl !== 'string') return { ok: false, reason: '图片数据为空' }

    const meta = await stageImageDataUrl(dataUrl, origin as OcrImageOrigin)
    if ('error' in meta) return { ok: false, reason: meta.error }
    showQuickEntryWithStagedImage(meta)
    return { ok: true, meta }
  })

  ipcMain.on('ocr:clear-stage', (event) => {
    const fromQuick = getQuickEntryWindow()?.webContents === event.sender
    const fromPet = getPetWindow()?.webContents === event.sender
    if (!fromQuick && !fromPet) return
    clearStagedOcrImage()
  })

  /* ---------------- 速记（P0-D2 热键 / P0-D3 确认卡） ---------------- */
  // 手动拖动兜底（透明无边框窗 app-region 失效时仍能拖）
  ipcMain.on('quick:drag-start', (event, payload: unknown) => {
    if (getQuickEntryWindow()?.webContents !== event.sender) return
    const p = (payload ?? {}) as { x?: unknown; y?: unknown }
    beginQuickDrag(Number(p.x), Number(p.y))
  })
  ipcMain.on('quick:drag-move', (event, payload: unknown) => {
    if (getQuickEntryWindow()?.webContents !== event.sender) return
    const p = (payload ?? {}) as { x?: unknown; y?: unknown }
    moveQuickDrag(Number(p.x), Number(p.y))
  })
  ipcMain.on('quick:drag-end', (event) => {
    if (getQuickEntryWindow()?.webContents !== event.sender) return
    endQuickDrag()
  })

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

  // 诊断 IPC 只在开发环境注册；打包后不暴露任何窗口内部信息
  if (!app.isPackaged) {
    ipcMain.handle('diag:state', () => diagState())

    // 诊断用：只读返回两窗当前 bounds 与可见性（验收左侧负坐标复测）
    ipcMain.handle('diag:bounds', () => {
      const pet = getPetWindow()
      const quick = getQuickEntryWindow()
      const pack = (w: Electron.BrowserWindow | null) =>
        w && !w.isDestroyed()
          ? {
              ...w.getBounds(),
              visible: w.isVisible(),
              minimized: w.isMinimized(),
              focused: w.isFocused(),
              opacity: Math.round(w.getOpacity() * 100) / 100,
            }
          : null
      return { pet: pack(pet), quick: pack(quick) }
    })
  }

  /* ---------------- 悬浮窗停靠位置（左 / 右，即时生效） ---------------- */
  ipcMain.handle('pet:side-get', () => getPreferredSide())

  ipcMain.handle('pet:side-set', (_event, side: unknown) => {
    if (side !== 'left' && side !== 'right') return false
    setPreferredSide(side)
    repositionQuickEntry()
    notifySettingsChanged()
    return true
  })

  /* ---------------- 多形象换装（P2） ---------------- */
  ipcMain.handle('pet:skin-get', () => getSkinId())

  ipcMain.handle('pet:skin-list', () => ({
    skins: [
      { id: 'xiaoyi', name: '小驿', tag: '白发机能猫娘 · 原画 1536' },
      { id: 'heisi', name: '黑丝ver', tag: '黑丝过膝袜 · 同款机能外套' },
      { id: 'otter', name: '水獭娘', tag: 'Q 版四头身 · 新皮肤验证' }
    ],
    current: getSkinId()
  }))

  ipcMain.handle('pet:skin-set', (_event, raw: unknown) => {
    const id = typeof raw === 'string' ? raw : ''
    // 合法 id 一律以 shared 的白名单为准，别在这里另抄一份（加皮肤会漏掉）
    if (!(PET_SKINS as readonly string[]).includes(id)) {
      return { skinId: getSkinId(), ok: false, reason: '未知形象 id' }
    }
    setPetSkin(id as PetSkinId)
    notifySettingsChanged()
    return { skinId: id, ok: true, reason: `已切换为 ${id}，即时生效` }
  })

  /* ---------------- 站姿变体切换 ---------------- */
  ipcMain.handle('pet:stand-get', () => getStandId())

  ipcMain.handle('pet:stand-set', (_event, raw: unknown) => {
    const id = typeof raw === 'string' ? raw : ''
    if (!(PET_STANDS as readonly string[]).includes(id)) {
      return { standId: getStandId(), ok: false, reason: '未知站姿 id' }
    }
    setPetStand(id as PetStandId)
    notifySettingsChanged()
    return { standId: id, ok: true, reason: `已切换站姿 ${id}` }
  })

  /* ---------------- 立绘形态与大小（半身 / 全身 · 多档，即时生效） ---------------- */
  ipcMain.handle('pet:layout-get', () => getPetLayout())

  ipcMain.handle('pet:frame-set', (_event, raw: unknown) => {
    if (raw !== 'bust' && raw !== 'full') return { ok: false, layout: getPetLayout() }
    const layout = setPetFrame(raw)
    notifySettingsChanged()
    return { ok: true, layout }
  })

  ipcMain.handle('pet:scale-set', (_event, raw: unknown) => {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
    if (!Number.isFinite(n)) return { ok: false, layout: getPetLayout() }
    const layout = setPetScale(n)
    notifySettingsChanged()
    return { ok: true, layout }
  })

  /** 姿态切换（站姿 ⇄ 坐凳子）：由渲染层的自主行为发起，不落盘 */
  ipcMain.handle('pet:pose-set', (_event, raw: unknown) => {
    if (raw !== 'sit' && raw !== 'stand') return { ok: false, layout: getPetLayout() }
    const layout = setPetPose(raw)
    return { ok: layout.pose === raw, layout }
  })

  /* ---------------- 今日战报（P2，纯本地） ---------------- */
  ipcMain.handle('trades:day-report', (_event, server: unknown) => dayReport(cleanServer(server)))
  ipcMain.handle('report:open', () => {
    openReportWindow()
    return true
  })
  ipcMain.on('report:close', () => closeReportWindow())

  /**
   * 战报出图（2026-11-27）—— 站长要「像战报那样的图，能发微信群」。
   *
   * 三个必须处理掉的坑：
   * 1. 战报窗口是 transparent:true + 背景 #00000000，直接 capturePage 会得到带 alpha 的 PNG，
   *    微信不认透明，会显示黑底或白边。所以截图前用 insertCSS 给 html/body 刷一层不透明底色，
   *    圆角外面就是这层底色，看起来是一张「卡片浮在深色背景上」的成品图。
   * 2. 截图里不该出现「关闭 ×」和底部按钮（那是界面元件，不是战报内容），一并 insertCSS 隐藏。
   * 3. insertCSS 是临时的，必须在 finally 里 removeInsertedCSS，否则窗口会永久带着导出样式。
   */
  ipcMain.handle('report:export', async () => {
    const win = getReportWindow()
    if (!win || win.isDestroyed()) {
      return { ok: false, message: '战报窗口还没打开' }
    }
    const wc = win.webContents
    const stamp = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const dayKey = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
    const timeKey = `${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`

    let cssKey: string | null = null
    try {
      cssKey = await wc.insertCSS(
        'html,body{background:#0a1216 !important;margin:0 !important;}' +
          '.rpClose{display:none !important;}'
      )
      // 等一帧，确保 insertCSS 已经被渲染进程应用
      await new Promise((resolve) => setTimeout(resolve, 80))
      const image = await wc.capturePage()
      if (image.isEmpty()) return { ok: false, message: '截图是空的，可能窗口被最小化了' }

      const dir = path.join(app.getPath('pictures'), '云驿灵宠')
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `战报-${dayKey}-${timeKey}.png`)
      const png = image.toPNG()
      fs.writeFileSync(file, png)

      // 写文件之外再塞剪贴板：微信里 Ctrl+V 就能发，不用去文件夹找。
      // Electron 45 的 clipboard 换成了 W3C 风格（没有 writeImage），必须走 items 数组；
      // 剪贴板失败不能连累已经写好的文件，所以单独 try。
      // 这是应用自己导出的战报图，必须先标记指纹，避免剪贴板 OCR 把它当成游戏截图自动弹速记窗。
      markClipboardImageAsSelf(png)
      let copied = true
      try {
        // Buffer 的底层可能是 SharedArrayBuffer，TS 不接受直接当 BlobPart；拷进独立 ArrayBuffer 再包
        const ab = new ArrayBuffer(png.byteLength)
        new Uint8Array(ab).set(png)
        await clipboard.write([
          new ClipboardItem({ 'image/png': new Blob([ab], { type: 'image/png' }) })
        ])
      } catch {
        copied = false
      }
      return {
        ok: true,
        file,
        message: copied
          ? '已保存并复制到剪贴板，去微信里 Ctrl+V 就行'
          : `已保存到 ${file}（剪贴板没写进去，手动拖图也行）`
      }
    } catch (err) {
      return { ok: false, message: `导出失败：${(err as Error).message}` }
    } finally {
      if (cssKey) {
        try {
          await wc.removeInsertedCSS(cssKey)
        } catch {
          /* 窗口可能已经关了，忽略 */
        }
      }
    }
  })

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

  // 版本与运行环境：设置页「关于」显示，用户报问题时也能一眼说清是哪个包
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: `${process.platform} ${process.arch}`
  }))

  // P0-D7 任务 B：设置页一键导出脱敏诊断包
  ipcMain.handle('diagnostics:export', () =>
    exportDiagnosticBundle({
      dbAvailable: isAvailable(),
      dbReason: getUnavailableReason(),
      hotkey: getHotkeyStatus()
    })
  )
}

/** 账本入账入参清洗：类型 / 范围 / 长度逐字段校验，非法直接拒绝，不做万能转发 */
/**
 * 校验并规整一笔入账。
 *
 * 2026-11-27 改：以前所有校验失败都 `return null`，调用方只报一句泛泛的
 * 「入账参数无效」+ 四个字段名堆在一起。玩家按截图里明明填满了，还是这句话
 * ——报错在撒谎。现在每一条失败都带具体字段名与收到的值。
 *
 * 同轮修的真 Bug：`raw`（原话）曾经是必填，但空回车进卡片后手打录入那条路
 * 原话本来就是空的，于是「手动录入永远入账失败」。原话只用于回看，不该拦写入。
 */
function cleanTradeInput(
  value: unknown
): { ok: true; input: TradeInput } | { ok: false; reason: string } {
  const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason })
  if (!value || typeof value !== 'object') return bad('没收到入账参数')
  const v = value as Record<string, unknown>

  const side = v.side
  if (side !== 'buy' && side !== 'sell' && side !== 'produce') {
    return bad(`买卖方向不认识（收到 ${JSON.stringify(side)}）`)
  }
  const isProduce = side === 'produce'

  // 双服隔离：流水必须显式带 server_type，非法值直接拒绝，不静默写进时间服
  const serverType = v.serverType
  if (!isServerType(serverType)) return bad(`服务器类型不认识（收到 ${JSON.stringify(serverType)}）`)

  const itemName = typeof v.itemName === 'string' ? v.itemName.trim() : ''
  if (!itemName) return bad('品名是空的')
  if (itemName.length > 120) return bad(`品名太长（${itemName.length} 字）`)

  const basis = v.priceBasis
  if (!isProduce && basis !== 'unit' && basis !== 'package' && basis !== 'unknown') {
    return bad(`金额算法不认识（收到 ${JSON.stringify(basis)}）`)
  }

  const num = (x: unknown): number | null => {
    const n = Number(x)
    return Number.isFinite(n) ? n : null
  }

  // 子属性只收白名单字段，数值做范围钳制；成品名/聚合键一律由主进程重算
  const attrs = cleanItemAttrs(v.itemAttrs)
  const profile = profileItem(itemName, attrs)
  if (profile.missing.length > 0) {
    return bad(`「${itemName}」属性没补全：${profile.missing.join('、')}`)
  }
  if (!hasExplicitRequiredAttrs(profile, attrs)) {
    return bad(`「${profile.displayName || itemName}」还缺必须点选的属性（不能只靠文字猜）`)
  }
  if (profile.category === 'gem' && profile.attrs.level !== null && profile.attrs.level > 17) {
    return bad(`宝石段数超出 1-17（收到 ${profile.attrs.level}）`)
  }
  if (profile.category === 'book' && profile.attrs.level !== null && profile.attrs.level < 10) {
    return bad(`兽决等级不能低于 10（收到 ${profile.attrs.level}）`)
  }

  const unitPrice = isProduce ? null : num(v.unitPrice)
  const totalPrice = isProduce ? 0 : num(v.totalPrice)
  const quantity = num(v.quantity)
  if (quantity === null || quantity <= 0) {
    return bad(`数量不是正数（收到 ${JSON.stringify(v.quantity)}）`)
  }
  if (!isProduce && totalPrice === null) {
    return bad(`整笔金额算不出来（数量 ${quantity}，单价 ${JSON.stringify(v.unitPrice)}）`)
  }
  const rawCost = num(v.cost)
  const cost =
    side === 'sell'
      ? rawCost === null
        ? null
        : Math.max(0, rawCost)
      : isProduce
        ? Math.max(0, rawCost ?? 0)
        : null
  const feeRate = side === 'sell' ? num(v.feeRate) : null
  if (side === 'sell' && cost === null) return bad('卖出必须填成本')
  if (side === 'sell' && feeRate === null) return bad('卖出必须填费率')
  const channel = typeof v.channel === 'string' && v.channel.trim() ? v.channel.trim().slice(0, 40) : null
  const source =
    isProduce && typeof v.source === 'string' && v.source.trim()
      ? v.source.trim().slice(0, 20)
      : null
  const role = typeof v.role === 'string' && v.role.trim() ? v.role.trim().slice(0, 40) : null
  // 原话只是「这笔账当时怎么说的」的留档：空回车手打录入时它天然是空的，不能因此拒绝入账
  const raw = typeof v.raw === 'string' ? v.raw.trim().slice(0, 1000) : ''

  const netProfit = computeNetProfit(side as TradeSide, totalPrice, cost, feeRate)

  return {
    ok: true,
    input: {
      side: side as TradeSide,
      serverType,
      itemName: profile.displayName,
      itemCategory: profile.category,
      itemAttrs: profile.attrs,
      itemKey: profile.itemKey,
      displayName: profile.displayName,
      priceBasis: (isProduce ? 'package' : basis) as TradeBasis,
      unitPrice,
      totalPrice,
      quantity,
      cost,
      feeRate,
      netProfit,
      channel,
      source,
      role,
      raw
    }
  }
}

function finiteNumber(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 服参数只收 time/free；非法值回退时间服，避免旧渲染层升级后读不到数据 */
function cleanServer(value: unknown): ServerType {
  return normalizeServerType(value)
}

/** 子属性只收白名单字段，数值做范围钳制 */
function cleanItemAttrs(value: unknown): ItemAttrs {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const intIn = (x: unknown, min: number, max: number): number | null => {
    const n = finiteNumber(x)
    return n !== null && Number.isInteger(n) && n >= min && n <= max ? n : null
  }
  return {
    level: intIn(raw.level, 1, 160),
    part:
      typeof raw.part === 'string' && raw.part.trim()
        ? raw.part.trim().slice(0, 20)
        : null,
    quality: intIn(raw.quality, 1, 200),
    layer: intIn(raw.layer, 1, 5),
    neidanType:
      raw.neidanType === '高级' || raw.neidanType === '低级'
        ? raw.neidanType
        : null
  }
}

/** 特殊物品必须由渲染层明确传上属性；只靠 itemName 里的文本猜测不算 */
function hasExplicitRequiredAttrs(
  profile: ReturnType<typeof profileItem>,
  attrs: ItemAttrs
): boolean {
  const required = requiredAttrKeys(profile.category, profile.baseName)
  return required.every((k) => attrs[k] !== null && attrs[k] !== undefined)
}

/** 卖出前库存校验入参：重算 itemKey，不信任客户端传值 */
function cleanStockCheckInput(value: unknown): StockCheckInput | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const serverType = v.serverType
  if (!isServerType(serverType)) return null
  const itemName = typeof v.itemName === 'string' ? v.itemName.trim() : ''
  if (!itemName || itemName.length > 120) return null
  const attrs = cleanItemAttrs(v.itemAttrs)
  const profile = profileItem(itemName, attrs)
  if (profile.missing.length > 0) return null
  if (!hasExplicitRequiredAttrs(profile, attrs)) return null
  const quantity = finiteNumber(v.quantity)
  if (quantity === null || quantity <= 0) return null
  return {
    serverType,
    itemKey: profile.itemKey,
    itemName: profile.displayName,
    quantity,
    stock: null
  }
}

function cleanOcrInput(value: unknown): OcrStartInput {  if (!value || typeof value !== 'object') throw new Error('OCR 参数无效')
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

  const monitoredWindows = Array.isArray(v.monitoredWindows)
    ? v.monitoredWindows
        .map((item) => {
          const row = (item ?? {}) as Partial<{ sourceId: unknown; sourceName: unknown; kind: unknown; memoryMB: unknown }>
          const sourceId = typeof row.sourceId === 'string' ? row.sourceId.slice(0, 200) : ''
          const sourceName = typeof row.sourceName === 'string' ? row.sourceName.slice(0, 200) : ''
          if (!sourceId) return null
          const kind: 'window' | 'native' | 'screen' =
            row.kind === 'native' ? 'native' : row.kind === 'screen' ? 'screen' : 'window'
          return {
            sourceId,
            sourceName,
            kind,
            memoryMB: Number.isFinite(Number(row.memoryMB)) ? Number(row.memoryMB) : 0
          }
        })
        .filter((row): row is NonNullable<typeof row> => row !== null)
        .slice(0, 8)
    : []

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
    intervalMs: Number(v.intervalMs) || 1500,
    scope: v.scope === 'multi' ? 'multi' : 'single',
    backgroundBroadcast: v.backgroundBroadcast === true,
    nameEvidence: v.nameEvidence === true,
    monitoredWindows
  }
}
