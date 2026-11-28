import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  startSession,
  endSession,
  dayStats,
  recentDays,
  closeDanglingSessions,
  getSetting,
  setSetting
} from './store/wasmSqlite'

const execFileAsync = promisify(execFile)

/** 默认按进程名判断游戏是否开着；面板里可改成自己客户端实际的进程名 */
const DEFAULT_PROCESSES = ['my.exe', '梦幻西游.exe', 'xyq.exe', 'xyqfree.exe']

const POLL_MS = 10_000

let autoActive = false
let autoSessionId: number | null = null
let manualActive = false
let manualSessionId: number | null = null
let timer: ReturnType<typeof setInterval> | null = null
let onChangeCb: (() => void) | null = null

function readProcesses(): string[] {
  const raw = getSetting('game_processes')
  if (!raw) return DEFAULT_PROCESSES
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

export function setGameProcesses(input: string): void {
  setSetting('game_processes', input.slice(0, 200))
}

/** 用 tasklist 读一次进程表，判断梦幻客户端在不在 */
async function gameRunning(): Promise<boolean> {
  const targets = readProcesses()
  if (targets.length === 0) return false
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    })
    const lower = stdout.toLowerCase()
    return targets.some((name) => lower.includes(`"${name}"`))
  } catch {
    return false
  }
}

function today(): string {
  return new Date().toLocaleDateString('sv-SE')
}

function notify(): void {
  if (onChangeCb) onChangeCb()
}

async function poll(): Promise<void> {
  const running = await gameRunning()

  if (running && !autoActive) {
    autoActive = true
    autoSessionId = startSession('auto')
    console.log('[online] 检测到游戏启动，开始计时')
    notify()
  } else if (!running && autoActive) {
    autoActive = false
    endSession(autoSessionId, 'auto')
    autoSessionId = null
    console.log('[online] 检测到游戏退出，结束计时')
    notify()
  }
}

export function startOnlineTracker(onChange: () => void): void {
  onChangeCb = onChange
  const fixed = closeDanglingSessions()
  if (fixed > 0) console.log(`[online] 收尾了 ${fixed} 段上次异常退出的计时`)

  if (timer) clearInterval(timer)
  void poll()
  timer = setInterval(() => void poll(), POLL_MS)
}

export function stopOnlineTracker(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

export function manualToggle(): { active: boolean } {
  if (manualActive) {
    manualActive = false
    endSession(manualSessionId, 'manual')
    manualSessionId = null
  } else {
    manualActive = true
    manualSessionId = startSession('manual')
  }
  notify()
  return { active: manualActive }
}

export type OnlineStats = {
  day: string
  total: number
  auto: number
  manual: number
  autoActive: boolean
  manualActive: boolean
  recent: { day: string; ms: number }[]
}

export function getOnlineStats(): OnlineStats {
  const d = today()
  const s = dayStats(d)
  return {
    day: d,
    total: s.total,
    auto: s.auto,
    manual: s.manual,
    autoActive,
    manualActive,
    recent: recentDays(7)
  }
}
