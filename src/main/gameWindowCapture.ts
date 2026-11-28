/**
 * 游戏窗口捕获（截图识别专用）
 *
 * 目标：只截“梦幻西游”窗口，绝不再默认抓整块桌面。
 * - 速记框弹出前先记下当时的前台窗口标题，截图时优先选它；
 * - 用 desktopCapturer 的 window 源抓窗口本体，不抓屏幕；
 * - 找不到游戏窗口就返回 null，由 ocrItemShot 走剪贴板 / 全屏兜底。
 */
import { desktopCapturer } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 打包后的 PATH 可能没有 System32；优先用绝对路径。 */
function resolvePowerShell(): string {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const candidates = [
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(root, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  ]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 继续下一个候选
    }
  }
  return 'powershell.exe'
}

const POWERSHELL_EXE = resolvePowerShell()

type ActiveWindow = {
  title: string
  className: string
  at: number
}

let lastActive: ActiveWindow | null = null
let activeProbe: Promise<void> | null = null

const GAME_WINDOW_RE = /梦幻西游|梦幻online|xywz/i
/** 游戏自带的聊天窗口不是主画面；主画面通常没有“聊天窗口”标题 */
const CHAT_WINDOW_RE = /聊天|chat/i
const SELF_WINDOW_RE = /小驿速记|云驿灵宠/i

function isGameWindow(title: string): boolean {
  return GAME_WINDOW_RE.test(title) && !CHAT_WINDOW_RE.test(title) && !SELF_WINDOW_RE.test(title)
}

const ACTIVE_WINDOW_SCRIPT = `
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class QuickWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  public static string Title() { var h=GetForegroundWindow(); var sb=new StringBuilder(512); GetWindowText(h,sb,512); return sb.ToString(); }
  public static string Class() { var h=GetForegroundWindow(); var sb=new StringBuilder(256); GetClassName(h,sb,256); return sb.ToString(); }
}
'@
Add-Type -TypeDefinition $src
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[PSCustomObject]@{ title = [QuickWin32]::Title(); className = [QuickWin32]::Class() } | ConvertTo-Json -Compress
`

/**
 * 异步取一次前台窗口标题。必须在 showInactive / focus 之前调用，
 * 否则拿到的会是速记框自己的标题。
 *
 * 用异步而不阻塞 show：冷启动 PowerShell 可能要 2 秒左右，
 * 不能让玩家按快捷键之后先卡住再看到速记框。
 */
export function rememberActiveWindow(): void {
  activeProbe = execFileAsync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', ACTIVE_WINDOW_SCRIPT], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true
  })
    .then(({ stdout }) => {
      const parsed = JSON.parse(String(stdout ?? '').trim()) as { title?: unknown; className?: unknown }
      const title = String(parsed.title ?? '').trim()
      const className = String(parsed.className ?? '').trim()
      if (!title) return
      lastActive = { title, className, at: Date.now() }
    })
    .catch((err) => {
      // 取不到前台窗口不是致命错误：截图时仍可扫描可见窗口
      console.log(`[game-window] 读取前台窗口失败: ${String(err)}`)
    })
}

export type GameWindowShot = {
  buffer: Buffer
  width: number
  height: number
  title: string
}

/**
 * 选一个最像“游戏主窗口”的窗口源。
 * 优先级：速记框出现前的前台窗口 > 最近使用 > 面积最大。
 */
export async function captureGameWindow(): Promise<GameWindowShot | null> {
  try {
    if (activeProbe) await activeProbe
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1920, height: 1200 },
      fetchWindowIcons: false
    })

    const candidates = sources.filter((s) => s.name && isGameWindow(s.name))
    if (candidates.length === 0) {
      console.log(`[game-window] 未找到游戏窗口，可见窗口: ${sources.map((s) => s.name).join(' | ')}`)
      return null
    }

    let chosen = candidates[0]
    if (lastActive && isGameWindow(lastActive.title)) {
      const exact = candidates.find((s) => s.name === lastActive?.title)
      if (exact) chosen = exact
      else {
        const fuzzy = candidates.find(
          (s) => s.name.includes(lastActive?.title ?? '') || lastActive?.title.includes(s.name)
        )
        if (fuzzy) chosen = fuzzy
      }
    } else {
      const area = (s: Electron.DesktopCapturerSource): number => {
        const size = s.thumbnail.getSize()
        return Math.max(0, size.width) * Math.max(0, size.height)
      }
      chosen = [...candidates].sort((a, b) => area(b) - area(a))[0]
    }

    if (!chosen || chosen.thumbnail.isEmpty()) return null
    const buffer = chosen.thumbnail.toPNG()
    if (buffer.length < 64) return null
    const size = chosen.thumbnail.getSize()
    console.log(`[game-window] captured「${chosen.name}」${size.width}x${size.height}`)
    return { buffer, width: size.width, height: size.height, title: chosen.name }
  } catch (err) {
    console.log(`[game-window] 抓取窗口失败: ${String(err)}`)
    return null
  }
}
