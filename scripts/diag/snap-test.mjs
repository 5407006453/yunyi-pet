/**
 * 贴边自测：把窗口挪到指定 x 坐标，然后触发一次 dragEnd，看它有没有缩进去。
 * 用法：node scripts\diag\snap-test.mjs <目标x>
 */
import { execSync } from 'node:child_process'

const PORT = process.env.CDP_PORT ?? '9222'
const targetX = Number(process.argv[2] ?? 5)

// 1. 找到窗口句柄并挪位置
const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class WMove {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$p = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq '云驿灵宠' } | Select-Object -First 1
if (-not $p) { Write-Output "NO_WINDOW"; exit 1 }
$h = $p.MainWindowHandle
[WMove]::SetWindowPos($h, [IntPtr]::Zero, ${targetX}, 300, 0, 0, 0x0001 -bor 0x0004) | Out-Null
Start-Sleep -Milliseconds 200
$r = New-Object WMove+RECT
[WMove]::GetWindowRect($h, [ref]$r) | Out-Null
Write-Output "MOVED:$($r.Left)"
`
const moved = execSync(`powershell -NoProfile -Command "${ps.replace(/"/g, '\\"')}"`, {
  encoding: 'utf8'
}).trim()
console.log('窗口位置操作结果:', moved)

// 2. 通过 CDP 触发 dragEnd
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true })
  ws.addEventListener('error', j, { once: true })
})

const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('CDP 超时')), 8000)
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data))
    if (m.id === 1) {
      clearTimeout(timer)
      resolve(m)
    }
  })
  ws.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression: 'window.petApi.dragEnd(), "sent"', returnByValue: true }
    })
  )
})
ws.close()
console.log('dragEnd 调用:', reply?.result?.result?.value)

// 3. 等动画跑完，读最终位置
await new Promise((r) => setTimeout(r, 600))
const after = execSync(
  `powershell -NoProfile -Command "${`
Add-Type @"
using System; using System.Runtime.InteropServices;
public class WRead {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$p = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq '云驿灵宠' } | Select-Object -First 1
$r = New-Object WRead+RECT
[WRead]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
Write-Output "$($r.Left),$($r.Top),$($r.Right - $r.Left)"
`.replace(/"/g, '\\"')}"`,
  { encoding: 'utf8' }
).trim()
console.log('动画后窗口 (x,y,width):', after)
console.log(`若贴边生效，x 应约为 ${-320 + 72}（左）或 屏幕宽-72（右）`)
