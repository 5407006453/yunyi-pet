# 换肤命中区压测（方案 B：窗口恒定 320，立绘靠 CSS 平移）
# 真实移动光标 + 读主进程 [hit] ignore 日志 + 与掩码期望逐点比对
param([string]$OutDir = "docs\证据_P2b_2026-11-24")

$ErrorActionPreference = 'Stop'
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class HitCur { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@

function Eval([string]$hash, [string]$js) {
    $raw = node scripts\diag\cdp-eval-url.mjs $hash $js
    return ($raw -replace '^OK ', '').Trim()
}
function EvalObj([string]$hash, [string]$js) { return (Eval $hash $js) | ConvertFrom-Json }

function PetState {
    EvalObj '!hash' '(() => {
      const st = document.querySelector(".stage")
      const wr = document.querySelector(".petWrap")
      const cs = getComputedStyle(wr)
      const t = cs.transform
      const m = (!t || t === "none") ? [1,0,0,1,0,0] : t.match(/matrix\(([^)]+)\)/)[1].split(",").map(Number)
      const o = cs.transformOrigin.split(" ")
      return { x: screenX, y: screenY, w: outerWidth, h: outerHeight,
               snap: st?.dataset.snap || "none", exp: st?.dataset.expanded || "false",
               left: parseFloat(cs.left), wr: m, ox: parseFloat(o[0]), oy: parseFloat(o[1]) }
    })()'
}

function ScreenPoint([int]$ax, [int]$ay, $st) {
    $a = $st.wr[0]; $b = $st.wr[1]; $c = $st.wr[2]; $d = $st.wr[3]
    $dx = $ax - $st.ox; $dy = $ay - $st.oy
    $rx = $st.ox + $a * $dx + $c * $dy
    $ry = $st.oy + $b * $dx + $d * $dy
    $px = $rx + $st.left
    $py = $ry + 4
    return @{ x = [int]($st.x + $px); y = [int]($st.y + $py); inWin = ($px -ge 0 -and $px -lt $st.w -and $py -ge 0 -and $py -lt $st.h) }
}

function LastIgnore {
    $line = Get-Content "$env:TEMP\pet.log" | Select-String '\[hit\] ignore=' | Select-Object -Last 1
    if (-not $line) { return $null }
    return ($line.Line -match 'ignore=true') ? $true : $false
}

$probes = Get-Content ".cache\mask-probes.json" -Raw | ConvertFrom-Json

function Probe([int]$ax, [int]$ay, [bool]$expect, [string]$label, [string]$skinId) {
    $st = PetState
    $pt = ScreenPoint $ax $ay $st
    if (-not $pt.inWin) { return @{ label = $label; skipped = $true } }
    [HitCur]::SetCursorPos(1500, 260) | Out-Null
    Start-Sleep -Milliseconds 240
    [HitCur]::SetCursorPos($pt.x, $pt.y) | Out-Null
    Start-Sleep -Milliseconds 300
    $ignore = LastIgnore
    $hit = -not $ignore
    return @{ skin = $skinId; label = $label; ax = $ax; ay = $ay; sx = $pt.x; sy = $pt.y
              snap = $st.snap; exp = $st.exp; expect = $expect; hit = $hit; ok = ($hit -eq $expect) }
}

function RunSkin([string]$skinId) {
    Eval '!hash' "(() => window.petApi.setPetSkin('$skinId'))()" | Out-Null
    Start-Sleep -Milliseconds 1200
    Eval '!hash' "(() => window.petApi.setPetSide('left'))()" | Out-Null
    Start-Sleep -Milliseconds 1500
    Write-Host "`n=== 皮肤 $skinId（贴左·收起态）==="
    $rows = @()
    foreach ($p in $probes.$skinId) {
        $r = Probe $p.x $p.y ([bool]$p.solid) ("({0},{1})" -f $p.x, $p.y) $skinId
        if ($r.skipped) { Write-Host ("  SKIP {0}" -f $r.label); continue }
        $rows += $r
        Write-Host ("  {0} {1} 期望={2} 实测={3} 屏={4},{5} snap={6} exp={7}" -f $(if($r.ok){'OK  '}else{'MISS'}), $r.label, $r.expect, $r.hit, $r.sx, $r.sy, $r.snap, $r.exp)
    }
    $bad = @($rows | Where-Object { -not $_.ok })
    Write-Host ("  小计：{0}/{1} 通过，误判 {2}" -f ($rows.Count - $bad.Count), $rows.Count, $bad.Count)
    return @{ skin = $skinId; rows = $rows; bad = $bad.Count }
}

$xiaoyi = RunSkin 'xiaoyi'
$otter = RunSkin 'otter'

[HitCur]::SetCursorPos(1500, 260) | Out-Null
Start-Sleep -Milliseconds 500
Eval '!hash' "(() => window.petApi.setPetSide('left'))()" | Out-Null

$report = @{ xiaoyi = $xiaoyi; otter = $otter } | ConvertTo-Json -Depth 8
Set-Content -Path (Join-Path $OutDir 'hit-test.json') -Value $report -Encoding UTF8
Write-Host "`n明细写入 $OutDir\hit-test.json"
