/** 打包脚本：生成便携版 MUTE（复制 electron dist + 应用到 resources/app + exe 改名 + 图标） */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const OUT = path.join(ROOT, 'dist', 'MUTE-win-x64');
const APP = path.join(OUT, 'resources', 'app');
const RCEDIT = path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');

function rm(p) { fs.rmSync(p, { recursive: true, force: true }); }
function cp(src, dst) { fs.cpSync(src, dst, { recursive: true }); }

console.log('1/5 清空输出目录…');
rm(path.join(ROOT, 'dist'));
fs.mkdirSync(APP, { recursive: true });

console.log('2/5 复制 Electron 运行时…');
cp(DIST, OUT);
// 移除 Electron 自带的默认应用（用我们的 resources/app 替代）
const defaultApp = path.join(OUT, 'resources', 'default_app.asar');
if (fs.existsSync(defaultApp)) rm(defaultApp);

console.log('3/5 复制应用文件到 resources/app…');
for (const f of ['main.js', 'preload.js', 'package.json']) {
  cp(path.join(ROOT, f), path.join(APP, f));
}
cp(path.join(ROOT, 'renderer'), path.join(APP, 'renderer'));
for (const f of ['app.ico', 'tray-icon-16.png', 'tray-icon-32.png']) {
  cp(path.join(ROOT, f), path.join(APP, f));
}
// DSH 桥插件（分发时用户自己装进 DSH：dsh plugin install <tgz>）
const bridge = path.join(ROOT, '..', 'dsh-mute-bridge');
if (fs.existsSync(bridge)) cp(bridge, path.join(APP, 'dsh-mute-bridge'));

// 把 DSH 插件安装脚本放到便携版根目录（解压后第一眼可见，方便一键安装）
try {
  const scriptSrc = path.join(bridge, 'install-mute-bridge.ps1');
  if (fs.existsSync(scriptSrc)) cp(scriptSrc, path.join(OUT, 'install-mute-bridge.ps1'));
} catch { /* 脚本缺失不影响打包 */ }
try {
  // 一键 bat：双击即用 PowerShell 执行安装脚本（编码 ascii 避免中文乱码）
  const batContent = '@echo off\r\n'
    + 'echo ============================================\r\n'
    + 'echo  MUTE DSH plugin installer\r\n'
    + 'echo  安装 MUTE 的 DSH 进度播报插件\r\n'
    + 'echo  需要本机已安装 DeepSeek Harness (DSH)\r\n'
    + 'echo ============================================\r\n'
    + 'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-mute-bridge.ps1"\r\n'
    + 'echo.\r\n'
    + 'pause\r\n';
  fs.writeFileSync(path.join(OUT, 'install-mute-bridge.bat'), batContent, 'ascii');
} catch { /* 写入失败不影响打包 */ }

console.log('4/5 重命名 electron.exe → MUTE.exe…');
const exe = path.join(OUT, 'electron.exe');
const muteExe = path.join(OUT, 'MUTE.exe');
fs.renameSync(exe, muteExe);

console.log('5/5 写入 exe 图标与应用信息…');
try {
  // rcedit: 替换 exe 图标 + 版本信息（MUTE / Mute Agent）
  execFileSync(RCEDIT, [
    muteExe,
    '--set-icon', path.join(ROOT, 'app.ico'),
    '--set-version-string', 'ProductName', 'MUTE',
    '--set-version-string', 'FileDescription', 'MUTE 桌宠',
    '--set-version-string', 'CompanyName', 'MUTE',
    '--set-file-version', '0.2.0.0',
    '--set-product-version', '0.2.0.0',
  ], { stdio: 'pipe' });
  console.log('  图标/版本信息写入成功');
} catch (e) {
  console.log('  图标写入失败（不影响运行）:', String(e.message).split('\n')[0]);
}

console.log('\n打包完成 →', OUT);
console.log('入口:', muteExe);
