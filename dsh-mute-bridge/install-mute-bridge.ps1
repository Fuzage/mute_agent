# dsh-mute-bridge 一键安装脚本（在 DSH 已运行/安装的机器上执行）
# 用法：右键「使用 PowerShell 运行」，或命令行 powershell -ExecutionPolicy Bypass -File install-mute-bridge.ps1
# 效果：把本插件装进 DSH 的 web profile，并写入 patch 激活。
# 安装后需重启 DSH 才生效。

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
$pnpmShim = Join-Path $env:USERPROFILE '.local\bin\pnpm.cmd'
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue) -and -not (Test-Path $pnpmShim)) {
  New-Item -ItemType Directory -Path (Split-Path $pnpmShim) -Force | Out-Null
  "@echo off`ncorepack pnpm %*" | Set-Content $pnpmShim -Encoding ascii
  $env:PATH = "$env:USERPROFILE\.local\bin;" + $env:PATH
  Write-Host "已创建 pnpm shim: $pnpmShim" -ForegroundColor Cyan
}

# 2) 打包并安装插件
$pkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $pkgDir
try {
  Write-Host "打包插件…" -ForegroundColor Cyan
  $tgz = pnpm pack 2>&1 | Select-Object -Last 1
  $tgzPath = Join-Path $pkgDir $tgz.Trim()
  Write-Host "安装 $tgzPath …" -ForegroundColor Cyan
  & $dshBin plugin --profile web install $tgzPath
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1) {
    Write-Host "dsh plugin install 失败（exit $LASTEXITCODE）" -ForegroundColor Red
    exit 1
  }
} finally {
  Pop-Location
}

# 3) 写入 patch（若 profile 的 cordis.patch.yml 还没有本插件条目）
$profileDir = Join-Path $env:USERPROFILE '.dsh\profiles\web'
$patchFile = Join-Path $profileDir 'cordis.patch.yml'
$patchContent = @"
# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; `!!js` expressions allowed).
- insert:
    - id: dsh-mute-bridge
      name: dsh-mute-bridge
      config: {}
"@
if (Test-Path $patchFile) {
  $existing = Get-Content $patchFile -Raw
  if ($existing -notmatch 'dsh-mute-bridge') {
    # 保留用户原有 patch 内容，追加 insert
    $existing = $existing.TrimEnd()
    if ($existing -match '\[\s*\]') {
      Set-Content $patchFile $patchContent -Encoding utf8
    } else {
      Add-Content $patchFile "`n- insert:`n    - id: dsh-mute-bridge`n      name: dsh-mute-bridge`n      config: {}" -Encoding utf8
    }
    Write-Host "已写入 patch: $patchFile" -ForegroundColor Green
  } else {
    Write-Host "patch 已包含 dsh-mute-bridge，跳过" -ForegroundColor Yellow
  }
} else {
  Set-Content $patchFile $patchContent -Encoding utf8
  Write-Host "已创建 patch: $patchFile" -ForegroundColor Green
}

Write-Host ""
Write-Host "✅ 插件已安装！请重启 DSH 生效。" -ForegroundColor Green
Write-Host "重启后：在 DSH 里跑任务，MUTE 桌宠会实时汇报进度。"
