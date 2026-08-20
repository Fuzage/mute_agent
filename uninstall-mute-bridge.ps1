# dsh-mute-bridge 一键卸载脚本
# 用法：右键「使用 PowerShell 运行」，或命令行 powershell -ExecutionPolicy Bypass -File uninstall-mute-bridge.ps1
# 效果：从 DSH web profile 移除插件（dsh plugin remove 会自动从 bundles 移除，恢复纯 DSH）。
# 卸载后需重启 DSH 才生效。

$ErrorActionPreference = 'Stop'

# 0) 找到 dsh CLI（全局安装 或 npx 缓存，兼容两种启动方式）
$dshBin = $null
# 0a) 全局 PATH / npm 全局 bin
$globalDsh = (Get-Command dsh -ErrorAction SilentlyContinue).Source
if (-not $globalDsh) {
  $npmGlobal = Join-Path $env:APPDATA 'npm\node_modules\.bin\dsh.cmd'
  if (Test-Path $npmGlobal) { $globalDsh = $npmGlobal }
}
if ($globalDsh) { $dshBin = $globalDsh }
# 0b) npx 缓存（npx @deepseek-ai/dsh 启动的尝鲜安装）：取最新的一个
if (-not $dshBin) {
  $npxHits = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'dsh.cmd' -and $_.FullName -match '\\node_modules\\.bin\\dsh\.cmd$' } |
    Sort-Object LastWriteTime -Descending
  $npxDsh = $npxHits | Select-Object -First 1
  if ($npxDsh) { $dshBin = $npxDsh.FullName }
}
# 0c) 实在找不到：给出两种启动方式的指引
if (-not $dshBin) {
  Write-Host "未找到 dsh 命令。" -ForegroundColor Red
  Write-Host "请先安装 DeepSeek Harness，二选一：" -ForegroundColor Yellow
  Write-Host "  全局安装：npm install -g @deepseek-ai/dsh" -ForegroundColor Cyan
  Write-Host "  尝鲜安装：npx @deepseek-ai/dsh web（再次启动用同样的命令，会自动复用缓存）" -ForegroundColor Cyan
  exit 1
}
Write-Host "dsh: $dshBin" -ForegroundColor Cyan

# 1) 确保 pnpm 可用（DSH CLI 依赖 pnpm；逻辑与安装脚本一致）
$pnpmShimDir = Join-Path $env:USERPROFILE '.local\bin'
$pnpmShim = Join-Path $pnpmShimDir 'pnpm.cmd'
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  if (-not (Test-Path $pnpmShim)) {
    New-Item -ItemType Directory -Path $pnpmShimDir -Force | Out-Null
    "@echo off`ncorepack pnpm %*" | Set-Content $pnpmShim -Encoding ascii
    Write-Host "已创建 pnpm shim: $pnpmShim" -ForegroundColor Cyan
  }
}
if ($env:PATH -notlike "*$pnpmShimDir*") {
  $env:PATH = "$pnpmShimDir;" + $env:PATH
  Write-Host "已把 pnpm shim 目录加入 PATH" -ForegroundColor Cyan
}
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host "pnpm 仍不可用，请确认 Node.js（含 corepack）已安装。" -ForegroundColor Red
  exit 1
}

# 2) 卸载插件（dsh plugin remove 自动更新 dsh.profile.bundles）
Write-Host "卸载 dsh-mute-bridge …" -ForegroundColor Cyan
& $dshBin plugin --profile web remove dsh-mute-bridge
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1) {
  Write-Host "卸载失败（exit $LASTEXITCODE）" -ForegroundColor Red
  exit 1
}

# 3) 顺带清理：若旧版安装脚本曾往 cordis.patch.yml 写过 insert，帮忙清掉（保持 []）
$profileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web'
$patchFile = Join-Path $profileDir 'cordis.patch.yml'
if (Test-Path $patchFile) {
  $existing = Get-Content $patchFile -Raw
  if ($existing -match 'dsh-mute-bridge') {
    Write-Host "检测到 cordis.patch.yml 里的旧 insert（清理中）…" -ForegroundColor Yellow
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
      Set-Content $patchFile $clean -Encoding utf8
    } else {
      Set-Content $patchFile "[]" -Encoding utf8
    }
    Write-Host "已清理 patch（置为 []）" -ForegroundColor Green
  }
}

Write-Host ""
Write-Host "✅ 插件已卸载！请重启 DSH 生效。" -ForegroundColor Green
Write-Host "重启后：DSH 恢复原生，MUTE 不再播报进度（桌宠其他功能不受影响）。"
