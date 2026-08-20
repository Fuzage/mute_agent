# dsh-mute-bridge 一键安装脚本（在 DSH 已运行/安装的机器上执行）
# 用法：右键「使用 PowerShell 运行」，或命令行 powershell -ExecutionPolicy Bypass -File install-mute-bridge.ps1
# 效果：把本插件装进 DSH 的 web profile（dsh plugin install 会自动加入 bundles 激活）。
# 安装后需重启 DSH 才生效。
# 卸载：dsh plugin --profile web remove dsh-mute-bridge

$ErrorActionPreference = 'Stop'

# 0) 找到 dsh 的启动方式（优先 node + bin.js，不依赖 dsh 是否在 PATH —— 兼容全局安装、npx 尝鲜、自定义 prefix）
#    $dshCmd = 可直接调用的命令/脚本（dsh 或 dsh.cmd）
#    $dshNodeBin = dsh 的 lib/bin.js 绝对路径（用 node 跑，最稳）
$dshCmd = $null
$dshNodeBin = $null

# 0a) 全局 npm 安装：npm prefix -g 动态定位（比写死 %APPDATA%\npm 更兼容自定义 prefix）
$npmPrefix = $null
try {
  $npmPrefix = (npm prefix -g 2>$null | Select-Object -First 1).Trim()
} catch { /* npm 不在 PATH 时忽略 */ }
if (-not $npmPrefix) {
  # 兜底：npm 默认 prefix
  $defaultPrefix = Join-Path $env:APPDATA 'npm'
  if (Test-Path $defaultPrefix) { $npmPrefix = $defaultPrefix }
}
if ($npmPrefix) {
  $binJs = Join-Path $npmPrefix 'node_modules\@deepseek-ai\dsh\lib\bin.js'
  $cmd = Join-Path $npmPrefix 'dsh.cmd'
  $cmd2 = Join-Path $npmPrefix 'node_modules\.bin\dsh.cmd'
  if (Test-Path $binJs) { $dshNodeBin = $binJs }
  elseif (Test-Path $cmd) { $dshCmd = $cmd }
  elseif (Test-Path $cmd2) { $dshCmd = $cmd2 }
}
# 0b) npx 缓存（npx @deepseek-ai/dsh 启动的尝鲜安装）：取最新的一个，优先用 bin.js
if (-not $dshNodeBin -and -not $dshCmd) {
  $npxHits = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'bin.js' -and $_.FullName -match '\\@deepseek-ai\\dsh\\lib\\bin\.js$' } |
    Sort-Object LastWriteTime -Descending
  $npxJs = $npxHits | Select-Object -First 1
  if ($npxJs) { $dshNodeBin = $npxJs.FullName }
  else {
    $npxCmdHits = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -eq 'dsh.cmd' -and $_.FullName -match '\\node_modules\\.bin\\dsh\.cmd$' } |
      Sort-Object LastWriteTime -Descending
    $npxCmd = $npxCmdHits | Select-Object -First 1
    if ($npxCmd) { $dshCmd = $npxCmd.FullName }
  }
}
# 0c) PATH 里的 dsh 命令（最后兜底）
if (-not $dshNodeBin -and -not $dshCmd) {
  $pathDsh = (Get-Command dsh -ErrorAction SilentlyContinue).Source
  if ($pathDsh) { $dshCmd = $pathDsh }
}
# 0d) 实在找不到：给出两种启动方式的指引
if (-not $dshNodeBin -and -not $dshCmd) {
  Write-Host "未找到 dsh。" -ForegroundColor Red
  Write-Host "请先安装 DeepSeek Harness，二选一：" -ForegroundColor Yellow
  Write-Host "  全局安装：npm install -g @deepseek-ai/dsh" -ForegroundColor Cyan
  Write-Host "  尝鲜安装：npx @deepseek-ai/dsh web（再次启动用同样的命令，会自动复用缓存）" -ForegroundColor Cyan
  Write-Host "装好后重新运行本脚本即可。" -ForegroundColor Yellow
  exit 1
}
if ($dshNodeBin) { Write-Host "dsh: node $dshNodeBin" -ForegroundColor Cyan }
else { Write-Host "dsh: $dshCmd" -ForegroundColor Cyan }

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
  if ($dshNodeBin) {
    & node $dshNodeBin plugin --profile web install $tgzPath
  } else {
    & $dshCmd plugin --profile web install $tgzPath
  }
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
