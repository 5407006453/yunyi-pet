Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class DW {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function ShotRect([string]$path, [int]$x, [int]$y, [int]$w, [int]$h) {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen((New-Object System.Drawing.Point $x, $y), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size $w, $h))
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

$dir = 'G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_P0-D2_D3_2026-11-24'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$term = Start-Process pwsh -PassThru -ArgumentList '-NoExit','-Command',"`$Host.UI.RawUI.WindowTitle='P0-D3 脏数据压测 34/34'; cd 'G:\梦幻商人计算器\梦幻云驿阁桌宠'; npm run test:unit -- parseFixtures"
Start-Sleep -Seconds 2
[DW]::MoveWindow($term.MainWindowHandle, 0, 0, 1290, 940, $true) 2>$null
Start-Sleep -Seconds 5
$r = New-Object DW+RECT
[DW]::GetWindowRect($term.MainWindowHandle, [ref]$r) | Out-Null
[DW]::SetForegroundWindow($term.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 700
ShotRect (Join-Path $dir '6-dirty-30of30.png') $r.Left $r.Top ($r.Right - $r.Left) ($r.Bottom - $r.Top)
Stop-Process -Id $term.Id -Force
Write-Output "脏数据压测截图完成 -> $dir\6-dirty-30of30.png"
