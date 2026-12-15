// Shape audit — enforces the one-radius rule across every page over CDP.
//
//   npx vite preview --port 4174 &
//   msedge --headless=new --remote-debugging-port=9226 about:blank &
//   node scripts/shape-audit.mjs http://localhost:4174/ 9226
//
// The app draws exactly one corner: 28px, the dialog corner, on fields,
// cards, chips, banners, sheets, tiles and buttons alike. Anything shorter
// than 56px clamps to a pill on its own, so the number never changes - the
// element's size does. This script walks all six views, reads the four
// computed corners of every element and fails on anything that is not 28px,
// so a new component cannot quietly invent a second step.
//
// The only corners allowed off that number are listed in EXEMPT, each with
// the reason it exists: the edge-mounted drawer, the stop glyph inside the
// round send button, two ornament circles too large to clamp, and the
// xiaomi-logo icon tiles on the proportional --shape-squircle (38%) token.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4174/';
const PORT = process.argv[3] || '9226';
const REPORT = process.argv[4] || '';

const ALLOWED = new Set(['28px']);
const RADIUS = '28px';

// anchors: named components that must still be on the one radius, so the rule
// is answered by components (a text field, a card, a chip) rather than by
// counting distinct numbers.
const ANCHORS = {
  square: [['.cs-banner', RADIUS], ['.cs-card', RADIUS], ['.cs-gpu', RADIUS], ['.cs-cover', RADIUS]],
  synth: [['.synth-card', RADIUS], ['.synth-textarea', RADIUS], ['.synth-tone .cs-tonal', RADIUS], ['.synth-current', RADIUS], ['.synth-head .cs-primary', RADIUS]],
  service: [['.st-tabs', RADIUS], ['.st-tab', RADIUS], ['.st-service-card', RADIUS]],
  history: [['.hist-list', RADIUS], ['.hist-select', RADIUS]],
  settings: [['.set-card', RADIUS]],
  clone: [['.clone-card', RADIUS], ['.clone-drop', RADIUS]],
  about: [['.about-hero', RADIUS], ['.about-card', RADIUS], ['.about-ver', RADIUS], ['.about-link', RADIUS]],
};

// deliberate exceptions, with the reason they exist
const EXEMPT = [
  // the side drawer only rounds the edge that faces the page
  { sel: '.cs-drawer', why: 'side sheet: 28 0 0 28' },
  // the stop square inside the round send button is a glyph, not a surface
  { sel: '.sq', why: 'stop glyph' },
  // ornament circles larger than 56px would clamp to squircles at 28px
  { sel: '.cs-bn-art i', why: 'ornament circle' },
  { sel: '.hist-empty-art', why: '72px ornament circle' },
  // xiaomi-logo rounded squares on the --shape-squircle (38%) token: a fixed
  // 28px reads as a near-circle on the 58px short-window rail tile and as a
  // full circle on 32-40px icon badges. Proportional so one silhouette at
  // every size; the audit cannot pin them to a px value by design.
  { sel: '.cs-nav-ind', why: 'rail tile squircle 38%' },
  { sel: '.cs-nav-mark', why: 'sliding rail tile squircle 38%' },
  { sel: '.cs-nav-trail', why: 'sliding rail glow squircle 38%' },
  { sel: '.cs-bn-icon', why: 'banner icon squircle 38%' },
  { sel: '.synth-card-icon', why: 'card head icon squircle 38%' },
  { sel: '.st-tile-icon', why: 'service tile icon squircle 38%' },
  { sel: '.set-block-icon', why: 'block head icon squircle 38%' },
  { sel: '.set-mode-icon', why: 'mode row icon squircle 38%' },
  { sel: '.about-card-icon', why: 'about card icon squircle 38%' },
];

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

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(2600);

const VIEWS = ['square', 'synth', 'service', 'clone', 'history', 'downloads', 'settings', 'about'];
const report = {};
const problems = [];

for (const view of VIEWS) {
  if (view === 'service') {
    await evaluate(`window.__cosy.getState().setView('synth'); null`, true);
    await sleep(450);
    await evaluate(`document.querySelector('[data-service-entry]')?.click(); null`, true);
  } else if (view === 'about') {
    await evaluate(`window.__cosy.getState().setView('settings'); null`, true);
    await sleep(450);
    await evaluate(`[...document.querySelectorAll('.st-tab')].find((b) => b.textContent.trim() === '详情')?.click(); null`, true);
  } else {
    await evaluate(`window.__cosy.getState().setView('${view}'); null`, true);
  }
  await sleep(450);
  const rows = await evaluate(`(() => {
    const prettify = (el) => {
      const cls = typeof el.className === 'string' ? el.className.trim().split(' ').filter(Boolean) : [];
      const tag = el.tagName.toLowerCase();
      if (cls.length) return '.' + cls.slice(0, 2).join('.');
      const p = el.parentElement;
      const pcls = p && typeof p.className === 'string' ? p.className.trim().split(' ').filter(Boolean) : [];
      return (pcls.length ? '.' + pcls[0] + ' ' : '') + tag;
    };
    const out = [];
    document.querySelectorAll('#app *').forEach((el) => {
      const cs = getComputedStyle(el);
      const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
      if (corners.every((v) => v === '0px')) return;
      out.push({ el: prettify(el), corners, text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24) });
    });
    return out;
  })()`);

  const distinct = new Map();
  for (const r of rows) {
    const key = r.corners.join(' ');
    distinct.set(key, (distinct.get(key) || 0) + 1);
  }
  report[view] = { distinct: [...distinct.entries()].sort((a, b) => b[1] - a[1]), outliers: [] };

  for (const r of rows) {
    if (EXEMPT.some((e) => r.el.startsWith(e.sel))) continue;
    const uniq = [...new Set(r.corners)];
    if (uniq.length > 1) {
      report[view].outliers.push({ el: r.el, corners: r.corners, why: 'mixed corners' });
      continue;
    }
    for (const v of uniq) {
      if (!ALLOWED.has(v)) report[view].outliers.push({ el: r.el, corners: r.corners, why: 'off-scale: ' + v + ' (' + r.text + ')' });
    }
  }
  for (const o of report[view].outliers) problems.push(`${view} ${o.el} -> ${o.corners.join(' ')} ${o.why}`);

  // anchors: a named control must still sit on the one radius
  for (const [sel, want] of ANCHORS[view] || []) {
    const got = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      return el ? getComputedStyle(el).borderRadius : '';
    })()`);
    if (!got) continue; // element absent in this build: nothing to police
    const first = got.split(' ')[0];
    if (first !== want) problems.push(`${view} ${sel} is ${first} but every surface must be ${want}`);
  }
}

console.log(JSON.stringify(report, null, 2));

if (problems.length) {
  console.error('\nshape: ' + problems.length + ' element(s) off the one radius (' + [...ALLOWED].join(' / ') + ')');
  for (const p of problems.slice(0, 20)) console.error('  ' + p);
  console.error('  exempt: ' + EXEMPT.map((e) => e.sel).join(' / ') + '  (reasons in styles.css, "shape" block)');
} else {
  const all = new Set();
  for (const v of Object.values(report)) for (const [key] of v.distinct) all.add(key);
  console.log('\nshape: clean — ' + [...all].join(' / '));
}

if (REPORT) {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
}

ws.close();
process.exit(problems.length ? 1 : 0);
