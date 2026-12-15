// First-run setup wizard smoke test over CDP.
//
//   npx vite preview --port 4174 &
//   msedge --headless=new --remote-debugging-port=9226 about:blank &
//   node scripts/setup-smoke.mjs http://localhost:4174/ 9226 ./ui-shots
//
// There is no Electron bridge in a browser preview, so the script injects a
// stub `window.studio.dl` before the app boots. That is the only way to reach
// the wizard's three states (choose / downloading / done) without a 5 GB
// download; the stub also lets us push a progress event on demand.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4174/';
const PORT = process.argv[3] || '9226';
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
const send = (method, params = {}) => {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
};
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STUB = `
(() => {
  const GB = 1024 ** 3;
  let progressCb = null;
  let finish = null;
  window.__prog = (p) => progressCb && progressCb(p);
  // start() must not resolve until the test says so, otherwise the wizard races
  // straight from "downloading" to "done" and there is nothing to screenshot
  window.__finish = () => { const f = finish; finish = null; if (f) f(); };
  window.studio = {
    serverUrl: async () => 'http://127.0.0.1:51701',
    server: {
      state: async () => ({ running: true, pid: 1, port: 51701, phase: 'ready', startedAt: Date.now(), hint: '', attempt: 1, elapsedMs: 0 }),
      start: async () => ({ ok: true, running: true }),
      stop: async () => ({ ok: true, running: false }),
      restart: async () => ({ ok: true, running: true, elapsedMs: 10 }),
      onState: () => {},
    },
    app: {
      relaunch: async () => {}, showWindow: async () => {},
      info: async () => ({ name: 'CosyVoice Studio', version: '0.3.55', packaged: false, electron: '33', chrome: '130', node: '20', v8: '13', platform: 'win32', arch: 'x64', osVersion: '10.0', userData: '', logs: '', exec: '' }),
      openFolder: async () => ({ ok: true }), openExternal: async () => ({ ok: true }),
    },
    win: {
      minimize() {}, maximize() {}, close() {},
      closePrefs: async () => ({ action: 'minimize', asked: false }),
      setCloseAction: async (action) => ({ action, asked: true }),
      answerCloseAsk: async (action) => ({ action: action === 'quit' ? 'quit' : 'minimize', asked: true }),
      onCloseAsk: () => () => {}, onMaximized() {},
    },
    backend: {
      status: async () => ({ installed: true, dir: '', envKind: 'cpu', envDir: '', gpuInstalled: false, cpuInstalled: true, cpuBundled: true, gpuCompatible: true, cpuCompatible: true, autoLoad: true }),
      install: async () => ({ ok: true, message: '' }), uninstall: async () => ({ ok: true, message: '' }),
      pickArchive: async () => ({ picked: false }), onInstallProgress: () => {},
      diagnostics: async () => ({}), openLog: async () => ({ ok: true, message: '' }),
    },
    models: { install: async () => ({ ok: true, message: '' }), status: async () => ({ found: false, dir: '' }) },
    media: { saveAudio: async () => ({ ok: true }), readAudio: async () => null, deleteAudio: async () => ({ ok: true }), clearAudio: async () => ({ ok: true }), exportBatch: async () => ({ ok: 0, failed: 0, canceled: true }) },
    dl: {
      plan: async () => ({ ok: true, files: 18, lite: 5.05 * GB, full: 9.08 * GB, ov: 2.66 * GB }),
      start: () => new Promise((res) => { finish = () => res({ ok: true, message: '下载完成' }); }),
      pause: async () => ({ ok: true }),
      cancel: async () => ({ ok: true }),
      status: async () => ({ running: false, last: null, plan: { files: 18, lite: 5.05 * GB, full: 9.08 * GB, ov: 2.66 * GB }, modelInstalled: false, modelDir: 'C:/models' }),
      onProgress: (cb) => { progressCb = cb; },
    },
    gpu: async () => ({ name: 'NVIDIA GeForce RTX 4070', cuda: true, vramMb: 12282 }),
    disk: async () => ({ ok: true, free: 120 * GB, total: 1000 * GB }),
  };
})();
`;

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(1800);

const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
};

// ---- state 1: intro ----
const intro = await evaluate(`(() => {
  const card = document.querySelector('.setup-card');
  if (!card) return null;
  const cs = getComputedStyle(card);
  const opts = [...document.querySelectorAll('.setup-opt')].map(o => o.textContent.trim());
  const rows = [...document.querySelectorAll('.setup-row')].map(r => r.textContent.trim());
  const r = card.getBoundingClientRect();
  return {
    w: Math.round(r.width), h: Math.round(r.height),
    radius: cs.borderRadius, bg: cs.backgroundColor,
    opts, rows,
    btn: document.querySelector('.btn-primary')?.textContent.trim(),
    overflow: card.scrollHeight - card.clientHeight,
    gpuChecked: document.querySelector('.setup-check input')?.checked ?? null,
  };
})()`);
check('wizard opens without weights', !!intro);
if (intro) {
  check('radius is the one radius (28px)', intro.radius === '28px', intro.radius);
  check('card is a pane surface', /^rgb\(246, 246, 246\)$/.test(intro.bg), intro.bg);
  check('three size options rendered', intro.opts.length === 3, intro.opts.join(' | '));
  check('OpenVINO tier is smallest', /OpenVINO2\.7 GB/.test(intro.opts[0] || ''), intro.opts[0] || '');
  check('sizes come from the plan', intro.opts.join(' ').includes('5.0 GB') && intro.opts.join(' ').includes('9.1 GB'), intro.opts.join(' '));
  check('hardware rows present', intro.rows.some((r) => r.includes('RTX 4070')) && intro.rows.some((r) => r.includes('剩余空间')), intro.rows.join(' / '));
  check('GPU package offered on an NVIDIA box', intro.gpuChecked === true);
  check('no vertical overflow at 1280x820', intro.overflow <= 1, String(intro.overflow));
  check('card is not wider than 640', intro.w < 640, String(intro.w));
}
await shot('setup-1-intro.png');

// ---- state 2: downloading ----
// drop the GPU add-on so this run exercises the plain model path
await evaluate(`(() => {
  const cb = document.querySelector('.setup-check input');
  if (cb && cb.checked) cb.click();
  document.querySelector('.btn-primary').click();
  return true;
})()`);
await sleep(300);
await evaluate(`(() => {
  window.__prog({ job:'models', phase:'download', percent: 42.3, doneBytes: 2.14*1024**3, totalBytes: 5.05*1024**3,
    speed: 38.2*1024**2, etaSec: 95, file: 'llm.rl.pt', fileIndex: 11, fileCount: 13 });
  return true;
})()`);
await sleep(300);
const down = await evaluate(`(() => {
  const card = document.querySelector('.setup-card');
  const bar = document.querySelector('.setup-bar i');
  const meta = document.querySelector('.setup-bar-meta');
  return card ? {
    hasBar: !!bar, width: bar ? bar.style.width : '',
    meta: meta ? meta.textContent.replace(/\\s+/g, ' ').trim() : '',
    file: document.querySelector('.setup-bar-file')?.textContent.trim() || '',
    h2: document.querySelector('.setup-head h2')?.textContent.trim() || '',
  } : null;
})()`);
check('progress bar appears', !!down?.hasBar);
if (down) {
  check('bar width follows percent', down.width.startsWith('42.3'), down.width);
  check('meta shows percent/size/speed/eta', /42\.3%/.test(down.meta) && /MB\/s/.test(down.meta) && /剩余/.test(down.meta), down.meta);
  check('current file is named', down.file.includes('llm.rl.pt'), down.file);
}
await shot('setup-2-downloading.png');

// ---- state 3: done ----
await evaluate(`(() => {
  window.__prog({ job:'models', phase:'done', percent: 100, doneBytes: 5.05*1024**3, totalBytes: 5.05*1024**3, speed: 0, etaSec: 0, file: '', fileIndex: 13, fileCount: 13 });
  window.__finish();
  return true;
})()`);
await sleep(300);
const done = await evaluate(`(() => {
  const h2 = document.querySelector('.setup-head h2')?.textContent.trim() || '';
  const badge = document.querySelector('.setup-badge')?.textContent.trim() || '';
  return { h2, badge, hasEnter: !!document.querySelector('.btn-primary') };
})()`);
check('done state reached', done.h2.includes('开始用'), done.h2);
check('done badge present', done.badge === '完成', done.badge);
await shot('setup-3-done.png');

// ---- narrow window ----
await send('Emulation.setDeviceMetricsOverride', { width: 520, height: 760, deviceScaleFactor: 1, mobile: false });
await evaluate(`(() => {
  const card = document.querySelector('.setup-card');
  if (card) { /* force intro layout for the narrow check */ }
  return true;
})()`);
await sleep(250);
const narrow = await evaluate(`(() => {
  const card = document.querySelector('.setup-card');
  if (!card) return null;
  const cols = getComputedStyle(document.querySelector('.setup-opts') || card).gridTemplateColumns;
  return { w: Math.round(card.getBoundingClientRect().width), cols, vw: innerWidth };
})()`);
check('narrow window keeps the card inside the viewport', narrow && narrow.w <= narrow.vw - 24, narrow ? `${narrow.w}/${narrow.vw}` : 'no card');
await shot('setup-4-narrow.png');

const NARROW_DONE = results.length;
const failedNarrow = () => results.slice(NARROW_DONE).filter((r) => !r.ok);

// ---- fresh-install scenario: no env anywhere -------------------------------
// The stub above describes a legacy install (cpuBundled: true). A 0.3.62+ box
// has neither env-gpu nor env-cpu, so the wizard must pull an env archive
// BEFORE the weights — the backend cannot even boot model-less without it.
await send('Page.navigate', { url: 'about:blank' });
await sleep(300);
const STUB_FRESH = STUB
  .replace('cpuInstalled: true, cpuBundled: true', 'cpuInstalled: false, cpuBundled: false, cpuDownloaded: false')
  .replace('cuda: true', 'cuda: false')
  .replace("gpu: async () => ({ name: 'NVIDIA GeForce RTX 4070', cuda: false, vramMb: 12282 })",
           "gpu: async () => ({ name: 'Intel(R) Arc(TM) Graphics', cuda: false, vramMb: 0 })")
  .replace(
    "start: () => new Promise((res) => { finish = () => res({ ok: true, message: '下载完成' }); })",
    "start: (job) => { window.__jobs.push(job); return new Promise((res) => { finish = () => res({ ok: true, message: '下载完成' }); }); }",
  )
  .replace('window.__prog = (p) => progressCb && progressCb(p);', 'window.__jobs = [];\n  window.__prog = (p) => progressCb && progressCb(p);');
await send('Page.addScriptToEvaluateOnNewDocument', { source: STUB_FRESH });
await send('Page.navigate', { url: PAGE_URL });
await sleep(1800);

const freshIntro = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.setup-row')].map(r => r.textContent.trim());
  return {
    rows,
    gpuCheck: !!document.querySelector('.setup-check'),
    variant: document.querySelector('.setup-opt.on')?.textContent.trim() || '',
  };
})()`);
check('fresh box: env row says download needed',
  freshIntro.rows.some((r) => r.includes('待下载 CPU 环境包')), freshIntro.rows.join(' / '));
check('fresh box: no GPU checkbox without CUDA', !freshIntro.gpuCheck);
check('fresh box: OpenVINO tier auto-picked', freshIntro.variant.startsWith('OpenVINO'), freshIntro.variant);
await shot('setup-5-fresh-intro.png');

await evaluate(`(() => { document.querySelector('.btn-primary').click(); return true; })()`);
await sleep(400);
const jobs = await evaluate(`window.__jobs`);
check('fresh box: env-cpu download starts before models', jobs && jobs[0] === 'env-cpu', JSON.stringify(jobs));
await evaluate(`(() => { window.__prog({ job:'env-cpu', phase:'download', percent: 10, doneBytes: 21*1024**2, totalBytes: 210*1024**2, speed: 12*1024**2, etaSec: 16, file: 'CosyVoice_Env_CPU.7z', fileIndex: 1, fileCount: 1 }); return true; })()`);
await sleep(250);
const freshDown = await evaluate(`(() => {
  return {
    badge: document.querySelector('.setup-badge')?.textContent.trim() || '',
    h2: document.querySelector('.setup-head h2')?.textContent.trim() || '',
  };
})()`);
check('fresh box: env phase labeled', freshDown.badge === '推理环境' && freshDown.h2.includes('推理环境'), `${freshDown.badge} / ${freshDown.h2}`);
await shot('setup-6-fresh-env.png');
// land the env, then the model — wizard should reach done with both rows
await evaluate(`(() => { window.__prog({ job:'env-cpu', phase:'done', percent: 100, doneBytes: 210*1024**2, totalBytes: 210*1024**2, speed: 0, etaSec: 0, file: '', fileIndex: 1, fileCount: 1 }); window.__finish(); return true; })()`);
await sleep(400);
await evaluate(`(() => { window.__prog({ job:'ov', phase:'done', percent: 100, doneBytes: 2.66*1024**3, totalBytes: 2.66*1024**3, speed: 0, etaSec: 0, file: '', fileIndex: 1, fileCount: 1 }); window.__finish(); return true; })()`);
await sleep(400);
const freshDone = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.setup-row')].map(r => r.textContent.trim());
  return { rows, h2: document.querySelector('.setup-head h2')?.textContent.trim() || '' };
})()`);
check('fresh box: done shows env + model rows',
  freshDone.h2.includes('开始用') && freshDone.rows.some((r) => r.includes('CPU 环境包已安装')) && freshDone.rows.some((r) => r.includes('OpenVINO 模型已安装')),
  JSON.stringify(freshDone));
await shot('setup-7-fresh-done.png');

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
ws.close();
