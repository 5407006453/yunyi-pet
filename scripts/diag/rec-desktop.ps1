# 真实桌面录屏（GDI 取屏 + JPEG 帧序列），用于抓透明窗闪烁
# 用法：pwsh -NoProfile -File .\scripts\diag\rec-desktop.ps1 -OutDir .cache\rec -X 0 -Y 520 -W 900 -H 640 -Seconds 12 -Fps 25
param(
    [string]$OutDir = ".cache\rec",
    [int]$X = 0,
    [int]$Y = 520,
    [int]$W = 900,
    [int]$H = 640,
    [int]$Seconds = 12,
    [int]$Fps = 25,
    [int]$Quality = 88
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$dir = Join-Path (Get-Location).Path $OutDir
if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
New-Item -ItemType Directory -Path $dir | Out-Null

$bmp = New-Object System.Drawing.Bitmap($W, $H)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)  # 预热，避免首帧全黑

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters(1)
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)

$interval = [Math]::Round(1000 / $Fps)
$total = $Seconds * $Fps
$stamps = New-Object System.Collections.Generic.List[long]
$t0 = [DateTime]::Now

for ($i = 0; $i -lt $total; $i++) {
    $due = $t0.AddMilliseconds($i * $interval)
    $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
    $file = Join-Path $dir ("f{0:D4}.jpg" -f $i)
    $bmp.Save($file, $codec, $params)
    $stamps.Add([DateTime]::Now.Ticks)
    $wait = ($due - [DateTime]::Now).TotalMilliseconds
    if ($wait -gt 2) { Start-Sleep -Milliseconds ([int]$wait) }
}

$g.Dispose()
$bmp.Dispose()
$stamps | ForEach-Object { $_ } | Set-Content (Join-Path $dir 'stamps.txt')
Write-Host "录屏完成：$total 帧 → $dir"
