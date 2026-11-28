/**
 * 悬浮快捷输入框窗口（P0-D2）
 * - 无边框 / 透明 / 置顶（screen-saver 级别，压得住全屏游戏）
 * - 只取键盘焦点，不最小化、不激活别的窗口
 * - Esc 关闭 = 隐藏 + 复位，不写任何记录（无痕）
 */

import { BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { setCard, setMood, setQuickVisible, getCardMood } from './petLink'
import { getPetWindow } from './window'

const WIDTH = 520
const MIN_HEIGHT = 116
const MAX_HEIGHT = 780
const GAP_TOP = 90

let win: BrowserWindow | null = null

export function getQuickEntryWindow(): BrowserWindow | null {
  return win
}

export function isQuickEntryVisible(): boolean {
  return !!win && !win.isDestroyed() && win.isVisible()
}

/**
 * 别让速记框压在灵宠身上：卡长高后按钮正好落在她脚下，鼠标会被她吃掉（点不到确认）。
 * 压住了就往灵宠左边让，左边放不下再往右让。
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
  const leftX = pb.x - width - 16
  const rightX = pb.x + pb.width + 16
  if (leftX >= area.x + 8) return leftX
  if (rightX + width <= area.x + area.width - 8) return rightX
  return x
}

/** 落点时按"卡展开后的高度"预留，避免出卡那一瞬间窗口突然跳位 */
const CARD_RESERVE = 640

function positionNearCursor(w: BrowserWindow, height: number): void {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const area = display.workArea
  const x = Math.round(area.x + (area.width - WIDTH) / 2)
  const y = Math.round(area.y + GAP_TOP)
  const reserve = Math.max(height, CARD_RESERVE)
  w.setBounds({ x: dodgePet(x, y, WIDTH, reserve), y, width: WIDTH, height })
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
 * 唤出速记框。
 * keepCard=true：从气泡点回来，留着上次那张确认卡（不复位、不缩高）。
 */
export function showQuickEntry(keepCard = false): void {
  const w = win ?? createQuickEntryWindow()
  if (w.isMinimized()) w.restore()

  if (!keepCard) {
    positionNearCursor(w, MIN_HEIGHT)
    w.setBounds({ ...w.getBounds(), height: MIN_HEIGHT })
    w.webContents.send('quick:reset')
  } else {
    // 卡还在：保持卡的高度，但落点重新算一次（minimize→hide 之后还原出来的坐标会飘）
    positionNearCursor(w, w.getBounds().height)
  }

  w.show()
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
  }

  // 从后台唤出时 Windows 可能不给前台权限：再顶一次并复核，日志里能看出成没成
  setTimeout(() => {
    if (w.isDestroyed()) return
    if (!w.isFocused()) {
      w.setAlwaysOnTop(true, 'screen-saver')
      w.show()
      w.focus()
      w.webContents.focus()
    }
    console.log(
      `[quick] show visible=${w.isVisible()} focused=${w.isFocused()} keepCard=${keepCard} bounds=${w.getBounds().x},${w.getBounds().y},${w.getBounds().width}x${w.getBounds().height}`
    )
  }, 120)
}

/** 关闭时怎么把激活还回去：blur / notop / both / none（调试用，默认 both） */
const HIDE_MODE = process.env.QUICK_HIDE ?? 'min'

/**
 * soft=true：按 Esc 收起但**留着确认卡**（气泡会挂"1 笔待确认"，点气泡能再打开）。
 * soft=false：取消/确认后真的关掉，卡和草稿一起清。
 */
export function hideQuickEntry(soft = false): void {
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

/** 解析出确认卡后长高，回到输入态再缩回去（长高后如果压到灵宠就自动让开） */
export function setQuickEntryHeight(height: number): void {
  if (!win || win.isDestroyed()) return
  const h = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(height)))
  const b = win.getBounds()
  const x = dodgePet(b.x, b.y, b.width, h)
  win.setBounds({ ...b, x, height: h })
  console.log(
    `[quick] resize 请求=${height} 实际=${h} x=${b.x}->${x} 内容=${b.width}`
  )
}
