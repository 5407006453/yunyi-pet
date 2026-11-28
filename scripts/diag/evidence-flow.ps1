Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FL {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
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
function PressHotkey {
  [FL]::keybd_event($C,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [FL]::keybd_event($A,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [FL]::keybd_event($M,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60
  [FL]::keybd_event($M,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [FL]::keybd_event($A,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [FL]::keybd_event($C,0,2,[UIntPtr]::Zero)
}
function FgTitle { [FL]::Title([FL]::GetForegroundWindow()) }
function QuickRect {
  $h = [FL]::FindByWidth(520)
  if ($h -eq [IntPtr]::Zero) { return $null }
  $r = New-Object FL+RECT
  [FL]::GetWindowRect($h, [ref]$r) | Out-Null
  return @{ x = $r.Left; y = $r.Top; w = ($r.Right - $r.Left); h = ($r.Bottom - $r.Top) }
}
function Shot([string]$path, [int]$x, [int]$y, [int]$w, [int]$h) {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen((New-Object System.Drawing.Point $x, $y), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size $w, $h))
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
function EnsureQuick {
  for ($i = 0; $i -lt 3; $i++) {
    PressHotkey
    Start-Sleep -Milliseconds 1100
    if (QuickRect) { return $true }
  }
  return $false
}
function SetInput([string]$text) {
  node scripts/diag/cdp-quick.mjs "(() => { const el = document.querySelector('.qe-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(el, '$text'); el.dispatchEvent(new Event('input',{bubbles:true})); return el.value })()" | Out-Null
}
function Submit {
  node scripts/diag/cdp-quick.mjs "new Promise(r => { document.querySelector('.qe-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); setTimeout(() => r({ gate: document.querySelector('.gate')?.innerText, total: document.querySelector('.total')?.innerText }), 500) })"
}

$dir = 'G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_P0-D2_D3_2026-11-24'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

# 0) 干净起点
if (QuickRect) { PressHotkey; Start-Sleep -Milliseconds 900 }
$edge = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
[FL]::SetForegroundWindow($edge.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 900
Write-Output "起点 前台 = $(FgTitle)"

# 1) 热键唤出（含周围画面，能看出别的程序还在前面）
$ok = EnsureQuick
$q = QuickRect
Write-Output "热键后 前台 = $(FgTitle) rect = $($q.x),$($q.y),$($q.w)x$($q.h)"
Shot (Join-Path $dir '2-hotkey-entry.png') ($q.x - 90) ($q.y - 30) ($q.w + 180) ($q.h + 70)

# 2) 输入"收 130珍珠 20个 28万 单价" → 确认卡
SetInput '收 130珍珠 20个 28万 单价'
$res = Submit
Write-Output "确认卡 = $res"
Start-Sleep -Milliseconds 900
$q = QuickRect
Shot (Join-Path $dir '3-confirm-card.png') ($q.x - 60) $q.y ($q.w + 60) ($q.h + 20)

# 3) 未识别品名：按钮必须是灰的
node scripts/diag/cdp-quick.mjs "document.querySelector('.btn.ghost').click()" | Out-Null
Start-Sleep -Milliseconds 900
$null = EnsureQuick
SetInput '卖 不存在物品 3个 45万 单价'
$res2 = Submit
Write-Output "未识别卡 = $res2"
Start-Sleep -Milliseconds 900
$q = QuickRect
Shot (Join-Path $dir '4-unrecognized-name.png') ($q.x - 60) $q.y ($q.w + 60) ($q.h + 20)

# 4) 真鼠标点取消 → 收起，前台回到原来的窗口
Start-Sleep -Milliseconds 700
$rectJson = node scripts/diag/cdp-quick.mjs "(() => { const r = document.querySelector('.btn.ghost').getBoundingClientRect(); return JSON.stringify({l:r.left,t:r.top,w:r.width,h:r.height}) })()"
$inner = ($rectJson -replace '^OK ', '').Trim().Trim('"'); $inner = $inner -replace '\\"', '"'
$rect = $inner | ConvertFrom-Json
$h = [FL]::FindByWidth(520)
$wr = New-Object FL+RECT
[FL]::GetWindowRect($h, [ref]$wr) | Out-Null
$cx = [int]($wr.Left + $rect.l + $rect.w / 2)
$cy = [int]($wr.Top + $rect.t + $rect.h / 2)
[FL]::SetCursorPos($cx, $cy) | Out-Null
Start-Sleep -Milliseconds 300
[FL]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80
[FL]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1400
Write-Output "点取消后 前台 = $(FgTitle)｜速记窗 = $([bool](QuickRect))"
$left = node scripts/diag/cdp-quick.mjs "JSON.stringify({ card: !!document.querySelector('.card'), input: document.querySelector('.qe-input')?.value })"
Write-Output "页面残留 = $left"
Shot (Join-Path $dir '5-closed.png') 900 40 800 240

Write-Output "证据目录 = $dir"
