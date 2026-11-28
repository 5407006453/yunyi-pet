Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class EV {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Title(IntPtr h) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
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

# 1) 单测通过截图：开一个真终端跑 npm run test:unit -- parseFixtures
$term = Start-Process pwsh -PassThru -ArgumentList '-NoExit','-Command',"cd 'G:\梦幻商人计算器\梦幻云驿阁桌宠'; npm run test:unit -- parseFixtures"
Start-Sleep -Seconds 6
$r = New-Object EV+RECT
[EV]::GetWindowRect($term.MainWindowHandle, [ref]$r) | Out-Null
[EV]::SetForegroundWindow($term.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 600
ShotRect (Join-Path $dir '1-parse-tests-24of24.png') $r.Left $r.Top ($r.Right - $r.Left) ($r.Bottom - $r.Top)
Stop-Process -Id $term.Id -Force
Write-Output "单测截图完成"
