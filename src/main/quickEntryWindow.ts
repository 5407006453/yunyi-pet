/**
 * 悬浮快捷输入框窗口（P0-D2）
 * - 无边框 / 透明 / 置顶（screen-saver 级别，压得住全屏游戏）
 * - 只取键盘焦点，不最小化、不激活别的窗口
 * - Esc 关闭 = 隐藏 + 复位，不写任何记录（无痕）
 */

import { BrowserWindow, clipboard, screen } from 'electron'
import path from 'node:path'
import { setCard, setMood, setQuickVisible, getCardMood } from './petLink'
import { getPetWindow, getPreferredSide } from './window'
import { normalizeClipboardText, looksLikeTrade } from '../shared/parse/clipboardHint'
import { clearStagedOcrImage, type StagedOcrImageMeta } from './ocrImageStage'
import { rememberActiveWindow } from './gameWindowCapture'

const WIDTH = 560
const MIN_HEIGHT = 116
const MAX_HEIGHT = 780
/** 速记框纵向落点：屏幕高度约 2/3 处（中下方），避免挡上方怪物血条 */
const VERTICAL_RATIO = 2 / 3
/** 距边缘的内缩像素，贴边但不贴死 */
const EDGE_GAP = 16
/** 和灵宠之间留的缝，避免压住她的头 */
const PET_GAP = 12

let win: BrowserWindow | null = null

/** 手动拖动兜底：透明无边框窗在部分 Windows/Electron 组合下 app-region 不生效 */
let quickDragStart: { x: number; y: number; bounds: Electron.Rectangle } | null = null
let quickDragSafety: NodeJS.Timeout | null = null

function stopQuickDrag(): void {
  quickDragStart = null
  if (quickDragSafety) {
    clearTimeout(quickDragSafety)
    quickDragSafety = null
  }
}

export function beginQuickDrag(screenX: number, screenY: number): void {
  if (!win || win.isDestroyed() || !win.isVisible()) return
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return
  stopQuickDrag()
  quickDragStart = { x: screenX, y: screenY, bounds: win.getBounds() }
  // 指针在窗外松开时 renderer 可能收不到 pointerup，10 秒后自动解绑
  quickDragSafety = setTimeout(stopQuickDrag, 10_000)
}

export function moveQuickDrag(screenX: number, screenY: number): void {
  if (!win || win.isDestroyed() || !quickDragStart) return
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return
  const dx = Math.round(screenX - quickDragStart.x)
  const dy = Math.round(screenY - quickDragStart.y)
  win.setPosition(quickDragStart.bounds.x + dx, quickDragStart.bounds.y + dy, false)
}

export function endQuickDrag(): void {
  stopQuickDrag()
}

export function getQuickEntryWindow(): BrowserWindow | null {
  return win
}

export function isQuickEntryVisible(): boolean {
  return !!win && !win.isDestroyed() && win.isVisible()
}

/**
 * 别让速记框压在灵宠身上：卡长高后按钮正好落在她脚下，鼠标会被她吃掉（点不到确认）。
 * 压住了就往灵宠外侧让，外侧放不下再往另一侧让。
 */
function dodgePet(x: number, y: number, width: number, height: number): number {
  const pet = getPetWindow()
  if (!pet || pet.isDestroyed() || !pet.isVisible()) return x
  const pb = pet.getBounds()
  const overlapX = Math.min(x + width, pb.x + pb.width) - Math.max(x, pb.x)
  const overlapY = Math.min(y + height, pb.y + pb.height) - Math.max(y, pb.y)
  if (overlapX <= 0 || overlapY <= 0) return x

  const display = screen.getDisplayNearestPoint({ x: pb.x, y: pb.y })
  const area = display.workArea
  const leftX = pb.x - width - PET_GAP
  const rightX = pb.x + pb.width + PET_GAP
  if (leftX >= area.x + 8) return leftX
  if (rightX + width <= area.x + area.width - 8) return rightX
  return x
}

/** 落点时按"卡展开后的高度"预留，避免出卡那一瞬间窗口突然跳位 */
const CARD_RESERVE = 700

function clampX(x: number, area: Electron.Rectangle, width: number): number {
  const min = area.x + 8
  const max = area.x + area.width - width - 8
  return Math.round(Math.min(Math.max(x, min), Math.max(min, max)))
}

/**
 * 横向避让（P2）：永远往"屏幕里"弹，绝不贴边弹到屏幕外。
 * - 灵宠贴左/在左半屏 → 速记框落在她**右侧**
 * - 灵宠贴右/在右半屏 → 速记框落在她**左侧**
 * - 那边放不下（560 宽塞不进）就翻到另一侧；灵宠不在时按"停靠侧取反"兜底
 */
function inwardX(area: Electron.Rectangle, width: number): number {
  const pet = getPetWindow()
  if (pet && !pet.isDestroyed() && pet.isVisible()) {
    const pb = pet.getBounds()
    const petCenter = pb.x + pb.width / 2
    const areaCenter = area.x + area.width / 2
    const preferRight = petCenter <= areaCenter
    const rightX = pb.x + pb.width + PET_GAP
    const leftX = pb.x - width - PET_GAP
    const first = preferRight ? rightX : leftX
    if (first >= area.x + 8 && first + width <= area.x + area.width - 8) return clampX(first, area, width)
    // 优先侧塞不下 → 翻面
    const flip = preferRight ? leftX : rightX
    if (flip >= area.x + 8 && flip + width <= area.x + area.width - 8) return clampX(flip, area, width)
  }

  // 灵宠窗口还没起来：按设置里的停靠侧取反（贴左就往右弹）
  const side = getPreferredSide()
  const x = side === 'left' ? area.x + area.width - width - EDGE_GAP : area.x + EDGE_GAP
  return clampX(x, area, width)
}

/** 计算目标落点（不触碰窗口），供隐藏态一次性原子 setBounds 使用 */
function resolveAnchor(height: number): Electron.Rectangle {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const area = display.workArea
  const reserve = Math.max(height, CARD_RESERVE)
  // 纵向落在屏幕中下方（约 2/3 处），横向往屏幕里弹
  const y = Math.round(area.y + area.height * VERTICAL_RATIO - reserve / 2)
  const clampedY = Math.min(Math.max(y, area.y), area.y + area.height - reserve)
  const x = dodgePet(inwardX(area, WIDTH), clampedY, WIDTH, reserve)
  return { x, y: clampedY, width: WIDTH, height }
}

function positionNearCursor(w: BrowserWindow, height: number): void {
  const bounds = resolveAnchor(height)
  // 隐藏态一次性原子落位：坐标 + 宽高同时生效，避免先改尺寸/坐标渲染出一帧错位置
  w.setBounds(bounds, false)
  console.log(
    `[quick] anchor pet=${JSON.stringify(petBoxQuiet())} → x=${bounds.x} y=${bounds.y} w=${bounds.width} h=${bounds.height}`
  )
}

/** 日志用：不抛异常地拿一下灵宠位置 */
function petBoxQuiet(): Electron.Rectangle | null {
  const pet = getPetWindow()
  if (!pet || pet.isDestroyed()) return null
  return pet.getBounds()
}

export function createQuickEntryWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win

  win = new BrowserWindow({
    width: WIDTH,
    height: MIN_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setTitle('小驿速记')
  // 页面 <title> 会把窗口标题改回去，这里按住不放，方便脚本按标题找到它
  win.on('page-title-updated', (event) => {
    event.preventDefault()
    win?.setTitle('小驿速记')
  })
  win.setSkipTaskbar(true)

  // 失焦不自动隐藏：用户还在填确认卡；只有 Esc / 取消 / 再按热键才关
  win.on('closed', () => {
    win = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/quick`)
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { hash: '/quick' })
  }

  return win
}

/**
 * 剪贴板快捷解析（P2 五开神技）：
 * 玩家常在别的窗口复制交易喊话，按热键直接带进来，不用手动粘贴。
 * 只认"像交易一句话"的短文本；URL / 长段落 / 空内容一律不带，避免把她当成剪贴板历史。
 */
async function clipboardTradeText(): Promise<string | null> {
  try {
    // Electron 45 起 clipboard.readText() 是异步的（返回 Promise）；老版本是同步字符串，两种都兼容
    const raw = await Promise.resolve(clipboard.readText() as unknown as string | Promise<string>)
    if (!raw) return null
    const text = normalizeClipboardText(raw)
    if (!text || text.length > 160) return null
    console.log(`[quick] clip raw=${raw.length} 字 →「${text.slice(0, 40)}」`)
    return looksLikeTrade(text) ? text : null
  } catch (err) {
    console.log(`[quick] clipboard 读取失败: ${String(err)}`)
    return null
  }
}

/**
 * 唤出速记框。
 * keepCard=true：从气泡点回来，留着上次那张确认卡（不复位、不缩高）。
 * opts.skipClipboardText=true：本次是外部图片识别，不要再把剪贴板文本灌进输入框，
 *   否则「图片来源选择」会被一条无关交易喊话抢走焦点。
 * 顺带：剪贴板里有交易喊话就自动带入并直接解析。
 */
export function showQuickEntry(
  keepCard = false,
  opts: { skipClipboardText?: boolean; keepStagedImage?: boolean } = {}
): void {
  // 速记框会抢焦点：先把“玩家当时在哪个游戏窗口”记下来，截图识别时优先抓它
  if (!keepCard) rememberActiveWindow()
  const w = win ?? createQuickEntryWindow()
  if (w.isMinimized()) w.restore()
  if (!keepCard && !opts.keepStagedImage) clearStagedOcrImage()

  // 先在隐藏态把窗口一次性挪到目标位置、调好尺寸，再 show；
  // 绝不在窗口可见状态下跨屏幕边界（尤其左侧负坐标）移动，避免透明窗重绘闪烁。
  if (!keepCard) {
    positionNearCursor(w, MIN_HEIGHT)
    w.webContents.send('quick:reset')
  } else {
    // 卡还在：保持卡的高度，但落点重新算一次（minimize→hide 之后还原出来的坐标会飘）
    positionNearCursor(w, w.getBounds().height)
  }

  w.showInactive()
  w.focus()
  w.webContents.focus()
  setQuickVisible(true)

  if (keepCard) {
    // 卡还在：灵宠保持"等你看账"的表情，不再切回冷酷待机
    const mood = getCardMood() ?? 'ok'
    setMood(mood)
    w.webContents.send('quick:reshow')
  } else {
    // 热键刚唤出输入框 → 待机·冷酷
    setMood('cold')
    if (opts.skipClipboardText) {
      // 外部图片识别的唤出：剪贴板里即使还残留文本，也不能抢走来源选择
      return
    }
    // 剪贴板带了交易喊话 → 输入框自动填好并直接解析（省掉一次粘贴 + 一次回车）
    // Electron 45 的 readText 是异步的：窗口已经显示，读回来再补发 prefill，不卡唤出
    void clipboardTradeText().then((fromClipboard) => {
      if (!fromClipboard || w.isDestroyed()) return
      if (!w.isVisible()) return
      setTimeout(() => {
        if (w.isDestroyed() || !w.isVisible()) return
        console.log(`[quick] clipboard prefill「${fromClipboard}」`)
        w.webContents.send('quick:prefill', { text: fromClipboard })
      }, 90)
    })
  }

  // 从后台唤出时 Windows 可能不给前台权限：只复核置顶层级与焦点，不再重复 show，
  // 避免可见后二次拉起触发透明窗重绘闪烁。
  setTimeout(() => {
    if (w.isDestroyed()) return
    w.setAlwaysOnTop(true, 'screen-saver')
    if (!w.isFocused()) {
      w.focus()
      w.webContents.focus()
    }
    console.log(
      `[quick] show visible=${w.isVisible()} focused=${w.isFocused()} keepCard=${keepCard} bounds=${w.getBounds().x},${w.getBounds().y},${w.getBounds().width}x${w.getBounds().height}`
    )
  }, 120)
}

/**
 * 外部图片（剪贴板 / 拖拽）已经暂存到内存：唤出速记框并直接弹来源面板。
 * 先用 quick:reset 清空旧草稿，再把图片元信息推给渲染层；不传图片本体，
 * 只有 OCR 时主进程才从内存取一次。
 */
export function showQuickEntryWithStagedImage(meta: StagedOcrImageMeta): void {
  const w = win ?? createQuickEntryWindow()
  const wasVisible = w.isVisible()
  showQuickEntry(false, { skipClipboardText: true, keepStagedImage: true })
  const send = (): void => {
    if (!w || w.isDestroyed() || !w.isVisible()) return
    w.webContents.send('quick:ocr-image', meta)
    w.focus()
    w.webContents.focus()
    console.log(
      `[quick] staged image ${meta.origin} ${meta.width}x${meta.height} → quick source panel`
    )
  }
  setTimeout(send, wasVisible ? 45 : 110)
}

/** 关闭时怎么把激活还回去：blur / notop / both / none（调试用，默认 both） */
const HIDE_MODE = process.env.QUICK_HIDE ?? 'min'

/**
 * soft=true：按 Esc 收起但**留着确认卡**（气泡会挂"1 笔待确认"，点气泡能再打开）。
 * soft=false：取消/确认后真的关掉，卡和草稿一起清。
 */
export function hideQuickEntry(soft = false): void {
  stopQuickDrag()
  clearStagedOcrImage()
  if (!win || win.isDestroyed()) return
  const w = win
  console.log(`[quick] hide begin mode=${HIDE_MODE} soft=${soft} focused=${w.isFocused()}`)

  if (HIDE_MODE === 'min') {
    // 最小化会把激活交给 z 序里的下一个窗口，再 hide 收掉任务栏残影
    w.minimize()
    setTimeout(() => {
      if (!w.isDestroyed()) w.hide()
    }, 180)
  } else {
    if (HIDE_MODE.includes('notop')) w.setAlwaysOnTop(false)
    if (HIDE_MODE.includes('blur') && w.isFocused()) w.blur()
    w.hide()
  }
  if (!soft) {
    setCard(null)
    w.webContents.send('quick:reset')
  }
  setQuickVisible(false)
  console.log(`[quick] hide end visible=${w.isVisible()} focused=${w.isFocused()} pending=${soft}`)
}

export function toggleQuickEntry(): void {
  if (isQuickEntryVisible()) hideQuickEntry()
  else showQuickEntry()
}

/** 停靠侧切换后：若速记框正显示，按新侧重落位；隐藏时不动，下次唤出再算 */
export function repositionQuickEntry(): void {
  if (!win || win.isDestroyed() || !win.isVisible()) return
  positionNearCursor(win, win.getBounds().height)
}

/** 解析出确认卡后长高，回到输入态再缩回去（长高后如果压到灵宠就自动让开） */
export function setQuickEntryHeight(height: number): void {
  if (!win || win.isDestroyed()) return
  const h = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(height)))
  const b = win.getBounds()
  const x = dodgePet(b.x, b.y, b.width, h)
  // 坐标 + 高度一次性生效，避免可见状态下先改高度再挪位造成一帧错位
  win.setBounds({ x, y: b.y, width: b.width, height: h }, false)
  console.log(
    `[quick] resize 请求=${height} 实际=${h} x=${b.x}->${x} 内容=${b.width}`
  )
}
