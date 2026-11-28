import { useCallback, useEffect, useRef, useState } from 'react'
import { getPetConfig, DEFAULT_PET_ID } from './pet-config'
import { playAiAlert, playVoice, voiceForExpression, type VoiceKey } from './voice'
import type { PetEvent, PetMood } from './env'

/** 立绘在窗口里的位置与尺寸，必须和 style.css 的 .petWrap、主进程 PET_BOX 一致 */
const PET_BOX = { left: 28, top: 4, size: 264 }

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
  const [peeking, setPeeking] = useState(false)
  const [skinId, setSkinId] = useState<string>(DEFAULT_PET_ID)
  const [bubble, setBubble] = useState<string | null>(null)
  const [pending, setPending] = useState(0)

  const revertTimer = useRef<number | null>(null)
  const maskRef = useRef<ImageData | null>(null)
  const dragging = useRef(false)
  const dragOrigin = useRef({ x: 0, y: 0, moved: false })
  const snapped = useRef(false)
  const snapVisible = useRef(145)
  const hoverTimer = useRef<number | null>(null)
  const lastClickAt = useRef(0)
  const moodIndex = useRef(0)
  const bubbleTimer = useRef<number | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const pendingRef = useRef(0)
  const voiceOnRef = useRef(true)
  const voiceVolRef = useRef(0.9)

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
      canvas.width = PET_BOX.size
      canvas.height = PET_BOX.size
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.clearRect(0, 0, PET_BOX.size, PET_BOX.size)
      ctx.drawImage(img, 0, 0, PET_BOX.size, PET_BOX.size)
      maskRef.current = ctx.getImageData(0, 0, PET_BOX.size, PET_BOX.size)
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

    window.petApi.onSnapChange((s, side, visible) => {
      snapped.current = s
      snapVisible.current = visible
      setSnapAt(s ? side : null)
      if (hoverTimer.current !== null) {
        window.clearTimeout(hoverTimer.current)
        hoverTimer.current = null
      }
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
        const key: VoiceKey = payload.voice
          ? (payload.voice as VoiceKey)
          : payload.name.includes('帮战')
            ? 'war'
            : 'remind'
        showBubble(`⏰ ${payload.name}`)
        flash('warn')
        playVoice(key, voiceOnRef.current, voiceVolRef.current)
      } else if (payload.kind === 'hourly') {
        showBubble(`🔔 ${payload.hour} 点了，喝口水歇一下`)
        flash('cold')
        playVoice('hourly', voiceOnRef.current, voiceVolRef.current)
      } else if (payload.kind === 'tab') {
        showBubble(`📒 ${payload.name}`)
        flash('thinking')
        playVoice('curious', voiceOnRef.current, voiceVolRef.current)
      } else if (payload.kind === 'ocr-match') {
        showBubble(`🏮 ${payload.phrase}`)
        flash('warn')
        playAiAlert(payload.group, voiceOnRef.current, voiceVolRef.current)
      }
    })

    // 设置窗口改了音量/开关，小驿这边即时生效
    window.petApi.onSettingsChanged?.(() => {
      void (async () => {
        const vOn = await window.petApi.getSetting('voice_enabled')
        voiceOnRef.current = vOn === null ? true : vOn === '1'
        const vVol = await window.petApi.getSetting('voice_volume')
        if (vVol !== null && Number(vVol) > 0) voiceVolRef.current = Math.min(1, Number(vVol))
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

  /** 光标是否落在小驿身体上（按 alpha 判定，透明边缘不算） */
  const hitPet = useCallback((cx: number, cy: number): boolean => {
    const mask = maskRef.current
    if (!mask) return false
    const x = Math.round(cx - PET_BOX.left)
    const y = Math.round(cy - PET_BOX.top)
    if (x < 0 || y < 0 || x >= PET_BOX.size || y >= PET_BOX.size) return false
    return mask.data[(y * PET_BOX.size + x) * 4 + 3] > 24
  }, [])

  /** 待确认气泡是可点的，别让它被当成拖动起手 */
  const overBubble = useCallback((cx: number, cy: number): boolean => {
    if (pendingRef.current <= 0) return false
    const el = bubbleRef.current
    if (!el) return false
    const r = el.getBoundingClientRect()
    return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
  }, [])

  /** 贴边探头后她整个人是斜着的，alpha 对不上，改用“露出来那块”粗判。
   *  方案二：窗口在屏内，立绘被 CSS 平移推到窗口外侧——左侧露窗口右段，右侧露窗口左段。 */
  const overSnapBody = useCallback(
    (cx: number, cy: number): boolean => {
      const visible = snapVisible.current
      const inX = snapAt === 'left' ? cx >= window.innerWidth - visible : cx <= visible
      const inY = cy >= 6 && cy <= 270
      return inX && inY
    },
    [snapAt]
  )

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dragging.current) {
        const dx = e.clientX - dragOrigin.current.x
        const dy = e.clientY - dragOrigin.current.y
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragOrigin.current.moved = true
        window.petApi.dragMove()
        return
      }

      // 贴边收起时：光标停在她露出的身体上约 150ms，才慢慢滑回来
      if (snapped.current) {
        const onBody = overSnapBody(e.clientX, e.clientY)
        if (onBody) {
          if (hoverTimer.current === null) {
            hoverTimer.current = window.setTimeout(() => {
              hoverTimer.current = null
              window.petApi.requestRestore()
            }, 150)
          }
        } else if (hoverTimer.current !== null) {
          window.clearTimeout(hoverTimer.current)
          hoverTimer.current = null
        }
      }
    }

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      if (overBubble(e.clientX, e.clientY)) return
      const overPet = snapped.current
        ? overSnapBody(e.clientX, e.clientY)
        : hitPet(e.clientX, e.clientY)
      if (!overPet) return
      dragging.current = true
      dragOrigin.current = { x: e.clientX, y: e.clientY, moved: false }
      window.petApi.dragStart()
    }

    const onUp = () => {
      if (!dragging.current) return
      dragging.current = false
      const wasSnapped = snapped.current
      window.petApi.dragEnd()
      if (dragOrigin.current.moved) return

      if (wasSnapped) {
        window.petApi.requestRestore()
        return
      }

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

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)

    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
    }
  }, [flash, hitPet, overSnapBody, overBubble, MOODS])

  const currentSrc = MOODS.find((e) => e.id === mood)?.src ?? PET.expressions.cold.src
  const currentSrc2x = MOODS.find((e) => e.id === mood)?.src2x
  const moodLabel = MOODS.find((e) => e.id === mood)?.label ?? '待机·冷酷'

  return (
    <div className="stage" data-peek={peeking ? 'true' : 'false'}>
      {/* 视觉平移层：方案二窗口在屏内，靠这一层把立绘横向推到窗口外侧，造成半身探出错觉 */}
      <div className="petShift" data-snap={peeking ? 'none' : snapAt ?? 'none'}>
        <div className="petWrap" data-snap={peeking ? 'none' : snapAt ?? 'none'} data-mood={mood}>
          <img
            className={`pet mood-${mood}`}
            src={currentSrc}
            srcSet={currentSrc2x ? `${currentSrc} 1x, ${currentSrc2x} 2x` : undefined}
            decoding="sync"
            alt={`小驿 ${moodLabel}`}
            draggable={false}
          />
        </div>
      </div>
      {pending > 0 ? (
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

