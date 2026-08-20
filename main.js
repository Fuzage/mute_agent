/** Electron 主进程：透明无边框置顶桌宠窗口 + pet:// 协议 + 系统托盘 */
const { app, BrowserWindow, ipcMain, screen, protocol, net, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

// 必须在 app ready 之前注册：让 pet: 成为标准协议（fetch 可用）
protocol.registerSchemesAsPrivileged([
  { scheme: 'pet', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const RENDERER = path.join(__dirname, 'renderer');
const CONFIG_PATH = path.join(__dirname, 'config.json');
const TRAY_ICON = path.join(__dirname, 'tray-icon-32.png');
const APP_ICON = path.join(__dirname, 'app.ico');   // 应用/窗口图标（多尺寸 ICO）

function loadConfig() {
  try {
    let s = fs.readFileSync(CONFIG_PATH, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); // 容错 UTF-8 BOM
    return JSON.parse(s);
  } catch {
    return { window: { x: null, y: null, w: 300, h: 540, topmost: true } };
  }
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch {}
}

let win = null;
let tray = null;
let animations = [];
let personas = []; // 人格列表（渲染进程上报：{name, builtin}），托盘菜单用
let firstLaunch = false; // 首次启动（无保存位置）：渲染 setSize 后按新尺寸重新贴右下角

function isOnAnyDisplay(x, y, w, h) {
  for (const d of screen.getAllDisplays()) {
    const a = d.workArea;
    // 窗口与屏幕有交集即视为可见
    if (x < a.x + a.width && x + w > a.x && y < a.y + a.height && y + h > a.y) return true;
  }
  return false;
}

function defaultPos(w, h) {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - w - 30, y: wa.y + wa.height - h - 20 };
}

function createWindow() {
  const cfg = loadConfig();
  const { w, h, topmost } = cfg.window;
  const cw = Number.isFinite(w) && w > 60 ? w : 300;
  const ch = Number.isFinite(h) && h > 60 ? h : 540;
  let winX = Number.isFinite(cfg.window.x) ? cfg.window.x : null;
  let winY = Number.isFinite(cfg.window.y) ? cfg.window.y : null;
  if (!Number.isFinite(winX) || !Number.isFinite(winY) || !isOnAnyDisplay(winX, winY, cw, ch)) {
    // 位置无效或完全离屏 → 重置到右下角（标记为首次启动，渲染 setSize 后按真实尺寸重新贴边）
    firstLaunch = true;
    const d = defaultPos(cw, ch);
    winX = d.x;
    winY = d.y;
  } else {
    firstLaunch = false;
  }

  win = new BrowserWindow({
    width: cw,
    height: ch,
    x: winX,
    y: winY,
    transparent: true,
    frame: false,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,   // 桌宠不占任务栏（托盘图标可控制）
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(topmost !== false, 'screen-saver');
  win.loadURL('pet://app/index.html');
  win.on('closed', () => { win = null; });
}

// ---------- 托盘 ----------
function animationGroups() {
  const groups = [
    ['待机', /^Idle_/], ['开心', /^Happy_/], ['生气', /^Angry_/], ['难过', /^Sad_/],
    ['慌张', /^Panic_/], ['发呆', /^Blank_/], ['认真', /^Serious_/], ['抱歉', /^Sorry_/],
    ['害羞', /^Shy_/], ['闭眼', /^Close_/], ['吃东西', /^Eat_/], ['彩蛋', /^EasterEgg_/],
    ['互动', /^(Pat|Touch|Tickle|Smash)_/],
  ];
  const out = [];
  const used = new Set();
  for (const [label, re] of groups) {
    const items = animations.filter(a => re.test(a));
    if (!items.length) continue;
    items.forEach(a => used.add(a));
    out.push({ label, items });
  }
  const leftovers = animations.filter(a => !used.has(a));
  if (leftovers.length) out.push({ label: '其他', items: leftovers });
  return out;
}

function buildTrayMenu() {
  const actionItems = [];
  for (const g of animationGroups()) {
    actionItems.push({
      label: g.label,
      submenu: g.items.map(name => ({
        label: name,
        click: () => win && win.webContents.send('pet:play-anim', name),
      })),
    });
  }
  // 音量：与桌宠右键菜单音量条一致（百分比选项）
  const volLevels = [0, 0.1, 0.25, 0.5, 0.75, 1];
  const volumeItems = volLevels.map(v => ({
    label: v === 0 ? '静音' : Math.round(v * 100) + '%',
    type: 'radio',
    checked: Math.abs(currentVolume - v) < 0.051,
    click: () => {
      if (win) win.webContents.send('pet:set-volume', v);
    },
  }));
  const menu = Menu.buildFromTemplate([
    {
      label: '动作',
      submenu: actionItems.length ? actionItems : [{ label: '（加载中…）', enabled: false }],
    },
    {
      label: '人格',
      submenu: [
        ...(personas.length ? personas.map(p => ({
          label: p.name + (p.builtin ? ' ⭐' : ''),
          click: () => win && win.webContents.send('pet:set-persona', p.name),
        })) : [{ label: '（加载中…）', enabled: false }]),
        { type: 'separator' },
        { label: '＋ 新建人格…', click: () => win && win.webContents.send('pet:new-persona') },
        { label: '↺ 恢复默认人格（缪特 / 纳塔）', click: () => win && win.webContents.send('pet:restore-personas') },
      ],
    },
    {
      label: '音量',
      submenu: volumeItems,
    },
    { type: 'separator' },
    {
      label: '移动',
      click: () => {
        if (!win) return;
        // 先把桌宠挪到鼠标下，跟随模式才能收到指针事件
        const p = screen.getCursorScreenPoint();
        const [w, h] = win.getSize();
        win.setPosition(Math.round(p.x - w / 2), Math.round(p.y - h / 2));
        win.webContents.send('pet:start-follow');
      },
    },
    { label: '大小', click: () => win && win.webContents.send('pet:start-size') },
    { label: '重置位置和大小', click: () => win && win.webContents.send('pet:reset-all') },
    { label: '显示 / 隐藏 MUTE', click: toggleWindow },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip('MUTE');
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) {
    win.hide();
  } else {
    // 隐藏后再显示：若离屏则先复位
    const [x, y] = win.getPosition();
    const [w, h] = win.getSize();
    if (!isOnAnyDisplay(x, y, w, h)) {
      const d = defaultPos(w, h);
      win.setPosition(d.x, d.y);
    }
    win.show();
  }
}

app.whenReady().then(() => {
  // Windows 任务栏图标：AppUserModelID + 应用名
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.muteagent.pet');
    app.setName('MUTE');
  }
  // pet:// 协议：只服务 renderer 目录内的文件
  protocol.handle('pet', (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '' || rel === '/') rel = '/index.html';
    const filePath = path.normalize(path.join(RENDERER, rel));
    if (!filePath.startsWith(RENDERER)) {
      return new Response('forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });

  createWindow();

  // 系统托盘
  if (fs.existsSync(TRAY_ICON)) {
    tray = new Tray(TRAY_ICON);
    buildTrayMenu();
    tray.on('click', toggleWindow);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// ---- IPC ----
ipcMain.on('pet:move', (e, dx, dy) => {
  if (!win) return;
  const [x, y] = win.getPosition();
  win.setPosition(x + dx, y + dy);
});

ipcMain.on('pet:set-pos', (e, x, y) => {
  if (!win) return;
  if (Number.isFinite(x) && Number.isFinite(y)) win.setPosition(Math.round(x), Math.round(y));
});

ipcMain.on('pet:save-pos', (e, x, y) => {
  const cfg = loadConfig();
  if (Number.isFinite(x) && Number.isFinite(y)) {
    cfg.window.x = x;
    cfg.window.y = y;
  }
  if (win) {
    const [w, h] = win.getSize();
    cfg.window.w = w;
    cfg.window.h = h;
  }
  saveConfig(cfg);
});

ipcMain.on('pet:set-size', (e, w, h) => {
  if (!win) return;
  const W = Math.round(w), H = Math.round(h);
  if (firstLaunch) {
    // 首次启动：config 里还是占位尺寸，渲染算出了真实尺寸 → 用真实尺寸重新贴右下角
    firstLaunch = false;
    const d = defaultPos(W, H);
    win.setBounds({ x: d.x, y: d.y, width: W, height: H });
    return;
  }
  // 非可调整大小 + 部分离屏的窗口会忽略 setSize，用 setBounds 确保生效
  const [x, y] = win.getPosition();
  win.setBounds({ x, y, width: W, height: H });
});

ipcMain.on('pet:set-topmost', (e, v) => {
  if (!win) return;
  win.setAlwaysOnTop(v, 'screen-saver');
  const cfg = loadConfig();
  cfg.window.topmost = v;
  saveConfig(cfg);
});

ipcMain.on('pet:reset-pos', () => {
  if (!win) return;
  const [w, h] = win.getSize();
  const d = defaultPos(w, h);
  win.setPosition(d.x, d.y);
  const cfg = loadConfig();
  cfg.window.x = d.x;
  cfg.window.y = d.y;
  saveConfig(cfg);
});

ipcMain.on('pet:toggle-visible', toggleWindow);

// 像素级点击穿透：透明区域忽略鼠标（转发移动事件用于检测进入角色）
let mouseIgnored = false;
ipcMain.on('pet:set-ignore-mouse', (e, ignore) => {
  if (!win) return;
  mouseIgnored = !!ignore;
  if (ignore) {
    win.setIgnoreMouseEvents(true, { forward: true });
  } else {
    win.setIgnoreMouseEvents(false);
  }
});
ipcMain.handle('pet:get-ignore', () => mouseIgnored);

// 托盘音量子菜单 → 渲染进程设置音量
ipcMain.on('pet:set-volume', (e, v) => {
  if (win) win.webContents.send('pet:set-volume', v);
});
// 渲染进程上报当前音量（托盘菜单勾选用，收到后重建菜单同步勾选）
let currentVolume = 1;
ipcMain.on('pet:report-volume', (e, v) => {
  if (Number.isFinite(v)) {
    currentVolume = Math.max(0, Math.min(1, v));
    if (tray) buildTrayMenu(); // 同步托盘「音量」勾选
  }
});

ipcMain.on('pet:quit', () => app.quit());

// 渲染进程上报动画列表 → 重建托盘菜单
ipcMain.on('pet:set-animations', (e, list) => {
  if (Array.isArray(list) && list.length) {
    animations = list;
    if (tray) buildTrayMenu();
  }
});
// 渲染进程上报人格列表 → 重建托盘菜单（人格子菜单动态显示）
ipcMain.on('pet:set-personas', (e, list) => {
  if (Array.isArray(list)) {
    personas = list;
    if (tray) buildTrayMenu();
  }
});

ipcMain.handle('pet:get-config', () => loadConfig());

// 对话：DeepSeek API key（本地配置优先 → 环境变量 → DSH credentials，方便分发到他人电脑）
const LOCAL_KEY_FILE = path.join(__dirname, '.deepseek-key');
ipcMain.handle('pet:get-deepseek-key', () => {
  try {
    if (fs.existsSync(LOCAL_KEY_FILE)) {
      const k = fs.readFileSync(LOCAL_KEY_FILE, 'utf8').trim();
      if (k) return k;
    }
    if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
    const dshCred = path.join(process.env.DSH_HOME || path.join(require('os').homedir(), '.dsh'), '.credentials.yaml');
    if (fs.existsSync(dshCred)) {
      const s = fs.readFileSync(dshCred, 'utf8');
      const m = s.match(/DEEPSEEK_API_KEY\s*:\s*["']?([^"'\s]+)/);
      if (m && m[1]) return m[1];
    }
  } catch { /* 静默 */ }
  return null;
});
// 保存用户自己的 key 到本地文件（分发时他人电脑上配置用）
ipcMain.handle('pet:set-deepseek-key', (_e, key) => {
  try {
    const k = String(key || '').trim();
    if (!k) { if (fs.existsSync(LOCAL_KEY_FILE)) fs.unlinkSync(LOCAL_KEY_FILE); return true; }
    fs.writeFileSync(LOCAL_KEY_FILE, k, 'utf8');
    return true;
  } catch { return false; }
});

// ---- DSH 进度桥：读取 dsh-mute-bridge 插件写出的状态/事件文件 ----
function dshHome() {
  return process.env.DSH_HOME || path.join(require('os').homedir(), '.dsh');
}
// 读当前状态文件
ipcMain.handle('pet:get-dsh-status', () => {
  try {
    const p = path.join(dshHome(), 'mute-status.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { return null; }
});
// 增量读事件文件：返回 fromOffset 之后的新行，并给出新的文件大小（游标）
ipcMain.handle('pet:get-dsh-events', (_e, fromOffset) => {
  try {
    const p = path.join(dshHome(), 'mute-events.jsonl');
    if (!fs.existsSync(p)) return { offset: 0, events: [] };
    const size = fs.statSync(p).size;
    const start = Math.max(0, Number(fromOffset) || 0);
    if (start >= size) return { offset: size, events: [] };
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    const lines = text.split('\n').filter(Boolean);
    const events = [];
    for (const line of lines) {
      try { events.push(JSON.parse(line)); } catch { /* 跳过残缺行 */ }
    }
    return { offset: size, events };
  } catch { return { offset: 0, events: [] }; }
});

// 多显示器：返回所有显示器的 workArea（渲染进程用于"鼠标所在屏中心"等计算）
ipcMain.handle('pet:get-displays', () => {
  return screen.getAllDisplays().map(d => ({
    x: d.workArea.x,
    y: d.workArea.y,
    width: d.workArea.width,
    height: d.workArea.height,
  }));
});
