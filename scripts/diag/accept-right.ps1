# 右侧停靠验收：hover 右缘头部 → 扩宽 → 移出缩回
param([string]$FrameDir = ".cache\accept-right")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Mouse3 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
}
'@
$root = (Get-Location).Path
$dir = Join-Path $root $FrameDir
if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
New-Item -ItemType Directory -Path $dir | Out-Null
$cropX = 2140; $cropY = 600; $cropW = 420; $cropH = 460
$bmp = New-Object System.Drawing.Bitmap($cropW, $cropH)
$g = [System.Drawing.Graphics]::FromImage($bmp)
function Snap([string]$tag) { $g.CopyFromScreen($cropX, $cropY, 0, 0, $bmp.Size); $bmp.Save((Join-Path $dir ("{0}.png" -f $tag)), [System.Drawing.Imaging.ImageFormat]::Png) }
function Poll { $line = & node (Join-Path $root 'scripts\diag\diag-poll.mjs') 2>$null; if ($line -match '^\{') { return ($line | ConvertFrom-Json) }; return $null }

$s0 = Poll; Write-Host ("[初始右] snap={0} w={1} x={2}" -f $s0.diag.snapSide, $s0.diag.bounds.width, $s0.diag.bounds.x)
Snap 'r1-collapsed'

# 右缘头部落点（对称 66 → 右窗内 54）
[Mouse3]::SetCursorPos(2494, 765) | Out-Null
Start-Sleep -Milliseconds 300
$expanded = $false
for ($i = 0; $i -lt 25; $i++) { Start-Sleep -Milliseconds 100; $s = Poll; if ($s -and $s.diag.expanded -and $s.diag.bounds.width -ge 300) { $expanded = $true; break } }
$s1 = Poll; Write-Host ("[hover右] expanded={0} w={1} x={2} hit={3}" -f $s1.diag.expanded, $s1.diag.bounds.width, $s1.diag.bounds.x, $s1.diag.hit)
Snap 'r2-expanded'

# 移出缩回
[Mouse3]::SetCursorPos(1200, 900) | Out-Null
$collapsed = $false
for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 100; $s = Poll; if ($s -and -not $s.diag.expanded -and $s.diag.bounds.width -le 130) { $collapsed = $true; break } }
$s2 = Poll; Write-Host ("[移出右] expanded={0} w={1} x={2}" -f $s2.diag.expanded, $s2.diag.bounds.width, $s2.diag.bounds.x)
Snap 'r3-collapsed'
$g.Dispose(); $bmp.Dispose()
Write-Host ("EXPANDED={0} COLLAPSED={1}" -f $expanded, $collapsed)
