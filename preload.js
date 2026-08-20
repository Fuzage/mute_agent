/** 预加载脚本：向渲染进程暴露窗口控制 API + 托盘事件监听 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  moveBy: (dx, dy) => ipcRenderer.send('pet:move', dx, dy),
  setPos: (x, y) => ipcRenderer.send('pet:set-pos', x, y),
  savePos: (x, y) => ipcRenderer.send('pet:save-pos', x, y),
  setSize: (w, h) => ipcRenderer.send('pet:set-size', w, h),
  setTopmost: (v) => ipcRenderer.send('pet:set-topmost', v),
  resetPos: () => ipcRenderer.send('pet:reset-pos'),
  toggleVisible: () => ipcRenderer.send('pet:toggle-visible'),
  setIgnoreMouse: (v) => ipcRenderer.send('pet:set-ignore-mouse', v),
  getIgnoreState: () => ipcRenderer.invoke('pet:get-ignore'),
  quit: () => ipcRenderer.send('pet:quit'),
  getConfig: () => ipcRenderer.invoke('pet:get-config'),
  getDisplays: () => ipcRenderer.invoke('pet:get-displays'),
  getDeepSeekKey: () => ipcRenderer.invoke('pet:get-deepseek-key'),
  setDeepSeekKey: (key) => ipcRenderer.invoke('pet:set-deepseek-key', key),
  getDshStatus: () => ipcRenderer.invoke('pet:get-dsh-status'),
  getDshEvents: (offset) => ipcRenderer.invoke('pet:get-dsh-events', offset),
  // 托盘
  sendAnimations: (list) => ipcRenderer.send('pet:set-animations', list),
  onPlayAnim: (cb) => ipcRenderer.on('pet:play-anim', (_e, name) => cb(name)),
  onStartFollow: (cb) => ipcRenderer.on('pet:start-follow', () => cb()),
  onStartSize: (cb) => ipcRenderer.on('pet:start-size', () => cb()),
  onResetAll: (cb) => ipcRenderer.on('pet:reset-all', () => cb()),
  onSetVolume: (cb) => ipcRenderer.on('pet:set-volume', (_e, v) => cb(v)),
  onSetPersona: (cb) => ipcRenderer.on('pet:set-persona', (_e, name) => cb(name)),
  onNewPersona: (cb) => ipcRenderer.on('pet:new-persona', () => cb()),
  onRestorePersonas: (cb) => ipcRenderer.on('pet:restore-personas', () => cb()),
  sendPersonas: (list) => ipcRenderer.send('pet:set-personas', list),
  reportVolume: (v) => ipcRenderer.send('pet:report-volume', v),
});
