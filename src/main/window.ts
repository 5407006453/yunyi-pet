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


/** 完整立绘窗口宽高（恒定；贴边/气泡都不再改窗口尺寸） */
const FULL_WIDTH = 320
/**
 * 立绘框 264×300（胸像，2026-11-27）。
 * 之前是 264×264 的正方形，全身立绘塞进去只剩一根手指宽；
 * 取胸像后按宽度铺满，脸终于看得清。
 * 窗口比立绘框高出 40px 余量：气泡、同步小云朵都画在窗口内，头顶要留空间不被裁。
 */
const FULL_HEIGHT = 340
/** 松手时距屏幕边缘多少像素内触发贴边 */
const SNAP_TRIGGER = 20
/** 立绘在窗口内的基准 left（展开态），必须与渲染层 PET_BOX.left / .petWrap 一致 */
const PET_LEFT = 28
/**
 * 贴边收起 = 窗口保持 320 全宽，只把立绘 CSS 平移出屏外一半（露出 145px）。
 * 左侧：左移到 -119，可见窗口 0..145；右侧：右移到 175，可见 175..320。
 * 绝不再改窗口宽高 —— 可见透明窗逐帧 setBounds 才是左侧白/黑闪的根因。
 */
const COLLAPSED_LEFT: Record<'left' | 'right', number> = { left: PET_LEFT - 147, right: PET_LEFT + 147 }
/** 收起窄态立绘相对展开态的横向偏移（用于掩码坐标补偿） */
const COLLAPSED_SHIFT: Record<'left' | 'right', number> = {
  left: COLLAPSED_LEFT.left - PET_LEFT,
  right: COLLAPSED_LEFT.right - PET_LEFT
}
/**
 * 收起窄态歪头角度（与 style.css 的 ±24deg 一致）。
 * 取胸像后立绘框是 264×300、旋转轴在 (50%, 97%) 即 y≈291，
 * 脸中心约在 y≈108，横移 ≈ sin(24°)·183 ≈ 74px，
 * 与最初 264 高版本（≈71px）几乎一致，探头露脸的观感保持原样。
 */
const COLLAPSED_ROT: Record<'left' | 'right', number> = { left: 24, right: -24 }

/** 完整态下贴边窗口 X：左侧 X=wa.x，右侧 X=屏宽-全宽 */
function edgeWindowX(side: PetSide, wa: Electron.Rectangle, width: number): number {
  return side === 'left' ? wa.x : wa.x + wa.width - width
}

let snapSide: 'left' | 'right' | null = null
/** 收起态（窄宽）还是展开态（全宽）；贴边时由 hover 驱动切换 */
let expanded = false
let restorePos: { x: number; y: number } | null = null
let dragOffset = { dx: 0, dy: 0 }
let lastSnapAt = 0
/** 缩回延迟定时器：光标短暂掠过窄区不要来回抖 */
let collapseTimer: ReturnType<typeof setTimeout> | null = null

function clearCollapseTimer(): void {
  if (collapseTimer) {
    clearTimeout(collapseTimer)
    collapseTimer = null
  }
}

export function createPetWindow(): BrowserWindow {
  petWindow = new BrowserWindow({
    width: FULL_WIDTH,
    height: FULL_HEIGHT,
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

/** 窗口宽度恒定：贴边收起/气泡说话都不再改窗口尺寸 */
function currentWidth(): number {
  return FULL_WIDTH
}

/** 按当前设置把灵宠贴到对应边缘（非拖动/非收起状态下调用）；force 忽略贴边状态强制落位 */
export function applyPreferredSide(animate = true, force = false): void {
  if (!petWindow || petWindow.isDestroyed()) return
  // 用户手动拖到中间、或已贴边收起时，不强行拉走（force 用于隐藏唤回/初始落位）
  if (!force && (snapSide || restorePos)) return
  const side = getPreferredSide()
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  clearCollapseTimer()
  snapSide = side
  restorePos = null
  const width = currentWidth()
  const x = Math.round(edgeWindowX(side, wa, width))
  // 纵向落在屏幕中下方（约 2/3 处），避免压到上方怪物血条
  const y = Math.round(wa.y + wa.height * 0.62 - b.height / 2)
  const clampedY = Math.min(Math.max(y, wa.y), wa.y + wa.height - b.height)
  // 位置一次性原子提交：可见透明窗绝不逐帧挪位，避免 DWM 漏底
  setBoundsAt(x, clampedY, width)
  notifySnapState()
  console.log(`[snap] applySide=${side} → x=${x} y=${clampedY} w=${width}（屏内）`)
}

function setBoundsAt(x: number, y: number, width: number): void {
  if (!petWindow) return
  const ix = Math.round(x) + 0
  const iy = Math.round(y) + 0
  try {
    petWindow.setBounds({ x: ix, y: iy, width, height: FULL_HEIGHT }, false)
  } catch (err) {
    console.log(`[snap] setBounds 失败 x=${ix} y=${iy} w=${width}: ${String(err)}`)
  }
}

/** 设置页切换停靠侧后即时调用：改设置 + 把现有窗口挪过去 */
export function setPreferredSide(side: PetSide): void {
  if (side !== 'left' && side !== 'right') return
  setSetting(SETTING_PET_SIDE, side)
  // 清掉旧贴边状态，按新侧重落
  snapSide = null
  expanded = false
  restorePos = null
  applyPreferredSide(true)
}

export function getPetWindow(): BrowserWindow | null {
  return petWindow
}

/** 临时诊断：返回主进程内部贴边/展开标志与光标位置 */
export function diagState(): {
  snapSide: PetSide | null
  expanded: boolean
  dragging: boolean
  bubblePeek: boolean
  ignoring: boolean | null
  hit: boolean | null
  cursor: { x: number; y: number }
  bounds: Electron.Rectangle | null
} {
  const cursor = screen.getCursorScreenPoint()
  const b = petWindow && !petWindow.isDestroyed() ? petWindow.getBounds() : null
  let hit: boolean | null = null
  if (b) {
    const lx = cursor.x - b.x
    const ly = cursor.y - b.y
    hit = dragging
      ? true
      : snapSide && !expanded
        ? hitCollapsedPetLocal(lx, ly)
        : hitPetLocal(lx, ly) || hitBubbleLocal(lx, ly)
  }
  return {
    snapSide,
    expanded,
    dragging,
    bubblePeek,
    ignoring,
    hit,
    cursor,
    bounds: b
  }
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
  clearCollapseTimer()
  const b0 = petWindow.getBounds()
  const wa0 = screen.getDisplayMatching(b0).workArea
  // 拖动前先脱离贴边/窄态，恢复全宽并记下原位；拖动期间冻结贴边与缩回，
  // 避免 hover 扩宽、snapTo 缩回、dragEnd 三者在一次按下里互相打断形成循环。
  if (snapSide || !expanded) {
    restorePos = { x: Math.min(Math.max(b0.x, wa0.x), wa0.x + wa0.width - FULL_WIDTH), y: b0.y }
    snapSide = null
    expanded = false
    setBoundsAt(b0.x, b0.y, FULL_WIDTH)
    notifySnapState()
  }
  dragging = true
  const cursor = screen.getCursorScreenPoint()
  const b = petWindow.getBounds()
  dragOffset = { dx: cursor.x - b.x, dy: cursor.y - b.y }
}

export function dragMove(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  let x = Math.round(cursor.x - dragOffset.dx) + 0
  let y = Math.round(cursor.y - dragOffset.dy) + 0
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  // 拖动也钳在屏内，窗口 X 永不越出屏幕左缘（>= wa.x）
  x = Math.min(Math.max(x, wa.x), wa.x + wa.width - b.width)
  y = Math.min(Math.max(y, wa.y), wa.y + wa.height - b.height)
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
    // 自由态：保持全宽，清除贴边/缩回标志
    snapSide = null
    expanded = false
    restorePos = null
    setBoundsAt(b.x, b.y, FULL_WIDTH)
    notifySnapState()
  }
}

function snapTo(side: 'left' | 'right', wa: Electron.Rectangle): void {
  if (!petWindow) return
  clearCollapseTimer()
  const b = petWindow.getBounds()
  // 回来时要落在完全可见的位置，不能停在半掩状态，否则会来回打转
  const safeX = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - FULL_WIDTH)
  restorePos = { x: safeX, y: b.y }
  snapSide = side
  expanded = false

  // 贴边收起：窗口**保持 320 全宽**钉在屏幕边缘，立绘平移交给渲染层 CSS，
  // 绝不改窗口宽度/坐标 —— 可见的透明窗逐帧 setBounds 是左侧白/黑闪的根因
  const edgeX = Math.round(edgeWindowX(side, wa, FULL_WIDTH))
  const clampedY = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - FULL_HEIGHT)

  lastSnapAt = Date.now()
  notifySnapState()
  setBoundsAt(edgeX, clampedY, FULL_WIDTH)
  console.log(`[snap] snap ${side} → x=${edgeX} w=${FULL_WIDTH}（窗宽恒定，位移靠 CSS）`)
}

/** 光标碰到露出的那一小条，就滑回原位 */
export function restoreFromSnap(): void {
  if (!petWindow || !snapSide || !restorePos) return
  // 气泡说话期间她在屏幕里，不要被"光标碰到就滑回"抢走
  if (bubblePeek) return
  // 刚缩出去的那 0.4 秒内不响应，否则松手时光标还在窗口里，会立刻被拉回
  if (Date.now() - lastSnapAt < 400) return
  clearCollapseTimer()
  const pos = restorePos
  snapSide = null
  expanded = false
  restorePos = null
  notifySnapState()
  setBoundsAt(pos.x, pos.y, FULL_WIDTH)
  console.log(
    `[snap] restored → x=${pos.x} w=${FULL_WIDTH} (距上次缩进 ${Date.now() - lastSnapAt}ms, 光标 ${screen.getCursorScreenPoint().x},${screen.getCursorScreenPoint().y})`
  )
}

/** 贴边收起态被 hover：只翻标志让渲染层把立绘平移归零（窗口不动、不改 bounds） */
function expandWindow(): void {
  if (!petWindow || !snapSide || expanded) return
  clearCollapseTimer()
  expanded = true
  notifySnapState()
  console.log(`[snap] expand（纯 CSS 归零，窗口不动）side=${snapSide}`)
}

/** 离开后延迟缩回窄态；气泡说话/拖动期间不缩。已挂起缩回定时器就不重复清，避免每拍重排把它永远清零。 */
function scheduleCollapse(): void {
  if (!petWindow || !snapSide || !expanded) return
  if (collapseTimer) return
  collapseTimer = setTimeout(() => {
    collapseTimer = null
    if (!petWindow || !snapSide || bubblePeek || dragging) {
      console.log(`[diag] collapse 守卫拦截 peek=${bubblePeek} drag=${dragging}`)
      return
    }
    const cursor = screen.getCursorScreenPoint()
    const b = petWindow.getBounds()
    const lx = cursor.x - b.x
    const ly = cursor.y - b.y
    // 缩之前确认光标确实不在立绘实体或气泡上（按掩码判定，透明空隙不算），避免抖动缩回
    const overPet = hitPetLocal(lx, ly)
    const overBubble = hitBubbleLocal(lx, ly)
    console.log(`[diag] collapse-tick cur=${cursor.x},${cursor.y} lx=${lx} ly=${ly} overPet=${overPet} overBubble=${overBubble}`)
    if (overPet || overBubble) return
    collapsedCollapse()
  }, 180)
}

function collapsedCollapse(): void {
  if (!petWindow) return
  expanded = false
  notifySnapState()
  console.log(`[snap] collapse（纯 CSS 平移，窗口不动）side=${snapSide ?? 'right'}`)
}

function notifySnapState(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  petWindow.webContents.send('pet:snapped', {
    snapped: Boolean(snapSide),
    side: snapSide,
    visible: FULL_WIDTH,
    expanded
  })
}

/**
 * 气泡避让（方案 B）：贴边收起时窗口仍是 320 全宽，气泡本来就在窗口内、不会被裁。
 * 说话时只发 pet:peek 让立绘平移归零，**绝不改窗口 bounds** —— 左侧不再白闪/黑闪的关键。
 */
let bubblePeek = false

export function peekForBubble(on: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) {
    bubblePeek = false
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
  if (on) {
    if (bubblePeek) return
    bubblePeek = true
    sendToPet('pet:peek', { on: true })
    console.log(`[snap] bubble peek in（纯 CSS 位移，窗口不动）side=${snapSide}`)
  } else if (bubblePeek) {
    bubblePeek = false
    sendToPet('pet:peek', { on: false })
    scheduleCollapse()
    console.log(`[snap] bubble peek out（纯 CSS 位移，窗口不动）side=${snapSide}`)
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
const PET_BOX = { left: 28, top: 4, width: 264, height: 300 }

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
    const resized = img.resize({
      width: PET_BOX.width,
      height: PET_BOX.height,
      quality: 'best'
    })
    // Electron 的类型声明里 getBitmap 偶尔被标成 void，这里显式按 Buffer 取出
    const bgra = (resized as unknown as { getBitmap(): Buffer }).getBitmap() // 原始 BGRA，每像素 4 字节
    const { width, height } = PET_BOX
    const out = new Uint8Array(width * height)
    let solid = 0
    for (let i = 0; i < width * height; i++) {
      const a = bgra[i * 4 + 3] ?? 0
      out[i] = a > 24 ? 1 : 0
      if (out[i]) solid++
    }
    maskPixels = out
    console.log(`[hit] 掩码就绪 ${width}x${height}，实体像素 ${solid}`)
  } catch (err) {
    console.log(`[hit] 掩码构建失败: ${String(err)}`)
  }
}

function hitPetLocal(x: number, y: number, shiftX = 0, rotateDeg = 0): boolean {
  if (!maskPixels) return false
  // shiftX：贴边收起时立绘被 CSS 平移，掩码坐标跟着平移
  let mx = x - PET_BOX.left - shiftX
  let my = y - PET_BOX.top
  // 收起态立绘绕 (50%, 97%) 歪头 ±24°，命中点要反算回未旋转坐标，否则点空气也会命中
  if (rotateDeg) {
    const cx = PET_BOX.width / 2
    const cy = PET_BOX.height * 0.97
    const rad = (-rotateDeg * Math.PI) / 180
    const dx = mx - cx
    const dy = my - cy
    mx = cx + dx * Math.cos(rad) - dy * Math.sin(rad)
    my = cy + dx * Math.sin(rad) + dy * Math.cos(rad)
  }
  mx = Math.round(mx)
  my = Math.round(my)
  if (mx < 0 || my < 0 || mx >= PET_BOX.width || my >= PET_BOX.height) return false
  return maskPixels[my * PET_BOX.width + mx] === 1
}

/** 收起态：按掩码判定她露出来的半个身子；气泡说话（peek）时平移已归零 */
function hitCollapsedPetLocal(x: number, y: number): boolean {
  if (!snapSide) return false
  if (bubblePeek) return hitPetLocal(x, y, 0, 0)
  return hitPetLocal(x, y, COLLAPSED_SHIFT[snapSide], COLLAPSED_ROT[snapSide])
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
    // 拖动期间整窗吃鼠标，冻结贴边/扩缩判定
    hit = true
  } else if (snapSide && !expanded) {
    // 收起窄态：点中头部实体才命中并扩宽；其余透明区穿透
    hit = hitCollapsedPetLocal(lx, ly)
    if (hit) expandWindow()
  } else {
    // 展开态 / 自由态：按 alpha 掩码点身上才算命中，气泡也算命中
    hit = hitPetLocal(lx, ly) || hitBubbleLocal(lx, ly)
    // 贴边展开后，光标离开立绘/气泡才延迟缩回；回到身上则取消待发的缩回
    if (hit) clearCollapseTimer()
    else if (snapSide && expanded) scheduleCollapse()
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
  onCheckUpdate: () => void
  onQuit: () => void
  manualActive: boolean
}): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const menu = Menu.buildFromTemplate([
    { label: '打开设置', click: handlers.onSettings },
    { label: '今日战报', click: handlers.onReport },
    { label: '检查更新', click: handlers.onCheckUpdate },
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
