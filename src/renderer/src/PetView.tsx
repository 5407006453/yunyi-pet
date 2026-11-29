import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent
} from 'react'
import { getPetConfig, DEFAULT_PET_ID } from './pet-config'
import { playAiAlert, playVoice, voiceForExpression, voiceKeyForReminder } from './voice'
import { normalizeUserTitle, withUserTitle } from './userTitle'
import type { PetEvent, PetMood } from './env'
import { firstImageFromDataTransfer, stageDroppedImage } from './quick-entry/imageDrop'
import { OCR_DROP_SUB, OCR_DROP_TITLE } from '../../shared/ocrCopy'
import {
  normalizeOcrBubbleFont,
  OCR_BUBBLE_FONT_SETTING_KEY
} from '../../shared/ocr'

/** 立绘在窗口里的位置与尺寸，必须和 style.css 的 .petWrap、主进程 PET_BOX 一致 */
const PET_BOX = { left: 28, top: 4, width: 264, height: 300 }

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
  const [bubble, setBubble] = useState<string | null>(null)
  const [bubbleFont, setBubbleFont] = useState(16)
  /** 自动同步成功/失败时头顶飘的小云朵，不占气泡位置 */
  const [syncPuff, setSyncPuff] = useState<'ok' | 'warn' | null>(null)
  const [pending, setPending] = useState(0)
  const [dragHover, setDragHover] = useState(false)
  const dragDepth = useRef(0)

  const revertTimer = useRef<number | null>(null)
  const maskRef = useRef<ImageData | null>(null)
  /** 已按下、等待是否越过拖动阈值（单击不通知主进程） */
  const active = useRef(false)
  /** 越过阈值、已进入拖动（dragStart 已发主进程） */
  const dragging = useRef(false)
  const dragOrigin = useRef({ x: 0, y: 0, moved: false })
  const snapped = useRef(false)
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
  /** 收起态立绘相对展开态的平移/歪头，必须与主进程 COLLAPSED_SHIFT/COLLAPSED_ROT、CSS 一致 */
  const COLLAPSED_SHIFT: Record<'left' | 'right', number> = {
    left: PET_BOX.left - 147 - PET_BOX.left,
    right: PET_BOX.left + 147 - PET_BOX.left
  }
  const COLLAPSED_ROT: Record<'left' | 'right', number> = { left: 24, right: -24 }

  /** 换装：整个状态机只依赖"当前形象的资源表"，不认具体是谁 */
  const PET = getPetConfig(skinId)
  // 直接派生（形象由 skinId 决定，无需 useMemo）；必须在下方交互 effect 之前声明，
  // 否则 effect 闭包会进入 MOODS 的暂时性死区（TS2552 / 运行期 ReferenceError）
  const MOODS = moodsOf(PET)

  // 用立绘的 alpha 通道做拖动起手判定（光标只有落在她身上才会给我们 mousedown）
  useEffect(() => {
    const config = getPetConfig(skinId)
    const img = new Image()
    img.src = config.main
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = PET_BOX.width
      canvas.height = PET_BOX.height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.clearRect(0, 0, PET_BOX.width, PET_BOX.height)
      // 按框的宽高比绘制（立绘是 contain），不要压成正方形
      ctx.drawImage(img, 0, 0, PET_BOX.width, PET_BOX.height)
      maskRef.current = ctx.getImageData(0, 0, PET_BOX.width, PET_BOX.height)
    }
  }, [skinId])

  const flash = useCallback((id: MoodId, backTo: MoodId | null = 'cold') => {
    setMood(id)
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
      // 初始挂载时主动拉一次贴边侧别：主进程 ready-to-show 落位可能早于本监听注册，
      // 不补这一拍，左侧初始停靠会停在 none（立绘不被 CSS 推出边缘）。
      const side = await window.petApi.getPetSide()
      const isSnap = await window.petApi.isSnapped()
      if (isSnap) {
        snapped.current = true
        setSnapAt(side)
      }
    })()

    window.petApi.onPetSkin((id) => {
      if (id) setSkinId(id)
    })
    window.petApi.onPetPeek((on) => setPeeking(on))

    window.petApi.onSnapChange((s, side, visible, exp) => {
      snapped.current = s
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

  /** 光标是否落在小驿身体上（按 alpha 判定，透明边缘不算；收起态要补偿平移+歪头） */
  const hitPet = useCallback((cx: number, cy: number, shiftX = 0, rotateDeg = 0): boolean => {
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
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= PET_BOX.width || y >= PET_BOX.height) return false
    return mask.data[(y * PET_BOX.width + x) * 4 + 3] > 24
  }, [])

  /** 待确认气泡是可点的，别让它被当成拖动起手 */
  const overBubble = useCallback((cx: number, cy: number): boolean => {
    if (pendingRef.current <= 0) return false
    const el = bubbleRef.current
    if (!el) return false
    const r = el.getBoundingClientRect()
    return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
  }, [])

  /** 贴边收起态：按掩码判定她露出的半个身子（补偿 ±147 平移与 ±24° 歪头），透明边缘不响应 */
  const overSnapBody = useCallback(
    (cx: number, cy: number): boolean => {
      const side = snapAt
      if (!side) return false
      return hitPet(cx, cy, COLLAPSED_SHIFT[side], COLLAPSED_ROT[side])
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
  }, [flash, hitPet, overSnapBody, overBubble, MOODS])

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

  const currentSrc = MOODS.find((e) => e.id === mood)?.src ?? PET.expressions.cold.src
  const currentSrc2x = MOODS.find((e) => e.id === mood)?.src2x
  const moodLabel = MOODS.find((e) => e.id === mood)?.label ?? '待机·冷酷'

  return (
    <div
      className="stage"
      style={{ '--bubble-font-size': `${bubbleFont}px` } as CSSProperties}
      data-peek={peeking ? 'true' : 'false'}
      data-snap={peeking ? 'none' : snapAt ?? 'none'}
      data-expanded={expanded ? 'true' : 'false'}
      data-drop={dragHover ? 'true' : 'false'}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
    >
      {dragHover ? <div className="petDropHalo" aria-hidden="true" /> : null}
      <div className="petWrap" data-snap={peeking ? 'none' : snapAt ?? 'none'} data-mood={mood}>
        <img
          className={`pet mood-${mood}`}
          src={currentSrc}
          srcSet={currentSrc2x ? `${currentSrc} 1x, ${currentSrc2x} 2x` : undefined}
          decoding="sync"
          alt={`小驿 ${moodLabel}`}
          draggable={false}
        />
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

