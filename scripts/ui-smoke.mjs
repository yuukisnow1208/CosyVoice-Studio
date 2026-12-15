// Renderer UI smoke test over CDP (Edge/Chrome headless).
//
// Seeds a fake history entry into localStorage + IndexedDB, opens the
// "合成历史" page, starts playback and reports DOM state + screenshots.
// Verifies the history page and replay path without launching the Electron GUI.
//
//   npx vite preview --port 4173 &
//   msedge --headless=new --remote-debugging-port=9223 --autoplay-policy=no-user-gesture-required about:blank &
//   node scripts/ui-smoke.mjs http://localhost:4173/ 9223 ./ui-shots
//
// The page has no preload bridge here (plain browser), so only the renderer
// layers are covered: IndexedDB read, page layout, playback progress.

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
  const r = await send('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true, userGesture,
  });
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
await sleep(2500);

const seed = await evaluate(`(async () => {
  const SR = 24000, SEC = 3;
  const total = SR * SEC;
  const buf = new ArrayBuffer(44 + total * 2);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + total * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i++) {
    const v = Math.sin(2 * Math.PI * 440 * i / SR) * 0.25 * Math.exp(-i / total * 2);
    dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, v * 32767)), true);
  }
  const blob = new Blob([buf], { type: 'audio/wav' });

  await new Promise((resolve, reject) => {
    const req = indexedDB.open('cosyvoice-studio', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('audio')) req.result.createObjectStore('audio'); };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('audio', 'readwrite');
      tx.objectStore('audio').put(blob, 'h_ui1');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  const now = Date.now();
  // Deterministic screenshots: the profile is reused between runs, so pin the
  // theme instead of inheriting whatever the previous run left behind.
  localStorage.setItem('cosy-studio-theme', 'light');
  localStorage.setItem('cosy-studio-history', JSON.stringify([
    { id: 'h_ui1', voiceId: 'ht', voiceName: '测试音色', hue: 28, art: 'bars',
      text: '这是一条用于验证合成历史页面的测试记录，包含播放、进度与导出。',
      chips: ['开心', '兴奋'], duration: 3, createdAt: now },
    { id: 'h_ui2', voiceId: 'ci', voiceName: '磁性女声', hue: 210, art: 'rings',
      text: '第二天的另一段合成记录。', chips: ['平静'], duration: 8, createdAt: now - 90000000 },
  ]));
  return 'seeded';
})()`);

await send('Page.reload');
await sleep(2500);

const navInfo = await evaluate(`(() => {
  const navs = [...document.querySelectorAll('.cs-nav-item')].map((b) => b.textContent.trim());
  const btn = [...document.querySelectorAll('.cs-nav-item')].find((b) => b.textContent.includes('合成历史'));
  if (btn) btn.click();
  return navs;
})()`, true);
await sleep(900);
const shotList = await shot('01-history-page.png');

const beforePlay = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  groups: [...document.querySelectorAll('.hist-group-head b')].map((b) => b.textContent),
  firstText: document.querySelector('.hist-text')?.textContent || '',
  hasEmptyState: !!document.querySelector('.hist-empty'),
  searchPlaceholder: document.querySelector('.hist-search input')?.placeholder || '',
}))()`);

// click the first cover -> starts playback
await evaluate(`(() => { document.querySelector('.hist-row .hist-cover').click(); return true; })()`, true);
await sleep(1200);
const playing = await evaluate(`(() => ({
  activeRows: document.querySelectorAll('.hist-row.active').length,
  timeLabel: document.querySelector('.hist-row.active .hist-time')?.textContent || '',
  barWidth: document.querySelector('.hist-row.active .hist-bar i')?.style.width || '',
  errorBanner: document.querySelector('.cs-hist-err')?.textContent || '',
}))()`);
const shotPlay = await shot('02-history-playing.png');

await sleep(2200);
const afterPlay = await evaluate(`(() => ({
  timeLabel: document.querySelector('.hist-row.active .hist-time')?.textContent || '',
  barWidth: document.querySelector('.hist-row.active .hist-bar i')?.style.width || '',
}))()`);

// drawer check
await evaluate(`(() => { document.querySelector('[aria-label="历史队列"]')?.click(); return true; })()`, true);
await sleep(600);
const drawer = await evaluate(`(() => ({
  open: !!document.querySelector('.cs-drawer.open'),
  items: document.querySelectorAll('.cs-drawer .cs-hitem').length,
}))()`);
const shotDrawer = await shot('03-history-drawer.png');

// close the drawer again so later shots show the page itself
await evaluate(`(() => { document.querySelector('.cs-drawer [aria-label="关闭"]')?.click(); return true; })()`, true);
await sleep(400);

// search filter
await evaluate(`(() => {
  const input = document.querySelector('.hist-search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '第二');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`, true);
await sleep(400);
const filtered = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  texts: [...document.querySelectorAll('.hist-text')].map((e) => e.textContent),
}))()`);

// ---- voice / range selects ----
const filterUi = await evaluate(`(() => {
  const sels = [...document.querySelectorAll('.hist-select select')];
  return {
    count: sels.length,
    current: sels.map((s) => s.options[s.selectedIndex]?.textContent || ''),
    voiceOptions: [...(sels[0]?.options || [])].map((o) => o.textContent),
  };
})()`);

const setSelect = (idx, value) => evaluate(`(() => {
  const sel = document.querySelectorAll('.hist-select select')[${idx}];
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, ${JSON.stringify(value)});
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return sel.value;
})()`, true);

// Index-based selects break as soon as a filter is conditional (the chip
// select only exists when the history actually carries chips), so address
// them by their aria-label instead.
const setSelectByLabel = (label, value) => evaluate(`(() => {
  const sel = document.querySelector('.hist-select select[aria-label=${JSON.stringify(label)}]');
  if (!sel) return null;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, ${JSON.stringify(value)});
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return sel.value;
})()`, true);

// clear search first so the voice filter is tested on its own
await evaluate(`(() => {
  const input = document.querySelector('.hist-search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`, true);
await sleep(300);

await setSelectByLabel('按音色筛选', 'ci');
await sleep(400);
const byVoice = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  texts: [...document.querySelectorAll('.hist-text')].map((e) => e.textContent),
  subFilter: document.querySelector('.hist-sub-filter')?.textContent || '',
}))()`);

await setSelectByLabel('按音色筛选', 'all');
await setSelectByLabel('按时间筛选', 'today');
await sleep(400);
const byRange = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  texts: [...document.querySelectorAll('.hist-text')].map((e) => e.textContent),
}))()`);
const shotFilters = await shot('05-history-filters.png');

// ---- chip (instruction) filter ----
await setSelectByLabel('按时间筛选', 'all');
const chipValue = await setSelectByLabel('按指令筛选', '平静');
await sleep(400);
const byChip = await evaluate(`(() => ({
  value: ${JSON.stringify(chipValue)},
  rows: document.querySelectorAll('.hist-row').length,
  texts: [...document.querySelectorAll('.hist-text')].map((e) => e.textContent),
}))()`);
await setSelectByLabel('按指令筛选', 'all');
await sleep(300);

// ---- transcript side-car (CSV/JSON menu) ----
// Let the browser actually write the download so the file can be inspected.
const DL_DIR = path.resolve(OUT_DIR, 'downloads');
fs.mkdirSync(DL_DIR, { recursive: true });
try {
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL_DIR, eventsEnabled: false });
} catch { /* older protocol: downloads still land in the default dir */ }

await evaluate(`(() => { document.querySelector('.hist-export-wrap .cs-ghost').click(); return true; })()`, true);
await sleep(300);
const menu = await evaluate(`(() => ({
  open: !!document.querySelector('.hist-menu'),
  items: [...document.querySelectorAll('.hist-menu button')].map((b) => b.textContent),
}))()`);
const shotMenu = await shot('07-history-export-menu.png');
await evaluate(`(() => { document.querySelectorAll('.hist-menu button')[0].click(); return true; })()`, true);
await sleep(900);
const csvExport = await evaluate(`(() => ({
  note: document.querySelector('.hist-note')?.textContent || '',
  menuStillOpen: !!document.querySelector('.hist-menu'),
}))()`);
const csvFiles = fs.readdirSync(DL_DIR).filter((f) => f.endsWith('.csv'));
const csvPreview = csvFiles.length ? (() => {
  const raw = fs.readFileSync(path.join(DL_DIR, csvFiles[0]));
  const text = raw.toString('utf8');
  return {
    file: csvFiles[0],
    bytes: raw.length,
    hasBom: raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf,
    header: text.replace(/^\ufeff/, '').split('\r\n')[0],
    rows: text.trim().split('\r\n').length - 1,
  };
})() : null;

// same menu, JSON branch
await evaluate(`(() => { document.querySelector('.hist-export-wrap .cs-ghost').click(); return true; })()`, true);
await sleep(250);
await evaluate(`(() => { document.querySelectorAll('.hist-menu button')[1].click(); return true; })()`, true);
await sleep(900);
const jsonFiles = fs.readdirSync(DL_DIR).filter((f) => f.endsWith('.json'));
const jsonPreview = jsonFiles.length ? (() => {
  const doc = JSON.parse(fs.readFileSync(path.join(DL_DIR, jsonFiles[0]), 'utf8'));
  return { file: jsonFiles[0], count: doc.count, keys: Object.keys(doc.items?.[0] || {}), firstText: doc.items?.[0]?.text };
})() : null;

// ---- batch WAV export (h_ui1 has audio, and "today" leaves it as the only row) ----
await setSelectByLabel('按时间筛选', 'today');
await sleep(300);

// ---- batch export (h_ui1 has audio, and after "today" it is the only row) ----
const exportLabel = await evaluate(`(() => document.querySelector('.hist-export')?.textContent || '')()`);
await evaluate(`(() => { document.querySelector('.hist-export').click(); return true; })()`, true);
await sleep(1800);
const exportResult = await evaluate(`(() => ({
  note: document.querySelector('.hist-note')?.textContent || '',
  label: document.querySelector('.hist-export')?.textContent || '',
}))()`);
const wavFiles = fs.readdirSync(DL_DIR).filter((f) => f.endsWith('.wav'));
const wavPreview = wavFiles.length ? (() => {
  const raw = fs.readFileSync(path.join(DL_DIR, wavFiles[0]));
  return { file: wavFiles[0], bytes: raw.length, riff: raw.toString('ascii', 0, 4), wave: raw.toString('ascii', 8, 12) };
})() : null;
const shotExport = await shot('06-history-export.png');

// reset filters so later steps see every row
await setSelectByLabel('按时间筛选', 'all');
await sleep(300);

// dark theme
await evaluate(`(() => { localStorage.setItem('cosy-studio-theme', 'dark'); return true; })()`);
await send('Page.reload');
await sleep(2200);
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.cs-nav-item')].find((b) => b.textContent.includes('合成历史'));
  btn?.click();
  return true;
})()`, true);
await sleep(700);
const shotDark = await shot('04-history-dark.png');

// ---- robustness: localStorage is user-writable, so history must survive junk ----
// A row without `chips` used to throw inside the render and blank the whole page.
await evaluate(`(() => {
  localStorage.setItem('cosy-studio-history', JSON.stringify([
    { id: 'h_bad1', text: '缺少 chips 的旧记录', createdAt: Date.now(), voiceName: '残留音色' },
    null,
    42,
    { id: 'h_bad2' },
    { id: 'h_good', text: '唯一合法记录', chips: ['平静'], duration: 5, createdAt: Date.now(), hue: 'abc', art: 'nope' },
  ]));
  return true;
})()`);
await send('Page.reload');
await sleep(2200);
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.cs-nav-item')].find((b) => b.textContent.includes('合成历史'));
  btn?.click();
  return true;
})()`, true);
await sleep(700);
const afterCorrupt = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  texts: [...document.querySelectorAll('.hist-text')].map((e) => e.textContent),
  pageAlive: !!document.querySelector('.hist-wrap'),
  stored: JSON.parse(localStorage.getItem('cosy-studio-history') || '[]').length,
}))()`);
const shotCorrupt = await shot('09-history-corrupt-storage.png');

const report = { navInfo, beforePlay, playing, afterPlay, drawer, filtered, filterUi, byVoice, byRange, byChip, menu, csvExport, csvPreview, jsonPreview, wavPreview, exportLabel, exportResult, afterCorrupt, shots: [shotList, shotPlay, shotDrawer, shotFilters, shotMenu, shotExport, shotDark, shotCorrupt], seed };
console.log(JSON.stringify(report, null, 2));
ws.close();
