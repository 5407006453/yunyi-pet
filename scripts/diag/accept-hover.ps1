# 方案 A 真机验收：真实光标 hover → 扩宽 → 移出缩回；GDI 截帧存 PNG
# 用法: pwsh -NoProfile -File .\scripts\diag\accept-hover.ps1
param(
  [string]$FrameDir = ".cache\accept-a"
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Mouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
'@

$root = (Get-Location).Path
$dir = Join-Path $root $FrameDir
if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
New-Item -ItemType Directory -Path $dir | Out-Null

# 截左半屏一条带（灵宠在左侧），保留光标可见
$cropX = 0; $cropY = 600; $cropW = 420; $cropH = 460
$bmp = New-Object System.Drawing.Bitmap($cropW, $cropH)
$g = [System.Drawing.Graphics]::FromImage($bmp)

function Snap([string]$tag) {
  $g.CopyFromScreen($cropX, $cropY, 0, 0, $bmp.Size)
  $bmp.Save((Join-Path $dir ("{0}.png" -f $tag)), [System.Drawing.Imaging.ImageFormat]::Png)
}

function Poll {
  $line = & node (Join-Path $root 'scripts\diag\diag-poll.mjs') 2>$null
  if ($line -match '^\{') { return ($line | ConvertFrom-Json) }
  return $null
}

# 1. 初始窄态
Start-Sleep -Milliseconds 300
$s0 = Poll
Write-Host ("[初始] expanded={0} w={1} hit={2}" -f $s0.diag.expanded, $s0.diag.bounds.width, $s0.diag.hit)
Snap '01-collapsed'

# 2. 光标移到头部落点（掩码安全点 66,765 屏内）
[Mouse]::SetCursorPos(66, 765) | Out-Null
Start-Sleep -Milliseconds 250
$hit1 = Poll
Write-Host ("[hover 落点] cursor={0},{1} hit={2} ignoring={3}" -f $hit1.diag.cursor.x, $hit1.diag.cursor.y, $hit1.diag.hit, $hit1.diag.ignoring)
Snap '02-hover-head'

# 3. 等待扩宽到 320（最多 2.5s）
$expanded = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 100
  $s = Poll
  if ($s -and $s.diag.expanded -and $s.diag.bounds.width -ge 300) { $expanded = $true; break }
}
$s1 = Poll
Write-Host ("[扩宽] expanded={0} w={1} x={2} hit={3}" -f $s1.diag.expanded, $s1.diag.bounds.width, $s1.diag.bounds.x, $s1.diag.hit)
Snap '03-expanded'

# 4. 单击灵宠（落点保持在身上），观察渲染层点击链路不报错
[Mouse]::SetCursorPos(66, 765) | Out-Null
Start-Sleep -Milliseconds 150
[Mouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)  # down
Start-Sleep -Milliseconds 60
[Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)  # up
Start-Sleep -Milliseconds 300
$s2 = Poll
Write-Host ("[单击] expanded={0} dragging={1} hit={2}" -f $s2.diag.expanded, $s2.diag.dragging, $s2.diag.hit)
Snap '04-after-click'

# 5. 光标移出到远处，观察延迟缩回 120
[Mouse]::SetCursorPos(1500, 900) | Out-Null
$collapsed = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 100
  $s = Poll
  if ($s -and -not $s.diag.expanded -and $s.diag.bounds.width -le 130) { $collapsed = $true; break }
}
$s3 = Poll
Write-Host ("[移出] expanded={0} w={1} hit={2}" -f $s3.diag.expanded, $s3.diag.bounds.width, $s3.diag.hit)
Snap '05-collapsed-back'

$g.Dispose(); $bmp.Dispose()
Write-Host ("EXPANDED={0} COLLAPSED={1}" -f $expanded, $collapsed)
