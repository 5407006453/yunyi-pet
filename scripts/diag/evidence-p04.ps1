# P0-D3 表情状态机 / 待确认气泡 —— 实机证据脚本
# 只驱动本地界面，不写库、不发网络；截图落到 docs\证据_P0-D2_D3_2026-11-24
param(
    [string]$OutDir = "docs\证据_P0-D2_D3_2026-11-24"
)

$ErrorActionPreference = 'Stop'
Set-Location "G:\梦幻商人计算器\梦幻云驿阁桌宠"
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class Ev {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);

  public static IntPtr FindBySize(int w, int h) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hh, IntPtr ll) {
      RECT r;
      if (!GetWindowRect(hh, out r)) return true;
      if (!IsWindowVisible(hh)) return true;
      if (r.Right - r.Left == w && r.Bottom - r.Top == h) { found = hh; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

function Get-PetHwnd { [Ev]::FindBySize(320, 380) }

function Tap-Hotkey {
    [Ev]::keybd_event(17, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Ev]::keybd_event(18, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Ev]::keybd_event(77, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
    [Ev]::keybd_event(77, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Ev]::keybd_event(18, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
    [Ev]::keybd_event(17, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Seconds 1
}

# 合成的按键偶尔会被系统吞掉，按到唤出为止（最多 4 次）
function Tap-Hotkey-UntilVisible {
    for ($i = 0; $i -lt 4; $i++) {
        Tap-Hotkey
        if (Wait-QuickVisible) {
            Start-Sleep -Milliseconds 600
            return
        }
        Write-Host "  热键没响应，再按一次"
    }
    throw "热键按了 4 次都没唤出速记框"
}

function Type-Enter([string]$Text) {
    $js = "(() => { const i=document.querySelector('.qe-input'); const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'); d.set.call(i,'" + $Text + "'); i.dispatchEvent(new Event('input',{bubbles:true})); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})); return 'enter'; })()"
    node scripts\diag\cdp-eval-url.mjs "#/quick" $js
}

function Press-Esc {
    node scripts\diag\cdp-eval-url.mjs "#/quick" "(() => { const i=document.querySelector('.qe-input'); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})); return 'esc'; })()"
}

function Cancel-Card {
    node scripts\diag\cdp-eval-url.mjs "#/quick" "(() => { const b=[...document.querySelectorAll('button')].find(x=>/取消/.test(x.textContent)); if(!b) return 'no-cancel'; b.click(); return 'cancel'; })()"
}

function Get-PetMood {
    node scripts\diag\cdp-eval-url.mjs "!hash" "document.querySelector('.pet').className"
}

function Wait-QuickVisible {
    for ($i = 0; $i -lt 8; $i++) {
        $state = node scripts\diag\cdp-eval-url.mjs "#/quick" "document.visibilityState"
        if ($state -match 'visible') { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Capture-Pet([string]$Name) {
    node scripts\diag\compose-shot.mjs "!hash" (Join-Path $OutDir $Name)
}

function Capture-Quick([string]$Name) {
    if (-not (Wait-QuickVisible)) { Write-Warning "速记框没显示，跳过 $Name"; return }
    node scripts\diag\compose-shot.mjs "#/quick" (Join-Path $OutDir $Name)
}

# 气泡是真实鼠标点的：问渲染层要"气泡在窗口里的位置 + 窗口在屏幕上的位置"
function Click-Bubble {
    $json = node scripts\diag\cdp-eval-url.mjs "!hash" "(() => { const b=document.querySelector('.bubble'); if(!b) return null; const r=b.getBoundingClientRect(); return {bx:r.x,by:r.y,bw:r.width,bh:r.height,sx:window.screenX,sy:window.screenY}; })()"
    $raw = ($json -replace '^OK ', '').Trim()
    $rect = $raw | ConvertFrom-Json
    if (-not $rect) { throw "气泡不在屏幕上（可能已经处理掉了）" }
    $x = [int]($rect.sx + $rect.bx + $rect.bw / 2)
    $y = [int]($rect.sy + $rect.by + $rect.bh / 2)
    Write-Host "  点气泡 -> 屏幕 ($x,$y)"
    [void][Ev]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 140
    [Ev]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 70
    [Ev]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

Write-Host "1) 待机·冷酷"
Capture-Pet "1-mood-cold.png"

Write-Host "2) 热键唤出 + 打一句话 + Enter → 解析中"
Tap-Hotkey-UntilVisible
Capture-Quick "2-quick-input.png"
node scripts\diag\cdp-burst.mjs "#/quick" "(() => { const i=document.querySelector('.qe-input'); const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'); d.set.call(i,'收 130珍珠 20个 28万 单价'); i.dispatchEvent(new Event('input',{bubbles:true})); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})); return 'enter'; })()" "!hash" (Join-Path $OutDir "3-mood-thinking") 4 80
Start-Sleep -Milliseconds 900

Write-Host "4) 解析成功 → 确认·OK + 确认卡"
Capture-Pet "4-mood-ok.png"
Capture-Quick "5-card-ok.png"
Get-PetMood

Write-Host "5) Esc 收起（卡留着）→ 气泡 X 笔待确认"
Press-Esc
Start-Sleep -Milliseconds 900
Capture-Pet "6-pending-bubble.png"
node scripts\diag\cdp-eval-url.mjs "!hash" "(() => { const b=document.querySelector('.bubble'); return b ? {txt:b.textContent, cls:b.className} : 'NO_BUBBLE'; })()"

Write-Host "6) 真实鼠标点气泡 → 那张卡回来"
Click-Bubble
Start-Sleep -Seconds 1
Capture-Quick "7-card-back.png"

Write-Host "7) 取消 → 回待机"
Cancel-Card
Start-Sleep -Milliseconds 900
Capture-Pet "8-closed.png"

Write-Host "8) 缺成本/费率 → 警告·指账本"
Tap-Hotkey-UntilVisible
Type-Enter "卖 3个 高级金柳露 45万"
Start-Sleep -Milliseconds 900
Capture-Pet "9-mood-warn.png"
Capture-Quick "10-card-warn.png"
Get-PetMood
Cancel-Card
Start-Sleep -Milliseconds 900

Write-Host "完成，产物在 $OutDir"

