# 临时禁用全局 dsh（模拟只有 npx 尝鲜版的环境），跑安装脚本，然后恢复全局
# 用法：powershell -ExecutionPolicy Bypass -File test-npx-only.ps1
$ErrorActionPreference = 'Stop'

$npmBin = Join-Path $env:APPDATA 'npm'
$entries = @(
  (Join-Path $npmBin 'dsh'),
  (Join-Path $npmBin 'dsh.cmd'),
  (Join-Path $npmBin 'dsh.ps1'),
  (Join-Path $npmBin 'node_modules\@deepseek-ai\dsh')
)
$renamed = @()
try {
  # 1) 禁用全局 dsh
  Write-Host "=== 临时禁用全局 dsh（模拟 npx-only 环境）===" -ForegroundColor Cyan
  foreach ($e in $entries) {
    if (Test-Path $e) {
      $bak = "$e.__bak"
      if (Test-Path $bak) { Remove-Item $bak -Recurse -Force }
      Rename-Item $e $bak
      $renamed += $e
      Write-Host "  已改名: $(Split-Path $e -Leaf) → __bak" -ForegroundColor Yellow
    }
  }
  Write-Host "全局 dsh 已禁用。Get-Command dsh: $((Get-Command dsh -ErrorAction SilentlyContinue) -ne $null)"

  # 2) 确认 npx 缓存里有 dsh（否则脚本找不到会失败）
  $npxHit = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'dsh.cmd' -and $_.FullName -match '\\node_modules\\.bin\\dsh\.cmd$' } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $npxHit) {
    Write-Host "警告：npx 缓存里没找到 dsh.cmd。请先运行一次 npx @deepseek-ai/dsh web 生成缓存。" -ForegroundColor Red
  } else {
    Write-Host "npx 缓存 dsh: $($npxHit.FullName)" -ForegroundColor Green
  }

  # 3) 跑安装脚本
  Write-Host ""
  Write-Host "=== 运行 install-mute-bridge.ps1 ===" -ForegroundColor Cyan
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\install-mute-bridge.ps1"
  $installExit = $LASTEXITCODE
  Write-Host "安装脚本退出码: $installExit" -ForegroundColor Cyan
} finally {
  # 4) 恢复全局 dsh（无论成功失败都恢复）
  Write-Host ""
  Write-Host "=== 恢复全局 dsh ===" -ForegroundColor Cyan
  foreach ($e in $renamed) {
    $bak = "$e.__bak"
    if (Test-Path $bak) {
      Rename-Item $bak $e
      Write-Host "  已恢复: $(Split-Path $e -Leaf)" -ForegroundColor Green
    }
  }
  Write-Host "恢复完成。Get-Command dsh: $((Get-Command dsh -ErrorAction SilentlyContinue) -ne $null)"
  Write-Host ""
  Write-Host "提示：恢复前不要重启 DSH（改名期间正在运行的 DSH 不受影响，但重启会找不到全局 dsh）。" -ForegroundColor Yellow
}
