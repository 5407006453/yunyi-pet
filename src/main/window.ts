import path from 'node:path'
import { app, BrowserWindow, Menu, nativeImage, screen } from 'electron'
import { getSetting, setSetting } from './store/wasmSqlite'
import {
  normalizeSide,
  normalizeSkin,
  normalizeStand,
  SETTING_PET_SIDE,
  SETTING_PET_SKIN,
  SETTING_PET_STAND,
  PET_SKINS,
  DEFAULT_PET_STAND,
  type PetSide,
  type PetSkinId,
  type PetStandId
} from '../shared/petConfig'
import {
  DEFAULT_PET_FRAME,
  SETTING_PET_FRAME,
  SETTING_PET_SCALE,
  normalizeFrame,
  normalizeScale,
  resolvePetLayout,
  type PetFrame,
  type PetLayout,
  type PetPose
} from '../shared/petLayout'

let petWindow: BrowserWindow | null = null

/** 读取停靠侧设置（默认右侧）。主进程在库未就绪时也有兜底。 */
export function getPreferredSide(): PetSide {
  return normalizeSide(getSetting(SETTING_PET_SIDE), 'right')
}

/** 当前形象（默认小驿）。素材由渲染层按 id 查表，主进程只管 id 和掩码。 */
let skinId: PetSkinId = 'xiaoyi'

/** 当前站姿变体（同一皮肤下的动作）。主进程只管 id 与对应命中掩码。 */
let standId: PetStandId = DEFAULT_PET_STAND

export function getSkinId(): PetSkinId {
  return skinId
}

export function getStandId(): PetStandId {
  return standId
}

/** 换装：改设置 → 重算档位几何 → 重建命中掩码 → 通知渲染层换图。即时生效，不用重启。 */
export function setPetSkin(next: PetSkinId): void {
  skinId = normalizeSkin(next)
  setSetting(SETTING_PET_SKIN, skinId)
  // 站姿变体按皮肤各自一套，跨皮肤不沿用：重置原配站姿，避免拼出新皮肤不存在的站姿掩码
  standId = DEFAULT_PET_STAND
  setSetting(SETTING_PET_STAND, standId)
  // 水獭强制 bust，换回小驿要把全身档位还原，所以这里整体重算一次
  const prev = layout
  layout = readLayout()
  applyLayoutGeometry(prev)
  buildMask()
  notifySnapState()
  sendToPet('pet:skin', { skinId })
  sendToPet('pet:stand', { standId })
  sendToPet('pet:layout', layout)
  console.log(`[skin] switched → ${skinId}（${layout.frame} × ${layout.scale}）`)
}

/** 切换站姿：改设置 → 按新动作轮廓重建命中掩码 → 通知渲染层换图。即时生效，窗口几何不变。 */
export function setPetStand(next: PetStandId): void {
  standId = normalizeStand(next)
  setSetting(SETTING_PET_STAND, standId)
  buildMask()
  sendToPet('pet:stand', { standId })
  console.log(`[stand] switched → ${skinId}/${standId}`)
}

export function listSkins(): PetSkinId[] {
  return [...PET_SKINS]
}


/** 松手时距屏幕边缘多少像素内触发贴边 */
const SNAP_TRIGGER = 20
/**
 * 贴边还要看"鼠标离屏幕边缘多远"。
 * 为什么加这一条：窗口越宽越容易被钳到 wa.width - b.width，右缘天然贴齐屏右缘，
 * 只判窗口边缘的话，3.0 档（776 宽）几乎每次拖动松手都会被吸到边上，用户想"放在右侧但不贴边"
 * 根本做不到。加上光标距离后，得把鼠标也甩到屏幕边缘才算数。
 */
const SNAP_CURSOR_PX = 56
/**
 * 当前立绘档位（形态 × 大小）。窗口宽高、立绘框、贴边位移、歪头角度全部由它派生，
 * 这个文件里不再出现 320 / 340 / 264 / 300 / 147 / 24 这类写死的数字。
 * 改造前 bust 1.0 是 320×340 + 264×300 + left 28 + ±147 + 24°；现在贴边位移/露出比例
 * 由 petLayout 派生，露出宽度已调大到脸和躯干完整可见。
 */
let layout: PetLayout = resolvePetLayout({ frame: DEFAULT_PET_FRAME, scale: 1 })
/**
 * 当前姿态（站立 / 坐凳子）。不落盘：重启回站姿，避免下次开机看见她先坐着。
 * 由渲染层的自主行为发起，主进程负责重算几何、换掩码、重排窗口。
 */
let pose: PetPose = 'stand'
/**
 * 水獭娘只有胸像素材（一张 idle 图走四个表情），全身档位对它没有意义。
 * 直接按 bust 解析，免得切到 full 时把 264×300 的图硬塞进 240×360 的框、掩码跟着错位。
 */
function effectiveFrame(rawFrame: unknown): PetFrame {
  if (skinId === 'otter') return 'bust'
  return normalizeFrame(rawFrame)
}

/** 从设置里读档位并解析成几何（纯计算，不动窗口） */
function readLayout(): PetLayout {
  const frame = effectiveFrame(getSetting(SETTING_PET_FRAME))
  const scale = normalizeScale(getSetting(SETTING_PET_SCALE), frame)
  return resolvePetLayout({ frame, scale, pose })
}

/** 当前档位的几何快照，渲染层和 IPC 都从这里取 */
export function getPetLayout(): PetLayout {
  return layout
}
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
  // 建窗之前先把形象和档位定下来：窗口初始尺寸必须一次给对，
  // 免得先按 320×340 出现再 setBounds 长大，透明窗多跳一帧就多一次闪。
  skinId = normalizeSkin(getSetting(SETTING_PET_SKIN), 'xiaoyi')
  standId = normalizeStand(getSetting(SETTING_PET_STAND))
  layout = readLayout()
  petWindow = new BrowserWindow({
    width: layout.windowWidth,
    height: layout.windowHeight,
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
    buildMask()
    applyPreferredSide(false, true)
    petWindow?.showInactive()
    sendToPet('pet:layout', layout)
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
  const x = Math.round(edgeWindowX(side, wa, layout.windowWidth))
  // 纵向落在屏幕中下方（约 2/3 处），避免压到上方怪物血条
  const y = Math.round(wa.y + wa.height * 0.62 - layout.windowHeight / 2)
  const clampedY = Math.min(Math.max(y, wa.y), wa.y + wa.height - layout.windowHeight)
  // 位置一次性原子提交：可见透明窗绝不逐帧挪位，避免 DWM 漏底
  setBoundsAt(x, clampedY)
  notifySnapState()
  console.log(
    `[snap] applySide=${side} → x=${x} y=${clampedY} ${layout.windowWidth}x${layout.windowHeight}（${layout.frame}×${layout.scale}）`
  )
}

function setBoundsAt(x: number, y: number): void {
  if (!petWindow) return
  const ix = Math.round(x) + 0
  const iy = Math.round(y) + 0
  try {
    petWindow.setBounds({ x: ix, y: iy, width: layout.windowWidth, height: layout.windowHeight }, false)
  } catch (err) {
    console.log(`[snap] setBounds 失败 x=${ix} y=${iy}: ${String(err)}`)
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

/**
 * 档位变更后重排窗口：**底边锚定**。
 * 立绘变高时从头顶往上延伸，脚在屏幕上不跳；变矮时整体下移。
 * 贴边态顺手把 X 重贴回边缘；自由态只在越界时钳回来。
 * 整个重排是一次 setBounds 原子提交，绝不分两拍（先宽后高/先位后尺）——那是白闪的来源。
 */
function applyLayoutGeometry(prev: PetLayout | null): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const b = petWindow.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  const prevH = prev ? prev.windowHeight : layout.windowHeight
  let y = b.y + (prevH - layout.windowHeight)
  let x = b.x
  if (snapSide) {
    x = Math.round(edgeWindowX(snapSide, wa, layout.windowWidth))
  } else {
    x = Math.min(Math.max(x, wa.x), wa.x + wa.width - layout.windowWidth)
  }
  y = Math.min(Math.max(y, wa.y), wa.y + wa.height - layout.windowHeight)
  setBoundsAt(x, y)
  notifySnapState()
  console.log(
    `[layout] 重排 → x=${x} y=${y} ${layout.windowWidth}x${layout.windowHeight}（${layout.frame}×${layout.scale}）`
  )
}

/** 设置页切换形态：半身 / 全身。改设置 → 重算几何 → 重建掩码 → 通知渲染层换图和换框 */
export function setPetFrame(frame: unknown): PetLayout {
  const next = normalizeFrame(frame)
  setSetting(SETTING_PET_FRAME, next)
  // 切回半身时没有坐姿素材可用，姿态必须先回站姿，否则窗口会按坐姿尺寸算却显示胸像
  if (next !== 'full' && pose === 'sit') pose = 'stand'
  const prev = layout
  layout = readLayout()
  buildMask()
  applyLayoutGeometry(prev)
  sendToPet('pet:layout', layout)
  return layout
}

/** 设置页切换大小：1 / 1.25 / 1.5（按当前形态收敛到合法档） */
export function setPetScale(scale: unknown): PetLayout {
  const frame = effectiveFrame(getSetting(SETTING_PET_FRAME))
  const next = normalizeScale(scale, frame)
  setSetting(SETTING_PET_SCALE, String(next))
  const prev = layout
  layout = readLayout()
  buildMask()
  applyLayoutGeometry(prev)
  sendToPet('pet:layout', layout)
  return layout
}

/**
 * 切换姿态：站姿 ⇄ 坐姿（坐凳子翘二郎腿）。
 * 坐姿窗口比站姿矮、也窄一点，重排时底边锚定（applyLayoutGeometry 负责），
 * 所以"坐下"这一下看起来是原地坐下去，脚底不会跳。
 * 正在拖动/贴边收起时不切，等下一次调度再来。
 */
export function setPetPose(next: unknown): PetLayout {
  const want: PetPose = next === 'sit' ? 'sit' : 'stand'
  const frame = effectiveFrame(getSetting(SETTING_PET_FRAME))
  if (frame !== 'full' && want === 'sit') return layout
  if (want === pose) return layout
  if (dragging) return layout
  const prev = layout
  pose = want
  layout = readLayout()
  buildMask()
  applyLayoutGeometry(prev)
  sendToPet('pet:layout', layout)
  console.log(`[layout] pose=${pose} → ${layout.windowWidth}x${layout.windowHeight}`)
  return layout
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
    restorePos = {
      x: Math.min(Math.max(b0.x, wa0.x), wa0.x + wa0.width - layout.windowWidth),
      y: b0.y
    }
    snapSide = null
    expanded = false
    setBoundsAt(b0.x, b0.y)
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
  // 纵向破例：3.0 档窗高 1120、工作区只剩 1400，整窗塞进去就只剩 280px 余量，
  // 而下沿贴着屏幕底时"再往下"完全没反应，用户会以为窗口卡死。
  // 允许最多下穿 25% 窗高（脚踩出屏幕一点），换来自行决定立绘高低的空间。
  const bottomSlack = Math.round(b.height * 0.25)
  y = Math.min(Math.max(y, wa.y), wa.y + wa.height - b.height + bottomSlack)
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
  // 光标也得真的甩到屏幕边缘附近，否则窗口宽的时候右缘天然贴屏，会误吸
  const cursor = screen.getCursorScreenPoint()
  const cursorNearLeft = cursor.x - wa.x <= SNAP_CURSOR_PX
  const cursorNearRight = wa.x + wa.width - cursor.x <= SNAP_CURSOR_PX
  console.log(
    `[snap] drag-end win=${b.x},${b.y},${b.width}x${b.height} wa=${wa.x},${wa.y},${wa.width}x${wa.height} nearLeft=${nearLeft} nearRight=${nearRight} cursor=${cursor.x}(` +
      `dl=${cursor.x - wa.x} dr=${wa.x + wa.width - cursor.x})`
  )

  if (nearLeft && cursorNearLeft) {
    snapTo('left', wa)
  } else if (nearRight && cursorNearRight) {
    snapTo('right', wa)
  } else {
    // 自由态：保持全宽，清除贴边/缩回标志
    snapSide = null
    expanded = false
    restorePos = null
    setBoundsAt(b.x, b.y)
    notifySnapState()
  }
}

function snapTo(side: 'left' | 'right', wa: Electron.Rectangle): void {
  if (!petWindow) return
  clearCollapseTimer()
  const b = petWindow.getBounds()
  // 回来时要落在完全可见的位置，不能停在半掩状态，否则会来回打转
  const safeX = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - layout.windowWidth)
  restorePos = { x: safeX, y: b.y }
  snapSide = side
  expanded = false

  // 贴边收起：窗口保持当前档位的全宽钉在屏幕边缘，立绘平移交给渲染层 CSS，
  // 绝不逐帧改窗口尺寸/坐标 —— 可见的透明窗逐帧 setBounds 是左侧白/黑闪的根因
  const edgeX = Math.round(edgeWindowX(side, wa, layout.windowWidth))
  const clampedY = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - layout.windowHeight)

  lastSnapAt = Date.now()
  notifySnapState()
  setBoundsAt(edgeX, clampedY)
  console.log(
    `[snap] snap ${side} → x=${edgeX} ${layout.windowWidth}x${layout.windowHeight}（窗宽恒定，位移靠 CSS）`
  )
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
  setBoundsAt(pos.x, pos.y)
  console.log(
    `[snap] restored → x=${pos.x} ${layout.windowWidth}x${layout.windowHeight} (距上次缩进 ${Date.now() - lastSnapAt}ms, 光标 ${screen.getCursorScreenPoint().x},${screen.getCursorScreenPoint().y})`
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
    // 缩之前确认光标确实不在她附近，避免抖动缩回。
    // 三层判定，从宽到严：
    // 1) 窗口矩形内（含 8px 容差）—— 窗口本身就是她的活动范围，3.0 档立绘框两侧各 151px
    //    是素材自带的透明留白，只认掩码的话鼠标稍微偏一点就判"人走了"，反复缩回去；
    // 2) 展开姿态掩码；3) 收起姿态掩码（收起时她被平移出屏，鼠标那个点展开后会落到留白里）。
    const inWindowBox =
      lx >= -8 && ly >= -8 && lx <= layout.windowWidth + 8 && ly <= layout.windowHeight + 8
    const overPet = hitPetLocal(lx, ly) || hitCollapsedPetLocal(lx, ly) || inWindowBox
    const overBubble = hitBubbleLocal(lx, ly)
    console.log(`[diag] collapse-tick cur=${cursor.x},${cursor.y} lx=${lx} ly=${ly} inBox=${inWindowBox} overPet=${overPet} overBubble=${overBubble}`)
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
    visible: layout.windowWidth,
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

let hitTimer: ReturnType<typeof setInterval> | null = null
let dragging = false
let ignoring: boolean | null = null
/** alpha 掩码：1 = 这个像素是她的身体，能吃鼠标 */
let maskPixels: Uint8Array | null = null
/**
 * 掩码里实体像素的包围盒（立绘框本地坐标）。拖动起手判定用它，
 * 不然 3.0 档立绘两侧各 151px 是素材自带的透明留白，按上去毫无反应，
 * 用户会以为"拖不动"。外扩 GRAB_MARGIN 后，按在她身边一圈也能拎起来。
 */
let maskBox: { x0: number; y0: number; x1: number; y1: number } | null = null
const GRAB_MARGIN = 24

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
    // 掩码图跟着档位、姿态与站姿走：坐姿有独立素材（比例不同，绝不能借用站姿掩码）；
    // 复刻动作站姿的抬腿/叉腰轮廓与原配不同，全身档套用对应站姿掩码，半身档仍走表情胸像掩码。
    const name =
      pose === 'sit'
        ? skinId === 'heisi'
          ? 'pet-mask-sit-heisi.png'
          : 'pet-mask-sit.png'
        : layout.frame === 'full' && standId !== 'default' && skinId !== 'otter'
          ? `pet-mask-${skinId}-${standId}.png`
          : skinId === 'heisi'
            ? layout.frame === 'full'
              ? 'pet-mask-heisi.png'
              : 'pet-mask-heisi-bust.png'
            : layout.frame === 'full' && skinId !== 'otter'
              ? 'pet-mask-full.png'
              : skinId === 'otter'
                ? 'pet-mask-otter.png'
                : 'pet-mask.png'
    const file = path.join(app.getAppPath(), 'resources', name)
    const img = nativeImage.createFromPath(file)
    if (img.isEmpty()) {
      console.log(`[hit] 掩码图读不到: ${file}`)
      return
    }
    const { petWidth, petHeight } = layout
    const resized = img.resize({
      width: petWidth,
      height: petHeight,
      quality: 'best'
    })
    // Electron 的类型声明里 getBitmap 偶尔被标成 void，这里显式按 Buffer 取出
    const bgra = (resized as unknown as { getBitmap(): Buffer }).getBitmap() // 原始 BGRA，每像素 4 字节
    const width = petWidth
    const height = petHeight
    const out = new Uint8Array(width * height)
    let solid = 0
    let x0 = width
    let x1 = -1
    let y0 = height
    let y1 = -1
    for (let i = 0; i < width * height; i++) {
      const a = bgra[i * 4 + 3] ?? 0
      out[i] = a > 24 ? 1 : 0
      if (out[i]) {
        solid++
        const px = i % width
        const py = (i - px) / width
        if (px < x0) x0 = px
        if (px > x1) x1 = px
        if (py < y0) y0 = py
        if (py > y1) y1 = py
      }
    }
    maskPixels = out
    maskBox = solid > 0 ? { x0, y0, x1, y1 } : null
    console.log(
      `[hit] 掩码就绪 ${name} ${width}x${height}，实体像素 ${solid}，bbox=${maskBox ? `${x0},${y0}-${x1},${y1}` : '无'}`
    )
  } catch (err) {
    console.log(`[hit] 掩码构建失败: ${String(err)}`)
  }
}

function hitPetLocal(x: number, y: number, shiftX = 0, rotateDeg = 0, flipX = false): boolean {
  if (!maskPixels) return false
  const { petLeft, petTop, petWidth, petHeight } = layout
  // shiftX：贴边收起时立绘被 CSS 平移，掩码坐标跟着平移
  let mx = x - petLeft - shiftX
  let my = y - petTop
  // 收起态立绘绕 (50%, 97%) 倾斜 ±rot°，命中点要反算回未旋转坐标，否则点空气也会命中
  if (rotateDeg) {
    const cx = petWidth / 2
    const cy = petHeight * 0.97
    const rad = (-rotateDeg * Math.PI) / 180
    const dx = mx - cx
    const dy = my - cy
    mx = cx + dx * Math.cos(rad) - dy * Math.sin(rad)
    my = cy + dx * Math.sin(rad) + dy * Math.cos(rad)
  }
  // 贴左收起整层水平镜像：命中点按立绘宽反查回未翻转的素材坐标
  if (flipX) mx = petWidth - mx
  mx = Math.round(mx)
  my = Math.round(my)
  // 先看像素，再看包围盒外扩一圈：3.0 档立绘两侧各 151px 是透明留白，
  // 只认像素的话必须精确点在她身上才能拖动，手感像"拖不动"
  if (mx < -GRAB_MARGIN || my < -GRAB_MARGIN || mx >= petWidth + GRAB_MARGIN || my >= petHeight + GRAB_MARGIN) {
    return false
  }
  if (mx >= 0 && my >= 0 && mx < petWidth && my < petHeight && maskPixels[my * petWidth + mx] === 1) {
    return true
  }
  if (!maskBox) return false
  return (
    mx >= maskBox.x0 - GRAB_MARGIN &&
    mx <= maskBox.x1 + GRAB_MARGIN &&
    my >= maskBox.y0 - GRAB_MARGIN &&
    my <= maskBox.y1 + GRAB_MARGIN
  )
}

/** 收起态：按掩码判定她露出来的身子；气泡说话（peek）时平移已归零、不镜像 */
function hitCollapsedPetLocal(x: number, y: number): boolean {
  if (!snapSide) return false
  if (bubblePeek) return hitPetLocal(x, y, 0, 0)
  return hitPetLocal(x, y, layout.shift[snapSide], layout.rotate[snapSide], snapSide === 'left')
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
