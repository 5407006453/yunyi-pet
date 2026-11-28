/**
 * 悬浮快捷输入框（P0-D2 / P0-D3）
 * 热键唤出 → 打一句话 → Enter 解析 → 确认卡
 * Esc = 收起（还没出卡时无痕清空；已经出卡就留着，气泡挂"1 笔待确认"，点气泡能打开）
 */

import { useEffect, useRef, useState } from 'react'
import { canConfirm, parseTrade, type ParsedTrade } from '../../../shared/parse/tradeParser'
import ConfirmCard from './ConfirmCard'

type Phase = 'input' | 'confirm' | 'done'

/** 解析那一下先让灵宠"想一想"，再出卡；480ms 是肉眼能看清又不拖节奏的长度 */
const THINKING_MS = 480

export default function QuickEntryView() {
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>('input')
  const [parsed, setParsed] = useState<ParsedTrade | null>(null)
  const [confirmNote, setConfirmNote] = useState('')
  const [hotkey, setHotkey] = useState('Ctrl+Alt+M')
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const thinkTimer = useRef<number | null>(null)

  /* 窗口高度跟着内容走：输入态矮，出卡就长高 */
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const sync = (): void => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 12
      window.petApi.quickResize(h)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [phase])

  /* 每次唤出都复位成空白，不保留上次输入 */
  useEffect(() => {
    window.petApi.onQuickReset(() => {
      if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
      setText('')
      setParsed(null)
      setConfirmNote('')
      setPhase('input')
      setTimeout(() => inputRef.current?.focus(), 30)
    })
    // 从气泡点回来：卡还在，只把高度重新对齐一次
    window.petApi.onQuickReshow(() => {
      const el = rootRef.current
      if (!el) return
      window.petApi.quickResize(Math.ceil(el.getBoundingClientRect().height) + 12)
    })
    window.petApi.getHotkeyStatus().then((s) => {
      if (s?.accelerator) setHotkey(s.accelerator)
    })
    inputRef.current?.focus()
  }, [])

  /** 真关：卡和草稿一起清（取消 / 确认后关闭） */
  const close = (): void => {
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    window.petApi.quickCard(false)
    window.petApi.quickClose()
    setText('')
    setParsed(null)
    setConfirmNote('')
    setPhase('input')
  }

  /** 轻关：只收起窗口，确认卡留着给气泡带走 */
  const hideSoft = (): void => {
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    window.petApi.quickHideSoft()
  }

  const submit = (): void => {
    const raw = text.trim()
    if (!raw) return

    const result = parseTrade(raw)
    // 解析一秒都不卡，但灵宠要先"想一想"，出卡后再判定 OK / 警告
    window.petApi.setPetMood('thinking')
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current)
    thinkTimer.current = window.setTimeout(() => {
      const gate = canConfirm(result)
      const mood = gate.ok ? 'ok' : 'warn'
      setParsed(result)
      setPhase('confirm')
      window.petApi.setPetMood(mood)
      window.petApi.quickCard(true, mood)
    }, THINKING_MS)
  }

  return (
    <div className="qe" ref={rootRef}>
      <div className="qe-inputbar">
        <div className="qe-cap">
          小驿速记 <span className="qe-key">{hotkey}</span>
        </div>
        {phase === 'done' ? (
          <div className="qe-done">{confirmNote}</div>
        ) : (
          <input
            ref={inputRef}
            className="qe-input"
            value={text}
            placeholder="一句话：收 130珍珠 20个 28万 单价"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                if (phase === 'confirm') hideSoft()
                else close()
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && phase === 'input') {
                e.preventDefault()
                submit()
              }
            }}
          />
        )}
        <div className="qe-tips">
          {phase === 'done' ? (
            <button className="qe-mini" onClick={close}>
              关闭
            </button>
          ) : phase === 'confirm' ? (
            <>
              <span>Esc 收起（卡片留着）</span>
            </>
          ) : (
            <>
              <span>Enter 解析</span>
              <span>Esc 关闭</span>
            </>
          )}
        </div>
      </div>

      {phase === 'confirm' && parsed ? (
        <ConfirmCard
          parsed={parsed}
          onCancel={close}
          onConfirm={() => {
            window.petApi.quickCard(false)
            setConfirmNote('已确认（本阶段不落库、不发网络）')
            setPhase('done')
          }}
        />
      ) : null}
    </div>
  )
}
