/**
 * 灵宠立绘尺寸中枢（形态 × 大小 二维档位）
 *
 * 为什么要有这个文件：
 * 立绘框的尺寸原先硬编码在四处（main/window.ts 的 FULL_WIDTH/FULL_HEIGHT/PET_BOX/
 * COLLAPSED_*、PetView.tsx 的 PET_BOX、style.css 的 .petWrap）。四处各写一遍，
 * 任何一处改漏就是"点击能穿帮、掩码对不上、贴边露半个空气"。
 * 现在全部收敛到这里：主进程、渲染层、CSS 变量都从同一个 resolvePetLayout 取值。
 *
 * 档位设计（用户拍板：形态和大小完全交给用户自选，不做自动避让）：
 * - bust 半身（胸像，大头贴）：基准 264×300，1.0 / 1.25
 * - full 全身（完整立绘）：基准 240×360（= 2:3，与 1254×1881 母版同比例），1.0 / 1.25 / 1.5 / 2.0 / 2.5 / 3.0
 *   2:3 构图里人头只占整高 1/8，1.0 档脸才 33px、2.0 档 66px，都属于"认得出但看不清"。
 *   2.5 档脸 ≈82px、3.0 档 ≈100px 才够看清五官，代价是窗口 656×940 / 776×1120 很占屏。
 *
 * 贴边位移与露出宽度都由 REVEAL_RATIO 派生（见下方常量）；收起态只把立绘外缘发梢/
 * 留白推出屏外，脸和躯干保持完整可见，不再复现改造前只露一条窄边的老值。
 */

export type PetFrame = 'bust' | 'full'

/**
 * 姿态：站立 / 坐着（搬凳子翘二郎腿）。
 * 坐姿只在 full 形态存在，且用的是独立素材与独立母版尺寸 —— 坐姿图是"方形"的
 * （翘腿 + 凳子），沿用 240×360 会让窗口照样 1120 高、照样不能下移，
 * 那就白做了。坐姿母版 202×312（与坐姿 5x 素材 1010×1559 同比例），
 * 3.0 档窗口 662×976，比站姿矮 144px。
 */
export type PetPose = 'stand' | 'sit'

export const PET_FRAMES: readonly PetFrame[] = ['bust', 'full'] as const

/** 设置项键：立绘形态（bust 半身 / full 全身） */
export const SETTING_PET_FRAME = 'pet_frame'
/** 设置项键：立绘大小（1 / 1.25 / 1.5，按形态各有允许范围） */
export const SETTING_PET_SCALE = 'pet_scale'

export const DEFAULT_PET_FRAME: PetFrame = 'full'
/** 默认 1.5：1.0 档整个人高只有 324px、头 ≈45px，五官根本看不清（站长实测后拍的） */
export const DEFAULT_PET_SCALE = 1.5

/** 每种形态允许的尺寸倍数（全身 2.5 / 3.0 是为"既要全身又要看清脸"补的高档，极限档窗口 776×1120） */
export const PET_SCALE_OPTIONS: Record<PetFrame, readonly number[]> = {
  bust: [1, 1.25],
  full: [1, 1.25, 1.5, 2, 2.5, 3]
}

export const PET_FRAME_LABELS: Record<PetFrame, { name: string; hint: string }> = {
  bust: { name: '半身', hint: '大头贴 · 胸像构图，脸最清楚' },
  full: { name: '全身', hint: '完整立绘 · 从头到脚，会更高也更占地方' }
}

/** 各形态的 1.0 档基准立绘框（与素材母版 1:1） */
const BASE: Record<PetFrame, { width: number; height: number }> = {
  bust: { width: 264, height: 300 },
  full: { width: 240, height: 360 }
}

/** 坐姿母版：与 xiaoyi_sit@5x.webp（1010×1559）同比例，1.0 = 202×312 */
const SIT_BASE = { width: 202, height: 312 }

/** 窗口左右各留的透明余量（贴边时立绘要平移出屏，余量用来藏） */
const WINDOW_PAD_X = 56
/** 窗口底部余量：气泡、同步小云朵画在窗口内，头顶/脚底不能被裁 */
const WINDOW_PAD_Y = 40
/** 窗口最窄 320，太窄会让气泡换行到不可读 */
const WINDOW_MIN_WIDTH = 320
/** 立绘在窗口内的基准 top（半身/坐姿沿用：顶部只留 4px，余量都放底部） */
const PET_TOP = 4
/**
 * 全身站姿顶部气泡带：站姿立绘耳尖离图顶只有约 5% 高，气泡高约一行（≈38px），
 * 不单独留出顶部空间的话气泡会直接扣在猫耳和头顶头发上。这里把全身站姿的立绘整体下压，
 * 在窗顶腾出一条气泡带（气泡落在耳尖上方、不遮头）；底部只留少量防裁切余量。
 * 半身胸像与坐姿母版构图不同，沿用 PET_TOP / WINDOW_PAD_Y，不受影响。
 */
const STAND_FULL_TOP_PAD = 32
const STAND_FULL_BOTTOM_PAD = 24
/**
 * 贴边收起时露出的立绘宽度占立绘宽的比例（按形态分档）。
 * - 全身/坐姿：母版双眼（青色虹膜）右缘约在立绘宽 58~61%，取 0.60 让收起态只露头肩与
 *   整张脸，躯干四肢大部藏出屏外；再小会切到右眼/半张脸。
 * - 半身胸像：脸和肩膀几乎占满整框，没有两侧留白可藏，沿用 0.92 只收外缘发梢，避免切脸。
 * 左右两侧用同一比例。
 */
const REVEAL_RATIO_FULL = 0.6
const REVEAL_RATIO_BUST = 0.92
/**
 * 收起态歪头角度：胸像只转脑袋，24° 是它的设计特征；
 * 全身改成 0° —— 近千像素高的人整体倾斜 8°，看起来像突然往后仰倒，很怪（站长实测反馈）。
 * 全身收起只做平移，不做旋转。
 */
const ROT_DEG: Record<PetFrame, number> = { bust: 24, full: 0 }

export interface PetLayout {
  frame: PetFrame
  /** 当前姿态：坐姿只在 full 形态成立 */
  pose: PetPose
  scale: number
  /** 立绘框宽高（渲染层 .petWrap、掩码画布都用这个） */
  petWidth: number
  petHeight: number
  /** 窗口宽高（主进程 setBounds 用这个） */
  windowWidth: number
  windowHeight: number
  /** 立绘在窗口内的基准坐标（展开态） */
  petLeft: number
  petTop: number
  /** 贴边收起时露出的宽度 */
  revealWidth: number
  /** 收起态立绘相对展开态的横向位移（用 CSS 的 left 叠加，不用 transform） */
  shift: { left: number; right: number }
  /** 收起态歪头角度（正数朝左，负数朝右） */
  rotate: { left: number; right: number }
}

export function normalizeFrame(value: unknown, fallback: PetFrame = DEFAULT_PET_FRAME): PetFrame {
  return value === 'bust' || value === 'full' ? value : fallback
}

/** 大小落到该形态允许的档位；非法值取最近的合法档，再不行取默认 */
export function normalizeScale(value: unknown, frame: PetFrame): number {
  const allowed = PET_SCALE_OPTIONS[frame]
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN
  if (Number.isFinite(n)) {
    const exact = allowed.find((item) => Math.abs(item - n) < 0.001)
    if (exact) return exact
    // 换形态后原档位不存在（1.5 换到 bust）时，落到上限而不是回 1.0，别让用户觉得被偷偷缩小
    const capped = allowed.reduce((best, item) => (item > n ? best : item), allowed[0])
    return capped
  }
  return allowed.includes(DEFAULT_PET_SCALE) ? DEFAULT_PET_SCALE : allowed[0]
}

/**
 * 唯一入口：给形态 + 大小，算出窗口、立绘框、贴边位移与歪头角度。
 * 纯函数，不读设置、不碰 Electron，主进程和渲染层可以各算一次而结果必然一致。
 */
export function resolvePetLayout(input: {
  frame?: unknown
  scale?: unknown
  pose?: unknown
}): PetLayout {
  const frame = normalizeFrame(input.frame)
  const scale = normalizeScale(input.scale, frame)
  // 坐姿只有全身形态才有素材，半身/水獭一律站姿
  const pose: PetPose = frame === 'full' && input.pose === 'sit' ? 'sit' : 'stand'
  const base = pose === 'sit' ? SIT_BASE : BASE[frame]

  const petWidth = Math.round(base.width * scale)
  const petHeight = Math.round(base.height * scale)
  // 全身站姿：顶部腾气泡带、立绘下压，顶部带计入窗口高；
  // 半身/坐姿沿用原口径：顶部 4px 不单独占高，窗口高 = 立绘高 + 底部 40px 余量
  const standFull = frame === 'full' && pose === 'stand'
  const petTop = standFull ? STAND_FULL_TOP_PAD : PET_TOP
  const windowWidth = Math.max(WINDOW_MIN_WIDTH, petWidth + WINDOW_PAD_X)
  const windowHeight = standFull
    ? petHeight + STAND_FULL_TOP_PAD + STAND_FULL_BOTTOM_PAD
    : petHeight + WINDOW_PAD_Y
  const petLeft = Math.round((windowWidth - petWidth) / 2)
  const revealRatio = frame === 'bust' ? REVEAL_RATIO_BUST : REVEAL_RATIO_FULL
  const revealWidth = Math.round(petWidth * revealRatio)

  // 右侧贴边：把立绘往右推，让它右边缘刚好停在窗口右缘外 revealWidth 之外
  //   立绘左缘 = windowWidth - revealWidth ⇒ 窗口里看到的是立绘的靠内那一侧
  // 左侧贴边镜像对称。位移量随 REVEAL_RATIO 与档位派生，主进程/渲染层命中都读这一组。
  const shiftRight = windowWidth - revealWidth - petLeft
  const shiftLeft = revealWidth - petWidth - petLeft

  // 坐姿同样不旋转：凳子跟着人一起歪会很怪
  const rot = pose === 'sit' ? 0 : ROT_DEG[frame]

  return {
    frame,
    pose,
    scale,
    petWidth,
    petHeight,
    windowWidth,
    windowHeight,
    petLeft,
    petTop,
    revealWidth,
    shift: { left: shiftLeft, right: shiftRight },
    rotate: { left: rot, right: -rot }
  }
}
