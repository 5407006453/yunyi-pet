# 录 10 秒实机闭环：热键 → 输入 → 解析中 → 确认卡 → Esc → 气泡 → 点气泡唤回卡 → 取消
param(
    [string]$Out = "docs\证据_P0-D2_D3_2026-11-24\11-实机闭环10s.gif"
)

$ErrorActionPreference = 'Stop'
Set-Location "G:\梦幻商人计算器\梦幻云驿阁桌宠"

$region = @{ X = 560; Y = 60; W = 900; H = 840 }
$frameDir = Join-Path $env:TEMP "p04-frames"
if (Test-Path $frameDir) { Remove-Item $frameDir -Recurse -Force }
New-Item -ItemType Directory -Path $frameDir | Out-Null

$cap = Start-Job -ScriptBlock {
    param($dir, $x, $y, $w, $h, $count, $gap)
    Add-Type -AssemblyName System.Drawing
    for ($i = 0; $i -lt $count; $i++) {
        $t = [DateTime]::Now.Ticks
        $bmp = New-Object System.Drawing.Bitmap($w, $h)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
        $bmp.Save((Join-Path $dir ("f{0:D3}.png" -f $i)), [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose(); $bmp.Dispose()
        $dt = [int]((([DateTime]::Now.Ticks - $t) / 10000))
        $wait = [Math]::Max(0, $gap - $dt)
        Start-Sleep -Milliseconds $wait
    }
} -ArgumentList $frameDir, $region.X, $region.Y, $region.W, $region.H, 60, 180

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class Rc {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
}
"@

function Tap-Hotkey {
    [Rc]::keybd_event(17, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Rc]::keybd_event(18, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Rc]::keybd_event(77, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
    [Rc]::keybd_event(77, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Rc]::keybd_event(18, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Rc]::keybd_event(17, 0, 2, [UIntPtr]::Zero)
}

function Type-Enter([string]$Text) {
    $js = "(() => { const i=document.querySelector('.qe-input'); const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'); d.set.call(i,'" + $Text + "'); i.dispatchEvent(new Event('input',{bubbles:true})); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})); return 'enter'; })()"
    node scripts\diag\cdp-eval-url.mjs "#/quick" $js | Out-Null
}

function Click-Bubble {
    $json = node scripts\diag\cdp-eval-url.mjs "!hash" "(() => { const b=document.querySelector('.bubble'); if(!b) return null; const r=b.getBoundingClientRect(); return {bx:r.x,by:r.y,bw:r.width,bh:r.height,sx:window.screenX,sy:window.screenY}; })()"
    $rect = ($json -replace '^OK ', '').Trim() | ConvertFrom-Json
    if (-not $rect) { Write-Warning "气泡不在"; return }
    $x = [int]($rect.sx + $rect.bx + $rect.bw / 2)
    $y = [int]($rect.sy + $rect.by + $rect.bh / 2)
    [void][Rc]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 160
    [Rc]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80
    [Rc]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

function Wait-QuickVisible([int]$tries = 6) {
    for ($i = 0; $i -lt $tries; $i++) {
        $state = node scripts\diag\cdp-eval-url.mjs "#/quick" "document.visibilityState"
        if ($state -match 'visible') { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

Start-Sleep -Milliseconds 700

Write-Host "按热键"
for ($i = 0; $i -lt 3; $i++) {
    Tap-Hotkey
    if (Wait-QuickVisible 4) { break }
    Write-Host "  没起来，再按一次"
}
Start-Sleep -Milliseconds 900

Write-Host "打一行字 + Enter"
Type-Enter "收 130珍珠 20个 28万 单价"
Start-Sleep -Milliseconds 1500

Write-Host "Esc 收起（卡留着）"
node scripts\diag\cdp-eval-url.mjs "#/quick" "(() => { const i=document.querySelector('.qe-input'); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})); return 'esc'; })()" | Out-Null
Start-Sleep -Milliseconds 1200
$bubbleTxt = node scripts\diag\cdp-eval-url.mjs "!hash" "document.querySelector('.bubble') ? document.querySelector('.bubble').textContent : 'NO'"
Write-Host "  气泡=$bubbleTxt"
Start-Sleep -Milliseconds 400

Write-Host "点气泡唤回那张卡"
Click-Bubble
Start-Sleep -Milliseconds 1600

Write-Host "取消"
node scripts\diag\cdp-eval-url.mjs "#/quick" "(() => { const b=[...document.querySelectorAll('button')].find(x=>/取消/.test(x.textContent)); if(b) b.click(); return 'cancel'; })()" | Out-Null
Start-Sleep -Milliseconds 1200

Wait-Job $cap | Out-Null
$frames = (Get-ChildItem $frameDir -Filter *.png).Count
Write-Host "抓到 $frames 帧"
Remove-Job $cap
node scripts\diag\make-gif.mjs $frameDir $Out 480 180
