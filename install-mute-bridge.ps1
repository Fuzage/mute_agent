# dsh-mute-bridge 一键安装脚本（在 DSH 已运行/安装的机器上执行）
# 用法：右键「使用 PowerShell 运行」，或命令行 powershell -ExecutionPolicy Bypass -File install-mute-bridge.ps1
# 效果：把本插件装进 DSH 的 web profile（dsh plugin install 会自动加入 bundles 激活）。
# 安装后需重启 DSH 才生效。
# 卸载：dsh plugin --profile web remove dsh-mute-bridge

$ErrorActionPreference = 'Stop'

# 0) 找到 dsh CLI
$dshCandidates = @(
  (Join-Path $env:APPDATA 'npm\node_modules\.bin\dsh.cmd'),
  (Get-Command dsh -ErrorAction SilentlyContinue).Source
)
$dshBin = $dshCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $dshBin) {
  # 从 npx 缓存找（DSH 一般通过 npx 运行）
  $npxCache = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -Filter "dsh.cmd" -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match 'deepseek-ai' } | Select-Object -First 1
  if ($npxCache) { $dshBin = $npxCache.FullName }
}
if (-not $dshBin) {
  Write-Host "未找到 dsh 命令。请先安装 DeepSeek Harness。" -ForegroundColor Red
  exit 1
}
Write-Host "dsh: $dshBin" -ForegroundColor Cyan

# 1) 确保 pnpm 可用（DSH CLI 依赖 pnpm）
$pnpmShimDir = Join-Path $env:USERPROFILE '.local\bin'
$pnpmShim = Join-Path $pnpmShimDir 'pnpm.cmd'
# 1a) 没有 pnpm 命令时，创建 corepack shim（已存在则跳过）
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  if (-not (Test-Path $pnpmShim)) {
    New-Item -ItemType Directory -Path $pnpmShimDir -Force | Out-Null
    "@echo off`ncorepack pnpm %*" | Set-Content $pnpmShim -Encoding ascii
    Write-Host "已创建 pnpm shim: $pnpmShim" -ForegroundColor Cyan
  }
}
# 1b) 无论 shim 是否刚创建，只要 PATH 里还没有该目录就加上（PowerShell 里 .cmd 需要目录在 PATH 才能被 Get-Command 找到）
if ($env:PATH -notlike "*$pnpmShimDir*") {
  $env:PATH = "$pnpmShimDir;" + $env:PATH
  Write-Host "已把 pnpm shim 目录加入 PATH" -ForegroundColor Cyan
}
# 1c) 最终确认
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host "pnpm 仍不可用，请确认 Node.js（含 corepack）已安装。" -ForegroundColor Red
  exit 1
}

# 2) 定位插件源码目录并打包安装（dsh plugin install 会自动把它加入 dsh.profile.bundles 激活，
#    不需要也不应该再写 cordis.patch.yml 的 insert —— 重复激活会导致 DSH 启动失败）
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginDir = $null
# 2a) 候选目录：脚本同目录（源码开发时）；便携版布局 resources\app\dsh-mute-bridge
foreach ($cand in @(
  $scriptDir,
  (Join-Path $scriptDir 'resources\app\dsh-mute-bridge'),
  (Join-Path $scriptDir '..\dsh-mute-bridge')
)) {
  if ($cand -and (Test-Path (Join-Path $cand 'package.json'))) {
    try {
      $pkgName = (Get-Content (Join-Path $cand 'package.json') -Raw | ConvertFrom-Json).name
    } catch { $pkgName = '' }
    if ($pkgName -eq 'dsh-mute-bridge') { $pluginDir = $cand; break }
  }
}
if (-not $pluginDir) {
  Write-Host "未找到插件源码目录（package.json 的 name 应为 dsh-mute-bridge）。请把脚本放在 dsh-mute-bridge 目录或便携版根目录。" -ForegroundColor Red
  exit 1
}
Write-Host "插件目录: $pluginDir" -ForegroundColor Cyan
Push-Location $pluginDir
try {
  # 2b) 优先用随附的现成 tgz（便携版里自带），否则 pnpm pack 现打
  $existingTgz = Get-ChildItem -Filter 'dsh-mute-bridge-*.tgz' -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($existingTgz) {
    $tgzPath = $existingTgz.FullName
    Write-Host "使用随附安装包: $(Split-Path $tgzPath -Leaf)" -ForegroundColor Cyan
  } else {
    Write-Host "打包插件…" -ForegroundColor Cyan
    $tgz = pnpm pack 2>&1 | Select-Object -Last 1
    $tgzPath = Join-Path $pluginDir $tgz.Trim()
  }
  Write-Host "安装 $tgzPath …" -ForegroundColor Cyan
  & $dshBin plugin --profile web install $tgzPath
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1) {
    Write-Host "dsh plugin install 失败（exit $LASTEXITCODE）" -ForegroundColor Red
    exit 1
  }
} finally {
  Pop-Location
}

# 3) 安全提示：如果旧版脚本曾写入过 patch 里的 insert，帮忙清掉（避免重复激活）
$profileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web'
$patchFile = Join-Path $profileDir 'cordis.patch.yml'
if (Test-Path $patchFile) {
  $existing = Get-Content $patchFile -Raw
  if ($existing -match 'dsh-mute-bridge') {
    Write-Host "检测到 cordis.patch.yml 里有旧的 dsh-mute-bridge insert（会导致重复激活）…" -ForegroundColor Yellow
    # 去掉含 dsh-mute-bridge 的 insert 块；若整个文件只剩注释/空，则写成空数组
    $lines = Get-Content $patchFile
    $keep = @()
    $skip = $false
    foreach ($line in $lines) {
      if ($line -match '^\s*-\s*insert:') { $skip = $true }
      if ($skip -and $line -match 'dsh-mute-bridge') { $skip = $false; continue }
      if ($skip) { continue }
      $keep += $line
    }
    $clean = ($keep -join "`n").TrimEnd()
    if ($clean -match '^\s*-\s*insert:') {
      # 还有其他 insert 块，保留
      Set-Content $patchFile $clean -Encoding utf8
    } else {
      Set-Content $patchFile "[]" -Encoding utf8
    }
    Write-Host "已清理 patch 中的旧 insert（置为 []）" -ForegroundColor Green
  }
}

Write-Host ""
Write-Host "✅ 插件已安装！请重启 DSH 生效。" -ForegroundColor Green
Write-Host "重启后：在 DSH 里跑任务，MUTE 桌宠会实时汇报进度。"
Write-Host "卸载：dsh plugin --profile web remove dsh-mute-bridge"
