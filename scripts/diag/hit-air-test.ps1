# 命中区压测（行为级）：点身上→自动滑出；点空气→不弹窗不滑出；两套皮肤各测
param([string]$OutDir = "docs\证据_P2b_2026-11-24")
$ErrorActionPreference = 'Stop'
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class HitCur2 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@

function Eval([string]$js) { $r = node scripts\diag\cdp-eval-url.mjs "!hash" $js; return ($r -replace '^OK ','').Trim() }
function State { return (Eval '(() => { const st=document.querySelector(".stage"); const wr=document.querySelector(".petWrap"); const cs=getComputedStyle(wr); const t=cs.transform; const m=(!t||t==="none")?[1,0,0,1]:t.match(/matrix\(([^)]+)\)/)[1].split(",").map(Number); const o=cs.transformOrigin.split(" "); return {x:screenX,y:screenY,w:outerWidth,h:outerHeight,snap:st?.dataset.snap,exp:st?.dataset.expanded,left:parseFloat(cs.left),wr:m,ox:parseFloat(o[0]),oy:parseFloat(o[1])} })()') | ConvertFrom-Json }
function Screen([int]$ax,[int]$ay,$s) {
  $a=$s.wr[0];$b=$s.wr[1];$c=$s.wr[2];$d=$s.wr[3];$dx=$ax-$s.ox;$dy=$ay-$s.oy
  $rx=$s.ox+$a*$dx+$c*$dy; $ry=$s.oy+$b*$dx+$d*$dy
  return @{ x=[int]($s.x+$rx+$s.left); y=[int]($s.y+$ry+4) }
}
function LastIgnore {
  $l = Get-Content "$env:TEMP\pet.log" | Select-String '\[hit\] ignore=' | Select-Object -Last 1
  if (-not $l) { return $null }
  return ($l.Line -match 'ignore=true') ? $true : $false
}

$probes = Get-Content ".cache\mask-probes.json" -Raw | ConvertFrom-Json

function Case([string]$skin,[int]$ax,[int]$ay,[bool]$solid,[string]$tag) {
  [HitCur2]::SetCursorPos(1500, 260) | Out-Null
  Start-Sleep -Milliseconds 700   # 让她缩回收起态
  $s = State
  $p = Screen $ax $ay $s
  if ($p.x -lt 0 -or $p.y -lt 0) { return [pscustomobject]@{ skin=$skin; tag='SKIP'; art="($ax,$ay)"; solid=$solid; screen="$($p.x),$($p.y)"; hit=$null; expandedAfter='-'; ignore=$null } }
  [HitCur2]::SetCursorPos($p.x, $p.y) | Out-Null
  Start-Sleep -Milliseconds 520
  $s2 = State
  $ig = LastIgnore
  $hit = -not $ig
  [HitCur2]::SetCursorPos(1500, 260) | Out-Null
  Start-Sleep -Milliseconds 700
  return [pscustomobject]@{ skin=$skin; tag=$tag; art="($ax,$ay)"; solid=$solid; screen="$($p.x),$($p.y)"; hit=$hit; expandedAfter=$s2.exp; ignore=$ig }
}

$rows = @()
foreach ($skin in @('xiaoyi','otter')) {
  Eval "(() => window.petApi.setPetSkin('$skin'))()" | Out-Null
  Start-Sleep -Milliseconds 900
  Eval "(() => window.petApi.setPetSide('left'))()" | Out-Null
  Start-Sleep -Milliseconds 1200
  foreach ($pr in $probes.$skin) {
    $tag = if ($pr.solid) { 'BODY' } else { 'AIR ' }
    $rows += Case $skin $pr.x $pr.y ([bool]$pr.solid) $tag
  }
}

$rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
$ok = @($rows | Where-Object {
  if ($_.tag -eq 'SKIP') { return $true }
  if ($_.solid) { return ($_.expandedAfter -eq 'true') }          # 点身体 → 她滑出（命中成立）
  return (($_.expandedAfter -ne 'true') -and ($_.ignore -eq $true)) # 点空气 → 不滑出、整窗穿透
})
$bad = @($rows | Where-Object { $_.tag -ne 'SKIP' -and $_ -notin $ok })
Write-Host ("有效 {0} 点，通过 {1}，误判 {2}" -f @($rows | Where-Object { $_.tag -ne 'SKIP' }).Count, $ok.Count, $bad.Count)
$rows | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $OutDir 'hit-air-test.json') -Encoding UTF8
Eval "(() => window.petApi.setPetSkin('xiaoyi'))()" | Out-Null
