// Overlay / sticky-header smoke test over CDP.
//
//   npx vite preview --port 4173 &
//   msedge --headless=new --remote-debugging-port=9223 about:blank &
//   node scripts/overlay-smoke.mjs http://localhost:4173/ 9223 ./ui-shots
//
// Covers the parts that need no Electron bridge: the install ring overlay,
// the blocking dialogs (blurred backdrop), and the pinned "流式合成" header.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4173/';
const PORT = process.argv[3] || '9223';
const OUT_DIR = process.argv[4] || path.resolve('ui-shots');

fs.mkdirSync(OUT_DIR, { recursive: true });

const list = await (await fetch(`http://localhost:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
if (!target) throw new Error('no page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let nextId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
};

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, userGesture = false) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(2600);

// ---- 1. service dialog master switch stays in flow -------------------------
await evaluate(`(async () => {
  const s = window.__cosy.getState();
  s.setView('synth');
  await new Promise(r => setTimeout(r, 450));
  document.querySelector('[data-service-entry]')?.click();
  await new Promise(r => setTimeout(r, 450));
  return true;
})()`);

const serviceMaster = await evaluate(`(() => {
  const el = document.querySelector('.st-master');
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    found: true,
    top: Math.round(r.top),
    bottom: Math.round(r.bottom),
    position: cs.position,
    bg: cs.backgroundColor,
    bgImage: cs.backgroundImage.slice(0, 120),
    scrollTop: document.querySelector('.cs-main').scrollTop,
    modal: !!document.querySelector('.service-modal'),
  };
})()`);
const stickyShot = await shot('11-stream-sticky.png');
await evaluate(`(() => { document.querySelector('.service-modal .synth-card-head .cs-iconbtn')?.click(); return true; })()`, true);
await sleep(300);

// ---- 2. install overlay ----------------------------------------------------
await evaluate(`(() => {
  const s = window.__cosy.getState();
  s.beginInstall({ kind: 'env-gpu', title: '正在安装 GPU 推理环境', subtitle: 'CosyVoice_Env_GPU_0.3.7_Beta.7z' });
  s.patchInstall({ percent: 42, phase: 'extract', stage: '正在解压… 42%' });
  return true;
})()`);
await sleep(500);

const overlay = await evaluate(`(() => {
  const mask = document.querySelector('.install-ovl');
  const ring = document.querySelector('.install-ring-fg');
  return {
    found: !!mask,
    pct: document.querySelector('.install-pct')?.textContent || '',
    stage: document.querySelector('.install-stage')?.textContent || '',
    title: document.querySelector('.install-title')?.textContent || '',
    sub: document.querySelector('.install-sub')?.textContent || '',
    backdrop: mask ? getComputedStyle(mask).backdropFilter || getComputedStyle(mask).webkitBackdropFilter : '',
    ringDash: ring ? ring.getAttribute('stroke-dasharray') : '',
    z: mask ? getComputedStyle(mask).zIndex : '',
  };
})()`);
const overlayShot = await shot('12-install-overlay.png');

// ---- 3. non-standard package name -> confirm dialog ------------------------
await evaluate(`(() => {
  const s = window.__cosy.getState();
  s.clearInstall();
  s.showDialog({
    tone: 'warn',
    title: '安装包名称不符合规范',
    message: '当前文件：cosy_env_backup.7z\\n官方命名：CosyVoice_Env_GPU_<版本>.7z\\n\\n该文件不像是本应用发布的安装包，继续安装可能失败。仍要继续吗？',
    confirmLabel: '仍要安装',
    cancelLabel: '取消',
  });
  return true;
})()`);
await sleep(420);

const warnDialog = await evaluate(`(() => {
  const card = document.querySelector('.dialog-card');
  const mask = document.querySelector('.dialog-ovl');
  return {
    found: !!card,
    tone: card?.className || '',
    title: document.querySelector('.dialog-title')?.textContent || '',
    buttons: [...document.querySelectorAll('.dialog-actions button')].map(b => b.textContent?.trim()),
    backdrop: mask ? getComputedStyle(mask).backdropFilter || getComputedStyle(mask).webkitBackdropFilter : '',
    hasRing: !!document.querySelector('.install-ring-wrap'),
  };
})()`);
const warnShot = await shot('13-name-warn.png');

// ---- 4. success dialog with one-click restart -----------------------------
await evaluate(`(() => {
  window.__cosy.getState().showDialog({
    tone: 'ok',
    title: '安装完成',
    message: 'GPU 推理环境已就绪，后端服务已自动启动并连接成功。建议重启应用让全部设置彻底生效。',
    restart: true,
    cancelLabel: '稍后',
  });
  return true;
})()`);
await sleep(420);

const okDialog = await evaluate(`(() => ({
  tone: document.querySelector('.dialog-card')?.className || '',
  title: document.querySelector('.dialog-title')?.textContent || '',
  buttons: [...document.querySelectorAll('.dialog-actions button')].map(b => b.textContent?.trim()),
}))()`);
const okShot = await shot('14-install-done.png');

// ---- 5. dark theme overlay -------------------------------------------------
await evaluate(`(() => {
  const s = window.__cosy.getState();
  s.closeDialog();
  s.beginInstall({ kind: 'models', title: '正在安装模型包', subtitle: 'CosyVoice_Models_0.3.7_Beta.7z' });
  s.patchInstall({ percent: 68, phase: 'extract', stage: '正在解压… 68%' });
  if (s.theme !== 'dark') s.toggleTheme();
  return true;
})()`);
await sleep(500);
const dark = await evaluate(`(() => {
  const mask = document.querySelector('.install-ovl');
  const pct = document.querySelector('.install-pct');
  const ring = document.querySelector('.install-ring-fg');
  return {
    theme: document.getElementById('app')?.getAttribute('data-theme') || '',
    pctColor: pct ? getComputedStyle(pct).color : '',
    ringStroke: ring ? getComputedStyle(ring).stroke : '',
    maskBg: mask ? getComputedStyle(mask).backgroundColor : '',
  };
})()`);
const darkShot = await shot('15-install-dark.png');

await evaluate(`(() => { const s = window.__cosy.getState(); s.clearInstall(); if (s.theme === 'dark') s.toggleTheme(); return true; })()`);

console.log(JSON.stringify({ serviceMaster, overlay, warnDialog, okDialog, dark, shots: [stickyShot, overlayShot, warnShot, okShot, darkShot] }, null, 2));
ws.close();
