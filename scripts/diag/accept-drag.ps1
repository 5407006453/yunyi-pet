# 拖拽验收：hover 扩宽 → 按下拖动一段 → 松手，观察主进程 dragging 跟随与落位
param([string]$FrameDir = ".cache\accept-drag")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Mouse2 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
}
'@
$root = (Get-Location).Path
$dir = Join-Path $root $FrameDir
if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
New-Item -ItemType Directory -Path $dir | Out-Null
$cropX = 0; $cropY = 560; $cropW = 700; $cropH = 520
$bmp = New-Object System.Drawing.Bitmap($cropW, $cropH)
$g = [System.Drawing.Graphics]::FromImage($bmp)
function Snap([string]$tag) { $g.CopyFromScreen($cropX, $cropY, 0, 0, $bmp.Size); $bmp.Save((Join-Path $dir ("{0}.png" -f $tag)), [System.Drawing.Imaging.ImageFormat]::Png) }
function Poll { $line = & node (Join-Path $root 'scripts\diag\diag-poll.mjs') 2>$null; if ($line -match '^\{') { return ($line | ConvertFrom-Json) }; return $null }

# hover 扩宽
[Mouse2]::SetCursorPos(66, 765) | Out-Null
Start-Sleep -Milliseconds 400
$s = Poll; Write-Host ("[hover] expanded={0} w={1} hit={2}" -f $s.diag.expanded, $s.diag.bounds.width, $s.diag.hit)

# 按下并分段拖动到 (360, 780)
[Mouse2]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 120
$steps = 12
for ($i = 1; $i -le $steps; $i++) {
  $x = 66 + [int]((360 - 66) * $i / $steps)
  $y = 765 + [int]((780 - 765) * $i / $steps)
  [Mouse2]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 30
}
Start-Sleep -Milliseconds 150
$s = Poll; Write-Host ("[拖动中] dragging={0} win={1},{2} w={3}" -f $s.diag.dragging, $s.diag.bounds.x, $s.diag.bounds.y, $s.diag.bounds.width)
Snap 'drag-move'

# 松手
[Mouse2]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 500
$s = Poll; Write-Host ("[松手] dragging={0} snap={1} expanded={2} win={3},{4} w={5}" -f $s.diag.dragging, $s.diag.snapSide, $s.diag.expanded, $s.diag.bounds.x, $s.diag.bounds.y, $s.diag.bounds.width)
Snap 'drag-end'
$g.Dispose(); $bmp.Dispose()
