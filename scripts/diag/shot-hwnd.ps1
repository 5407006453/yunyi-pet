param([long]$Hwnd, [string]$Out = 'shot.png')
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class SW2 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$dir = 'G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_P0-D2_D3_2026-11-24'
$h = [IntPtr]$Hwnd
# SW_SHOW=5；HWND_TOPMOST=-1；SWP_NOMOVE=2 SWP_NOSIZE=1 SWP_SHOWWINDOW=0x40
[SW2]::ShowWindow($h, 5) | Out-Null
[SW2]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x43) | Out-Null
[SW2]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 1200

$r = New-Object SW2+RECT
[SW2]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
if ($w -lt 200 -or $hh -lt 200) { Write-Output "窗口太小：$w x $hh"; exit 1 }

Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap $w, $hh
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen((New-Object System.Drawing.Point $r.Left, $r.Top), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size $w, $hh))
$bmp.Save((Join-Path $dir $Out), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ("截图完成 -> {0}\{1} ({2}x{3} @{4},{5})" -f $dir, $Out, $w, $hh, $r.Left, $r.Top)
