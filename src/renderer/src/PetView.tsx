import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent
} from 'react'
import { getPetConfig, getStand, DEFAULT_PET_ID } from './pet-config'
import { playAiAlert, playVoice, voiceForExpression, voiceKeyForReminder } from './voice'
import { normalizeUserTitle, withUserTitle } from './userTitle'
import type { PetEvent, PetMood } from './env'
import { firstImageFromDataTransfer, stageDroppedImage } from './quick-entry/imageDrop'
import { OCR_DROP_SUB, OCR_DROP_TITLE } from '../../shared/ocrCopy'

/** 拖动起手在实体包围盒外放开的容差（px），与主进程 window.ts 的 GRAB_MARGIN 保持一致 */
const GRAB_MARGIN = 24
import {
  normalizeOcrBubbleFont,
  OCR_BUBBLE_FONT_SETTING_KEY
} from '../../shared/ocr'
import {
  DEFAULT_PET_FRAME,
  DEFAULT_PET_SCALE,
  resolvePetLayout,
  type PetLayout
} from '../../shared/petLayout'
import {
  DEFAULT_PET_ACTION_MODE,
  DEFAULT_PET_SIT,
  SETTING_PET_ACTIONS,
  SETTING_PET_SIT,
  normalizeActionMode,
  normalizePetSit,
  type PetActionMode
} from '../../shared/petAction'

/**
 * 当前形象配置（多形象架构预留：未来按 pet_id 切换皮肤，资源从 pet-config 查表）。
 * 四个正式状态（P0-D3 表情状态机）：
 * - cold      热键唤出快记框时的"待机·冷酷"
 * - thinking  按 Enter 解析那一下（复用待机立绘 + 轻微前倾动效，不额外占体积）
 * - ok        确认卡弹出（解析成功、可以确认）
 * - warn      解析失败 / 缺成本费率被拦下（指着账本）
 */
const PET = getPetConfig(DEFAULT_PET_ID)
/** 当前形象的心情表（换装后按 id 重新查，组件状态机完全不变） */
function moodsOf(config: ReturnType<typeof getPetConfig>) {
  return (
    Object.values(config.expressions) as { mood: PetMood; label: string; src: string; src2x?: string }[]
  ).map((e) => ({ id: e.mood, label: e.label, src: e.src, src2x: e.src2x }))
}

type MoodId = PetMood

/** 小驿本体：只负责立绘、拖动、贴边、表情状态机、气泡。设置界面在独立窗口里 */
export default function PetView() {
  const [mood, setMood] = useState<MoodId>('cold')
  const [snapAt, setSnapAt] = useState<'left' | 'right' | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [peeking, setPeeking] = useState(false)
  const [skinId, setSkinId] = useState<string>(DEFAULT_PET_ID)
  /** 站姿变体 id（同一皮肤下的不同全身动作）；主进程是真值源 */
  const [standId, setStandId] = useState<string>('default')
  /**
   * 立绘档位（形态 × 大小）。初始按默认值算一份，挂载后立刻向主进程要真值 ——
   * 主进程是唯一真值源，渲染层不自己读设置，避免两边各算一份对不上。
   */
  const [layout, setLayout] = useState<PetLayout>(() =>
    resolvePetLayout({ frame: DEFAULT_PET_FRAME, scale: DEFAULT_PET_SCALE })
  )
  /**
   * 切档瞬间禁用 .petWrap 的 left/transform 过渡。
   * 窗口尺寸是瞬变的，立绘若还慢慢滑 0.32s，会先错位再归位，看起来像抖了一下。
   */
  const [switching, setSwitching] = useState(false)
  const [bubble, setBubble] = useState<string | null>(null)
  const [bubbleFont, setBubbleFont] = useState(16)
  /** 自动同步成功/失败时头顶飘的小云朵，不占气泡位置 */
  const [syncPuff, setSyncPuff] = useState<'ok' | 'warn' | null>(null)
  const [pending, setPending] = useState(0)
  const [dragHover, setDragHover] = useState(false)
  /** 自主动作总开关（小驿设置 → 动作）：fixed = 原地不动，只留呼吸与眨眼 */
  const [actionMode, setActionMode] = useState<PetActionMode>(DEFAULT_PET_ACTION_MODE)
  /** 坐姿偏好（小驿设置 → 坐姿）：on = 允许坐下；贴边落座与自主坐站循环都先看它 */
  const [sitAllowed, setSitAllowed] = useState(DEFAULT_PET_SIT === 'on')
  /**
   * 一次性小动作：poke（被戳一下） / sway（待机时自己晃一下）。
   * 只做一次性动画，结束后立刻回 null —— 常驻旋转会让整张图每帧重采样，白毛边缘会糊。
   */
  const [act, setAct] = useState<'poke' | 'sway' | 'bump' | null>(null)
  const actTimer = useRef<number | null>(null)
  /** 眨眼：只是切换眼部叠加层的 opacity，不做位移 */
  const [blink, setBlink] = useState(false)

  /** 播一次性小动作（动画时长到点自动收回，绝不留常驻 transform） */
  const playAct = useCallback((kind: 'poke' | 'sway' | 'bump', ms: number) => {
    if (actTimer.current) window.clearTimeout(actTimer.current)
    setAct(null)
    // 先清再设：连续两次同一个动作时，React 认为 state 没变就不会重启动画
    requestAnimationFrame(() => {
      setAct(kind)
      actTimer.current = window.setTimeout(() => {
        setAct(null)
        actTimer.current = null
      }, ms)
    })
  }, [])
  const dragDepth = useRef(0)

  const revertTimer = useRef<number | null>(null)
  const maskRef = useRef<ImageData | null>(null)
  /** 掩码实体像素包围盒（立绘框本地坐标），拖动起手用它做"外扩一圈"兜底 */
  const maskBoxRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /** 已按下、等待是否越过拖动阈值（单击不通知主进程） */
  const active = useRef(false)
  /** 越过阈值、已进入拖动（dragStart 已发主进程） */
  const dragging = useRef(false)
  const dragOrigin = useRef({ x: 0, y: 0, moved: false })
  const snapped = useRef(false)
  /** 同 snapped，但走 state —— 贴边固定坐姿要能触发重渲染 */
  const [snappedNow, setSnappedNow] = useState(false)
  const expandedRef = useRef(false)
  const snapVisible = useRef(120)
  const lastClickAt = useRef(0)
  const moodIndex = useRef(0)
  const bubbleTimer = useRef<number | null>(null)
  const syncPuffTimer = useRef<number | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const pendingRef = useRef(0)
  const voiceOnRef = useRef(true)
  const voiceVolRef = useRef(0.9)
  const userTitleRef = useRef('')
  /** 立绘框：窗口内坐标与尺寸全部来自 layout，和主进程 buildMask 用同一份数 */
  const PET_BOX = {
    left: layout.petLeft,
    top: layout.petTop,
    width: layout.petWidth,
    height: layout.petHeight
  }
  /** 收起态平移/歪头：主进程 hitCollapsedPetLocal 用 layout.shift/rotate，CSS 用同名变量 */
  const COLLAPSED_SHIFT = layout.shift
  const COLLAPSED_ROT = layout.rotate

  /** 换装：整个状态机只依赖"当前形象的资源表"，不认具体是谁 */
  const PET = getPetConfig(skinId)
  // 直接派生（形象由 skinId 决定，无需 useMemo）；必须在下方交互 effect 之前声明，
  // 否则 effect 闭包会进入 MOODS 的暂时性死区（TS2552 / 运行期 ReferenceError）
  const MOODS = moodsOf(PET)
  /** 当前站姿变体（兜底原配第 0 套）；全身立绘按它取素材与命中掩码 */
  const STAND = getStand(PET, standId)

  // 用立绘的 alpha 通道做拖动起手判定（光标只有落在她身上才会给我们 mousedown）
  useEffect(() => {
    const config = getPetConfig(skinId)
    const stand = getStand(config, standId)
    const useFull = layout.frame === 'full' && Boolean(config.full)
    const sitting = layout.pose === 'sit' && Boolean(config.sit)
    // 掩码也要用最大那张素材：小图放大到档位尺寸再取 alpha，边缘会被糊出半透明带，命中跟着发虚
    const artSrc = sitting
      ? (config.sit5x ?? config.sit4x ?? config.sit3x ?? config.sit2x ?? (config.sit as string))
      : useFull
        ? (stand?.full5x ?? stand?.full4x ?? stand?.full3x ?? stand?.full2x ?? (stand?.full as string))
        : (config.main2x ?? config.main)
    const img = new Image()
    img.src = artSrc
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = layout.petWidth
      canvas.height = layout.petHeight
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.clearRect(0, 0, layout.petWidth, layout.petHeight)
      // 按框的宽高比绘制（立绘是 contain），不要压成正方形
      ctx.drawImage(img, 0, 0, layout.petWidth, layout.petHeight)
      const data = ctx.getImageData(0, 0, layout.petWidth, layout.petHeight)
      maskRef.current = data
      // 顺手算实体包围盒：拖动起手要允许"按在她身边一圈"，见 hitPet
      let x0 = layout.petWidth
      let x1 = -1
      let y0 = layout.petHeight
      let y1 = -1
      for (let py = 0; py < layout.petHeight; py++) {
        for (let px = 0; px < layout.petWidth; px++) {
          if (data.data[(py * layout.petWidth + px) * 4 + 3] > 24) {
            if (px < x0) x0 = px
            if (px > x1) x1 = px
            if (py < y0) y0 = py
            if (py > y1) y1 = py
          }
        }
      }
      maskBoxRef.current = x1 >= 0 ? { x0, y0, x1, y1 } : null
    }
    // pose 也要进依赖：坐姿换图换框后，掩码必须跟着换成坐姿素材，否则点她身上不认；
    // standId 进依赖：切站姿变体后命中 alpha 要按新动作轮廓重建。
  }, [skinId, standId, layout.frame, layout.pose, layout.petWidth, layout.petHeight])

  // 尺寸/位置一变就短暂关掉过渡，让立绘跟随窗口瞬变，别先错位再慢慢滑回去
  useEffect(() => {
    setSwitching(true)
    const timer = window.setTimeout(() => setSwitching(false), 420)
    return () => window.clearTimeout(timer)
  }, [layout.petWidth, layout.petHeight, layout.petLeft, layout.petTop])

  const flash = useCallback((id: MoodId, backTo: MoodId | null = 'cold') => {    setMood(id)
    if (revertTimer.current) window.clearTimeout(revertTimer.current)
    if (backTo) revertTimer.current = window.setTimeout(() => setMood(backTo), 2200)
  }, [])

  const showBubble = useCallback((text: string) => {
    setBubble(text)
    if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current)
    bubbleTimer.current = window.setTimeout(() => setBubble(null), 7000)
  }, [])

  /** 气泡跟着内容走：把窗口内坐标报给主进程，主进程才允许气泡吃鼠标 */
  useEffect(() => {
    const el = bubbleRef.current
    const pendingBubble = pending > 0
    if (pendingBubble && el) {
      const r = el.getBoundingClientRect()
      window.petApi.reportBubbleRect({ x: r.left, y: r.top, w: r.width, h: r.height })
    } else {
      window.petApi.reportBubbleRect(null)
    }
  }, [pending, bubble])

  useEffect(() => {
    void (async () => {
      const vOn = await window.petApi.getSetting('voice_enabled')
      if (vOn !== null) {
        voiceOnRef.current = vOn === '1'
      }
      const vVol = await window.petApi.getSetting('voice_volume')
      if (vVol !== null && Number(vVol) > 0) voiceVolRef.current = Math.min(1, Number(vVol))
      userTitleRef.current = normalizeUserTitle(await window.petApi.getSetting('pet_user_title'))
      setBubbleFont(normalizeOcrBubbleFont(await window.petApi.getSetting(OCR_BUBBLE_FONT_SETTING_KEY)))

      // 窗口重载/刚起来时把主进程那边的状态拉回来
      const st = await window.petApi.getPetState()
      if (st?.mood) setMood(st.mood)
      setPending(Number(st?.pending ?? 0))
      pendingRef.current = Number(st?.pending ?? 0)
      // 换装：当前形象来自设置（默认小驿）
      const skin = await window.petApi.getPetSkin()
      if (skin) setSkinId(skin)
      // 站姿变体：当前动作来自设置（默认原配站姿）
      const stand = await window.petApi.getPetStand()
      if (stand) setStandId(stand)
      // 档位（形态×大小）以主进程为准：设置页切完、或窗口重载后都要拉一次
      const lay = await window.petApi.getPetLayout()
      if (lay) setLayout(lay)
      // 初始挂载时主动拉一次贴边侧别：主进程 ready-to-show 落位可能早于本监听注册，
      // 不补这一拍，左侧初始停靠会停在 none（立绘不被 CSS 推出边缘）。
      const side = await window.petApi.getPetSide()
      const isSnap = await window.petApi.isSnapped()
      if (isSnap) {
        snapped.current = true
        setSnappedNow(true)
        setSnapAt(side)
      }
    })()

    window.petApi.onPetSkin((id) => {
      if (id) setSkinId(id)
    })
    window.petApi.onPetStand((id) => {
      if (id) setStandId(id)
    })
    window.petApi.onPetLayout((next) => {
      if (next) setLayout(next)
    })
    window.petApi.onPetPeek((on) => setPeeking(on))

    // 自主动作的开关是设置页写的普通键，改完主进程会广播 settings:changed，这里重读一遍
    const readActions = async (): Promise<void> => {
      const m = await window.petApi.getSetting(SETTING_PET_ACTIONS)
      setActionMode(normalizeActionMode(m))
      const s = await window.petApi.getSetting(SETTING_PET_SIT)
      setSitAllowed(normalizePetSit(s) === 'on')
    }
    void readActions()
    window.petApi.onSettingsChanged(() => void readActions())

    window.petApi.onSnapChange((s, side, visible, exp) => {
      snapped.current = s
      setSnappedNow(Boolean(s))
      expandedRef.current = exp
      snapVisible.current = visible
      setSnapAt(s ? side : null)
      setExpanded(exp)
    })

    // 解析器 → 表情状态机
    window.petApi.onPetMood((m: PetMood) => {
      if (revertTimer.current) window.clearTimeout(revertTimer.current)
      setMood(m)
    })

    // 有几张确认卡没处理 → 气泡提示
    window.petApi.onPetPending((count: number) => {
      pendingRef.current = count
      setPending(count)
    })

    window.petApi.onPetEvent((payload: PetEvent) => {
      if (payload.kind === 'reminder') {
        // 每小时提醒保留原来的“x 点了，…”句式；文案本身由用户在提醒页维护。
        const title =
          payload.repeat === 'hourly'
            ? `${payload.hour} 点了，${payload.name}`
            : payload.name
        showBubble(`⏰ ${title}`)
        flash('warn')
        // 每条提醒可自带 voice（设置页可选）；老数据没有 voice 时按名字兜底（帮战/飞贼/资材/日常）
        playVoice(
          voiceKeyForReminder(payload.name, payload.voice),
          voiceOnRef.current,
          voiceVolRef.current
        )
      } else if (payload.kind === 'tab') {
        showBubble(`📒 ${payload.name}`)
        flash('thinking')
        playVoice('curious', voiceOnRef.current, voiceVolRef.current)
      } else if (payload.kind === 'ocr-match') {
        showBubble(`🏮 ${withUserTitle(payload.phrase, userTitleRef.current)}`)
        flash('warn')
        // voice 是主进程按提醒方式算好的提示：地点名 / 场景 id / alert_generic。
        // 不能先用 scenes[0]，否则封妖永远命中 fengyao，地点语音会被跳过。
        playAiAlert(
          payload.voice || payload.group || payload.scenes?.[0] || '',
          voiceOnRef.current,
          voiceVolRef.current,
          userTitleRef.current
        )
      } else if (payload.kind === 'sync') {
        if (payload.phase === 'auto') {
          // 自动同步只冒一朵小云，不打断正在看的速记/气泡
          setSyncPuff(payload.ok ? 'ok' : 'warn')
          if (syncPuffTimer.current) window.clearTimeout(syncPuffTimer.current)
          syncPuffTimer.current = window.setTimeout(() => {
            syncPuffTimer.current = null
            setSyncPuff(null)
          }, 2400)
        } else {
          showBubble(payload.text)
          flash(payload.phase === 'start' ? 'thinking' : payload.ok ? 'ok' : 'warn')
        }
      }
    })

    // 设置窗口改了音量/开关，小驿这边即时生效
    window.petApi.onSettingsChanged?.(() => {
      void (async () => {
        const vOn = await window.petApi.getSetting('voice_enabled')
        voiceOnRef.current = vOn === null ? true : vOn === '1'
        const vVol = await window.petApi.getSetting('voice_volume')
        if (vVol !== null && Number(vVol) > 0) voiceVolRef.current = Math.min(1, Number(vVol))
        userTitleRef.current = normalizeUserTitle(await window.petApi.getSetting('pet_user_title'))
        setBubbleFont(normalizeOcrBubbleFont(await window.petApi.getSetting(OCR_BUBBLE_FONT_SETTING_KEY)))
      })()
    })

    // 右键：主进程弹菜单（设置 / 手动计时 / 隐藏 / 退出）
    const onCtx = (e: MouseEvent) => {
      e.preventDefault()
      window.petApi.showMenu()
    }
    window.addEventListener('contextmenu', onCtx)
    return () => window.removeEventListener('contextmenu', onCtx)
  }, [flash, showBubble])

  /** 光标是否落在小驿身体上（按 alpha 判定，透明边缘不算；收起态要补偿平移+歪头）。
   *  flipX：贴左收起时整层水平镜像，命中点要按立绘宽反查回未翻转的素材坐标。 */
  const hitPet = useCallback((cx: number, cy: number, shiftX = 0, rotateDeg = 0, flipX = false): boolean => {
    const mask = maskRef.current
    if (!mask) return false
    let x = cx - PET_BOX.left - shiftX
    let y = cy - PET_BOX.top
    if (rotateDeg) {
      const ox = PET_BOX.width / 2
      const oy = PET_BOX.height * 0.97
      const rad = (-rotateDeg * Math.PI) / 180
      const dx = x - ox
      const dy = y - oy
      x = ox + dx * Math.cos(rad) - dy * Math.sin(rad)
      y = oy + dx * Math.sin(rad) + dy * Math.cos(rad)
    }
    if (flipX) x = PET_BOX.width - x
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= PET_BOX.width || y >= PET_BOX.height) {
      // 出框了还要看一眼"包围盒外扩一圈"：全身档立绘两侧是透明留白，
      // 只认像素的话贴着她按都拖不动，手感像卡死。主进程 hitPetLocal 用同一套规则。
      const bx = maskBoxRef.current
      if (!bx) return false
      return (
        x >= bx.x0 - GRAB_MARGIN &&
        x <= bx.x1 + GRAB_MARGIN &&
        y >= bx.y0 - GRAB_MARGIN &&
        y <= bx.y1 + GRAB_MARGIN
      )
    }
    if (mask.data[(y * PET_BOX.width + x) * 4 + 3] > 24) return true
    const bx = maskBoxRef.current
    if (!bx) return false
    return (
      x >= bx.x0 - GRAB_MARGIN &&
      x <= bx.x1 + GRAB_MARGIN &&
      y >= bx.y0 - GRAB_MARGIN &&
      y <= bx.y1 + GRAB_MARGIN
    )
    // 档位一变，立绘框和掩码画布都换了，命中换算必须跟着重算
  }, [PET_BOX.left, PET_BOX.top, PET_BOX.width, PET_BOX.height])

  /** 待确认气泡是可点的，别让它被当成拖动起手 */
  const overBubble = useCallback((cx: number, cy: number): boolean => {
    if (pendingRef.current <= 0) return false
    const el = bubbleRef.current
    if (!el) return false
    const r = el.getBoundingClientRect()
    return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
  }, [])

  /** 贴边收起态：按掩码判定她露出的身子（补偿收起平移与歪头；贴左镜像要反查坐标），透明边缘不响应 */
  const overSnapBody = useCallback(
    (cx: number, cy: number): boolean => {
      const side = snapAt
      if (!side) return false
      return hitPet(cx, cy, COLLAPSED_SHIFT[side], COLLAPSED_ROT[side], side === 'left')
    },
    [snapAt, hitPet]
  )

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!active.current) return
      const dx = e.clientX - dragOrigin.current.x
      const dy = e.clientY - dragOrigin.current.y
      // 越过阈值才真正进入拖动：此时才通知主进程脱离贴边/窄态并跟随
      if (!dragging.current && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
        dragging.current = true
        dragOrigin.current.moved = true
        window.petApi.dragStart()
      }
      if (dragging.current) window.petApi.dragMove()
    }

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      if (overBubble(e.clientX, e.clientY)) return
      // 收起窄态整条可点；展开/自由态按 alpha 掩码点身上
      const overPet = snapped.current && !expandedRef.current
        ? overSnapBody(e.clientX, e.clientY)
        : hitPet(e.clientX, e.clientY)
      if (!overPet) return
      active.current = true
      dragging.current = false
      dragOrigin.current = { x: e.clientX, y: e.clientY, moved: false }
    }

    const onUp = () => {
      const wasDragging = dragging.current
      active.current = false
      dragging.current = false
      // 只有真正拖动过才通知主进程 dragEnd（松手贴边/自由落位）；纯单击不发，避免被误判成拖动贴边
      if (wasDragging) window.petApi.dragEnd()
      if (dragOrigin.current.moved) return

      const now = Date.now()
      const isDouble = now - lastClickAt.current < 320
      lastClickAt.current = now

      if (isDouble) {
        // 双击直接开设置窗口（不再是小屏面板）
        lastClickAt.current = 0
        void window.petApi.openSettings()
        flash('warn')
        return
      }

      moodIndex.current = (moodIndex.current + 1) % MOODS.length
      const next = MOODS[moodIndex.current].id
      flash(next)
      playVoice(voiceForExpression(next), voiceOnRef.current, voiceVolRef.current)
      // 全身档的表情九宫格对不上，单击至少给个"被戳一下"的身体反馈
      playAct('poke', 460)
    }

    // 失焦只清本地按下/拖动标志，不向主进程发 dragEnd：透明置顶窗失焦不应被当成松手贴边
    const onBlur = () => {
      active.current = false
      dragging.current = false
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onBlur)

    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [flash, hitPet, overSnapBody, overBubble, MOODS, playAct])

  /* ---------------- 拖拽图片：直接拖到小驿身上也能识别 ---------------- */
  const hasFiles = (e: ReactDragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')

  const onDragEnter = (e: ReactDragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth.current += 1
    setDragHover(true)
  }

  const onDragOver = (e: ReactDragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    setDragHover(true)
  }

  const onDragLeave = (e: ReactDragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragHover(false)
  }

  const onDrop = async (e: ReactDragEvent): Promise<void> => {
    e.preventDefault()
    dragDepth.current = 0
    setDragHover(false)
    const file = firstImageFromDataTransfer(e.dataTransfer)
    if (!file) {
      showBubble('只支持 png / jpg / webp 图片')
      flash('warn')
      return
    }
    try {
      await stageDroppedImage(file)
      showBubble('收到截图，正在打开速记…')
      flash('ok')
    } catch (err) {
      showBubble((err as Error)?.message ?? '图片读取失败')
      flash('warn')
    }
  }

  /** 文件掉到透明区域也不能让 Electron 把窗口导航成本地文件 */
  useEffect(() => {
    const prevent = (e: DragEvent): void => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
      }
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  // 素材永远取"最大那张"，交给浏览器下采样。
  // 之前用 srcSet：DPI=100% 时浏览器按 1x 挑 240×360 的图，再拉到 480 宽显示 —— 五官糊就是这儿来的。
  const useFullArt = layout.frame === 'full' && Boolean(PET.full)
  const isSitting = layout.pose === 'sit' && Boolean(PET.sit)
  const bustArt = MOODS.find((e) => e.id === mood)
  const fullSrc = STAND
    ? STAND.full5x ?? STAND.full4x ?? STAND.full3x ?? STAND.full2x ?? STAND.full
    : (PET.full5x ?? PET.full4x ?? PET.full3x ?? PET.full2x ?? (PET.full as string))
  const sitSrc = PET.sit5x ?? PET.sit4x ?? PET.sit3x ?? PET.sit2x ?? (PET.sit as string)
  const currentSrc = useFullArt
    ? fullSrc
    : (bustArt?.src2x ?? bustArt?.src ?? PET.expressions.cold.src)
  const moodLabel = MOODS.find((e) => e.id === mood)?.label ?? '待机·冷酷'

  // 坐姿分两层口径，别混在一起：
  // - sitAvailable：能不能坐（全身档 + 有坐姿素材 + 打开「会坐下」）。贴边落座是停靠形态，
  //   跟动作模式无关，固定/自动模式一致；
  // - canSit：能不能自主坐站循环，再要求动作模式是「按时间切换」。固定模式只静态停靠，
  //   不在屏幕中间自己坐下去又站起来。
  // 定时循环节奏：开发态 12 秒坐一次，打包版 3~6 分钟一次，每次坐 60~90 秒再站起来。
  // 坐下时窗口变矮（主进程底边锚定重排），脚底原地不动，看起来是"原地坐下去"。
  const sitAvailable = useFullArt && Boolean(PET.sit) && sitAllowed
  const canSit = sitAvailable && actionMode === 'auto'

  // 贴边收起时固定成坐姿。收起态本来就只露一截身子，站姿/坐姿来回换显得乱，索性一直坐在那儿。
  // 这是停靠形态，固定模式也生效；半身档、无坐姿素材、关掉「会坐下」时才不生效。
  useEffect(() => {
    if (!sitAvailable || !snappedNow) return
    void window.petApi.setPetPose('sit')
  }, [sitAvailable, snappedNow])

  // 没贴边时才是「按时间切换」的坐/站循环；贴边那一路交给上面固定坐姿。
  useEffect(() => {
    if (!canSit || snappedNow) return
    const fast = import.meta.env.DEV
    let alive = true
    let a = 0
    let b = 0
    const schedule = (): void => {
      a = window.setTimeout(
        () => {
          if (!alive) return
          if (dragging.current || pendingRef.current > 0) {
            schedule()
            return
          }
          void window.petApi.setPetPose('sit')
          b = window.setTimeout(
            () => {
              if (!alive) return
              void window.petApi.setPetPose('stand')
              schedule()
            },
            fast ? 16000 : 60000 + Math.random() * 30000
          )
        },
        fast ? 12000 : 180000 + Math.random() * 180000
      )
    }
    schedule()
    return () => {
      alive = false
      window.clearTimeout(a)
      window.clearTimeout(b)
    }
  }, [canSit, snappedNow])

  // 兜底回站，分两种情形：
  // - 完全不允许坐（半身档 / 无坐姿素材 / 关掉「会坐下」）→ 立刻回站姿，否则窗口一直矮着、她还坐在凳子上；
  // - 固定模式离开贴边后不保持坐姿，回站姿（贴边那一路由上面的 effect 管）。
  // 自动模式交给上面的贴边落座与定时循环，这里不插手。单独一个 effect 是为了不吃掉坐姿保持的定时器。
  useEffect(() => {
    if (!sitAvailable) {
      if (layout.pose === 'sit') void window.petApi.setPetPose('stand')
      return
    }
    if (actionMode === 'fixed' && !snappedNow && layout.pose === 'sit') {
      void window.petApi.setPetPose('stand')
    }
  }, [sitAvailable, actionMode, snappedNow, layout.pose])

  // 待机自己晃一下：16~34 秒随机一次，让她别像张静止海报（固定模式下整段不跑）
  useEffect(() => {
    if (actionMode !== 'auto') return
    let alive = true
    let timer = 0
    const loop = (): void => {
      timer = window.setTimeout(() => {
        if (!alive) return
        playAct('sway', 1700)
        loop()
      }, 16000 + Math.random() * 18000)
    }
    loop()
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (actTimer.current) window.clearTimeout(actTimer.current)
    }
  }, [playAct, actionMode])

  // 自主动作 A：40~90 秒来一次"整只微微放大再退回"。
  // 和 sway 交替出现，两者的节奏都是随机的，所以不会形成可预测的机械循环。
  useEffect(() => {
    if (actionMode !== 'auto') return
    let alive = true
    let timer = 0
    const loop = (): void => {
      timer = window.setTimeout(() => {
        if (!alive) return
        playAct('bump', 800)
        loop()
      }, 40000 + Math.random() * 50000)
    }
    loop()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [playAct, actionMode])

  // 呼吸幅度跟着档位走：3.0 档人物近千像素高，7px 的浮动根本看不出来
  const breathe = Math.max(4, Math.round(layout.petHeight * 0.016))

  /** 眨眼：只在全身站姿、且素材自带闭环叠加层时才跑（坐姿没做闭眼帧） */
  // 眨眼叠加层是按原配站姿五官位置画的眼部椭圆；复刻站姿五官位置不同，不套眨眼层
  const canBlink = useFullArt && !isSitting && STAND?.id === 'default' && Boolean(PET.full5xBlink)
  useEffect(() => {
    if (!canBlink) {
      setBlink(false)
      return
    }
    let alive = true
    let t1 = 0
    let t2 = 0
    const loop = (): void => {
      t1 = window.setTimeout(() => {
        if (!alive) return
        setBlink(true)
        t2 = window.setTimeout(() => {
          if (!alive) return
          setBlink(false)
          loop()
        }, 240)
      }, 4500 + Math.random() * 5500)
    }
    loop()
    return () => {
      alive = false
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [canBlink])

  return (
    <div
      className="stage"
      style={
        {
          '--bubble-font-size': `${bubbleFont}px`,
          // 立绘框与贴边位移：唯一来源是 layout（主进程同一份），CSS 不再写死数字
          '--pet-left': `${layout.petLeft}px`,
          '--pet-top': `${layout.petTop}px`,
          '--pet-w': `${layout.petWidth}px`,
          '--pet-h': `${layout.petHeight}px`,
          '--shift-left': `${layout.shift.left}px`,
          '--shift-right': `${layout.shift.right}px`,
          '--rot-left': `${layout.rotate.left}deg`,
          '--rot-right': `${layout.rotate.right}deg`,
          // 呼吸幅度按档位放大，3.0 档才有存在感
          '--breathe': `${breathe}px`
        } as CSSProperties
      }
      data-peek={peeking ? 'true' : 'false'}
      data-snap={peeking ? 'none' : snapAt ?? 'none'}
      data-expanded={expanded ? 'true' : 'false'}
      data-drop={dragHover ? 'true' : 'false'}
      data-switching={switching ? 'true' : 'false'}
      data-act={act ?? 'none'}
      data-blink={blink ? 'true' : 'false'}
      data-frame={layout.frame}
      data-pose={isSitting ? 'sit' : 'stand'}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
    >
      {dragHover ? <div className="petDropHalo" aria-hidden="true" /> : null}
      <div className="petWrap" data-snap={peeking ? 'none' : snapAt ?? 'none'} data-mood={mood}>
        {/* 脚下的一小片接地阴影：没有它，立绘看起来像悬在半空飘 */}
        <div className="petShadow" aria-hidden="true" />
        {/* 分层：外层 .petWrap 管贴边位移与歪头，.petFlip 管贴左水平镜像，.petBody 管一次性小动作，
            .petBreathe 管呼吸。呼吸必须放在两图共同的父层上，眨眼层才能跟脸同步浮动。 */}
        <div className="petFlip">
        <div className="petBody">
          <div className="petBreathe">
            <img
              className={`pet mood-${mood}`}
              src={currentSrc}
              decoding="sync"
              alt={`小驿 ${moodLabel}`}
              draggable={false}
            />
            {useFullArt && PET.sit5x ? (
              // 坐姿独立叠一张图，只靠 opacity 交叉，不做位移 ——
              // 切姿态时窗口同时变矮，如果换成"换 src"会白闪一下，两层叠着最稳
              <img
                className="pet petSit"
                src={sitSrc}
                decoding="sync"
                alt="小驿 坐姿"
                draggable={false}
              />
            ) : null}
            {canBlink && PET.full5xBlink ? (
              <img
                className="pet petBlink"
                src={PET.full5xBlink}
                decoding="sync"
                alt=""
                aria-hidden="true"
                draggable={false}
              />
            ) : null}
          </div>
        </div>
        </div>
        {syncPuff ? (
          <div className={`petSyncPuff ${syncPuff}`} aria-hidden="true">
            ☁
          </div>
        ) : null}
      </div>
      {dragHover ? (
        <div className="bubble bubbleDrop">
          <span>{OCR_DROP_TITLE}</span>
          <span className="bubbleDropSub">{OCR_DROP_SUB}</span>
        </div>
      ) : pending > 0 ? (
        <div
          className="bubble bubblePending"
          ref={bubbleRef}
          onClick={() => window.petApi.openPendingCard()}
          title="点我打开那张确认卡"
        >
          今日入账已核对，{pending}笔待确认
        </div>
      ) : mood === 'thinking' ? (
        <div className="bubble bubbleThink">
          <span className="thinkDots">
            <i />
            <i />
            <i />
          </span>
          算着呢…
        </div>
      ) : bubble ? (
        <div className="bubble">{bubble}</div>
      ) : null}
    </div>
  )
}

