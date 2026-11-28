# P2 证据脚本：横向避让 / 剪贴板带入 / 今日战报 / 灵宠换装
# 只驱动本地界面（读剪贴板、开窗口、截图），不写库、不发网络
param(
    [string]$OutDir = "docs\证据_P0-D2_D3_2026-11-24"
)

$ErrorActionPreference = 'Stop'
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class P2Clip {
  [DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EmptyClipboard();
  [DllImport("user32.dll")] public static extern IntPtr SetClipboardData(uint fmt, IntPtr mem);
  [DllImport("user32.dll")] public static extern bool CloseClipboard();
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalAlloc(uint flags, IntPtr size);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr mem);
  [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr mem);

  public static void SetText(string s) {
    OpenClipboard(IntPtr.Zero);
    EmptyClipboard();
    byte[] b = System.Text.Encoding.Unicode.GetBytes(s + "\0");
    IntPtr mem = GlobalAlloc(0x0042, (IntPtr)(b.Length + 4));
    IntPtr p = GlobalLock(mem);
    Marshal.Copy(b, 0, p, b.Length);
    Marshal.WriteInt32(p, b.Length - 2, 0);
    GlobalUnlock(mem);
    SetClipboardData(13, mem);
    CloseClipboard();
  }
}
"@

$sh = New-Object -ComObject WScript.Shell

function Eval([string]$hash, [string]$js) {
    $raw = node scripts\diag\cdp-eval-url.mjs $hash $js
    return ($raw -replace '^OK ', '').Trim()
}

function EvalObj([string]$hash, [string]$js) {
    $json = Eval $hash $js
    if (-not $json -or $json -eq 'null') { return $null }
    return $json | ConvertFrom-Json
}

function Capture-Win([string]$hash, [string]$name) {
    for ($i = 0; $i -lt 3; $i++) {
        node scripts\diag\compose-shot.mjs $hash (Join-Path $OutDir $name) | Out-Null
        if (Test-Path (Join-Path $OutDir $name)) {
            Write-Host "  窗口截图 $name"
            return
        }
        Start-Sleep -Milliseconds 800
    }
    throw "窗口截图失败：$name"
}

function Capture-Area([int]$x, [int]$y, [int]$w, [int]$h, [string]$name) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
    $path = Join-Path (Get-Location).Path (Join-Path $OutDir $name)
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
    Write-Host "  实机截图 $name  区域 $x,$y ${w}x${h}"
}

function Activate-Pet {
    $p = Get-Process electron | Where-Object { $_.MainWindowTitle } | Select-Object -First 1
    if (-not $p) { throw '找不到灵宠窗口进程' }
    $sh.AppActivate($p.Id) | Out-Null
    Start-Sleep -Milliseconds 350
}

function TapHotkey {
    Activate-Pet
    $sh.SendKeys('^%m')
    Start-Sleep -Milliseconds 1300
}

$scr = EvalObj '!hash' '(() => ({ w: screen.availWidth, h: screen.availHeight }))()'
Write-Host "屏幕工作区 $($scr.w)x$($scr.h)"

# ---------- 1. 贴左边 → 速记框 / 气泡往右 ----------
Write-Host '1) 灵宠贴左，剪贴板放一句交易喊话'
Eval '!hash' "(() => window.petApi.setPetSide('left'))()" | Out-Null
Start-Sleep -Milliseconds 1200
[P2Clip]::SetText('【世界】老王：收 130珍珠 20个 28万')
Start-Sleep -Milliseconds 300

$pet = EvalObj '!hash' '(() => ({x:window.screenX,y:window.screenY,w:outerWidth,h:outerHeight}))()'
Write-Host "  灵宠窗口 x=$($pet.x) y=$($pet.y)"

TapHotkey
$qe = EvalObj '#/quick' '(() => ({x:window.screenX,y:window.screenY,w:outerWidth,h:outerHeight,text:document.querySelector(".qe-input")?.value??"",clip:!!document.querySelector(".qe-clip"),card:!!document.querySelector(".card")}))()'
Write-Host "  速记框 x=$($qe.x) y=$($qe.y) 宽=$($qe.w) 高=$($qe.h) 带入=$($qe.clip) 卡=$($qe.card)"
Write-Host "  带入文本：$($qe.text)（$($qe.text.Length) 字）"
if (-not $qe.clip) { throw '剪贴板没有自动带入' }
if ($qe.text.Length -gt 40) { throw "带入文本像是叠了两份（$($qe.text.Length) 字）" }
if ($qe.x -le $pet.x + 100) { throw "贴左边时速记框没有向右弹（x=$($qe.x)）" }
if ($qe.x -lt 0) { throw '速记框跑出屏幕左侧' }
if ($qe.x + $qe.w -gt $scr.w) { throw '速记框跑出屏幕右侧' }

Capture-Win '#/quick' 'P2-01-clipboard-prefill.png'
$boxTop = [Math]::Max(0, $qe.y - 70)
$boxH = [Math]::Min($scr.h - $boxTop, $qe.h + 130)
Capture-Area 0 $boxTop 880 $boxH 'P2-02-left-snap-right.png'

# ---------- 2. Esc 收起 → 气泡贴边探头 ----------
Write-Host '2) Esc 收起，留一笔待确认 → 灵宠整只滑回屏幕内说话'
Eval '#/quick' '(() => { document.querySelector(".qe-input")?.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true,cancelable:true})); return "esc"; })()' | Out-Null
Start-Sleep -Milliseconds 1100
$pet2 = EvalObj '!hash' '(() => ({x:window.screenX,y:window.screenY,w:outerWidth,h:outerHeight,bubble:document.querySelector(".bubble")?.textContent??""}))()'
Write-Host "  灵宠 x=$($pet2.x) 气泡=$($pet2.bubble)"
$areaY = [Math]::Max(0, $pet2.y - 120)
$areaH = [Math]::Min($scr.h - $areaY, $pet2.h + 200)
Capture-Area 0 $areaY 720 $areaH 'P2-03-bubble-peek.png'

# ---------- 3. 贴右边 → 速记框往左 ----------
Write-Host '3) 灵宠贴右，剪贴板放一条网址（不该带入）'
Eval '#/quick' '(() => { const b=[...document.querySelectorAll("button")].find(x=>/取消/.test(x.textContent)); if(b) b.click(); return "cancel"; })()' | Out-Null
Start-Sleep -Milliseconds 500
Eval '!hash' "(() => window.petApi.setPetSide('right'))()" | Out-Null
Start-Sleep -Milliseconds 1200
[P2Clip]::SetText('https://www.doubao.com/chat/1234567890')
Start-Sleep -Milliseconds 300

$petR = EvalObj '!hash' '(() => ({x:window.screenX,y:window.screenY,w:outerWidth,h:outerHeight}))()'
Write-Host "  灵宠窗口 x=$($petR.x)"
TapHotkey
$qeR = EvalObj '#/quick' '(() => ({x:window.screenX,y:window.screenY,w:outerWidth,h:outerHeight,clip:!!document.querySelector(".qe-clip"),text:document.querySelector(".qe-input")?.value??""}))()'
Write-Host "  速记框 x=$($qeR.x) 宽=$($qeR.w) 带入=$($qeR.clip)"
if ($qeR.clip) { throw '网址被误带入了（应该被 NOISE 规则挡掉）' }
if ($qeR.x + $qeR.w -ge $scr.w) { throw "贴右边时速记框没有向左弹（x=$($qeR.x)）" }
if ($qeR.x -lt 0) { throw '速记框跑出屏幕左侧' }
$boxTopR = [Math]::Max(0, $qeR.y - 30)
$boxHR = [Math]::Min($scr.h - $boxTopR, 190)
Capture-Area ($scr.w - 880) $boxTopR 880 $boxHR 'P2-04-right-snap-left.png'

Write-Host '4) 关掉速记框，灵宠回贴左'
Eval '#/quick' '(() => { document.querySelector(".qe-input")?.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true,cancelable:true})); return "esc"; })()' | Out-Null
Start-Sleep -Milliseconds 700
Eval '!hash' "(() => window.petApi.setPetSide('left'))()" | Out-Null
Start-Sleep -Milliseconds 1200

# ---------- 4. 今日战报 ----------
Write-Host '5) 打开今日战报'
Eval '!hash' '(() => window.petApi.openReport())()' | Out-Null
Start-Sleep -Milliseconds 1600
$rep = EvalObj '#/report' '(() => ({net:document.querySelector(".rpNetNum")?.textContent??"",rows:[...document.querySelectorAll(".rpCell")].length,top:[...document.querySelectorAll(".rpTop3Row")].length}))()'
Write-Host "  战报净流=$($rep.net) 三格=$($rep.rows) 榜单=$($rep.top)"
Capture-Win '#/report' 'P2-05-day-report.png'
Eval '#/report' '(() => { window.petApi.closeReport(); return "closed"; })()' | Out-Null
Start-Sleep -Milliseconds 700

# ---------- 5. 灵宠换装 ----------
Write-Host '6) 设置页灵宠换装 + 切到水獭娘'
Eval '!hash' '(() => window.petApi.openSettings())()' | Out-Null
Start-Sleep -Milliseconds 1800
$sk = EvalObj '#/settings' '(() => ({cards:[...document.querySelectorAll(".swSkinCard")].map(c=>c.dataset.testid), on:document.querySelector(".swSkinOn")?"有选中态":"无"}))()'
Write-Host "  换装卡片：$($sk.cards -join ', ')  选中态=$($sk.on)"
if ($sk.cards.Count -lt 2) { throw '换装区没有两张形象卡' }
Eval '#/settings' '(() => { const g=document.querySelector(".swSkinGrid"); if(!g) return "no-grid"; g.scrollIntoView({block:"center"}); return "scrolled"; })()' | Out-Null
Start-Sleep -Milliseconds 500
Capture-Win '#/settings' 'P2-06-skin-picker.png'

try {
    Eval '#/settings' '(() => { window.close(); return "closed"; })()' | Out-Null
} catch {
    Write-Host '  设置页已关闭（CDP 连接随窗口一起断开，属预期）'
}
Start-Sleep -Milliseconds 800

Eval '!hash' "(() => window.petApi.setPetSkin('otter'))()" | Out-Null
Start-Sleep -Milliseconds 1800
$otter = EvalObj '!hash' '(() => ({src:document.querySelector(".pet")?.getAttribute("src")??""}))()'
Write-Host "  水獭娘立绘：$($otter.src)"
if ($otter.src -notmatch 'otter') { throw '灵宠窗口没有换成水獭娘立绘' }
Capture-Win '!hash' 'P2-07-otter-skin.png'

Write-Host '7) 设回小驿猫娘'
Eval '!hash' "(() => window.petApi.setPetSkin('xiaoyi'))()" | Out-Null
Start-Sleep -Milliseconds 1200

Write-Host "P2 取证完成 → $OutDir"
