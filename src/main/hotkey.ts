/**
 * 全局热键（P0-D2）：默认 Ctrl+Alt+M，可在设置里改。
 * 注册失败必须"看得见"——不会静默失效。
 */

import { globalShortcut } from 'electron'
import { getSetting, setSetting } from './store/wasmSqlite'
import type { OnboardingHotkeyStatus } from '../shared/onboarding'

export const DEFAULT_HOTKEY = 'Ctrl+Alt+M'
const KEY = 'hotkey_quick_entry'

export type HotkeyStatus = {
  accelerator: string
  registered: boolean
  /** 给站长看的人话原因 */
  reason: string
}

let current: HotkeyStatus = { accelerator: DEFAULT_HOTKEY, registered: false, reason: '尚未注册' }
let onStatusCb: ((s: HotkeyStatus) => void) | null = null
let testRegistration: {
  accelerator: string
  onPressed: (status: OnboardingHotkeyStatus) => void
} | null = null

export function getHotkeyStatus(): HotkeyStatus {
  return current
}

function looksValid(accelerator: string): boolean {
  // 至少一个修饰键 + 一个主键，例如 Ctrl+Alt+M
  const parts = accelerator.split('+').map((p) => p.trim())
  if (parts.length < 2) return false
  const mods = parts.slice(0, -1).map((p) => p.toLowerCase())
  const allow = ['ctrl', 'control', 'alt', 'shift', 'super', 'meta', 'cmd', 'command']
  if (!mods.every((m) => allow.includes(m))) return false
  const main = parts[parts.length - 1]
  return /^[A-Za-z0-9]$|^F([1-9]|1[0-2])$/.test(main)
}

/** 注册（或重新注册）热键，返回状态 */
export function registerHotkey(trigger: () => void): HotkeyStatus {
  const accelerator = (getSetting(KEY) ?? '').trim() || DEFAULT_HOTKEY
  if (suspendGuard) {
    clearTimeout(suspendGuard)
    suspendGuard = null
  }

  try {
    globalShortcut.unregister(accelerator)
  } catch {
    /* 没注册过也无所谓 */
  }

  if (!looksValid(accelerator)) {
    current = { accelerator, registered: false, reason: `热键格式不对（要写成 Ctrl+Alt+M 这种）` }
    onStatusCb?.(current)
    return current
  }

  let ok = false
  try {
    ok = globalShortcut.register(accelerator, trigger)
  } catch (err) {
    current = { accelerator, registered: false, reason: `注册异常：${String(err)}` }
    onStatusCb?.(current)
    return current
  }

  const really = ok && globalShortcut.isRegistered(accelerator)
  current = really
    ? { accelerator, registered: true, reason: '已生效' }
    : { accelerator, registered: false, reason: '被其他程序占用了（换个组合再试）' }
  console.log(`[hotkey] ${accelerator} registered=${current.registered} ${current.reason}`)
  onStatusCb?.(current)
  return current
}

export function setHotkey(accelerator: string, trigger: () => void): HotkeyStatus {
  const cleaned = accelerator.trim().slice(0, 40)
  if (current.registered) globalShortcut.unregister(current.accelerator)
  setSetting(KEY, cleaned)
  return registerHotkey(trigger)
}

/**
 * 试按：只判断"这个组合现在能不能用"，不动已经生效的旧热键。
 * 冲突必须当场看得出来——设置页要靠这个返回值写红字，不能只发系统通知。
 */
export function probeHotkey(accelerator: string): HotkeyStatus {
  const cleaned = accelerator.trim().slice(0, 40)
  if (!looksValid(cleaned)) {
    return { accelerator: cleaned, registered: false, reason: '格式不对：要至少一个修饰键 + 一个字母/数字/F1-F12' }
  }
  if (current.registered && current.accelerator.toLowerCase() === cleaned.toLowerCase()) {
    return { accelerator: cleaned, registered: true, reason: '就是现在这个，能用' }
  }
  let ok = false
  try {
    ok = globalShortcut.register(cleaned, () => undefined)
  } catch {
    ok = false
  }
  const usable = ok && (
    globalShortcut.isRegistered(cleaned)
  )
  if (ok) {
    try {
      globalShortcut.unregister(cleaned)
    } catch {
      /* 试完就放开，失败也继续 */
    }
  }
  return usable
    ? { accelerator: cleaned, registered: true, reason: '这个组合能用' }
    : { accelerator: cleaned, registered: false, reason: '热键被占用，请换一个' }
}

/**
 * P0-D7 首启引导：注册一次性真实按键监听。
 * 与 probeHotkey 不同，这里会保留注册直到用户实际按下，回调里再注销。
 */
export function beginHotkeyTest(
  acceleratorRaw: string,
  onPressed: (status: OnboardingHotkeyStatus) => void
): OnboardingHotkeyStatus {
  cancelHotkeyTest()
  const accelerator = acceleratorRaw.trim().slice(0, 40)
  if (!looksValid(accelerator)) {
    return { accelerator, registered: false, reason: '格式不对：要至少一个修饰键 + 一个字母/数字/F1-F12' }
  }

  if (current.registered) {
    try {
      globalShortcut.unregister(current.accelerator)
    } catch {
      /* 旧热键没注册成功也继续 */
    }
  }
  current = { accelerator, registered: false, reason: '引导测试中（暂时不响应）' }

  let ok = false
  try {
    ok = globalShortcut.register(accelerator, () => {
      const status: OnboardingHotkeyStatus = {
        accelerator,
        registered: true,
        reason: '测试成功',
        pressed: true
      }
      try {
        globalShortcut.unregister(accelerator)
      } catch {
        /* 回调内注销失败不影响成功结果 */
      }
      testRegistration = null
      current = { accelerator, registered: false, reason: '测试完成，等待恢复正式热键' }
      onPressed(status)
    })
  } catch (err) {
    current = { accelerator, registered: false, reason: `注册异常：${String(err)}` }
    return { accelerator, registered: false, reason: current.reason }
  }

  const really = ok && globalShortcut.isRegistered(accelerator)
  if (!really) {
    current = { accelerator, registered: false, reason: '被其他程序占用了，请换一个组合再试' }
    return { accelerator, registered: false, reason: current.reason }
  }

  testRegistration = { accelerator, onPressed }
  return { accelerator, registered: true, reason: '请按下组合键' }
}

/** 取消引导测试；不负责恢复正式热键，由 IPC 层调用 resumeHotkey。 */
export function cancelHotkeyTest(): void {
  if (!testRegistration) return
  try {
    globalShortcut.unregister(testRegistration.accelerator)
  } catch {
    /* 已注销也无所谓 */
  }
  testRegistration = null
}

/** 录热键时先把旧热键让出来，否则按到旧组合会直接把速记框弹出来 */
export function suspendHotkey(): void {
  try {
    if (current.registered) globalShortcut.unregister(current.accelerator)
  } catch {
    /* 让不出来就算了 */
  }
  current = { ...current, registered: false, reason: '录制中（暂时不响应）' }
  if (suspendGuard) clearTimeout(suspendGuard)
  // 兜底：万一界面没回来 resume，30 秒后自己恢复，不能把热键永久弄死
  suspendGuard = setTimeout(() => {
    suspendGuard = null
    resumeHotkey(() => undefined)
  }, 30_000)
}

let suspendGuard: ReturnType<typeof setTimeout> | null = null

export function resumeHotkey(trigger: () => void): HotkeyStatus {
  if (suspendGuard) {
    clearTimeout(suspendGuard)
    suspendGuard = null
  }
  if (current.registered) return current
  return registerHotkey(trigger)
}

export function onHotkeyStatus(cb: (s: HotkeyStatus) => void): void {
  onStatusCb = cb
}

export function stopHotkey(): void {
  cancelHotkeyTest()
  try {
    if (current.registered) globalShortcut.unregister(current.accelerator)
  } catch {
    /* 退出时忽略 */
  }
  current = { ...current, registered: false, reason: '已注销' }
}

/** 测试辅助：当前是否真的注册上了 */
export function isHotkeyRegistered(): boolean {
  return current.registered && globalShortcut.isRegistered(current.accelerator)
}
