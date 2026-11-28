import path from 'node:path'
import { app, BrowserWindow, Menu, nativeImage, screen } from 'electron'
import { getSetting, setSetting } from './store/wasmSqlite'
import {
  normalizeSide,
  normalizeSkin,
  SETTING_PET_SIDE,
  SETTING_PET_SKIN,
  PET_SKINS,
  type PetSide,
  type PetSkinId
} from '../shared/petConfig'

let petWindow: BrowserWindow | null = null

/** 读取停靠侧设置（默认右侧）。主进程在库未就绪时也有兜底。 */
export function getPreferredSide(): PetSide {
  return normalizeSide(getSetting(SETTING_PET_SIDE), 'right')
}

/** 当前形象（默认小驿）。素材由渲染层按 id 查表，主进程只管 id 和掩码。 */
let skinId: PetSkinId = 'xiaoyi'

export function getSkinId(): PetSkinId {
  return skinId
}

/** 换装：改设置 → 重建命中掩码 → 通知渲染层换图。即时生效，不用重启。 */
export function setPetSkin(next: PetSkinId): void {
  skinId = normalizeSkin(next)
  setSetting(SETTING_PET_SKIN, skinId)
  buildMask()
  notifySnapState()
  sendToPet('pet:skin', { skinId })
  console.log(`[skin] switched → ${skinId}`)
}

export function listSkins(): PetSkinId[] {
  return [...PET_SKINS]
}


/** 贴边隐藏后仍露在外面的宽度：够露出头和肩，像探头探脑 */
const ENV_VISIBLE = Number(process.env.PET_SNAP_VISIBLE)
/** 探头停住后，露在屏幕外的宽度（越大露得越多） */
const SNAP_VISIBLE =
  Number.isFinite(ENV_VISIBLE) && ENV_VISIBLE > 0 && ENV_VISIBLE < 320 ? ENV_VISIBLE : 145
/** 第一次钻进去时只露这么一点，然后再慢慢探出来 */
const SNAP_HIDE = 80
/** 松手时距屏幕边缘多少像素内触发贴边 */
const SNAP_TRIGGER = 20
const ANIM_STEPS = 10
const ANIM_INTERVAL = 16

let snapSide: 'left' | 'right' | null = null
let restorePos: { x: number; y: number } | null = null
let dragOffset = { dx: 0, dy: 0 }
let lastSnapAt = 0
/** 探头第二段动画的定时器，重新拖动时要清掉，否则会抢着挪窗 */
let peekTimer: ReturnType<typeof setTimeout> | null = null

function clearPeekTimer(): void {
  if (peekTimer) {
    clearTimeout(peekTimer)
    peekTimer = null
  }
}

export function createPetWindow(): BrowserWindow {
  petWindow = new BrowserWindow({
    width: 320,
    height: 380,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: '云驿灵宠',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  petWindow.on('ready-to-show', () => {
    skinId = normalizeSkin(getSetting(SETTING_PET_SKIN), 'xiaoyi')
    buildMask()
    applyPreferredSide(false, true)
    petWindow?.showInactive()
  })

  // 关窗只隐藏，托盘继续常驻（验收 V1 第 3 条）
  petWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault()
      petWindow?.hide()
    }
  })

  petWindow.on('closed', () => {
    petWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void petWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void petWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  }

  return petWindow
}

export function showPetWindow(): void {
  if (!petWindow || petWindow.isDestroyed()) {
    createPetWindow()
    return
  }
  // 隐藏态先落回停靠侧，再显示；避免可见后跨屏幕边界（左侧负坐标）移动触发透明窗闪烁
  if (!petWindow.isVisible()) applyPreferredSide(false, true)
  petWindow.showInactive()
  petWindow.focus()
}

/**
 * 默认停靠：按设置把灵宠贴到左/右边缘，只露半身体，纵向落在屏幕中下，
 * 绝不落在屏幕正中心遮挡打怪区。侧别切换后由 `applyPreferredSide` 重新落位。
 */
function sidePeekX(side: PetSide, wa: Electron.Rectangle, width: number): number {
  // 露出约一半身体（SNAP_VISIBLE 是探头可见宽度），另一半留在屏外
  return side === 'left' ? wa.x - width + SNAP_VISIBLE : wa.x + wa.width - SNAP_VISIBLE
}

/** 按当前设置把灵宠贴到对应边缘（非拖动/非收起状态下调用）；force 忽略贴边状态强制落位 */
export function applyPreferredSide(animate = true, force = false): void {
  if (!petWindow || petWindow.isDestroyed()) return
  // 用户手动拖到中间、或已贴边收起时，不强行拉走（force 用于隐藏唤回/初始落位）
  if (!force && (snapSide || restorePos)) return
  const side = getPreferredSide()
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  const x = Math.round(sidePeekX(side, wa, b.width))
  // 纵向落在屏幕中下方（约 2/3 处），避免压到上方怪物血条
  const y = Math.round(wa.y + wa.height * 0.62 - b.height / 2)
  const clampedY = Math.min(Math.max(y, wa.y), wa.y + wa.height - b.height)
  clearPeekTimer()
  snapSide = side
  restorePos = null
  if (animate) {
    animateTo(x, clampedY, 18, 26)
  } else {
    safeSetPosition(x, clampedY)
  }
  notifySnapState()
  console.log(`[snap] applySide=${side} → x=${x} y=${clampedY}`)
}

function safeSetPosition(x: number, y: number): void {
  if (!petWindow) return
  const ix = Math.round(x) + 0
  const iy = Math.round(y) + 0
  try {
    petWindow.setPosition(ix, iy, false)
  } catch (err) {
    console.log(`[snap] setPosition 失败 x=${ix} y=${iy}: ${String(err)}`)
  }
}

/** 设置页切换停靠侧后即时调用：改设置 + 把现有窗口挪过去 */
export function setPreferredSide(side: PetSide): void {
  if (side !== 'left' && side !== 'right') return
  setSetting(SETTING_PET_SIDE, side)
  // 清掉旧贴边状态，按新侧重落
  snapSide = null
  restorePos = null
  applyPreferredSide(true)
}

export function getPetWindow(): BrowserWindow | null {
  return petWindow
}

/**
 * 点击穿透开关。
 * 默认整窗穿透（ignore=true），只有光标落在小驿身体或面板上时才关闭穿透。
 * forward=true 保证穿透状态下仍能收到 mousemove，否则光标移回来就再也唤不醒。
 */
export function setIgnoreMouse(ignore: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) return
  ignoring = ignore
  petWindow.setIgnoreMouseEvents(ignore, { forward: true })
}

/** 记录按下时的光标与窗口偏移，之后的移动按绝对光标坐标算，避免累积误差 */
export function beginDrag(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  clearPeekTimer()
  dragging = true
  const cursor = screen.getCursorScreenPoint()
  const b = petWindow.getBounds()
  dragOffset = { dx: cursor.x - b.x, dy: cursor.y - b.y }
}

export function dragMove(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const x = Math.round(cursor.x - dragOffset.dx) + 0
  const y = Math.round(cursor.y - dragOffset.dy) + 0
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  try {
    petWindow.setPosition(x, y, false)
  } catch (err) {
    console.log(`[snap] drag setPosition 失败 x=${x} y=${y}: ${String(err)}`)
  }
}

/** 松手：靠近屏幕左右边缘就滑出去藏起大半 */
export function endDrag(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  dragging = false
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea

  const nearLeft = b.x <= wa.x + SNAP_TRIGGER
  const nearRight = b.x + b.width >= wa.x + wa.width - SNAP_TRIGGER
  console.log(
    `[snap] drag-end win=${b.x},${b.y},${b.width}x${b.height} wa=${wa.x},${wa.y},${wa.width}x${wa.height} nearLeft=${nearLeft} nearRight=${nearRight}`
  )

  if (nearLeft) {
    snapTo('left', wa)
  } else if (nearRight) {
    snapTo('right', wa)
  } else {
    snapSide = null
    restorePos = null
    notifySnapState()
  }
}

function snapTo(side: 'left' | 'right', wa: Electron.Rectangle): void {
  if (!petWindow) return
  clearPeekTimer()
  const b = petWindow.getBounds()
  // 回来时要落在完全可见的位置，不能停在半掩状态，否则会来回打转
  const safeX = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - b.width)
  restorePos = { x: safeX, y: b.y }
  snapSide = side

  const hiddenX = side === 'left' ? wa.x - b.width + SNAP_HIDE : wa.x + wa.width - SNAP_HIDE
  const peekX = side === 'left' ? wa.x - b.width + SNAP_VISIBLE : wa.x + wa.width - SNAP_VISIBLE
  const clampedY = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - b.height)

  lastSnapAt = Date.now()
  notifySnapState()
  // 第一段：一头钻进去（快）
  animateTo(hiddenX, clampedY, 8, 16)
  console.log(`[snap] hide ${side} → x=${hiddenX}`)

  // 第二段：慢悠悠把头探出来（慢，约 0.9 秒）
  peekTimer = setTimeout(() => {
    peekTimer = null
    if (!petWindow || !snapSide) return
    animateTo(peekX, clampedY, 28, 32)
    console.log(`[snap] peek ${side} → x=${peekX}`)
  }, 320)
}

/** 光标碰到露出的那一小条，就滑回原位 */
export function restoreFromSnap(): void {
  if (!petWindow || !snapSide || !restorePos) return
  // 气泡说话期间她在屏幕里，不要被"光标碰到就滑回"抢走
  if (bubblePeek) return
  // 刚缩出去的那 0.4 秒内不响应，否则松手时光标还在窗口里，会立刻被拉回
  if (Date.now() - lastSnapAt < 400) return
  clearPeekTimer()
  const pos = restorePos
  snapSide = null
  restorePos = null
  notifySnapState()
  animateTo(pos.x, pos.y, 18, 26)
  console.log(
    `[snap] restored → x=${pos.x} (距上次缩进 ${Date.now() - lastSnapAt}ms, 光标 ${screen.getCursorScreenPoint().x},${screen.getCursorScreenPoint().y})`
  )
}

function animateTo(toX: number, toY: number, steps = ANIM_STEPS, interval = ANIM_INTERVAL): void {
  if (!petWindow) return
  if (!Number.isFinite(toX) || !Number.isFinite(toY)) {
    console.log(`[snap] animateTo 参数非法，已跳过: toX=${toX} toY=${toY}`)
    return
  }
  const win = petWindow
  const bounds = win.getBounds()
  const fromX = Number.isFinite(bounds.x) ? bounds.x : 0
  const fromY = Number.isFinite(bounds.y) ? bounds.y : 0
  let step = 0

  const safeMove = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    // 注意：Math.round(-0.5) 会得到 -0，Electron 的参数转换会拒绝 -0，
    // 所以这里 +0 把 -0 归一成 +0，否则会抛 "conversion failure"
    const ix = Math.round(x) + 0
    const iy = Math.round(y) + 0
    const cur = win.getBounds()
    try {
      // 坐标 + 尺寸一次性原子提交；跨负坐标时避免逐帧 setPosition 触发合成器重绘闪烁
      win.setBounds({ x: ix, y: iy, width: cur.width, height: cur.height }, false)
    } catch (err) {
      console.log(`[snap] setBounds 失败 x=${ix} y=${iy}: ${String(err)}`)
    }
  }

  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer)
      return
    }
    step++
    const t = step / steps
    const ease = 1 - Math.pow(1 - t, 3)
    safeMove(fromX + (toX - fromX) * ease, fromY + (toY - fromY) * ease)
    if (step >= steps) {
      clearInterval(timer)
      safeMove(toX, toY)
    }
  }, interval)
}

function notifySnapState(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  petWindow.webContents.send('pet:snapped', {
    snapped: Boolean(snapSide),
    side: snapSide,
    visible: SNAP_VISIBLE
  })
}

/**
 * 气泡避让（P2）：贴边时整条灵宠窗口只露 145px，气泡（最长 264）会被窗口裁掉。
 * 所以"要说话"时把她整只滑回屏幕内，说完再退回贴边位置——
 * 这样无论贴左还是贴右，气泡都完整落在屏幕里，绝不飞出屏幕。
 */
let bubblePeek = false

export function peekForBubble(on: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) {
    sendToPet('pet:peek', { on: false })
    return
  }
  if (!snapSide) {
    if (bubblePeek) {
      bubblePeek = false
      sendToPet('pet:peek', { on: false })
    }
    return
  }
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  if (on) {
    if (bubblePeek) return
    bubblePeek = true
    const x = Math.round(snapSide === 'left' ? wa.x : wa.x + wa.width - b.width)
    animateTo(x, b.y, 14, 22)
    sendToPet('pet:peek', { on: true })
    console.log(`[snap] bubble peek in → x=${x} side=${snapSide}`)
  } else if (bubblePeek) {
    bubblePeek = false
    const x = Math.round(sidePeekX(snapSide, wa, b.width))
    animateTo(x, b.y, 14, 22)
    sendToPet('pet:peek', { on: false })
    console.log(`[snap] bubble peek out → x=${x} side=${snapSide}`)
  }
}

export function isSnapped(): boolean {
  return Boolean(snapSide)
}

/* ------------------------- 光标命中（主进程轮询） ------------------------- */

/**
 * 为什么要在主进程里轮询光标？
 * 关掉透明区域的鼠标穿透后，渲染层就收不到 mousemove 了，
 * 于是"光标移回身上→打开穿透"这一步永远没人做，窗口就永久卡死成穿透状态：
 * 点不动、双击也唤不出面板。所以命中判定必须由主进程自己按全局光标位置算。
 */
const HIT_POLL_MS = 50
/** 立绘在窗口里的位置与尺寸，必须和渲染层的 PET_BOX / .petWrap 一致 */
const PET_BOX = { left: 28, top: 4, size: 264 }

let hitTimer: ReturnType<typeof setInterval> | null = null
let dragging = false
let ignoring: boolean | null = null
/** alpha 掩码：1 = 这个像素是她的身体，能吃鼠标 */
let maskPixels: Uint8Array | null = null

/** 气泡（渲染层上报的窗口内坐标）：气泡要能点，所以也算命中区 */
let bubbleRect: { x: number; y: number; w: number; h: number } | null = null

/** 给渲染层推消息（小驿窗口不在就什么都不做） */
export function sendToPet(channel: string, payload: unknown): void {
  if (!petWindow || petWindow.isDestroyed()) return
  petWindow.webContents.send(channel, payload)
}

export function setBubbleRect(rect: { x: number; y: number; w: number; h: number } | null): void {
  bubbleRect = rect
}

function hitBubbleLocal(x: number, y: number): boolean {
  if (!bubbleRect) return false
  const { x: bx, y: by, w, h } = bubbleRect
  return x >= bx && x <= bx + w && y >= by && y <= by + h
}

function buildMask(): void {
  try {
    const file = path.join(
      app.getAppPath(),
      'resources',
      skinId === 'otter' ? 'pet-mask-otter.png' : 'pet-mask.png'
    )
    const img = nativeImage.createFromPath(file)
    if (img.isEmpty()) {
      console.log(`[hit] 掩码图读不到: ${file}`)
      return
    }
    const resized = img.resize({ width: PET_BOX.size, height: PET_BOX.size, quality: 'best' })
    // Electron 的类型声明里 getBitmap 偶尔被标成 void，这里显式按 Buffer 取出
    const bgra = (resized as unknown as { getBitmap(): Buffer }).getBitmap() // 原始 BGRA，每像素 4 字节
    const size = PET_BOX.size
    const out = new Uint8Array(size * size)
    let solid = 0
    for (let i = 0; i < size * size; i++) {
      const a = bgra[i * 4 + 3] ?? 0
      out[i] = a > 24 ? 1 : 0
      if (out[i]) solid++
    }
    maskPixels = out
    console.log(`[hit] 掩码就绪 ${size}x${size}，实体像素 ${solid}`)
  } catch (err) {
    console.log(`[hit] 掩码构建失败: ${String(err)}`)
  }
}

function hitPetLocal(x: number, y: number): boolean {
  if (!maskPixels) return false
  const mx = Math.round(x - PET_BOX.left)
  const my = Math.round(y - PET_BOX.top)
  if (mx < 0 || my < 0 || mx >= PET_BOX.size || my >= PET_BOX.size) return false
  return maskPixels[my * PET_BOX.size + mx] === 1
}

function hitSnapStripLocal(x: number, y: number): boolean {
  if (!snapSide) return false
  const inX = snapSide === 'left' ? x >= 320 - SNAP_VISIBLE : x <= SNAP_VISIBLE
  return inX && y >= 6 && y <= 270
}

function applyIgnore(ignore: boolean): void {
  if (ignoring === ignore) return
  ignoring = ignore
  if (!petWindow || petWindow.isDestroyed()) return
  petWindow.setIgnoreMouseEvents(ignore, { forward: true })
  console.log(`[hit] ignore=${ignore}`)
}

function tickHit(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const b = petWindow.getBounds()
  const lx = cursor.x - b.x
  const ly = cursor.y - b.y

  let hit: boolean
  if (dragging) {
    hit = true
  } else if (snapSide) {
    hit = hitSnapStripLocal(lx, ly) || hitBubbleLocal(lx, ly)
  } else {
    hit = hitPetLocal(lx, ly) || hitBubbleLocal(lx, ly)
  }
  applyIgnore(!hit)
}

export function startCursorWatch(): void {
  buildMask()
  if (hitTimer) clearInterval(hitTimer)
  tickHit()
  hitTimer = setInterval(tickHit, HIT_POLL_MS)
}

export function stopCursorWatch(): void {
  if (hitTimer) {
    clearInterval(hitTimer)
    hitTimer = null
  }
}

/** 右键菜单：设置 / 手动计时 / 隐藏到托盘 / 退出（由主进程弹出，才不会被窗口穿透吃掉） */
export function popupPetMenu(handlers: {
  onSettings: () => void
  onReport: () => void
  onManualToggle: () => void
  onQuit: () => void
  manualActive: boolean
}): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const menu = Menu.buildFromTemplate([
    { label: '打开设置', click: handlers.onSettings },
    { label: '今日战报', click: handlers.onReport },
    { type: 'separator' },
    {
      label: handlers.manualActive ? '结束手动计时' : '手动开始计时',
      click: handlers.onManualToggle
    },
    {
      label: '隐藏小驿（最小化到托盘）',
      click: () => petWindow?.hide()
    },
    { type: 'separator' },
    { label: '退出小驿', click: handlers.onQuit }
  ])
  menu.popup({ window: petWindow })
}
