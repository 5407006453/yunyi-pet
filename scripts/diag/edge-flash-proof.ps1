# 左侧贴边闪烁 · 真机外部录屏取证
# 1) 起调试实例 → 贴左 → 2) 启动系统级整屏抓帧(60fps) → 3) 连续按 5 次 Ctrl+Alt+M → 4) 帧级检测 + 拼 GIF
$ErrorActionPreference = 'Stop'
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

$out = ".cache\rec60"
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3
Remove-Item "$env:TEMP\pet.log" -ErrorAction SilentlyContinue
Start-Process -FilePath ".\node_modules\electron\dist\electron.exe" `
  -ArgumentList ".", "--remote-debugging-port=9222", "--disable-features=CalculateNativeWinOcclusion" `
  -WorkingDirectory "G:\梦幻商人计算器\梦幻云驿阁桌宠" `
  -RedirectStandardOutput "$env:TEMP\pet.log" -RedirectStandardError "$env:TEMP\pet-err.log" | Out-Null
Start-Sleep -Seconds 9

# 贴左
node scripts\diag\cdp-eval-url.mjs "!hash" "(() => window.petApi.setPetSide('left'))()" | Out-Null
Start-Sleep -Milliseconds 2600

$st = (node scripts\diag\cdp-eval-url.mjs "!hash" '(() => JSON.stringify({x:screenX,y:screenY,w:outerWidth,h:outerHeight,snap:document.querySelector(".petShift")?.dataset.snap}))()') -replace '^OK ', ''
$st | Write-Host
$s = $st | ConvertFrom-Json
$rx = [Math]::Max(0, $s.x)
$ry = [Math]::Max(0, $s.y - 30)

# 后台开始录屏（系统 GDI 整屏取帧，60fps）
$recArgs = @("-NoProfile", "-File", ".\scripts\diag\rec-desktop.ps1", "-OutDir", $out, "-X", "$rx", "-Y", "$ry", "-W", "900", "-H", "440", "-Seconds", "15", "-Fps", "60")
$rec = Start-Process pwsh -ArgumentList $recArgs -PassThru -WindowStyle Hidden
Start-Sleep -Milliseconds 1200

# 连续 5 次热键（真实键盘注入，先激活应用避免被游戏窗口吞掉）
$ws = New-Object -ComObject WScript.Shell
$proc = Get-Process electron | Where-Object { $_.MainWindowTitle } | Select-Object -First 1
if (-not $proc) { $proc = Get-Process electron | Select-Object -First 1 }
for ($i = 1; $i -le 5; $i++) {
    $ws.AppActivate($proc.Id) | Out-Null
    Start-Sleep -Milliseconds 260
    $ws.SendKeys('^%m')
    Write-Host "  第 $i 次 Ctrl+Alt+M"
    Start-Sleep -Milliseconds 1700
    $now = (node scripts\diag\cdp-eval-url.mjs "!hash" '(() => JSON.stringify({x:screenX,peek:document.querySelector(".stage")?.dataset.peek}))()') -replace '^OK ', ''
    Write-Host "    状态 $now"
}
Start-Sleep -Milliseconds 1200

$rec | Wait-Process -Timeout 30
Write-Host "录屏结束，帧目录 $out"

# 帧级闪烁检测
node scripts\diag\flicker-check.mjs $out | Write-Host

