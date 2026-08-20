/**
 * 坨坨脸桌宠（Mute · Spine 版）
 *
 * - 用标准 spine-core 4.1.56 加载解密后的游戏模型（Mute standing）
 * - 互动系统按 trickcalviewer 原站移植：拉脸(ballPull 弹簧物理)、摸头(pat)、锤头(smash)、挠痒(tickle)
 * - 右键菜单切换表情（63 个动画），动画间 crossfade 平滑过渡
 * - 真 alpha 透明，60fps
 */
import * as spine from '@esotericsoftware/spine-core';
import { ManagedWebGLRenderingContext, SceneRenderer, GLTexture, Vector3 } from '@esotericsoftware/spine-webgl';

const ASSETS = {
  skel: '/assets/Mute.skel',
  atlas: '/assets/Mute.atlas',
  png: '/assets/Mute.png',
};

const BASE_ANIM = 'Idle_1';
const SKIN = 'Normal';

const BALLPULL = {
  boneName: 'Character_Ball_Move',
  followerBoneName: 'Character_Ball_Move_Re',
  touchIdleAnimation: 'Touch_Idle',
  touchEndAnimation: 'Touch_End',
  spring: { stiffness: 1680, damping: 20 },
  limits: { maxStretch: 60, maxBackward: 1, perpRatio: 0.7 },
  hit: { inwardOffset: 0, radiusMult: 2.1, radiusMin: 6, radiusMax: 68 },
};
const PAT = { boneName: 'Character_Pat', patAnimation: 'Pat_Idle', patEndAnimation: 'Pat_End',
              hitRadius: 60, minSwipeDistance: 6, dragRadius: 50, dragFollow: 8 };
const SMASH = { boneName: 'Character_Pat', smashStartAnimation: 'Smash_End_1',
                smashLoopAnimation: 'Smash_End_2', smashStartMixMs: 300, hitRadius: 60, cooldownMs: 0 };
const TICKLE = { boneName: 'Character_Tickle', slowAnimation: 'Tickle_Idle_1',
                 fastAnimation: 'Tickle_Idle_2', endAnimation: 'Tickle_End',
                 hitRadius: 50, cooldownMs: 0, fastSpeedThreshold: 10000,
                 slowMinDurationMs: 120, minSwipeDistance: 10, stopDelayMs: 220 };
const TAPDRAG = { minSwipeDistance: 6, tapMaxDurationMs: 280, priority: 20 };

// ---------- 工具 ----------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1);

function boneWorld(bone) {
  return { x: bone.worldX, y: bone.worldY };
}

function boneBasis(bone) {
  // 4.1：bone.a/b/c/d 即世界矩阵分量
  let ex = bone.a, ey = bone.b, fx = bone.c, fy = bone.d;
  const le = Math.hypot(ex, ey), lf = Math.hypot(fx, fy);
  if (le < 1e-4 || lf < 1e-4) return { axisXx: 1, axisXy: 0, axisYx: 0, axisYy: 1 };
  return { axisXx: ex / le, axisXy: ey / le, axisYx: fx / lf, axisYy: fy / lf };
}

// ---------- 主控制器 ----------
class Pet {
  constructor(canvas) {
    this.canvas = canvas;
    this.animations = [];
    this.baseAnim = BASE_ANIM;
    this.playing = null;       // 当前手动选择的表情（右键菜单），互动后恢复
    this.camera = { scale: 1 };
    this.bounds = null;        // 全动画并集包围盒
    this.interactions = [];
    this.pointer = null;
    this.dragWin = null;
    this.bubbleTimer = null;
    this.sfx = new Sfx();
    this._menuBuilt = false;
    this._menuJustOpened = false;
    this._lastNow = performance.now();
    this._frame = null;
    this.zoom = 1;
    this.baseScale = 1;
    this.baseSize = { w: 613, h: 540 };
    this._zoomApplied = false;
    this._followMode = false;
    this._sizeMode = false;
    this._sizeStartDist = 0;
    this._sizeStartZoom = 1;
    this._sizeHintTimer = null;
    this._mouse = { x: 0, y: 0, sx: 0, sy: 0 };
    this._displays = null; // 显示器列表（getDisplays 异步预取）
    this._ignoring = false;
    this._lastCtCheck = 0;
    this._lastDown = null;   // 双击检测：{t, x, y}
    this._menuPos = null;
    this._menuAnchor = null; // 菜单锚点（鼠标位置，用于边角换方向）
    this._chatOpen = false;  // 对话输入框是否打开
    this._chatBusy = false;  // 对话请求进行中
    this._chatActive = false; // 对话进行中或对话气泡展示中（期间暂停 DSH 表情/气泡覆盖）
    this._chatActiveTimer = null; // 对话展示期计时（_hideBubble 统一释放）
    this._chatMode = 'chat'; // 输入框模式：chat / key
    this._chatOpenAt = 0;    // 打开时间戳（关闭判定用）
    this._chatHistory = [];  // 对话上下文（多轮记忆）
    this._lastMoodAnim = null; // 上次对话表情（避免连续重复）
    this._bubbleRestoreBase = false; // 气泡消失时是否恢复待机（对话表情用）
    // 人格列表（可自定义/增删，localStorage 持久化；两个内置默认：缪特/纳塔）
    this._personas = [
      { name: '缪特', text: '你是「MUTE」自己，性格冷静、毒舌又有点傲娇，自称要用数据和分析监视「教主」（用户）。回复要简短（一两句）、有角色味，可以偶尔用「……」「哼」「呵」这类语气。', builtin: true },
      { name: '纳塔', text: '你是「纳塔」，性格认真、温和且乐于助人，总是尽力给出清晰、有用、准确的回答，不傲娇也不毒舌。你和缪特一样把「教主」（用户）当作服务对象，认真帮他解决问题、提醒他注意细节。回复要简短有条理，用词礼貌。', builtin: true },
    ];
    // 从 localStorage 恢复人格列表与当前人格（默认：缪特）
    try {
      const savedList = localStorage.getItem('petPersonas');
      if (savedList) {
        const arr = JSON.parse(savedList);
        if (Array.isArray(arr) && arr.length) this._personas = arr;
      }
    } catch { /* noop */ }
    this._persona = null;
    try {
      const savedPersona = localStorage.getItem('petPersonality');
      if (savedPersona) {
        const p = JSON.parse(savedPersona);
        // 当前人格必须存在于列表中
        if (p && this._personas.find(x => x.name === p.name)) this._persona = p;
      }
    } catch { /* noop */ }
    if (!this._persona) this._persona = { ...this._personas[0] };
    this._personaName = this._persona.name;
    this._personaEditName = null; // 正在编辑的人格名（输入框保存时定位）
    this._dshOffset = 0;      // DSH 事件文件游标
    this._dshTimer = null;    // DSH 进度轮询定时器
    try {
      const saved = localStorage.getItem('petChatHistory');
      if (saved) {
        const arr = JSON.parse(saved);
        if (Array.isArray(arr)) this._chatHistory = arr.slice(-16);
      }
    } catch { /* 无历史时从头开始 */ }
  }

  async init() {
    const [skelBuf, atlasText, imgBlob] = await Promise.all([
      fetch(ASSETS.skel).then(r => r.arrayBuffer()),
      fetch(ASSETS.atlas).then(r => r.text()),
      fetch(ASSETS.png).then(r => r.blob()),
    ]);

    // 贴图
    const img = new Image();
    img.src = URL.createObjectURL(imgBlob);
    await new Promise(res => { img.onload = res; });

    // ---- WebGL 渲染器（与 trickcalviewer 同栈：无接缝、顶点色、裁剪全支持） ----
    this.glContext = new ManagedWebGLRenderingContext(this.canvas, {
      alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true,
    });
    this.scene = new SceneRenderer(this.canvas, this.glContext, true);

    const texture = new GLTexture(this.glContext, img);

    const atlas = new spine.TextureAtlas(atlasText);
    for (const page of atlas.pages) page.texture = texture;
    for (const region of atlas.regions) region.texture = texture;

    const binary = new spine.SkeletonBinary(new spine.AtlasAttachmentLoader(atlas));
    this.data = binary.readSkeletonData(new Uint8Array(skelBuf));
    this.animations = this.data.animations.map(a => a.name);

    this.skeleton = new spine.Skeleton(this.data);
    const skin = this.data.skins.find(s => s.name === SKIN) || this.data.skins[this.data.skins.length - 1];
    if (skin) this.skeleton.setSkinByName(skin.name);
    this.skeleton.setToSetupPose();

    this.state = new spine.AnimationState(new spine.AnimationStateData(this.data));
    this.state.data.defaultMix = 0.18;
    // 站点设定的关键过渡
    const mix = (a, b, m) => { if (this.data.findAnimation(a) && this.data.findAnimation(b)) this.state.data.setMix(a, b, m); };
    mix(BALLPULL.touchIdleAnimation, BALLPULL.touchEndAnimation, 0.4);
    mix(BALLPULL.touchEndAnimation, BALLPULL.touchIdleAnimation, 0.3);
    mix(SMASH.smashStartAnimation, SMASH.smashLoopAnimation, 0.4);

    this.renderer = this.scene;   // SceneRenderer（begin/drawSkeleton/end）
    // 计算所有动画的最大包围盒（用于取景与窗口尺寸）
    this.bounds = this._computeAllBounds();
    this._setupCamera();

    // 初始化互动
    this._buildInteractions();

    // 预加载 Mute 语音（HTMLAudio 预载，首次互动即可播放）
    this.sfx.preloadVoices();

    // 预取显示器列表（多屏大小模式/位置计算用）
    if (window.petAPI && window.petAPI.getDisplays) {
      window.petAPI.getDisplays().then(l => { this._displays = l; }).catch(() => {});
    }

    // 托盘事件（立即注册，不等右键菜单首次打开）
    this._bindTrayEvents();

    // 事件
    this._bindEvents();

    // 启动 DSH 进度监听（dsh-mute-bridge 插件写状态/事件文件）
    this._startDshWatch();

    // 启动
    this.play(BASE_ANIM, true);
    this._loop();
    window.addEventListener('beforeunload', () => { if (window.petAPI) window.petAPI.savePos(window.screenX, window.screenY); });
  }

  _computeAllBounds() {    const tmp = new spine.Skeleton(this.data);
    if (this.data.skins.find(s => s.name === SKIN)) tmp.setSkinByName(SKIN);
    tmp.setToSetupPose();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const anim of this.data.animations) {
      const st = new spine.AnimationState(new spine.AnimationStateData(this.data));
      st.setAnimation(0, anim.name, false);
      const samples = 6;
      for (let i = 0; i < samples; i++) {
        const t = (anim.duration * i) / samples;
        st.update(t - (i ? anim.duration / samples : 0));
        st.apply(tmp);
        tmp.updateWorldTransform();
        const bb = tmp.getBoundsRect();
        if (!Number.isFinite(bb.x) || !Number.isFinite(bb.y)) continue;
        minX = Math.min(minX, bb.x); minY = Math.min(minY, bb.y);
        maxX = Math.max(maxX, bb.x + bb.width); maxY = Math.max(maxY, bb.y + bb.height);
      }
    }
    if (!Number.isFinite(minX)) return { x: -120, y: -120, width: 240, height: 400 };
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  _setupCamera() {
    const b = this.bounds;
    const targetH = Math.min(520, Math.max(300, b.height + 40));
    this.baseScale = targetH / b.height;
    this.baseSize = {
      w: Math.ceil(b.width * this.baseScale + 20),
      h: Math.ceil(b.height * this.baseScale + 20),
    };
    // 恢复上次的缩放
    try { this.zoom = clamp(parseFloat(localStorage.getItem('petZoom') || '1') || 1, 0.35, 2.5); } catch {}
    // _applyZoom 内已幂等应用骨架居中偏移（skeleton.x/y = offset），无需在此叠加
    this._applyZoom();
  }

  /** 应用缩放：画布+窗口尺寸、相机（保持底部中心不动，向上生长） */
  _applyZoom() {
    const z = clamp(this.zoom, 0.35, 2.5);
    this.zoom = z;
    const w = Math.max(80, Math.round(this.baseSize.w * z));
    const h = Math.max(80, Math.round(this.baseSize.h * z));
    const cx = window.screenX + this.canvas.width / 2;
    const bottom = window.screenY + this.canvas.height;
    this.canvas.width = w;
    this.canvas.height = h;
    // 显式固定 CSS 尺寸 = 缓冲尺寸：跨 DPI 屏后 Chromium 可能把窗口 CSS 拉伸漂移 1px，
    // 导致 getBoundingClientRect 与缓冲不一致、互动坐标错位。这里强制一致。
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.canvas.style.left = '0px';
    this.canvas.style.top = '0px';
    if (window.petAPI) {
      window.petAPI.setSize(w, h);
      if (this._zoomApplied) {
        // 底部中心固定：窗口新位置 = 旧中心 - 新尺寸/2（x），底边对齐（y）
        window.petAPI.setPos(Math.round(cx - w / 2), Math.round(bottom - h));
      } else {
        this._zoomApplied = true;
      }
    } else {
      this._zoomApplied = true;
    }
    this.camera.scale = this.baseScale * z;
    this.scene.camera.setViewport(w / this.camera.scale, h / this.camera.scale);
    // 相机对准"全部动画包围盒"中心，但待机身体中心往往偏离（如偏右上）。
    // 计算待机动画真实中心，平移骨架使待机身体对准画布中心。
    if (!this._idleCenterOffset) this._idleCenterOffset = this._computeIdleCenterOffset();
    // 幂等应用：每次 _applyZoom（含启动/重置/缩放）都把骨架设回居中偏移，
    // 保证隐藏/重置/重启后身体始终在同一位置。
    if (this._idleCenterOffset) {
      this.skeleton.x = this._idleCenterOffset.x;
      this.skeleton.y = this._idleCenterOffset.y;
    }
    this.scene.camera.position.set(
      this.bounds.x + this.bounds.width / 2,
      this.bounds.y + this.bounds.height / 2, 0);
    this.scene.camera.update();
    try { localStorage.setItem('petZoom', String(z)); } catch {}
    // 缩放后：若对话框/气泡正显示，按新画布尺寸重新定位（跟随 Mute 头/脚）
    this._repositionOverlays();
  }

  /** 缩放/重置后重新定位对话框与气泡（若可见） */
  _repositionOverlays() {
    const bubble = document.getElementById('bubble');
    if (bubble && bubble.style.display !== 'none') this._positionBubble(bubble);
    const chat = document.getElementById('chat');
    if (chat && this._chatOpen) this._positionChat(chat);
  }

  /** 计算待机动画（BASE_ANIM）真实包围盒中心与"全部动画包围盒中心"的偏移，用于骨架平移居中 */
  _computeIdleCenterOffset() {
    try {
      const tmp = new spine.Skeleton(this.data);
      if (this.data.skins.find(s => s.name === SKIN)) tmp.setSkinByName(SKIN);
      tmp.setToSetupPose();
      const st = new spine.AnimationState(new spine.AnimationStateData(this.data));
      st.setAnimation(0, BASE_ANIM, true);
      st.update(0);
      st.apply(tmp);
      tmp.updateWorldTransform();
      const bb = tmp.getBoundsRect();
      if (!Number.isFinite(bb.x) || !Number.isFinite(bb.width)) return { x: 0, y: 0 };
      // 记录待机包围盒（世界坐标，骨架平移前；对话框按此定位，精确贴合待机身体）
      this._idleBounds = { x: bb.x, y: bb.y, width: bb.width, height: bb.height };
      const idleCx = bb.x + bb.width / 2, idleCy = bb.y + bb.height / 2;
      const allCx = this.bounds.x + this.bounds.width / 2;
      const allCy = this.bounds.y + this.bounds.height / 2;
      // 水平微调：待机包围盒中心与"像素可见身体"中心存在偏差，往右补（用户反馈略偏左）
      const TUNE_X = 11;
      return { x: allCx - idleCx + TUNE_X, y: allCy - idleCy };
    } catch {
      return { x: 0, y: 0 };
    }
  }

  /** 待机身体的屏幕定位点：{ head: 头顶中心, foot: 脚底中心, mid: 水平中心 }（随骨架平移） */
  _idleScreenPoints() {
    const b = this._idleBounds || this.bounds;
    const head = this.worldToScreen(b.x + b.width / 2, b.y + b.height);
    const foot = this.worldToScreen(b.x + b.width / 2, b.y);
    return { head, foot };
  }

  setZoom(z) {
    const nz = clamp(z, 0.35, 2.5);
    if (Math.abs(nz - this.zoom) < 0.004) return;
    this.zoom = nz;
    this._applyZoom();
  }

  // ---------- 取景/坐标 ----------
  /** CSS 像素坐标 → 缓冲像素坐标（跨 DPI 屏 CSS 可能被拉伸，按比例换算） */
  _cssToBuffer(x, y) {
    const rect = this.canvas.getBoundingClientRect();
    const kx = rect.width > 0 ? this.canvas.width / rect.width : 1;
    const ky = rect.height > 0 ? this.canvas.height / rect.height : 1;
    return { x: x * kx, y: y * ky };
  }
  /** 缓冲像素坐标 → CSS 像素坐标 */
  _bufferToCss(x, y) {
    const rect = this.canvas.getBoundingClientRect();
    const kx = rect.width > 0 ? rect.width / this.canvas.width : 1;
    const ky = rect.height > 0 ? rect.height / this.canvas.height : 1;
    return { x: x * kx, y: y * ky };
  }
  screenToWorld(sx, sy) {
    const b = this._cssToBuffer(sx, sy);
    const v = new Vector3(b.x, b.y, 0);
    this.scene.camera.screenToWorld(v, this.canvas.width, this.canvas.height);
    return { x: v.x, y: v.y };
  }
  worldToScreen(wx, wy) {
    // camera.worldToScreen 输出 Y 未翻转（Y-down 但与显示相反），补翻转与 screenToWorld 一致
    const v = new Vector3(wx, wy, 0);
    this.scene.camera.worldToScreen(v, this.canvas.width, this.canvas.height);
    return this._bufferToCss(v.x, this.canvas.height - v.y);
  }

  // ---------- 动画控制 ----------
  play(name, loop = true, setBase = true) {
    if (!this.data.findAnimation(name)) return;
    // 一次性动画（End/阶段类）不循环，其余表情循环
    if (!/_(End|End_1)$/.test(name)) loop = true;
    const t = this.state.setAnimation(0, name, loop);
    if (t) t.mixDuration = 0.18;
    if (setBase) {
      this.baseAnim = name;
      this.playing = name;
    }
  }

  _restoreBase() {
    this.state.setAnimation(0, this.baseAnim, true);
  }

  _setTrack0(name, loop) {
    const t = this.state.setAnimation(0, name, loop);
    if (t) t.mixDuration = 0.15;
  }

  // ---------- 互动（按网站逻辑移植） ----------
  _buildInteractions() {
    const self = this;
    this.ballPull = new BallPull(this, BALLPULL);
    this.patDrag = new PatDrag(this, PAT, SMASH, TAPDRAG);
    this.tickle = new Tickle(this, TICKLE);
    this.interactions = [this.ballPull, this.patDrag, this.tickle];
  }

  _pickInteraction(wx, wy) {
    for (const it of this.interactions) {
      if (it.hitTest(wx, wy)) return it;
    }
    return null;
  }

  // ---------- 像素级点击穿透 ----------
  _setIgnore(ignore) {
    if (ignore === this._ignoring) return;
    this._ignoring = ignore;
    if (window.petAPI) window.petAPI.setIgnoreMouse(ignore);
  }

  _readPixelAlpha(x, y) {
    try {
      const gl = this.glContext.gl;
      const px = new Uint8Array(4);
      // WebGL 的 y 从底部开始
      gl.readPixels(Math.floor(x), this.canvas.height - Math.floor(y) - 1, 1, 1,
                    gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px[3];
    } catch {
      return 255; // 读不到就当作可交互，避免卡死
    }
  }

  /** 根据鼠标位置的像素决定是否让窗口穿透（透明处不拦截鼠标） */
  _updateClickThrough() {
    // 互动/拖动进行中：必须保持可交互（指针捕获需要收到 pointerup，否则拉脸松手不回弹）
    if (this.pointer || this.dragWin) { this._setIgnore(false); return; }
    // 移动/大小模式：必须可交互
    if (this._followMode || this._sizeMode) { this._setIgnore(false); return; }
    // 对话输入框打开：必须可交互（输入框/气泡区域）
    if (this._chatOpen) { this._setIgnore(false); return; }
    // 菜单打开且鼠标在菜单上（含音量条）：必须可交互
    const menu = document.getElementById('menu');
    if (menu && menu.style.display !== 'none') {
      const r = menu.getBoundingClientRect();
      if (this._mouse.x >= r.left && this._mouse.x <= r.right &&
          this._mouse.y >= r.top && this._mouse.y <= r.bottom) {
        this._setIgnore(false);
        return;
      }
    }
    // 气泡显示且鼠标在气泡上：必须可交互（否则滚轮/选择被穿透吞掉）
    const bubble = document.getElementById('bubble');
    if (bubble && bubble.style.display !== 'none') {
      const r = bubble.getBoundingClientRect();
      if (this._mouse.x >= r.left && this._mouse.x <= r.right &&
          this._mouse.y >= r.top && this._mouse.y <= r.bottom) {
        this._setIgnore(false);
        return;
      }
    }
    const rect = this.canvas.getBoundingClientRect();
    const b = this._cssToBuffer(this._mouse.x - rect.left, this._mouse.y - rect.top);
    const x = b.x, y = b.y;
    if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) {
      this._setIgnore(true);
      return;
    }
    this._setIgnore(this._readPixelAlpha(x, y) < 12);
  }

  onPointerDown(ev) {
    this.sfx.ensure();
    // 中键：对着 Mute 按下 → 换表情（不干扰左键互动 / 右键菜单）
    if (ev.button === 1) {
      ev.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
      const b = this._cssToBuffer(sx, sy);
      if (b.x >= 0 && b.y >= 0 && b.x < this.canvas.width && b.y < this.canvas.height &&
          this._readPixelAlpha(b.x, b.y) >= 12) {
        this._playRandomAction();
      }
      return;
    }
    // 菜单刚打开时：这次点击只关菜单，不触发互动
    if (this._menuJustOpened) {
      this._menuJustOpened = false;
      this._hideMenu();
      return;
    }
    // 移动模式：点击放置
    if (this._followMode) {
      this._followMode = false;
      if (window.petAPI) window.petAPI.savePos(window.screenX, window.screenY);
      this.showBubble('放这里啦～', 1200);
      return;
    }
    // 大小模式：点击确认
    if (this._sizeMode) {
      this._sizeMode = false;
      if (window.petAPI) window.petAPI.savePos(window.screenX, window.screenY);
      this.showBubble('大小搞定！', 1200);
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
    const w = this.screenToWorld(sx, sy);
    const it = this._pickInteraction(w.x, w.y);

    // 双击检测：两次按下 <300ms 且位移 <15px
    const now = performance.now();
    if (this._lastDown && now - this._lastDown.t < 300 &&
        Math.hypot(sx - this._lastDown.x, sy - this._lastDown.y) < 15) {
      this._lastDown = null; // 消费掉，避免三连击
      // 双击"不可互动区域"→ 打开对话；互动区（头/脸/肚）走正常互动
      if (!it) {
        this._openChat();
        return;
      }
    } else {
      this._lastDown = { t: now, x: sx, y: sy };
    }

    if (it) {
      this.pointer = { id: ev.pointerId, it, wx: w.x, wy: w.y, startX: w.x, startY: w.y, t0: performance.now(), moved: false };
      it.onPointerDown(w.x, w.y, this.pointer);
      if (this.canvas.setPointerCapture) this.canvas.setPointerCapture(ev.pointerId);
      return;
    }
    // 角色身上（非互动区）→ 拖动整个桌宠窗口（增量移动：跨屏/DPI 也正确）
    // 透明区域因点击穿透不会触发到这里
    this.dragWin = { lastX: ev.screenX, lastY: ev.screenY };
    if (this.canvas.setPointerCapture) this.canvas.setPointerCapture(ev.pointerId);
  }

  /** 双击非互动区：随机切换一个表情动作（排除待机与互动动作） */
  _playRandomAction() {
    const candidates = this.animations.filter(a =>
      !/^(Idle_|Pat_|Touch_|Tickle_|Smash_)/.test(a) && !/_(End|End_1)$/.test(a));
    if (!candidates.length) return;
    const name = candidates[Math.floor(Math.random() * candidates.length)];
    this.play(name, true);
    this.sfx.voice('random');
    this.showBubble('换个表情！', 1200);
  }

  // ---------- 对话（双击 Mute 打开，DeepSeek API，回复按情绪切表情） ----------
  _openChat(mode = 'chat') {
    const box = document.getElementById('chat');
    const input = document.getElementById('chat-input');
    if (!box || !input) return;
    if (this._chatBusy) return; // 上一条还在等回复
    this._chatMode = mode;
    box.style.display = 'block';
    input.value = '';
    input.style.height = 'auto';
    input.style.width = ''; // 重置宽度（persona 模式会单独加宽）
    if (mode === 'key') {
      input.placeholder = '粘贴你的 DeepSeek API Key（sk-...）';
    } else if (mode === 'persona') {
      // 人格编辑框：更高更宽，方便查看/修改完整描述
      input.style.width = '340px';
      input.style.height = '110px';
      const editing = this._personaEditName;
      if (editing) {
        const target = this._personas.find(x => x.name === editing);
        input.placeholder = '修改「' + editing + '」的人格描述（Enter 保存）';
        if (target) {
          input.value = target.text; // 预填当前描述，方便查看/修改
          // 预填后按内容自适应高度（多行完整展示，最多 120px）
          input.style.height = 'auto';
          input.style.height = Math.min(Math.max(input.scrollHeight, 110), 120) + 'px';
        }
      } else {
        input.placeholder = '新人格：第一行写名字，第二行起写描述\n（Enter 创建并应用）';
      }
    } else {
      input.placeholder = '和 MUTE 说点什么…（Enter 发送）';
    }
    this._chatOpen = true;
    this._chatOpenAt = performance.now();
    this._positionChat(box); // 宽高设置完成后定位（persona 模式更宽更高）
    this._setIgnore(false); // 输入需要窗口可交互
    input.focus();
  }
  /** 定位输入框：水平在框体中居中，垂直贴住脚底（整体上移约 1.5 输入框高）；顶部固定向下扩展 */
  _positionChat(box) {
    const { foot } = this._idleScreenPoints();
    const input = document.getElementById('chat-input');
    const iw = (input && this._chatMode === 'persona') ? 350 : 230; // persona 编辑框更宽
    const up = 50;
    let left = this.canvas.width / 2 - iw / 2;
    left = Math.max(4, Math.min(left, this.canvas.width - iw - 4));
    let top = foot.y + 10 - up;
    if (top + 60 > this.canvas.height - 4) top = Math.max(4, foot.y - 90);
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';
  }
  _closeChat() {
    const box = document.getElementById('chat');
    if (box) box.style.display = 'none';
    this._chatOpen = false;
  }
  /** 保存用户自己的 DeepSeek API Key（分发到他人电脑时配置用） */
  async _saveApiKey(text) {
    const key = String(text || '').trim();
    this._closeChat();
    if (!key || !/^sk-/.test(key)) {
      this.showBubble('Key 格式不对（应以 sk- 开头）', 3000);
      return;
    }
    const ok = window.petAPI && await window.petAPI.setDeepSeekKey(key);
    this.showBubble(ok ? 'API Key 已保存 ✓' : '保存失败', 2500);
  }
  /** 持久化人格列表到 localStorage，并同步托盘菜单 */
  _persistPersonas() {
    try { localStorage.setItem('petPersonas', JSON.stringify(this._personas)); } catch { /* noop */ }
    this._reportPersonas();
  }
  /** 应用某个人格：气泡显示当前人格名 */
  _applyPersona(p) {
    if (!p || !p.text) return;
    this._persona = { name: p.name, text: p.text };
    this._personaName = this._persona.name;
    try { localStorage.setItem('petPersonality', JSON.stringify(this._persona)); } catch { /* noop */ }
    this.showBubble(`人格：${this._personaName}`, 2500);
  }
  /** 输入框 persona 模式提交：编辑已有人格（_personaEditName）或新建人格 */
  _savePersona(text) {
    const t = String(text || '').trim();
    this._closeChat();
    if (!t) { this.showBubble('人格描述不能为空', 2500); return; }
    const editName = this._personaEditName;
    this._personaEditName = null;
    if (editName) {
      // 编辑已有人格：改描述，名字不变
      const target = this._personas.find(x => x.name === editName);
      if (target) {
        target.text = t;
        this._persistPersonas();
        if (this._personaName === editName) this._applyPersona(target);
        else this.showBubble(`人格「${editName}」已修改`, 2500);
        return;
      }
    }
    // 新建：支持「第一行名字 / 其余描述」；单行则自动起名
    let name = '';
    let desc = t;
    const nl = t.indexOf('\n');
    if (nl > 0) {
      name = t.slice(0, nl).trim();
      desc = t.slice(nl + 1).trim();
    }
    if (!name) {
      name = '自定义人格';
      let n = 2;
      while (this._personas.some(x => x.name === name)) name = `自定义人格${n++}`;
    } else {
      // 名字冲突则追加序号
      if (this._personas.some(x => x.name === name)) {
        let n = 2;
        const base = name;
        while (this._personas.some(x => x.name === name)) name = `${base}${n++}`;
      }
    }
    this._personas.push({ name, text: desc });
    this._persistPersonas();
    this._applyPersona(this._personas[this._personas.length - 1]);
  }
  /** 删除某个人格；删的是当前人格则自动切到第一个剩下的 */
  _deletePersona(name) {
    const idx = this._personas.findIndex(x => x.name === name);
    if (idx < 0) return;
    this._personas.splice(idx, 1);
    this._persistPersonas();
    if (this._personaName === name) {
      const next = this._personas[0] || null;
      if (next) this._applyPersona(next);
      else this.showBubble(`人格「${name}」已删除`, 2000);
    } else {
      this.showBubble(`人格「${name}」已删除`, 2000);
    }
  }
  /** 恢复两个内置默认人格（缪特/纳塔），缺失则补回；当前人格切回缪特 */
  _restoreDefaultPersonas() {
    const defs = [
      { name: '缪特', text: '你是「MUTE」自己，性格冷静、毒舌又有点傲娇，自称要用数据和分析监视「教主」（用户）。回复要简短（一两句）、有角色味，可以偶尔用「……」「哼」「呵」这类语气。', builtin: true },
      { name: '纳塔', text: '你是「纳塔」，性格认真、温和且乐于助人，总是尽力给出清晰、有用、准确的回答，不傲娇也不毒舌。你和缪特一样把「教主」（用户）当作服务对象，认真帮他解决问题、提醒他注意细节。回复要简短有条理，用词礼貌。', builtin: true },
    ];
    for (const d of defs) {
      if (!this._personas.some(x => x.name === d.name)) this._personas.push(d);
    }
    this._persistPersonas();
    this._applyPersona(this._personas.find(x => x.name === '缪特') || this._personas[0]);
  }
  /** 当前 system prompt（角色 + 人格 + 情绪标签要求） */
  _systemPrompt() {
    const persona = (this._persona && this._persona.text) ? this._persona.text : this._personas[0].text;
    return '你是「MUTE」（Trickcal Revive 里的穆特），一个住在电脑里的 AI 桌宠。' +
      persona +
      '不要用 emoji 以外的装饰。' +
      '每次回复末尾必须加一行情绪标签，格式为 [mood: xxx]，xxx 只可选：happy / angry / sad / shy / blank / panic / serious / eat / sorry / normal。';
  }
  /** 发送对话 → DeepSeek API（流式）→ 气泡逐字显示回复 + 表情联动 */
  async _sendChat(text) {
    const input = document.getElementById('chat-input');
    const t = (text || '').trim();
    if (!t || this._chatBusy) return;
    this._chatBusy = true;
    this._chatActive = true; // 对话期间暂停 DSH 表情/气泡覆盖
    if (input) input.disabled = true;
    this._closeChat();
    const el = document.getElementById('bubble');
    el.textContent = '（思考中…）';
    this._showBubbleEl(el);
    this._positionBubble(el);
    // 聊天气泡：多行换行（区别于 DSH 单行）
    el.style.whiteSpace = 'pre-wrap';
    el.style.overflow = '';
    el.style.textOverflow = '';
    el.style.textAlign = 'left';
    el.style.overflowY = 'hidden';
    let reply = '';
    const updateBubble = () => {
      el.textContent = reply || '…';
      // 内容变化后宽度会变，重新水平居中（垂直方向保持首次定位）
      this._positionBubble(el, true);
      el.style.overflowY = el.scrollHeight > 89 ? 'auto' : 'hidden';
    };
    try {
      let key = null;
      if (window.petAPI && window.petAPI.getDeepSeekKey) key = await window.petAPI.getDeepSeekKey();
      if (!key) {
        this.showBubble('还没有配置 API Key\n（设置 DEEPSEEK_API_KEY 或 .dsh/.credentials.yaml）', 4000);
        return;
      }
      // Mute 角色设定（要求结尾附情绪标签，驱动桌宠表情）
      const sys = this._systemPrompt();
      // 带上上下文：system + 历史对话 + 当前问题
      const messages = [{ role: 'system', content: sys }];
      for (const m of this._chatHistory) messages.push(m);
      messages.push({ role: 'user', content: t });
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages,
          max_tokens: 300,
          temperature: 0.9,
          stream: true,
        }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      // 解析 SSE 流：data: {...}\n\n，逐 chunk 追加
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop(); // 保留未完成行
        for (const line of lines) {
          const s = line.trim();
          if (!s.startsWith('data:')) continue;
          const payload = s.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const chunk = JSON.parse(payload);
            const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
            if (delta) {
              reply += delta;
              updateBubble();
            }
          } catch { /* 忽略残缺行 */ }
        }
      }
      reply = reply.trim();
      if (!reply) throw new Error('empty reply');
      // 提取情绪标签 [mood: xxx]，从显示文本中移除
      let mood = null;
      const moodMatch = reply.match(/\[mood\s*:\s*([a-z]+)\s*\]/i);
      if (moodMatch) {
        mood = moodMatch[1].toLowerCase();
        reply = reply.replace(/\[mood\s*:\s*[a-z]+\s*\]/ig, '').trim();
      }
      updateBubble();
      // 追加到上下文并持久化（保留最近 16 条）
      this._chatHistory.push({ role: 'user', content: t });
      this._chatHistory.push({ role: 'assistant', content: reply });
      if (this._chatHistory.length > 16) this._chatHistory = this._chatHistory.slice(-16);
      try { localStorage.setItem('petChatHistory', JSON.stringify(this._chatHistory)); } catch { /* noop */ }
      // 表情联动：优先用模型情绪标签，否则按关键词匹配
      if (mood) this._playAnimByMoodTag(mood);
      else this._playAnimByMood(reply);
      // 流结束后保持显示一段时间（读完才计时；悬停不消失）
      this._scheduleBubbleHide(8000);
      // 表情展示完恢复待机（与气泡消失同步）；_chatActive 保持到气泡隐藏，避免 DSH 覆盖
      this._bubbleRestoreBase = true;
    } catch (e) {
      console.error('对话失败:', e);
      this._chatActive = false;
      this.showBubble('连接失败，稍后再试…', 3000);
    } finally {
      this._chatBusy = false;
      if (input) input.disabled = false;
    }
  }
  /** 定位气泡（水平居中于框体、头顶上方），不重置滚动；keepVertical=true 时只更新水平居中 */
  _positionBubble(el, keepVertical = false) {
    const { head } = this._idleScreenPoints();
    const w = Math.min(el.offsetWidth, this.canvas.width - 8);
    let left = this.canvas.width / 2 - w / 2;
    left = Math.max(4, Math.min(left, this.canvas.width - w - 4));
    if (keepVertical) {
      el.style.left = Math.round(left) + 'px';
      return;
    }
    const up = 50;
    const estH = 89;
    let bottomY = head.y - 8 - up;
    if (bottomY < estH) {
      el.style.top = Math.max(4, head.y + 8) + 'px';
      el.style.bottom = 'auto';
    } else {
      el.style.bottom = Math.max(0, this.canvas.height - bottomY) + 'px';
      el.style.top = 'auto';
    }
    el.style.left = Math.round(left) + 'px';
  }
  /** 按文本情绪匹配动画（开心/生气/难过/害羞/发呆/慌张/认真/惊讶…） */
  _playAnimByMood(text) {
    const t = text || '';
    const tryAnim = (re, def) => {
      const list = this.animations.filter(a => re.test(a));
      return list.length ? list[Math.floor(Math.random() * list.length)] : def;
    };
    let name = null;
    if (/哈哈|嘻嘻|开心|喜欢|爱|高兴|好耶|不错|棒|嘿嘿|呵呵/.test(t)) name = tryAnim(/^Happy_/, null);
    else if (/生气|愤怒|可恶|气死|哼！|不爽|混蛋|讨厌/.test(t)) name = tryAnim(/^Angry_/, null);
    else if (/难过|伤心|哭|委屈|呜|呜呜|失望|悲伤/.test(t)) name = tryAnim(/^Sad_/, null);
    else if (/害羞|羞|脸红|不好意思|别这样|哎呀/.test(t)) name = tryAnim(/^Shy_/, null);
    else if (/发呆|发愣|什么|啥|嗯？|疑惑|奇怪/.test(t)) name = tryAnim(/^Blank_/, null);
    else if (/慌张|惊|吓|害怕|不会吧|糟糕|完了/.test(t)) name = tryAnim(/^Panic_/, null);
    else if (/认真|正经|工作|数据|分析|监视|任务|报告/.test(t)) name = tryAnim(/^Serious_/, null);
    else if (/吃|饿|好香|美味|蛋糕|甜点/.test(t)) name = tryAnim(/^Eat_/, null);
    else if (/抱歉|对不起|不好意思/.test(t)) name = tryAnim(/^Sorry_/, null);
    if (name) this.play(name, true, false);
  }
  /** 按模型情绪标签切表情（精确驱动；每次随机且不与上次重复；未知 mood 随便做一个动作） */
  _playAnimByMoodTag(mood) {
    const map = {
      happy: /^Happy_/, angry: /^Angry_/, sad: /^Sad_/, shy: /^Shy_/,
      blank: /^Blank_/, panic: /^Panic_/, serious: /^Serious_/,
      eat: /^Eat_/, sorry: /^Sorry_/,
    };
    const re = map[mood];
    let pool;
    if (re) {
      pool = this.animations.filter(a => re.test(a));
    } else {
      // normal / 未知：从所有非互动表情里随便挑一个（含 Eat_、Happy_ 等）
      pool = this.animations.filter(a =>
        !/^(Idle_|Pat_|Touch_|Tickle_|Smash_)/.test(a) && !/_(End|End_1)$/.test(a));
    }
    if (!pool.length) return;
    // 避免和上次重复：候选多于 1 个时排除上次
    let candidates = pool;
    if (pool.length > 1 && this._lastMoodAnim) {
      const filtered = pool.filter(a => a !== this._lastMoodAnim);
      if (filtered.length) candidates = filtered;
    }
    const name = candidates[Math.floor(Math.random() * candidates.length)];
    this._lastMoodAnim = name;
    this.play(name, true, false); // 临时表情，不覆盖待机
  }

  // ---------- DSH 进度监听（dsh-mute-bridge 插件 → 状态/事件文件） ----------
  _startDshWatch() {
    if (!window.petAPI || !window.petAPI.getDshEvents) return;
    this._dshOffset = 0;
    this._lastToolEv = null; // 最近一次带工具的事件（无 tool 事件补第二行用）
    this._dshTimer = setInterval(() => this._pollDsh(), 1500);
  }
  async _pollDsh() {
    try {
      // 增量读事件文件
      const { offset, events } = await window.petAPI.getDshEvents(this._dshOffset);
      this._dshOffset = offset;
      // 对话中（请求进行/回复展示）：不切表情、不覆盖气泡，避免打断对话表情
      if (this._chatActive) return;
      if (events && events.length) {
        // 每个新事件都换一次表情；记住最近一条带工具的事件（后续无 tool 的事件用它补第二行）
        const last = events[events.length - 1];
        for (const ev of events) {
          this._onDshEvent(ev);
          if (ev.tool || ev.toolDescription || ev.toolArgs) this._lastToolEv = ev;
        }
        // 互动中（摸头/敲头/挠痒/拉脸）不显示 DSH 进度气泡，避免遮挡
        if (last && !this._isInteracting()) this._showDshBubble(last);
      }
    } catch { /* 轮询失败静默 */ }
  }
  /** 是否正在互动（拉脸/摸头/敲头/挠痒/拖动） */
  _isInteracting() {
    if (this.pointer || this.dragWin) return true;
    const pd = this.patDrag;
    if (pd && (pd.armed || pd.patting || pd.smash.phase !== 'idle')) return true;
    const tk = this.tickle;
    if (tk && (tk.armed || tk.active || tk.currentMode)) return true;
    const bp = this.ballPull;
    if (bp && bp.isDragging) return true;
    return false;
  }
  /** 单个 DSH 事件：换表情（按状态/阶段匹配情绪，无匹配随机） */
  _onDshEvent(ev) {
    const state = String(ev.state || '').toUpperCase();
    const phase = String(ev.phase || '');
    const stage = String(ev.stage || '');
    const text = `${state} ${phase} ${stage} ${ev.message || ''}`;
    // 状态 → 情绪映射；每个事件都换，且不与上次重复
    let mood = null;
    if (/THINKING/.test(state) || /think|analy/.test(text)) mood = 'blank';       // 思考 → 发呆
    else if (/WAITING/.test(state) || /confirm|approval|审批|确认/.test(text)) mood = 'shy'; // 等待 → 害羞
    else if (/ERROR/.test(state) || /失败|错误|出错/.test(text)) mood = 'panic';  // 出错 → 慌张
    else if (/SUCCESS/.test(state) || /完成|done|success/.test(text)) mood = 'happy'; // 完成 → 开心
    else if (/WORKING/.test(state) || /search|grep|find/.test(text)) mood = 'serious'; // 工作 → 认真
    else if (/edit|write|patch|modify|修改/.test(text)) mood = 'serious';
    else if (/test|check|verify|测试/.test(text)) mood = 'eat';                   // 测试 → 随意
    // 有情绪就按情绪换；没有/未知就随机找一个非互动表情（_playAnimByMoodTag 的 else 分支）
    this._playAnimByMoodTag(mood);
  }
  /** 显示 DSH 进度气泡：第一行项目/阶段/消息，第二行正在进行的系统操作（edit/pwsh/工具）；每行不换行省略 */
  _showDshBubble(ev) {
    // tool/result、step/start 等事件没有 tool 字段——第二行沿用最近一次工具调用（write/read/pwsh…）
    const toolEv = (ev.tool || ev.toolDescription || ev.toolArgs) ? ev : (this._lastToolEv || ev);
    const line1 = [];
    if (ev.project) line1.push(ev.project);
    if (ev.stage) line1.push(ev.stage);
    if (ev.message && !ev.tool) line1.push(ev.message);
    if (ev.progress && ev.progress.total) line1.push(`(${ev.progress.completed}/${ev.progress.total})`);
    const line1Text = line1.join(' · ') || 'DSH 有动静了';
    // HTML 转义（防注入）
    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    // 第二行：图标 + 加粗工具名（主）+ description/参数（次，完整显示）
    let line2Html = '';
    let line2Class = 'tool';
    const tool = toolEv.tool ? String(toolEv.tool).toLowerCase() : '';
    let icon = '🔧';
    if (/read|open|view/.test(tool)) icon = '📄';
    else if (/edit|write|patch|modify|replace/.test(tool)) icon = '✏️';
    else if (/search|grep|find|glob|web/.test(tool)) icon = '🔍';
    else if (/shell|bash|exec|command|terminal|pwsh|job_output/.test(tool)) icon = '💻';
    let detail = '';
    if (toolEv.toolDescription) {
      detail = String(toolEv.toolDescription);          // 插件给完整 description/友好参数（不截断）
      line2Class = 'desc';
    } else if (toolEv.toolArgs) {
      const a = String(toolEv.toolArgs);
      const descMatch = a.match(/"description"\s*:\s*"([^"]+)"/);
      const jobMatch = a.match(/"job_id"\s*:\s*"([^"]+)"/);
      if (descMatch) {
        detail = descMatch[1];
        line2Class = 'desc';
      } else if (jobMatch) {
        detail = jobMatch[1];                       // 图标 + job_id
      } else {
        detail = a.replace(/[{}"']/g, '').replace(/\s+/g, ' ').trim();
        if (detail.length > 24) detail = detail.slice(0, 24) + '…';
      }
    }
    // 工具名加粗（主），description/参数次之；首字母大写更醒目
    const toolLabel = tool ? `<b>${esc(tool.charAt(0).toUpperCase() + tool.slice(1))}</b>` : '';
    if (toolLabel || detail) {
      line2Html = `${icon}${toolLabel}${detail ? ' ' + esc(detail) : ''}`;
    } else if (toolEv.task) {
      line2Html = `☑️ ${esc(toolEv.task)}`;
    }
    // 构建两行 HTML（转义，防注入）
    const html = `<span class="bline">${esc(line1Text)}</span>`
      + (line2Html ? `<span class="bline ${line2Class}">${line2Html}</span>` : '');
    const el = document.getElementById('bubble');
    el.innerHTML = html;
    this._showBubbleEl(el);
    el.style.whiteSpace = 'normal';
    el.style.overflow = '';
    el.style.textOverflow = '';
    el.style.textAlign = 'center'; // DSH 进度气泡文字居中
    // description 行：气泡放宽宽度以完整显示
    if (line2Class === 'desc') el.style.maxWidth = 'none';
    else el.style.maxWidth = '240px';
    el.style.overflowY = el.scrollHeight > 89 ? 'auto' : 'hidden';
    this._positionBubble(el);
    const state = String(ev.state || '').toUpperCase();
    // WORKING/WAITING：持续显示（长任务卡住时一直可见）；其余 4 秒后消失并回待机
    if (state === 'WORKING' || state === 'WAITING' || state === 'THINKING') {
      this._scheduleBubbleHide(60000);
      this._bubbleRestoreBase = false; // 持续显示期间不回待机（保持工作表情）
    } else {
      this._scheduleBubbleHide(4000);
      this._bubbleRestoreBase = true;  // 完成/出错后气泡消失回待机
    }
  }

  onPointerMove(ev) {
    this._mouse.x = ev.clientX;
    this._mouse.y = ev.clientY;
    // 移动模式：桌宠跟随鼠标（中心对准光标）
    if (this._followMode) {
      if (window.petAPI) {
        window.petAPI.setPos(
          Math.round(ev.screenX - this.canvas.width / 2),
          Math.round(ev.screenY - this.canvas.height / 2));
      }
      return;
    }
    // 大小模式：按鼠标到屏幕中心的距离定比例（绝对映射，跟手不失控）
    if (this._sizeMode) {
      const sc = this._screenCenter();
      const dist = Math.hypot(this._mouse.sx - sc.x, this._mouse.sy - sc.y);
      const z = clamp(
        this._sizeStartZoom * (1 + (dist - this._sizeStartDist) * 0.005),
        0.35, 2.5);
      if (Math.abs(z - this.zoom) > 0.004) {
        this.zoom = z;
        this._applyZoom();
        if (this._sizeHintTimer) clearTimeout(this._sizeHintTimer);
        this.showBubble(`缩放 ${Math.round(z * 100)}%`, 600);
      }
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
    const w = this.screenToWorld(sx, sy);
    if (this.pointer) {
      const p = this.pointer;
      p.wx = w.x; p.wy = w.y;
      if (dist(p.startX, p.startY, w.x, w.y) > 2) p.moved = true;
      p.it.onPointerMove(w.x, w.y, p);
      return;
    }
    if (this.dragWin) {
      if (window.petAPI) {
        // 用增量移动（moveBy）而非绝对定位：跨屏/不同 DPI 显示器时 screenX 坐标系会变，
        // 绝对 setPos 会累积漂移；增量只关心本次位移，跨屏也正确。
        const dx = ev.screenX - this.dragWin.lastX;
        const dy = ev.screenY - this.dragWin.lastY;
        this.dragWin.lastX = ev.screenX;
        this.dragWin.lastY = ev.screenY;
        if (dx !== 0 || dy !== 0) window.petAPI.moveBy(Math.round(dx), Math.round(dy));
      }
    }
  }

  onPointerUp(ev) {
    if (this.pointer) {
      const p = this.pointer;
      p.it.onPointerUp(p);
      this.pointer = null;
      if (this.canvas.releasePointerCapture) this.canvas.releasePointerCapture(ev.pointerId);
      return;
    }
    if (this.dragWin) {
      this.dragWin = null;
      if (this.canvas.releasePointerCapture) this.canvas.releasePointerCapture(ev.pointerId);
      if (window.petAPI) window.petAPI.savePos(window.screenX, window.screenY);
    }
  }

  onContextMenu(ev) {
    ev.preventDefault();
    this._showMenu(ev.clientX, ev.clientY, ev.screenX, ev.screenY);
  }

  // ---------- 主循环 ----------
  _loop() {
    const now = performance.now();
    const dt = clamp((now - this._lastNow) / 1000, 0, 0.05);
    this._lastNow = now;

    // 与 trickcalviewer 相同的更新顺序：
    // state.update → state.apply → updateWorldTransform → 互动改骨 → updateWorldTransform → 还原骨位（不再次算世界）
    this.state.update(dt);
    this.state.apply(this.skeleton);
    this.skeleton.updateWorldTransform();
    let changed = false;
    for (const it of this.interactions) {
      if (it.onUpdate(dt, now, this)) changed = true;
    }
    if (changed) {
      // 约束在此次世界变换中生效：脸跟随被拉动的脸颊骨 → 形变
      this.skeleton.updateWorldTransform();
      for (const it of this.interactions) it.onPostUpdate(this.skeleton);
    }

    // WebGL 绘制（与 trickcalviewer 同栈；premultipliedAlpha=true）
    const gl = this.glContext.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.scene.camera.update();
    this.scene.begin();
    this.scene.drawSkeleton(this.skeleton, true);
    this.scene.end();

    // 点击穿透轮询（鼠标静止时动画动了也要跟着切）
    if (now - this._lastCtCheck > 100) {
      this._lastCtCheck = now;
      this._updateClickThrough();
    }

    this._frame = requestAnimationFrame(() => this._loop());
  }

  // ---------- 气泡（人物头顶正上方，底部固定、向上长；整体上移约 1.5 输入框高） ----------
  /** 显示气泡并允许滚轮滚动（hover 时暂停消失计时） */
  _showBubbleEl(el) {
    el.style.display = 'block';
    el.style.pointerEvents = 'auto'; // 可滚动/选择文本
    // 悬停暂停消失，移开继续计时
    el.onmouseenter = () => { clearTimeout(this.bubbleTimer); };
    el.onmouseleave = () => {
      if (this._bubbleAutoHideMs) this._scheduleBubbleHide(this._bubbleAutoHideMs);
    };
    el.onwheel = (e) => e.stopPropagation(); // 只滚动气泡，不触发画布缩放
  }
  _hideBubble() {
    const el = document.getElementById('bubble');
    if (!el) return;
    el.style.display = 'none';
    el.style.pointerEvents = 'none';
    this._bubbleAutoHideMs = 0;
    clearTimeout(this.bubbleTimer);
    // 气泡真正隐藏：对话展示期结束，恢复 DSH 表情/气泡处理
    if (this._chatActiveTimer) { clearTimeout(this._chatActiveTimer); this._chatActiveTimer = null; }
    this._chatActive = false;
    if (this._bubbleRestoreBase) {
      this._bubbleRestoreBase = false;
      this._restoreBase(); // 对话表情展示完恢复待机
    }
  }
  _scheduleBubbleHide(ms) {
    this._bubbleAutoHideMs = ms;
    clearTimeout(this.bubbleTimer);
    this.bubbleTimer = setTimeout(() => this._hideBubble(), ms);
  }
  showBubble(text, ms = 2000, singleLine = false) {
    const el = document.getElementById('bubble');
    el.textContent = text;
    el.style.maxWidth = '240px'; // 恢复默认（DSH description 可能放宽过）
    el.style.textAlign = 'left'; // 聊天/普通气泡左对齐（DSH 进度气泡单独设居中）
    this._showBubbleEl(el);
    if (singleLine) {
      // 单行模式：不换行、超长省略（DSH 进度用；聊天输出保留换行）
      el.style.whiteSpace = 'nowrap';
      el.style.overflow = 'hidden';
      el.style.textOverflow = 'ellipsis';
    } else {
      // 多行模式：保留换行，超过 4 行（scrollHeight > 89）才显示滚动条
      el.style.whiteSpace = 'pre-wrap';
      el.style.overflow = '';
      el.style.textOverflow = '';
      el.style.overflowY = el.scrollHeight > 89 ? 'auto' : 'hidden';
    }
    this._positionBubble(el);
    this._scheduleBubbleHide(ms);
  }

  // ---------- 右键菜单（二级） + 侧边竖音量条 ----------
  _showMenu(x, y, sx, sy) {
    if (!this._menuBuilt) this._buildMenu();
    this._menuAnchor = { x, y, sx, sy };
    this._renderTopMenu();
    this._syncVolumeBar();
    this._placeMenu();
    this._menuJustOpened = true;
  }
  /** 鼠标所在显示器（屏幕坐标）；找不到就取最近的 */
  _displayAt(sx, sy) {
    const list = this._displays;
    if (!list || !list.length) return null;
    let best = null, bestDist = Infinity;
    for (const d of list) {
      const inside = sx >= d.x && sx < d.x + d.width && sy >= d.y && sy < d.y + d.height;
      if (inside) return d;
      const dcx = d.x + d.width / 2, dcy = d.y + d.height / 2;
      const dist = Math.hypot(sx - dcx, sy - dcy);
      if (dist < bestDist) { bestDist = dist; best = d; }
    }
    return best;
  }
  /**
   * 菜单定位（按屏幕边界换方向）：默认鼠标右下方展开；
   * 鼠标所在显示器右侧放不下 → 向左展开；下侧放不下 → 向上展开。
   * 窗口可能贴在屏幕边缘/部分出屏，所以必须用屏幕坐标 + 显示器边界判断，
   * 而不是 window.innerWidth。音量条始终在菜单右侧，不反向。
   */
  _placeMenu() {
    const el = document.getElementById('menu');
    el.style.display = 'flex';
    const rect = el.getBoundingClientRect();
    const m = 6;
    const a = this._menuAnchor || { x: this._mouse.x, y: this._mouse.y, sx: this._mouse.sx, sy: this._mouse.sy };
    // 鼠标屏幕坐标
    const saX = Number.isFinite(a.sx) ? a.sx : window.screenX + a.x;
    const saY = Number.isFinite(a.sy) ? a.sy : window.screenY + a.y;
    // 菜单在鼠标右下展开后的屏幕位置
    let menuLeft = saX + m;
    let menuTop = saY + m;
    const disp = this._displayAt(saX, saY);
    if (disp) {
      if (menuLeft + rect.width > disp.x + disp.width) menuLeft = saX - rect.width - m;
      if (menuTop + rect.height > disp.y + disp.height) menuTop = saY - rect.height - m;
    }
    // 屏幕坐标 → 窗口内坐标
    let left = menuLeft - window.screenX;
    let top = menuTop - window.screenY;
    // 兜底：窗口内也夹住
    left = Math.max(m, Math.min(left, window.innerWidth - rect.width - m));
    top = Math.max(m, Math.min(top, window.innerHeight - rect.height - m));
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
    this._menuPos = { left: el.style.left, top: el.style.top };
  }
  _hideMenu() {
    document.getElementById('menu').style.display = 'none';
    this._menuJustOpened = false;
  }

  /** 音量条与当前音量同步（含图标与百分比） */
  _syncVolumeBar() {
    const input = document.getElementById('vol-range');
    const ico = document.getElementById('vol-ico');
    const pct = document.getElementById('vol-pct');
    if (!input) return;
    const v = Math.round(this.sfx.volume * 100);
    input.value = String(v);
    if (ico) ico.textContent = v <= 0 ? '🔇' : v < 50 ? '🔉' : '🔊';
    if (pct) pct.textContent = v + '%';
  }

  _renderTopMenu() {
    const el = document.getElementById('menu-items');
    el.innerHTML = '';
    this._appendMenuAction(el, '对话', () => {
      this._hideMenu();
      this._openChat();
    });
    this._appendMenuAction(el, '动作 ▸', () => this._renderActionMenu());
    this._appendMenuAction(el, '人格 ▸', () => this._renderPersonaMenu());
    this._appendMenuAction(el, '移动', () => this.startFollow());
    this._appendMenuAction(el, '大小', () => this.startSize());
    this._appendMenuAction(el, '重置位置和大小', () => this.resetAll());
    this._appendMenuAction(el, '显示 / 隐藏 MUTE', () => {
      if (window.petAPI) window.petAPI.toggleVisible();
    });
    const sep = document.createElement('div');
    sep.className = 'sep';
    el.appendChild(sep);
    this._appendMenuAction(el, '清空对话记忆', () => {
      this._chatHistory = [];
      try { localStorage.removeItem('petChatHistory'); } catch { /* noop */ }
      this.showBubble('对话记忆已清空', 1500);
    });
    this._appendMenuAction(el, '设置 API Key', () => {
      this._hideMenu();
      this._openChat('key'); // 输入框切到 key 模式
    });
    this._appendMenuAction(el, '退出', () => { if (window.petAPI) window.petAPI.quit(); });
    this._placeMenu();
  }

  /** 人格子菜单：显示当前人格 + 全部人格（可编辑/删除）+ 新建 + 恢复默认 */
  _renderPersonaMenu() {
    const el = document.getElementById('menu-items');
    el.innerHTML = '';
    this._appendMenuAction(el, '← 返回', () => this._renderTopMenu());
    const g = document.createElement('div');
    g.className = 'group';
    g.textContent = `当前人格：${this._personaName}`;
    el.appendChild(g);
    // 全部人格：点击应用（高亮当前），右侧 ✏️ 编辑 / 🗑 删除
    for (const p of this._personas) {
      const row = document.createElement('div');
      row.className = 'persona-row' + (this._personaName === p.name ? ' active' : '');
      const label = document.createElement('span');
      label.className = 'persona-name';
      label.textContent = p.name + (p.builtin ? ' ⭐' : '');
      label.onclick = () => {
        this._hideMenu();
        this._applyPersona(p);
      };
      row.appendChild(label);
      const btns = document.createElement('span');
      btns.className = 'persona-btns';
      const edit = document.createElement('span');
      edit.className = 'mini-btn';
      edit.textContent = '✏️';
      edit.title = '修改「' + p.name + '」的描述';
      edit.onclick = (e) => {
        e.stopPropagation();
        this._personaEditName = p.name;
        this._hideMenu();
        this._openChat('persona'); // 输入框预填描述（见 _openChat）
      };
      btns.appendChild(edit);
      const del = document.createElement('span');
      del.className = 'mini-btn';
      del.textContent = '🗑';
      del.title = '删除「' + p.name + '」';
      del.onclick = (e) => {
        e.stopPropagation();
        this._hideMenu();
        this._deletePersona(p.name);
      };
      btns.appendChild(del);
      row.appendChild(btns);
      el.appendChild(row);
    }
    // 新建人格
    const create = document.createElement('div');
    create.className = 'item';
    create.textContent = '＋ 新建人格';
    create.onclick = () => {
      this._personaEditName = null; // 新建模式
      this._hideMenu();
      this._openChat('persona');
    };
    el.appendChild(create);
    // 恢复默认（缪特/纳塔）
    const reset = document.createElement('div');
    reset.className = 'item';
    reset.textContent = '↺ 恢复默认人格（缪特 / 纳塔）';
    reset.onclick = () => {
      this._hideMenu();
      this._restoreDefaultPersonas();
    };
    el.appendChild(reset);
    this._placeMenu();
  }

  _renderActionMenu() {
    const el = document.getElementById('menu-items');
    el.innerHTML = '';
    this._appendMenuAction(el, '← 返回', () => this._renderTopMenu());
    const groups = [
      ['待机', /^Idle_/], ['开心', /^Happy_/], ['生气', /^Angry_/], ['难过', /^Sad_/],
      ['慌张', /^Panic_/], ['发呆', /^Blank_/], ['认真', /^Serious_/], ['抱歉', /^Sorry_/],
      ['害羞', /^Shy_/], ['闭眼', /^Close_/], ['吃东西', /^Eat_/], ['彩蛋', /^EasterEgg_/],
      ['互动', /^(Pat|Touch|Tickle|Smash)_/],
    ];
    const leftovers = [];
    const used = new Set();
    for (const [label, re] of groups) {
      const items = this.animations.filter(a => re.test(a));
      if (!items.length) continue;
      items.forEach(a => used.add(a));
      const g = document.createElement('div');
      g.className = 'group';
      g.textContent = label;
      el.appendChild(g);
      for (const a of items) this._appendMenuAnim(el, a);
    }
    for (const a of this.animations) {
      if (!used.has(a)) leftovers.push(a);
    }
    if (leftovers.length) {
      const g = document.createElement('div');
      g.className = 'group';
      g.textContent = '其他';
      el.appendChild(g);
      for (const a of leftovers) this._appendMenuAnim(el, a);
    }
    this._placeMenu();
  }

  // ---------- 移动 / 大小 模式 ----------
  startFollow() {
    this._followMode = true;
    this._sizeMode = false;
    this._setIgnore(false); // 跟随期间必须可交互
    this._hideMenu();
    this.showBubble('跟随模式：移动鼠标，点击放置', 2000);
  }

  startSize() {
    this._sizeMode = true;
    this._followMode = false;
    this._setIgnore(false); // 缩放期间必须可交互
    this._hideMenu();
    // 绝对映射基准：鼠标到屏幕中心的距离 → 缩放比例（不再累加，杜绝失控）
    const sc = this._screenCenter();
    this._sizeStartDist = Math.hypot(this._mouse.sx - sc.x, this._mouse.sy - sc.y);
    this._sizeStartZoom = this.zoom;
    this.showBubble('缩放：鼠标离屏幕中心越远越大，点击确认', 2600);
  }

  /** 鼠标所在显示器的中心（多显示器：副屏上也正确，避免大小模式缩放失控） */
  _screenCenter() {
    // 鼠标的屏幕坐标（Electron 中 event.screenX/screenY 与 workArea 均为 DIP，可直接比较）
    const mx = this._mouse.sx, my = this._mouse.sy;
    let cx = window.screen.availWidth / 2;
    let cy = window.screen.availHeight / 2;
    const list = this._displays;
    if (list && list.length) {
      let best = null, bestDist = Infinity;
      for (const d of list) {
        const dcx = d.x + d.width / 2, dcy = d.y + d.height / 2;
        const dist = Math.hypot(mx - dcx, my - dcy);
        if (dist < bestDist) { bestDist = dist; best = { x: dcx, y: dcy }; }
      }
      if (best) { cx = best.x; cy = best.y; }
    }
    return { x: cx, y: cy };
  }

  /** 重置位置和大小（退出模式 + 恢复 1x + 回到右下角） */
  resetAll() {
    this._sizeMode = false;
    this._followMode = false;
    this.zoom = 1;
    this._applyZoom();
    if (window.petAPI) window.petAPI.resetPos();
    this.showBubble('已重置位置和大小', 1500);
  }

  _buildMenu() {
    const el = document.getElementById('menu');
    this._buildVolumeBar(el);
    this._renderTopMenu();
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    document.addEventListener('pointerdown', (e) => {
      if (!el.contains(e.target)) {
        if (!this._followMode && !this._sizeMode) this._hideMenu();
      }
    });
    // 全局鼠标跟踪（移动/大小模式 + 点击穿透检测用）
    window.addEventListener('pointermove', (e) => {
      this._mouse.x = e.clientX;
      this._mouse.y = e.clientY;
      this._mouse.sx = e.screenX;
      this._mouse.sy = e.screenY;
      const now = performance.now();
      if (now - this._lastCtCheck > 50) {
        this._lastCtCheck = now;
        this._updateClickThrough();
      }
    });
    // 滚轮缩放（任何模式都可用）
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    this._menuBuilt = true;
  }

  /** 托盘事件（init 时立即注册，功能与桌宠右键菜单一致） */
  _bindTrayEvents() {
    if (!window.petAPI) return;
    window.petAPI.sendAnimations(this.animations);
    if (window.petAPI.reportVolume) window.petAPI.reportVolume(this.sfx.volume);
    window.petAPI.onPlayAnim((name) => this.play(name, /Idle_/.test(name)));
    window.petAPI.onStartFollow(() => this.startFollow());
    window.petAPI.onStartSize(() => this.startSize());
    window.petAPI.onResetAll(() => this.resetAll());
    window.petAPI.onSetVolume((v) => {
      this.sfx.setVolume(v);
      this._syncVolumeBar();
      if (window.petAPI.reportVolume) window.petAPI.reportVolume(this.sfx.volume);
    });
    window.petAPI.onSetPersona((name) => {
      // 托盘选择人格：按名字匹配，找不到则忽略
      const p = this._personas.find(x => x.name === name);
      if (p) this._applyPersona(p);
    });
    window.petAPI.onNewPersona(() => {
      this._personaEditName = null;
      this._openChat('persona');
    });
    window.petAPI.onRestorePersonas(() => this._restoreDefaultPersonas());
    this._reportPersonas();
  }
  /** 上报人格列表给主进程（托盘菜单动态显示） */
  _reportPersonas() {
    if (window.petAPI && window.petAPI.sendPersonas) {
      window.petAPI.sendPersonas(this._personas.map(p => ({ name: p.name, builtin: !!p.builtin })));
    }
  }

  /** 在菜单右侧构建竖音量条（只建一次；#menu-items 的内容清空不影响它） */
  _buildVolumeBar(menuEl) {
    if (document.getElementById('vol')) return;
    const vol = document.createElement('div');
    vol.id = 'vol';
    vol.innerHTML = `
      <div class="vol-ico" id="vol-ico">🔊</div>
      <input type="range" class="vol-range" id="vol-range" min="0" max="100" step="1" orient="vertical">
      <div class="vol-pct" id="vol-pct">100%</div>`;
    menuEl.appendChild(vol);

    const input = vol.querySelector('#vol-range');
    const ico = vol.querySelector('#vol-ico');
    const pct = vol.querySelector('#vol-pct');
    input.value = String(Math.round(this.sfx.volume * 100));
    const apply = (v) => {
      const val = clamp(Math.round(v), 0, 100);
      this.sfx.setVolume(val / 100);
      ico.textContent = val <= 0 ? '🔇' : val < 50 ? '🔉' : '🔊';
      pct.textContent = val + '%';
      if (window.petAPI && window.petAPI.reportVolume) window.petAPI.reportVolume(this.sfx.volume);
    };
    input.addEventListener('input', () => apply(parseInt(input.value, 10) || 0));
    // 拖动结束试听一下当前音量（用官方音效，避免语音太长）
    input.addEventListener('change', () => {
      this.sfx.sfx('tickle');
    });
  }

  _appendMenuAnim(el, name) {
    const d = document.createElement('div');
    d.className = 'item';
    d.textContent = name;
    d.onclick = () => { this._menuJustOpened = false; this.play(name, /Idle_/.test(name)); this._hideMenu(); };
    el.appendChild(d);
  }

  _appendMenuAction(el, text, fn) {
    const d = document.createElement('div');
    d.className = 'act';
    d.textContent = text;
    d.onclick = () => { this._menuJustOpened = false; fn(); };
    el.appendChild(d);
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    // 指针捕获异常丢失（如移出窗口）也当作松手，避免互动卡死
    this.canvas.addEventListener('lostpointercapture', (e) => {
      if (this.pointer || this.dragWin) this.onPointerUp(e);
    });
    this.canvas.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    window.addEventListener('blur', () => this._hideMenu());
    // 对话输入框：Enter 发送（Shift+Enter 换行）；Esc / 点击输入框外关闭；多行自动增高
    const chatInput = document.getElementById('chat-input');
    if (chatInput) {
      chatInput.addEventListener('input', () => {
        // 高度随内容增长（1 行起，最多 ~120px），不横向滚动；border-box 下 scrollHeight=内容+padding
        chatInput.style.height = 'auto';
        chatInput.style.height = Math.min(Math.max(chatInput.scrollHeight, 31), 120) + 'px';
      });
      chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          if (this._chatMode === 'key') this._saveApiKey(chatInput.value);
          else if (this._chatMode === 'persona') this._savePersona(chatInput.value);
          else this._sendChat(chatInput.value);
        } else if (e.key === 'Escape') {
          this._closeChat();
        }
      });
    }
    const chatBox = document.getElementById('chat');
    if (chatBox) {
      chatBox.addEventListener('pointerdown', (e) => e.stopPropagation());
      // 点击输入框外关闭：打开后的下一次点击才生效（避免"双击打开"的这次 down 立即把自己关掉）
      document.addEventListener('pointerdown', (e) => {
        if (!this._chatOpen || chatBox.contains(e.target)) return;
        const since = performance.now() - (this._chatOpenAt || 0);
        if (since < 150) return; // 刚打开的这次事件流，不关
        this._closeChat();
      });
    }
  }
}

// ================= 互动：拉脸 ballPull（弹簧物理） =================
class BallPull {
  constructor(pet, cfg) {
    this.pet = pet;
    this.cfg = cfg;
    this.bone = null;
    this.follower = null;
    this.hitRadius = clamp(cfg.limits.maxStretch * cfg.hit.radiusMult, cfg.hit.radiusMin, cfg.hit.radiusMax);
    this.reset();
  }
  reset() {
    this.isDragging = false;
    this.px = 0; this.py = 0;
    this.ox = 0; this.oy = 0; this.vx = 0; this.vy = 0;
    this.touchEndUntil = 0;
    this.restore = { x: 0, y: 0, fx: 0, fy: 0, pending: false, fpending: false };
  }
  attach() {
    if (!this.bone) this.bone = this.pet.skeleton.findBone(this.cfg.boneName) || null;
    if (!this.follower) this.follower = this.pet.skeleton.findBone(this.cfg.followerBoneName) || null;
  }
  hitTest(wx, wy) {
    this.attach();
    if (!this.bone) return false;
    
    return dist(this.bone.worldX, this.bone.worldY, wx, wy) <= this.hitRadius;
  }
  onPointerDown(wx, wy) {
    this.attach();
    if (!this.bone) return;
    const cur = this.pet.state.getCurrent(0);
    if (!(cur && (cur.animation.name === this.cfg.touchIdleAnimation || cur.animation.name === this.cfg.touchEndAnimation))) {
      this.prevAnim = cur ? cur.animation.name : this.pet.baseAnim;
      this.prevLoop = cur ? cur.loop : true;
    }
    this.isDragging = true;
    this.px = wx; this.py = wy;
    this.vx = 0; this.vy = 0;
    this.touchEndUntil = 0;
    this.pet.sfx.sfx('pullCheek');   // 拉的时候：官方拉脸音效（不说话）
    this.pet._setTrack0(this.cfg.touchIdleAnimation, true);
  }
  onPointerMove(wx, wy) {
    if (this.isDragging) { this.px = wx; this.py = wy; }
  }
  onPointerUp() {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.pet.sfx.sfx('pullCheekEnd');  // 松开回弹音效
    this.pet.sfx.voice('pull');        // 松开才说话
    const anim = this.pet.data.findAnimation(this.cfg.touchEndAnimation);
    if (anim) {
      this.touchEndUntil = performance.now() + anim.duration * 1000;
      this.pet._setTrack0(this.cfg.touchEndAnimation, false);
    } else {
      this.touchEndUntil = performance.now();
    }
  }
  onUpdate(dt, now) {
    this.attach();
    if (!this.bone) return false;
    if (!this.isDragging && this.touchEndUntil && now >= this.touchEndUntil) {
      this.touchEndUntil = 0;
      this.pet._restoreBase();
    }
    
    let ox = this.ox, oy = this.oy;
    if (this.isDragging) {
      // 在骨骼轴坐标系里计算偏移并限制
      const basis = boneBasis(this.bone);
      const dx = this.px - this.bone.worldX, dy = this.py - this.bone.worldY;
      let fwd = dx * basis.axisXx + dy * basis.axisXy;
      let perp = dx * basis.axisYx + dy * basis.axisYy;
      const { maxStretch, maxBackward, perpRatio } = this.cfg.limits;
      fwd = clamp(fwd, -maxBackward, maxStretch);
      const maxPerp = maxStretch * perpRatio;
      const q = (fwd >= 0 ? fwd / maxStretch : fwd / Math.max(maxBackward, 1e-4));
      const norm2 = q * q + (perp / maxPerp) * (perp / maxPerp);
      if (norm2 > 1) {
        const s = 1 / Math.sqrt(norm2);
        fwd *= s; perp *= s;
      }
      ox = basis.axisXx * fwd + basis.axisYx * perp;
      oy = basis.axisXy * fwd + basis.axisYy * perp;
      this.vx = 0; this.vy = 0;
    } else {
      // 弹簧回弹
      const { stiffness, damping } = this.cfg.spring;
      const ax = -stiffness * ox - damping * this.vx;
      const ay = -stiffness * oy - damping * this.vy;
      this.vx += ax * dt; this.vy += ay * dt;
      ox += this.vx * dt; oy += this.vy * dt;
      if (Math.abs(ox) < 0.01 && Math.abs(oy) < 0.01 && Math.abs(this.vx) < 0.01 && Math.abs(this.vy) < 0.01) {
        ox = 0; oy = 0; this.vx = 0; this.vy = 0;
      }
    }
    this.ox = ox; this.oy = oy;
    if (!this.isDragging && ox === 0 && oy === 0) return false;
    // 应用到骨骼（父空间局部坐标）
    const targetX = this.bone.worldX + ox, targetY = this.bone.worldY + oy;
    const parent = this.bone.parent;
    if (parent) {
      this.restore.x = this.bone.x; this.restore.y = this.bone.y; this.restore.pending = true;
      const v = { x: targetX, y: targetY };
      parent.worldToLocal(v);
      this.bone.x = v.x; this.bone.y = v.y;
    }
    // 跟随骨
    if (this.follower && this.follower !== this.bone) {
      this.restore.fx = this.follower.x; this.restore.fy = this.follower.y; this.restore.fpending = true;
      const fx = this.follower.worldX + ox;
      const fy = this.follower.worldY + oy;
      const fp = this.follower.parent;
      if (fp) {
        const v = { x: fx, y: fy };
        fp.worldToLocal(v);
        this.follower.x = v.x; this.follower.y = v.y;
      }
    }
    return true;
  }
  onPostUpdate() {
    if (this.restore.pending && this.bone) {
      this.bone.x = this.restore.x; this.bone.y = this.restore.y;
      this.restore.pending = false;
    }
    if (this.restore.fpending && this.follower) {
      this.follower.x = this.restore.fx; this.follower.y = this.restore.fy;
      this.restore.fpending = false;
    }
  }
}

// ================= 互动：摸头 pat + 锤头 smash（点击判定 tapDrag） =================
class PatDrag {
  constructor(pet, patCfg, smashCfg, tapDragCfg) {
    this.pet = pet;
    this.cfg = patCfg;
    this.smashCfg = smashCfg;
    this.tapCfg = tapDragCfg;
    this.bone = null;
    this.armed = false;
    this.patting = false;
    this.endUntil = 0;
    this.base = { x: 0, y: 0, has: false };
    this.startX = 0; this.startY = 0;
    this.px = 0; this.py = 0;
    this.prevAnim = null; this.prevLoop = true;
    this.smash = { phase: 'idle', phaseUntil: 0, lastTrigger: 0, hitCount: 0 };
    this._patDur = 0;
    this._endDur = 0;
    this._smashStartDur = 0;
    this._smashLoopDur = 0;
  }
  attach() {
    if (!this.bone) this.bone = this.pet.skeleton.findBone(this.cfg.boneName) || null;
    if (!this._patDur) {
      const a = this.pet.data.findAnimation(this.cfg.patAnimation);
      const e = this.pet.data.findAnimation(this.cfg.patEndAnimation);
      const s = this.pet.data.findAnimation(this.smashCfg.smashStartAnimation);
      const l = this.pet.data.findAnimation(this.smashCfg.smashLoopAnimation);
      this._patDur = a ? a.duration * 1000 : 0;
      this._endDur = e ? e.duration * 1000 : 0;
      this._smashStartDur = s ? s.duration * 1000 : 0;
      this._smashLoopDur = l ? l.duration * 1000 : 0;
    }
  }
  hitTest(wx, wy) {
    this.attach();
    if (!this.bone) return false;
    
    return dist(this.bone.worldX, this.bone.worldY, wx, wy) <= this.cfg.hitRadius;
  }
  onPointerDown(wx, wy, pointer) {
    this.attach();
    if (!this.bone) return;
    const cur = this.pet.state.getCurrent(0);
    if (!(cur && (cur.animation.name === this.cfg.patAnimation || cur.animation.name === this.cfg.patEndAnimation))) {
      this.prevAnim = cur ? cur.animation.name : this.pet.baseAnim;
      this.prevLoop = cur ? cur.loop : true;
    }
    this.armed = true;
    this.patting = false;
    this.startX = wx; this.startY = wy;
    this.px = wx; this.py = wy;
    this.base.x = this.bone.x; this.base.y = this.bone.y; this.base.has = true;
    this.endUntil = 0;
    this._pointer = pointer;
  }
  onPointerMove(wx, wy) {
    this.px = wx; this.py = wy;
    if (this.patting) return;
    if (!this.armed) return;
    if (dist(this.startX, this.startY, wx, wy) >= this.cfg.minSwipeDistance) {
      this.patting = true;
      this.armed = false;
      this.pet.sfx.sfx('rubbing');   // 摸的时候：官方抚摸音效（不说话）
      if (this.pet.data.findAnimation(this.cfg.patAnimation)) {
        this.pet._setTrack0(this.cfg.patAnimation, true);
      }
    }
  }
  onPointerUp() {
    if (!this.armed && !this.patting) return;
    const wasPatting = this.patting;
    this.armed = false;
    this.patting = false;
    if (this.bone && this.base.has) { this.bone.x = this.base.x; this.bone.y = this.base.y; }
    if (!wasPatting) {
      // 快速点击（未滑动）→ 锤头 smash
      const p = this._pointer;
      const isTap = p && performance.now() - p.t0 <= this.tapCfg.tapMaxDurationMs && !p.moved;
      if (isTap) {
        this._startSmash();
      } else if (this.prevAnim) {
        this.pet._restoreBase();
      }
      this._pointer = null;
      return;
    }
    // 摸头结束：结束音效 + 松开才说话
    this.pet.sfx.sfx('rubbingEnd');
    this.pet.sfx.voice('pat');
    const endAnim = this.pet.data.findAnimation(this.cfg.patEndAnimation);
    if (endAnim) {
      this.endUntil = performance.now() + this._endDur;
      this.pet._setTrack0(this.cfg.patEndAnimation, false);
    } else {
      this.endUntil = performance.now();
    }
    this._pointer = null;
  }
  _startSmash() {
    const now = performance.now();
    if (now - this.smash.lastTrigger < this.smashCfg.cooldownMs) return;
    this.smash.lastTrigger = now;
    if (this.smash.phase === 'idle') {
      const cur = this.pet.state.getCurrent(0);
      this.prevAnim = cur ? cur.animation.name : this.pet.baseAnim;
      this.prevLoop = cur ? cur.loop : true;
    }
    const start = this.pet.data.findAnimation(this.smashCfg.smashStartAnimation);
    if (start) {
      this.smash.phase = 'start';
      this.smash.phaseUntil = now + this._smashStartDur;
      // 敲头那一下：连击计数递增（>10 连击换 Max 音效），音效 + DutchRubEnd1 语音
      this.smash.hitCount += 1;
      this.pet.sfx.sfx(this.smash.hitCount > 10 ? 'dutchRubMax' : 'dutchRubDefault');
      this.pet.sfx.voice('smash1');
      const t = this.pet._setTrack0(this.smashCfg.smashStartAnimation, false);
      if (t) t.mixDuration = this.smashCfg.smashStartMixMs / 1000;
    } else {
      this._smashLoop(now);
    }
  }
  _smashLoop(now) {
    this.smash.phase = 'loop';
    this.smash.phaseUntil = now + Math.max(0, this._smashLoopDur);
    // 敲完接下一个固定动作（Smash_End_2 循环）：放 DutchRubEnd2 语音
    this.pet.sfx.voice('smash2');
    if (this.pet.data.findAnimation(this.smashCfg.smashLoopAnimation)) {
      this.pet._setTrack0(this.smashCfg.smashLoopAnimation, true);
    }
  }
  onUpdate(dt, now) {
    this.attach();
    if (!this.bone) return false;
    // 摸头：骨骼跟随指针
    if (this.patting) {
      const z = this.cfg.dragRadius > 0 ? this.cfg.dragRadius : Math.max(0, this.cfg.hitRadius);
      let dx = this.px - this.base.x, dy = this.py - this.base.y;
      // 指针是 world 坐标，骨骼是局部坐标——需要转换
      const parent = this.bone.parent;
      let wx, wy;
      if (parent) {
        const v = { x: this.px, y: this.py };
        parent.worldToLocal(v);
        wx = v.x; wy = v.y;
      } else {
        wx = (this.px - this.pet.skeleton.x) / (this.pet.skeleton.scaleX || 1);
        wy = (this.py - this.pet.skeleton.y) / (this.pet.skeleton.scaleY || 1);
      }
      dx = wx - this.base.x; dy = wy - this.base.y;
      const u = Math.hypot(dx, dy);
      if (z > 0 && u > z) { dx *= z / u; dy *= z / u; }
      const follow = this.cfg.dragFollow > 0 ? 1 - Math.exp(-this.cfg.dragFollow * Math.max(0, dt)) : 1;
      const nx = this.bone.x + (this.base.x + dx - this.bone.x) * follow;
      const ny = this.bone.y + (this.base.y + dy - this.bone.y) * follow;
      if (this.bone.x !== nx || this.bone.y !== ny) {
        this.bone.x = nx; this.bone.y = ny;
        return true;
      }
      return false;
    }
    // 锤头阶段推进
    if (this.smash.phase === 'start' && now >= this.smash.phaseUntil) {
      this._smashLoop(now);
    } else if (this.smash.phase === 'loop' && now >= this.smash.phaseUntil) {
      this.smash.phase = 'idle';
      this.smash.phaseUntil = 0;
      this.smash.hitCount = 0;   // 一段连击结束，重置计数
      if (this.prevAnim) this.pet._restoreBase();
    }
    // 摸头结束恢复
    if (!this.armed && !this.patting && this.endUntil && now >= this.endUntil) {
      this.endUntil = 0;
      this.pet._restoreBase();
    }
    return false;
  }
  onPostUpdate() {}
}

// ================= 互动：挠痒 tickle（按网站 fo 逻辑移植） =================
class Tickle {
  constructor(pet, cfg) {
    this.pet = pet;
    this.cfg = cfg;
    this.bone = null;
    this.armed = false;
    this.active = false;
    this.currentMode = null;   // null / slow / fast（网站状态机）
    this.slowStartTime = 0;
    this.touchEndUntil = 0;
    this.startX = 0; this.startY = 0;
    this.lastX = 0; this.lastY = 0; this.lastT = 0;
    this.speed = 0;
    this.lastTickleTime = 0;
    this.prevAnim = null; this.prevLoop = true;
    this._endDur = 0;
    this.voiceHoldUntil = 0; // 语音未放完时锁定当前动画阶段的截止时间
  }
  attach() {
    if (!this.bone) this.bone = this.pet.skeleton.findBone(this.cfg.boneName) || null;
    if (!this._endDur) {
      const a = this.pet.data.findAnimation(this.cfg.endAnimation);
      this._endDur = a ? a.duration * 1000 : 0;
    }
  }
  hitTest(wx, wy) {
    this.attach();
    if (!this.bone) return false;
    return dist(this.bone.worldX, this.bone.worldY, wx, wy) <= this.cfg.hitRadius;
  }
  onPointerDown(wx, wy) {
    this.attach();
    if (!this.bone) return;
    const now = performance.now();
    if (now - this.lastTickleTime < this.cfg.cooldownMs) return;
    this.lastTickleTime = now;
    if (!this.armed && !this.active) {
      const cur = this.pet.state.getCurrent(0);
      if (!(cur && (cur.animation.name === this.cfg.slowAnimation ||
                    cur.animation.name === this.cfg.fastAnimation ||
                    cur.animation.name === this.cfg.endAnimation))) {
        this.prevAnim = cur ? cur.animation.name : this.pet.baseAnim;
        this.prevLoop = cur ? cur.loop : true;
      }
    }
    this.armed = true;
    this.active = false;
    this.currentMode = null;
    this.slowStartTime = 0;
    this.touchEndUntil = 0;
    this.voiceHoldUntil = 0;
    this.startX = wx; this.startY = wy;
    this.lastX = wx; this.lastY = wy; this.lastT = now;
    this.speed = 0;
  }
  onPointerMove(wx, wy) {
    if (!this.armed && !this.active) return;
    const now = performance.now();
    const d = dist(this.lastX, this.lastY, wx, wy);
    const dt = Math.max(1, now - this.lastT);
    const speed = (d / dt) * 1000;
    this.lastX = wx; this.lastY = wy; this.lastT = now;
    // 必须从起点移动超过 minSwipeDistance 才开始挠
    if (!this.active && dist(this.startX, this.startY, wx, wy) < this.cfg.minSwipeDistance) return;
    this.active = true;
    this.armed = false;
    const isFast = this.cfg.fastSpeedThreshold > 0 && speed >= this.cfg.fastSpeedThreshold;
    // 初始：先进入 slow（或 fast）
    if (this.currentMode === null) {
      if (this.pet.data.findAnimation(this.cfg.slowAnimation)) {
        this.currentMode = 'slow';
        this.slowStartTime = now;
        this.pet.sfx.sfx('tickle');        // 轻挠音效
        this.pet.sfx.voice('tickleStart'); // 轻挠语音
        this.pet._setTrack0(this.cfg.slowAnimation, true);
        return;
      }
      if (this.pet.data.findAnimation(this.cfg.fastAnimation)) {
        this.currentMode = 'fast';
        this.pet.sfx.voice('tickleDuring'); // 直接大幅挠 → During
        this.pet._setTrack0(this.cfg.fastAnimation, true);
        return;
      }
    }
    // 已在 fast → 保持；slow 未满 slowMinDurationMs → 保持；slow 且当前不快速 → 保持（都不重设动画）
    if (this.currentMode === 'fast'
        || (this.currentMode === 'slow' && this.cfg.slowMinDurationMs > 0 && now - this.slowStartTime < this.cfg.slowMinDurationMs)
        || (this.currentMode === 'slow' && !isFast)) return;
    // 只有 slow → fast 的切换才重设动画
    const mode = isFast ? 'fast' : 'slow';
    this.currentMode = mode;
    if (mode === 'fast' && this.pet.data.findAnimation(this.cfg.fastAnimation)) {
      this.pet.sfx.voice('tickleDuring'); // 幅度变大 → During 语音
      this.pet._setTrack0(this.cfg.fastAnimation, true);
      return;
    }
    if (this.pet.data.findAnimation(this.cfg.slowAnimation)) {
      this.pet._setTrack0(this.cfg.slowAnimation, true);
    }
  }
  onPointerUp() {
    if (!this.armed && !this.active) return;
    const wasActive = this.active;
    this.armed = false;
    this.active = false;
    this.currentMode = null;
    if (!wasActive) {
      if (this.prevAnim) this.pet._restoreBase();
      return;
    }
    this._beginEnd(performance.now());
  }
  /** 统一结束流程：若语音还没放完，保持当前动画阶段（slow/fast）等语音播完，再进结束动画 */
  _beginEnd(now) {
    const left = this.pet.sfx.voiceRemainingMs();
    if (left > 0) {
      this.voiceHoldUntil = now + left + 60; // 稍留余量，语音播完即切
      return;
    }
    this._startEnd();
  }
  _startEnd() {
    const end = this.pet.data.findAnimation(this.cfg.endAnimation);
    if (end) {
      this.touchEndUntil = performance.now() + this._endDur;
      this.pet._setTrack0(this.cfg.endAnimation, false);
    } else {
      this.touchEndUntil = performance.now();
    }
  }
  onUpdate(dt, now) {
    this.attach();
    // 语音未放完：保持当前动画阶段，到点才进结束动画
    if (this.voiceHoldUntil && now >= this.voiceHoldUntil) {
      this.voiceHoldUntil = 0;
      this._startEnd();
    }
    if (this.touchEndUntil && now >= this.touchEndUntil) {
      this.touchEndUntil = 0;
      this.pet._restoreBase();
    }
    return false;
  }
  onPostUpdate() {}
}

// ---------- 音效：Mute 真实语音（assets/voice/*.ogg）+ 官方互动音效（*.wav，与网站同源） ----------
// 两个独立通道：voice = 说话（同一时刻只播一句）；sfx = 短音效（与语音可并存，同通道互斥）
class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this._audios = new Map(); // 文件名 -> HTMLAudioElement
    this._voiceBusy = null;   // 当前语音
    this._sfxBusy = null;     // 当前音效
    this._loaded = false;
    this._nonInteractiveVoices = []; // 非互动语音池（随机动作语音）
    // 音量（0~1），持久化
    this.volume = 1;
    try {
      const v = parseFloat(localStorage.getItem('petVolume'));
      if (isFinite(v)) this.volume = clamp(v, 0, 1);
    } catch { /* 无 localStorage 时用默认 */ }
  }
  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    for (const a of this._audios.values()) {
      try { a.volume = this.volume; } catch { /* noop */ }
    }
    try { localStorage.setItem('petVolume', String(this.volume)); } catch { /* noop */ }
  }
  ensure() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    if (!this._loaded) this.preloadVoices();
  }
  /** 语音组：按触发时机拆分（对应 journey 站点 Mute 语音键） */
  voiceGroups() {
    return {
      pull:   ['Voice_Mute_Touch1.ogg', 'Voice_Mute_Touch1_1.ogg', 'Voice_Mute_Touch1_2.ogg'], // 拉脸松开
      pat:    ['Voice_Mute_Touch2.ogg', 'Voice_Mute_Touch2_1.ogg', 'Voice_Mute_Touch2_2.ogg'], // 摸头松开
      smash1: ['Voice_Mute_DutchRubEnd1.ogg'],  // 敲头那一下
      smash2: ['Voice_Mute_DutchRubEnd2.ogg'],  // 敲完接下一个固定动作
      tickleStart:  ['Voice_Mute_TickleStart1.ogg'],  // 轻挠
      tickleDuring: ['Voice_Mute_TickleDuring1.ogg'], // 幅度变大后
      random: ['Voice_Mute_Joy1.ogg', 'Voice_Mute_Joy2.ogg', 'Voice_Mute_Joy3.ogg',
               'Voice_Mute_Pleasure1.ogg', 'Voice_Mute_Pleasure2.ogg', 'Voice_Mute_Pleasure3.ogg',
               'Voice_Mute_Surprise1.ogg', 'Voice_Mute_Hmm1.ogg', 'Voice_Mute_Greeting.ogg',
               'Voice_Mute_Spawn1.ogg', 'Voice_Mute_Growth1.ogg'],
    };
  }
  /** 官方互动音效（trickcalviewer / journey 同源） */
  sfxFiles() {
    return {
      pullCheek:       'SFX_Common_PullCheek.wav',     // 拉脸中
      pullCheekEnd:    'SFX_Common_PullCheekEnd.wav',  // 拉脸松开回弹
      rubbing:         'SFX_Common_Rubbing.wav',       // 摸头中
      rubbingEnd:      'SFX_Common_RubbingEnd.wav',    // 摸头结束
      tickle:          'SFX_Tickle.wav',               // 挠痒
      dutchRubDefault: 'SFX_DutchRub_Default.wav',     // 敲头（普通）
      dutchRubMax:     'SFX_DutchRub_Max.wav',         // 敲头（连击多）
    };
  }
  preloadVoices() {
    this._loaded = true;
    const names = new Set();
    for (const arr of Object.values(this.voiceGroups())) for (const n of arr) names.add(n);
    for (const n of Object.values(this.sfxFiles())) names.add(n);
    for (const n of names) this._audio(n);
    // 加载全部语音映射，构建「非互动语音池」（随机动作用；排除揪脸 Touch/摸头 Touch2/敲头 DutchRub/挠痒 Tickle）
    this._loadNonInteractiveVoicePool();
  }
  /** 互动语音前缀：这些用于固定互动，随机动作不播 */
  interactiveVoicePrefixes() {
    return ['Touch', 'DutchRub', 'Tickle'];
  }
  _loadNonInteractiveVoicePool() {
    fetch('/assets/voice/voice-map.json')
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(map => {
        const pool = new Set();
        for (const key of Object.keys(map)) {
          const base = key.replace(/^Mute_/, '');
          if (this.interactiveVoicePrefixes().some(p => base.startsWith(p))) continue;
          pool.add(map[key]); // 去重到文件名
        }
        this._nonInteractiveVoices = [...pool];
        for (const n of this._nonInteractiveVoices) this._audio(n);
      })
      .catch(() => { this._nonInteractiveVoices = []; });
  }
  _audio(name) {
    let a = this._audios.get(name);
    if (!a) {
      try {
        a = new Audio();
        a.preload = 'auto';
        a.volume = this.volume;
        this._audios.set(name, a);
        // 用 blob URL 播放（绕开 pet:// 协议对媒体流的 Range/流式加载问题）
        this._loadAsBlob(name, a);
      } catch { return null; }
    }
    return a;
  }
  _loadAsBlob(name, a) {
    fetch('/assets/voice/' + name)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(blob => {
        if (a.src && a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
        a.src = URL.createObjectURL(blob);
        a.load();
      })
      .catch(() => { /* 文件缺失时静默，回退无声 */ });
  }
  /** 底层播放：打断 busy 属性指向的旧音频，等 loadeddata 后再播 */
  _play(a, busyProp) {
    if (!a) return false;
    const busy = this[busyProp];
    if (busy && busy !== a && !busy.paused) {
      try { busy.pause(); busy.currentTime = 0; } catch { /* noop */ }
    }
    this[busyProp] = a;
    try { a.currentTime = 0; } catch { /* noop */ }
    const doPlay = () => {
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    };
    if (a.readyState >= 2) doPlay();
    else {
      a.addEventListener('loadeddata', doPlay, { once: true });
      a.load();
    }
    return true;
  }
  /** 播放一句语音（voice 通道互斥）；成功 true，失败/静音 false
   *  random 键从「非互动语音池」随机选一条（排除揪脸/摸头/敲头/挠痒互动语音） */
  voice(key) {
    if (this.muted) return false;
    if (key === 'random') {
      const pool = this._nonInteractiveVoices;
      if (!pool || !pool.length) return false;
      const name = pool[Math.floor(Math.random() * pool.length)];
      return this._play(this._audio(name), '_voiceBusy');
    }
    const arr = this.voiceGroups()[key];
    if (!arr || !arr.length) return false;
    const name = arr[Math.floor(Math.random() * arr.length)];
    return this._play(this._audio(name), '_voiceBusy');
  }
  /** 播放一个官方互动音效（sfx 通道互斥，与语音并存） */
  sfx(key) {
    if (this.muted) return false;
    const name = this.sfxFiles()[key];
    if (!name) return false;
    return this._play(this._audio(name), '_sfxBusy');
  }
  /** 当前语音剩余播放时长（毫秒）；无语音/已播完返回 0（网站 GetInteractionVoiceDuration 对应）
   *  注意：_voiceBusy 已设置但尚未真正开播（paused=true 等 loadeddata）时也返回完整时长，
   *  避免"语音刚要播就因 paused 判定为 0"导致动画提前切走。 */
  voiceRemainingMs() {
    if (this.muted) return 0;
    const a = this._voiceBusy;
    if (!a || a.ended) return 0;
    const dur = a.duration && isFinite(a.duration) ? a.duration * 1000 : 0;
    if (dur <= 0) return 0;
    const left = dur - (a.currentTime || 0) * 1000;
    return left > 0 ? left : 0;
  }
}

// ---------- 启动 ----------
const canvas = document.getElementById('cv');
const pet = new Pet(canvas);
pet.init().catch((e) => {
  console.error('初始化失败:', e);
  const b = document.getElementById('bubble');
  b.textContent = '模型加载失败: ' + e.message;
  b.style.display = 'block';
});

// 暴露给测试/调试
window.__pet = pet;
window.__spine = spine;
window.__spine3 = { Vector3 };
