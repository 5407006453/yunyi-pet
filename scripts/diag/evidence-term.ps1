param(
  [string]$Cmd,
  [string]$Out = 'shot.png',
  [string]$WinTitle = '证据·终端',
  [int]$W = 1290,
  [int]$H = 940
)

Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class TR {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$dir = 'G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_P0-D2_D3_2026-11-24'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$inner = "`$Host.UI.RawUI.WindowTitle='$WinTitle'; Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'; $Cmd"
$term = Start-Process pwsh -PassThru -ArgumentList '-NoExit', '-Command', $inner
Start-Sleep -Seconds 2
[TR]::MoveWindow($term.MainWindowHandle, 0, 0, $W, $H, $true) | Out-Null
Start-Sleep -Seconds 4
[TR]::SetForegroundWindow($term.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 800

$r = New-Object TR+RECT
[TR]::GetWindowRect($term.MainWindowHandle, [ref]$r) | Out-Null
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen((New-Object System.Drawing.Point $r.Left, $r.Top), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size ($r.Right - $r.Left), ($r.Bottom - $r.Top)))
$bmp.Save((Join-Path $dir $Out), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Stop-Process -Id $term.Id -Force
Write-Output "截图完成 -> $dir\$Out"
