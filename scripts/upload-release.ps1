<#
.SYNOPSIS
  上传云驿灵宠 Beta 发布资产到阿里云 OSS，并可选创建/更新 GitHub Pre-release。

.DESCRIPTION
  本脚本不硬编码任何密钥。请先在当前 PowerShell 会话中设置环境变量：

  $env:ALIYUN_ACCESS_KEY_ID = "你的阿里云 AccessKey ID"
  $env:ALIYUN_ACCESS_KEY_SECRET = "你的阿里云 AccessKey Secret"
  $env:GH_TOKEN = "你的 GitHub PAT（需要 repo / release 权限）"

  也兼容 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / GITHUB_TOKEN。

  默认上传 0.3.5-beta：
  - OSS：exe、exe.blockmap、latest.yml、update-notes.json
  - GitHub：exe、exe.blockmap、latest.yml，并标记为 pre-release

.EXAMPLE
  # 只做预检和打印计划，不上传
  .\scripts\upload-release.ps1 -DryRun

.EXAMPLE
  # 完整上传 OSS + GitHub
  .\scripts\upload-release.ps1

.EXAMPLE
  # 只传 OSS
  .\scripts\upload-release.ps1 -SkipGithub

.EXAMPLE
  # 只传 GitHub
  .\scripts\upload-release.ps1 -SkipOss
#>

[CmdletBinding()]
param(
  [string]$Version = '0.3.7-beta',

  [string]$DistDir = '',

  [string]$Bucket = 'yunyi-pet-update',

  [string]$Endpoint = 'oss-cn-shenzhen.aliyuncs.com',

  [string]$Repo = '5407006453/yunyi-pet',

  [string]$ReleaseTitle = '',

  [switch]$SkipOss,

  [switch]$SkipGithub,

  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
# 原生 CLI（gh/ossutil/curl）的退出码由脚本显式判断，避免“Release 不存在”等预期非零码被当成终止错误。
if (Get-Variable -Name 'PSNativeCommandUseErrorActionPreference' -ErrorAction SilentlyContinue) {
  $PSNativeCommandUseErrorActionPreference = $false
}
$ScriptRoot = $PSScriptRoot

if ([string]::IsNullOrWhiteSpace($DistDir)) {
  $DistDir = Join-Path $ScriptRoot '..\dist'
}
$DistDir = [System.IO.Path]::GetFullPath($DistDir)

if ([string]::IsNullOrWhiteSpace($ReleaseTitle)) {
  $ReleaseTitle = "云驿灵宠 $Version"
}

$Tag = "v$Version"
$ExeName = "YunyiPet-Setup-$Version.exe"
$BlockmapName = "$ExeName.blockmap"
$LatestYmlName = 'latest.yml'
$UpdateNotesName = 'update-notes.json'

# OSS 根目录上传 4 个文件；GitHub Release 只上传前 3 个。
$OssFiles = @(
  [pscustomobject]@{
    Name        = $ExeName
    ContentType = 'application/vnd.microsoft.portable-executable'
  },
  [pscustomobject]@{
    Name        = $BlockmapName
    ContentType = 'application/octet-stream'
  },
  [pscustomobject]@{
    Name        = $LatestYmlName
    ContentType = 'text/yaml; charset=utf-8'
  },
  [pscustomobject]@{
    Name        = $UpdateNotesName
    ContentType = 'application/json; charset=utf-8'
  }
)

$GithubFiles = @($OssFiles | Select-Object -First 3)

Write-Host "=== 发布上传计划 ===" -ForegroundColor Cyan
Write-Host "版本: $Version"
Write-Host "Tag: $Tag"
Write-Host "DistDir: $DistDir"
Write-Host "OSS: oss://$Bucket/  endpoint=$Endpoint"
Write-Host "GitHub: $Repo"
Write-Host "OSS 文件: $($OssFiles.Name -join ', ')"
Write-Host "GitHub 文件: $($GithubFiles.Name -join ', ')"

foreach ($file in $OssFiles) {
  $localPath = Join-Path $DistDir $file.Name
  if (-not (Test-Path -LiteralPath $localPath)) {
    throw "缺少发布文件: $localPath"
  }
}

if ($DryRun) {
  Write-Host "`nDryRun 模式：文件检查通过，未执行上传。" -ForegroundColor Yellow
  return
}

# 读取密钥：只从环境变量读取，不写入脚本、不打印值。
$OssKeyId = $env:ALIYUN_ACCESS_KEY_ID
if ([string]::IsNullOrWhiteSpace($OssKeyId)) {
  $OssKeyId = $env:OSS_ACCESS_KEY_ID
}

$OssKeySecret = $env:ALIYUN_ACCESS_KEY_SECRET
if ([string]::IsNullOrWhiteSpace($OssKeySecret)) {
  $OssKeySecret = $env:OSS_ACCESS_KEY_SECRET
}

# 也允许使用本机 `ossutil config` 生成的默认配置文件，避免把 AccessKey 放进聊天或脚本。
$OssConfigFile = Join-Path $env:USERPROFILE '.ossutilconfig'
$hasOssEnv = -not [string]::IsNullOrWhiteSpace($OssKeyId) -and -not [string]::IsNullOrWhiteSpace($OssKeySecret)
$hasOssConfig = Test-Path -LiteralPath $OssConfigFile

$GhToken = $env:GH_TOKEN
if ([string]::IsNullOrWhiteSpace($GhToken)) {
  $GhToken = $env:GITHUB_TOKEN
}

if (-not $SkipOss) {
  if (-not (Get-Command ossutil -ErrorAction SilentlyContinue)) {
    throw "未找到 ossutil。请先安装 ossutil 并加入 PATH，或使用 -SkipOss 跳过 OSS 上传。"
  }
  if (-not $hasOssEnv -and -not $hasOssConfig) {
    throw "缺少 OSS 凭据。请先运行 `ossutil config` 写入 $OssConfigFile，或设置 ALIYUN_ACCESS_KEY_ID/ALIYUN_ACCESS_KEY_SECRET（兼容 OSS_ACCESS_KEY_ID/OSS_ACCESS_KEY_SECRET）。"
  }
}

if (-not $SkipGithub) {
  if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    throw "未找到 gh。请先安装 GitHub CLI 并加入 PATH，或使用 -SkipGithub 跳过 GitHub 上传。"
  }

  if (-not [string]::IsNullOrWhiteSpace($GhToken)) {
    # 兼容 CI/脚本环境：显式 Token 优先；若只设置了 GITHUB_TOKEN，则在当前进程内补齐。
    $env:GH_TOKEN = $GhToken
  } else {
    # 本机交互发版：允许先执行 `gh auth login` 浏览器/设备码登录，不要求把 Token 写进脚本或聊天。
    & gh auth status --hostname github.com *> $null
    if ($LASTEXITCODE -ne 0) {
      throw 'gh 尚未登录 GitHub。请先在本机运行 `gh auth login` 完成浏览器/设备码登录，或设置 GH_TOKEN 后重试。'
    }
  }
}

# -------------------- 阿里云 OSS --------------------
if (-not $SkipOss) {
  Write-Host "`n=== 上传阿里云 OSS ===" -ForegroundColor Cyan

  if ($hasOssEnv) {
    $env:OSS_ACCESS_KEY_ID = $OssKeyId
    $env:OSS_ACCESS_KEY_SECRET = $OssKeySecret
  }

  foreach ($file in $OssFiles) {
    $localPath = Join-Path $DistDir $file.Name
    $cloudUrl = "oss://$Bucket/$($file.Name)"

    Write-Host "上传: $($file.Name) -> $cloudUrl"
    $ossArgs = @(
      'cp', $localPath, $cloudUrl,
      '-e', $Endpoint,
      '-f',
      '--meta', "Content-Type:$($file.ContentType)"
    )

    if ($hasOssEnv) {
      $ossArgs += @('-i', $OssKeyId, '-k', $OssKeySecret)
    } else {
      $ossArgs += @('-c', $OssConfigFile)
    }

    & ossutil @ossArgs

    if ($LASTEXITCODE -ne 0) {
      throw "OSS 上传失败: $($file.Name)，退出码 $LASTEXITCODE"
    }
  }

  Write-Host "`n=== 验证 OSS 公开读取 ===" -ForegroundColor Cyan
  $verifyUrls = @(
    "https://$Bucket.$Endpoint/$LatestYmlName",
    "https://$Bucket.$Endpoint/$UpdateNotesName"
  )

  foreach ($url in $verifyUrls) {
    Write-Host "GET $url"
    & curl.exe -fsSL $url
    if ($LASTEXITCODE -ne 0) {
      throw "OSS 验证失败: $url"
    }
    Write-Host ""
  }
}

# -------------------- GitHub Releases --------------------
if (-not $SkipGithub) {
  Write-Host "`n=== 上传 GitHub Release ===" -ForegroundColor Cyan

  $ghAssetPaths = @(
    $GithubFiles | ForEach-Object { Join-Path $DistDir $_.Name }
  )

  $releaseExists = $false
  & gh release view $Tag --repo $Repo --json tagName *> $null
  if ($LASTEXITCODE -eq 0) {
    $releaseExists = $true
  }

  $releaseNotes = @"
- 新增黑丝ver 皮肤：黑丝过膝袜、同款机能外套，全身立绘、坐姿、四态表情规格与白丝对齐；
- 多站姿动作：每套皮肤除原配站姿外，新增叉腰后勾腿、托腮抬腿、扶腰高抬腿、抬手交叉腿 4 套全身动作，白丝 / 黑丝两组并列展示，每套配独立命中掩码；
- 动作模式可调：固定（原地不动只留呼吸眨眼，贴边坐着）/ 按时间切换（隔一阵自己动一下、偶尔坐下）；
- 坐姿开关：可选一直站着或会坐下；贴边落座两种模式都生效，自主坐站循环只在按时间切换下跑；
- 站姿气泡避让头顶：全身站姿顶部预留气泡带，气泡落在耳尖上方，不再压住猫耳和头顶头发；
- 坐姿气泡挪到嘴旁：气泡改到脸左侧、嘴巴旁（左前方），左对齐，不再挡耳朵；
- 封妖播报按地点独立冷却：同一地点 30 秒内不重复播，不同地点各自独立计时，不再互相压制。
"@

  if ($releaseExists) {
    Write-Host "Release $Tag 已存在，使用 --clobber 覆盖同名资产并确保为 Pre-release。"
    & gh release upload $Tag @ghAssetPaths --repo $Repo --clobber
    if ($LASTEXITCODE -ne 0) {
      throw "GitHub Release 资产上传失败: $Tag"
    }

    & gh release edit $Tag --repo $Repo --prerelease
    if ($LASTEXITCODE -ne 0) {
      throw "GitHub Release 标记 Pre-release 失败: $Tag"
    }
  } else {
    Write-Host "创建 Pre-release: $Tag"
    & gh release create $Tag @ghAssetPaths `
      --repo $Repo `
      --title $ReleaseTitle `
      --notes $releaseNotes `
      --prerelease

    if ($LASTEXITCODE -ne 0) {
      throw "GitHub Release 创建失败: $Tag"
    }
  }

  Write-Host "`n=== 验证 GitHub Release ===" -ForegroundColor Cyan
  & gh release view $Tag --repo $Repo --json url,tagName,isPrerelease,assets
  if ($LASTEXITCODE -ne 0) {
    throw "GitHub Release 验证失败: $Tag"
  }
}

Write-Host "`n=== 上传流程完成 ===" -ForegroundColor Green
