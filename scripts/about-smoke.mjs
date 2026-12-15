// App-details page smoke test over CDP.
//
//   npx vite preview --port 4174 &
//   msedge --headless=new --remote-debugging-port=9226 about:blank &
//   node scripts/about-smoke.mjs http://localhost:4174/ 9226 ./ui-shots
//
// The page must tell the truth with no Electron bridge (this is also how it
// renders in a browser preview): package version injected by Vite, the Chromium
// version from the UA, and no empty rows where main would have filled paths.
// It also checks the one-radius rule on the new surfaces and that the two-column
// grid collapses to one column on a narrow window.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4174/';
const PORT = process.argv[3] || '9226';
const OUT_DIR = process.argv[4] || path.resolve('ui-shots');
fs.mkdirSync(OUT_DIR, { recursive: true });

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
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
const send = (method, params = {}) => {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
};
async function evaluate(expression, userGesture = false) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(data, 'base64'));
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(2400);
await evaluate(`(() => { const st = window.__cosy.getState(); if (st.theme === 'dark') st.toggleTheme(); st.setView('settings'); return true; })()`, true);
await sleep(500);
await evaluate(`(() => { const b = [...document.querySelectorAll('.st-tab')].find((x) => x.textContent.trim() === '详情'); b?.click(); return !!b; })()`, true);
await sleep(800);

const view = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const rows = [...document.querySelectorAll('.about-row')].map((r) => ({
    k: (r.querySelector('.about-k')?.textContent || '').trim(),
    v: (r.querySelector('.about-v')?.textContent || '').trim(),
  }));
  const radius = (s) => { const el = q(s); return el ? getComputedStyle(el).borderRadius.split(' ')[0] : ''; };
  return {
    title: (q('.about-title')?.textContent || '').trim(),
    ver: (q('.about-ver')?.textContent || '').trim(),
    cards: [...document.querySelectorAll('.about-card-head b')].map((b) => b.textContent.trim()),
    rows,
    links: document.querySelectorAll('.about-link').length,
    radii: {
      hero: radius('.about-hero'), card: radius('.about-card'),
      ver: radius('.about-ver'), link: radius('.about-link'),
    },
    overflowX: (() => { const m = q('.cs-main'); return m ? m.scrollWidth - m.clientWidth : -1; })(),
    pageBottom: q('.about-foot')?.getBoundingClientRect().bottom || 0,
  };
})()`);

const problems = [];
if (!view.title.startsWith('CosyVoice Studio')) problems.push('hero title missing: ' + view.title);
if (!view.ver.includes(pkg.version)) problems.push(`hero shows ${view.ver}, package.json is ${pkg.version}`);
if (view.cards.length !== 4) problems.push('expected 4 detail cards, got ' + view.cards.length);
for (const key of ['应用版本', '开发者', '许可证', '服务地址', 'CosyVoice3']) {
  if (!view.rows.some((r) => r.k === key)) problems.push('missing detail row: ' + key);
}
for (const r of view.rows) if (!r.v) problems.push('row has no value: ' + r.k);
if (view.links < 6) problems.push('expected the credit/action links, got ' + view.links);
for (const [k, v] of Object.entries(view.radii)) if (v !== '28px') problems.push(`${k} is ${v || 'missing'}, every surface must be 28px`);
if (view.overflowX > 0) problems.push('page scrolls horizontally by ' + view.overflowX + 'px');
if (view.pageBottom < 600) problems.push('page looks collapsed: bottom at ' + view.pageBottom);

await shot('42-about.png');

// narrow window: the 2x2 grid must collapse to a single column
await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 940, deviceScaleFactor: 1, mobile: false });
await sleep(500);
const narrow = await evaluate(`(() => {
  const g = document.querySelector('.about-grid');
  const cols = getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean);
  const m = document.querySelector('.cs-main');
  return { cols: cols.length, overflowX: m.scrollWidth - m.clientWidth, rowCols: getComputedStyle(document.querySelector('.about-row')).gridTemplateColumns };
})()`);
if (narrow.cols !== 1) problems.push('narrow grid kept ' + narrow.cols + ' columns');
if (narrow.overflowX > 0) problems.push('narrow page scrolls horizontally by ' + narrow.overflowX + 'px');
await shot('44-about-narrow.png');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
await sleep(400);

// LAN listening: with the server bound to 0.0.0.0 the page must publish the
// interface address, not the loopback one the renderer itself uses.
await evaluate(`(() => {
  // getState() is a data snapshot without the store API, so call setState on
  // the hook itself.
  window.__cosy.setState({ serviceConfig: {
    tts_enabled: true, listen: 'lan', port: 51701, configured_port: 51701, restart_required: null,
    urls: { local: 'http://127.0.0.1:51701', lan: 'http://192.168.1.20:51701', lan_ip: '192.168.1.20' },
    auth_enabled: false, api_key_set: false, default_voice_id: '',
    gen_defaults: { stream: true, speed: 1, top_k: 25, flow_steps: 10, max_ratio: 20, min_ratio: 1.5, sent_min_len: 8, text_frontend: true },
  } });
  return true;
})()`, true);
await sleep(600);
const lan = await evaluate(`(() => {
  const row = [...document.querySelectorAll('.about-row')].find((r) => (r.querySelector('.about-k')?.textContent || '').trim() === '服务地址');
  return {
    // the chip sits inside the same cell, so read only the leading text node
    value: (row?.querySelector('.about-v')?.childNodes[0]?.textContent || '').trim(),
    chip: !!row?.querySelector('.about-mini'),
    docs: [...row.querySelectorAll('.about-link')].some((b) => b.textContent.includes('文档')),
    note: [...document.querySelectorAll('.about-note')].map((n) => n.textContent.trim()).find((t) => t.includes('局域网')) || '',
  };
})()`);
if (lan.value !== 'http://192.168.1.20:51701') problems.push('LAN mode still shows ' + lan.value);
if (!lan.chip) problems.push('LAN mode has no 局域网 chip next to the address');
if (!lan.docs) problems.push('LAN mode lost the docs link');
if (!lan.note.includes('127.0.0.1:51701')) problems.push('LAN note does not mention the loopback fallback: ' + lan.note);
await shot('45-about-lan.png');

// back to loopback for the remaining checks
await evaluate(`(() => { window.__cosy.setState({ serviceConfig: null }); return true; })()`, true);
await sleep(500);

// dark sweep
await evaluate(`(() => { const st = window.__cosy.getState(); if (st.theme !== 'dark') st.toggleTheme(); document.querySelector('.cs-main').scrollTop = 0; return true; })()`, true);
await sleep(700);
const dark = await evaluate(`(() => ({
  bodyBg: getComputedStyle(document.querySelector('#app')).backgroundColor,
  cardBg: getComputedStyle(document.querySelector('.about-card')).backgroundColor,
  title: getComputedStyle(document.querySelector('.about-title')).color,
}))()`);
if (dark.bodyBg === 'rgb(255, 255, 255)') problems.push('dark theme kept the white page');
if (dark.cardBg === 'rgb(255, 255, 255)') problems.push('dark theme kept the white card');
await shot('43-about-dark.png');

console.log(JSON.stringify({ problems, view, narrow, lan, dark }, null, 2));
ws.close();
if (problems.length) process.exit(1);
