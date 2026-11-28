$ErrorActionPreference = 'Stop'
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class E2E {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Title(IntPtr h) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
  public static IntPtr FindByWidth(int want) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => { RECT r; GetWindowRect(h, out r); if (r.Right - r.Left == want && r.Bottom - r.Top > 90) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
}
"@

$C = 17; $A = 18; $M = 77
function FgTitle { [E2E]::Title([E2E]::GetForegroundWindow()) }

function PressHotkey {
  [E2E]::keybd_event($C, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [E2E]::keybd_event($A, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [E2E]::keybd_event($M, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
  [E2E]::keybd_event($M, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [E2E]::keybd_event($A, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [E2E]::keybd_event($C, 0, 2, [UIntPtr]::Zero)
}

function PressKey([byte]$vk) {
  [E2E]::keybd_event($vk, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
  [E2E]::keybd_event($vk, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
}

function QuickState {
  $h = [E2E]::FindByWidth(520)
  if ($h -eq [IntPtr]::Zero) { return '窗口不存在' }
  $r = New-Object E2E+RECT
  [E2E]::GetWindowRect($h, [ref]$r) | Out-Null
  "visible=$([E2E]::IsWindowVisible($h)) iconic=$([E2E]::IsIconic($h)) rect=$($r.Left),$($r.Top),$($r.Right - $r.Left)x$($r.Bottom - $r.Top)"
}

function Shot([string]$path, [int]$x, [int]$y, [int]$w, [int]$h) {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen((New-Object System.Drawing.Point $x, $y), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size $w, $h))
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

$out = Join-Path $env:TEMP 'e2e-quick'
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 0) 干净起点：速记窗必须是收起的；前台给 Edge（模拟"游戏在前台"）
$st = QuickState
if ($st -like '*visible=True*') { PressHotkey; Start-Sleep -Milliseconds 800 }
$edge = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
[E2E]::SetForegroundWindow($edge.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 900
Write-Output "A) 起点：前台 = $(FgTitle)｜速记窗 = $(QuickState)"

PressHotkey
Start-Sleep -Milliseconds 1300
Write-Output "B) 热键后：前台 = $(FgTitle)｜速记窗 = $(QuickState)"
Shot (Join-Path $out '1-hotkey.png') 1000 40 600 180

# C) 键盘焦点真实测试：按 a b c，看是否进了输入框
PressKey 65; PressKey 66; PressKey 67
Start-Sleep -Milliseconds 300
$typed = node scripts/diag/cdp-quick.mjs "document.querySelector('.qe-input')?.value"
Write-Output "C) 真键盘输入 = $typed"

# D) 打一句"卖"，看确认卡与准入
node scripts/diag/cdp-quick.mjs "(() => { const el = document.querySelector('.qe-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(el, '卖 3个 高级金柳露 45万 整单 成本40万 手续费2%'); el.dispatchEvent(new Event('input',{bubbles:true})); return el.value })()" | Out-Null
$parsed = node scripts/diag/cdp-quick.mjs "new Promise(r => { document.querySelector('.qe-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); setTimeout(() => r({ gate: document.querySelector('.gate')?.innerText, total: document.querySelector('.total')?.innerText }), 500) })"
Write-Output "D) 确认卡 = $parsed｜速记窗 = $(QuickState)"
Shot (Join-Path $out '2-card.png') 1000 70 560 600

# E) 真鼠标点"取消"
$rectJson = node scripts/diag/cdp-quick.mjs "(() => { const r = document.querySelector('.btn.ghost').getBoundingClientRect(); return JSON.stringify({l:r.left,t:r.top,w:r.width,h:r.height}) })()"
$inner = ($rectJson -replace '^OK ', '').Trim().Trim('"'); $inner = $inner -replace '\\"', '"'
$rect = $inner | ConvertFrom-Json
$h = [E2E]::FindByWidth(520)
$wr = New-Object E2E+RECT
[E2E]::GetWindowRect($h, [ref]$wr) | Out-Null
$cx = [int]($wr.Left + $rect.l + $rect.w / 2)
$cy = [int]($wr.Top + $rect.t + $rect.h / 2)
Write-Output "E) 取消按钮 @ $cx,$cy（窗口 $($wr.Left),$($wr.Top)）"
[E2E]::SetCursorPos($cx, $cy) | Out-Null
Start-Sleep -Milliseconds 300
[E2E]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[E2E]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 1300
Write-Output "F) 点取消后：前台 = $(FgTitle)｜速记窗 = $(QuickState)"
$left1 = node scripts/diag/cdp-quick.mjs "JSON.stringify({ card: !!document.querySelector('.card'), input: document.querySelector('.qe-input')?.value })"
Write-Output "   页面残留 = $left1"

# G) 再唤出，检查无痕
PressHotkey
Start-Sleep -Milliseconds 1200
Write-Output "G) 再唤出：前台 = $(FgTitle)｜速记窗 = $(QuickState)"
$left2 = node scripts/diag/cdp-quick.mjs "JSON.stringify({ card: !!document.querySelector('.card'), input: document.querySelector('.qe-input')?.value })"
Write-Output "   是否留痕 = $left2"
PressKey 27
Start-Sleep -Milliseconds 1300
Write-Output "H) Esc 后：前台 = $(FgTitle)｜速记窗 = $(QuickState)"

# I) 热键冲突可见性
$hk1 = node scripts/diag/cdp-eval.mjs "window.petApi.setHotkey('Ctrl+Alt+Shift+M+M')"
Write-Output "I) 非法热键 = $hk1"
Start-Sleep -Milliseconds 800
Shot (Join-Path $out '3-hotkey-conflict.png') 1400 1150 900 240
$hk2 = node scripts/diag/cdp-eval.mjs "window.petApi.setHotkey('Ctrl+Alt+M')"
Write-Output "   恢复默认 = $hk2"

Write-Output "EVIDENCE_DIR=$out"
