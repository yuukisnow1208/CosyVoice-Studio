// Project workbench smoke test over CDP (Edge/Chrome headless).
//
//   npx vite preview --port 4185 &
//   msedge --headless=new --remote-debugging-port=9235 about:blank &
//   node scripts/project-smoke.mjs http://localhost:4185/ 9235 ./ui-shots
//
// Boots the built renderer with a fake preload bridge and a 3-chapter / 36-segment
// project, then checks the three-column workbench, lock protection, take switch,
// blind compare, export labels, delete guard, light/dark 1280×800 layout and the
// synth/clone/train fit-to-window pages.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4185/';
const PORT = process.argv[3] || '9235';
const OUT_DIR = process.argv[4] || path.resolve('ui-shots');
fs.mkdirSync(OUT_DIR, { recursive: true });

const list = await (await fetch(`http://localhost:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
if (!target) throw new Error('no page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let nextId = 0;
const pending = new Map();
const pageErrors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    pageErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
    return;
  }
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || '') + (pageErrors.length ? ' | pageErrors: ' + pageErrors.join(' || ') : ''));
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

const problems = [];
const check = (ok, label, extra = '') => {
  if (!ok) problems.push(label + (extra ? ': ' + extra : ''));
};

const BRIDGE_SOURCE = `(() => {
  const now = Date.now();
  function makeWav(rate, sec, freq) {
    const total = Math.round(rate * sec);
    const buf = new ArrayBuffer(44 + total * 2);
    const dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + total * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, total * 2, true);
    for (let i = 0; i < total; i++) {
      const v = Math.sin(2 * Math.PI * freq * i / rate) * 0.3;
      dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(v * 32767))), true);
    }
    return new Uint8Array(buf);
  }
  const wavA = makeWav(24000, 0.6, 440);
  const wavB = makeWav(48000, 0.5, 660);
  const snapshot = (seed) => ({
    version: 1, kind: 'tts', engine: 'local', localEngine: 'cosyvoice', variant: 'torch',
    voiceId: 'v1', params: { speed: 1, topK: 25 }, providerParams: {}, seed,
    fixedSentenceSeed: true, text: { originalHash: 'h', normalizedHash: 'h', ignoredTags: [] },
    expression: { chips: [], customInstruct: '' }, appVersion: '0.11.0', adapterVersion: 'smoke', generatedAt: now,
  });
  const take = (id, seed, audioFile, rateMs) => ({
    id, audioFile, audioHash: 'hash-' + id, durationMs: rateMs, sampleRate: 24000,
    timeline: [{ text: '第 1 句。', startMs: 0, endMs: rateMs }],
    sourceHash: 'old-' + seed, ignoredTags: [], snapshot: snapshot(seed), createdAt: now,
  });
  const longText = Array.from({ length: 42 }, (_, i) => '这是用于验证内部滚动与文本编辑的第 ' + (i + 1) + ' 行长文本。').join('\\n');
  const chapters = [0, 1, 2].map((ci) => ({
    id: 'ch_' + (ci + 1),
    title: '第 ' + (ci + 1) + ' 章 · 测试章节',
    order: ci,
    segments: Array.from({ length: 12 }, (_, si) => {
      const n = ci * 12 + si + 1;
      const id = 'sg_' + (ci + 1) + '_' + (si + 1);
      const locked = id === 'sg_2_1';
      const first = id === 'sg_1_1';
      const ticks = first
        ? [take('t_a', 42, 'audio/t_a.wav', 1200), take('t_b', 77, 'audio/t_b.wav', 1000)]
        : locked
          ? [take('t_lock', 11, 'audio/t_lock.wav', 900)]
          : [];
      return {
        id,
        roleId: 'role_' + ((n % 3) + 1),
        text: first ? longText : '第 ' + n + ' 段测试台词，用于验证项目工作台的多章节列表与右侧参数面板。',
        locked,
        pauseBeforeMs: first ? 120 : 0,
        pauseAfterMs: first ? 180 : 0,
        activeTakeId: first ? 't_b' : locked ? 't_lock' : '',
        takes: ticks,
        state: 'idle',
        stateMessage: '',
      };
    }),
  }));
  const project = {
    schemaVersion: 1, id: 'p_smoke', title: '测试项目 · 长剧本',
    createdAt: now, updatedAt: now, outputSampleRate: 24000,
    defaultSnapshot: {
      version: 1, kind: 'tts', engine: 'local', localEngine: 'cosyvoice', voiceId: 'v1',
      params: { speed: 1, topK: 25 }, providerParams: {}, seed: null,
      fixedSentenceSeed: true, expression: { chips: [], customInstruct: '' },
    },
    chapters,
  };
  const audio = { t_a: wavA, t_b: wavB, t_lock: wavA };
  const store = { [project.id]: JSON.parse(JSON.stringify(project)) };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const ok = (extra) => Object.assign({ ok: true }, extra);
  window.studio = {
    app: { info: async () => ({ version: '0.11.0' }), setLang: () => {} },
    win: {
      onMaximized: () => {}, onCloseAsk: () => {}, answerCloseAsk: () => {},
      minimize: () => {}, maximize: () => {}, close: () => {}, isMaximized: async () => false,
    },
    server: { state: async () => ({ running: false, phase: 'stopped' }), onState: () => {} },
    backend: { onInstallProgress: () => {}, status: async () => ({ gpuInstalled: false, cpuInstalled: false }), openLog: () => {} },
    projects: {
      list: async () => ok({ projects: [{
        id: project.id, title: store[project.id].title, createdAt: now, updatedAt: store[project.id].updatedAt,
        chapters: 3, segments: 36, generated: 3, locked: 1, interrupted: 0, durationMs: 36000,
      }] }),
      read: async (id) => ok({ project: clone(store[id]) }),
      save: async (id, p) => { store[id] = clone(p); return ok({ project: clone(p) }); },
      create: async (input) => {
        const p = Object.assign({ schemaVersion: 1, id: 'p_new', createdAt: now, updatedAt: now, chapters: [] }, input);
        store[p.id] = clone(p);
        return ok({ project: clone(p) });
      },
      delete: async (id, title) => ok({ trashName: id + '-trash' }),
      layout: async () => ok({ layout: {
        subtitleLevel: 'segment', hasAlignment: false, outputSampleRate: 24000, totalMs: 36000,
        totalSamples: 864000, segments: 36, skipped: [],
        resampledTakes: [{ takeId: 't_b', from: 48000, to: 24000 }],
      } }),
      exportWav: async () => ok({ path: 'E:\\\\tmp\\\\smoke.wav', bytes: 4096 }),
      exportSrt: async () => ok({ path: 'E:\\\\tmp\\\\smoke.srt', cues: 36 }),
      exportVtt: async () => ok({ path: 'E:\\\\tmp\\\\smoke.vtt', cues: 36 }),
      exportJson: async () => ok({ path: 'E:\\\\tmp\\\\smoke.json' }),
      exportPackage: async () => ok({ path: 'E:\\\\tmp\\\\smoke.cvproj', files: 37 }),
      importPackage: async () => ({ ok: false, canceled: true }),
      readAudio: async (id, takeId) => ok({ data: audio[takeId] || null }),
    },
  };
})();`;

await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: BRIDGE_SOURCE });
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(2600);

const BOOT_STATE = `(() => {
  const st = window.__cosy.getState();
  if (st.theme === 'dark') st.toggleTheme();
  window.__cosy.setState({
    voices: [{ id: 'v1', name: '温柔女声', tags: ['中文'], cat: 'hot', hue: 24, art: 'bars', duration: 6, favorite: false, source: 'preset', engine: 'cosyvoice' }],
    currentVoiceId: 'v1',
    localEngine: 'cosyvoice',
    localEngines: [{
      id: 'cosyvoice', name: 'CosyVoice3', short: 'CosyVoice3', description: '', license: '', sample_rate: 24000,
      languages: ['zh'], variants: ['torch'], builtin: true, capabilities: {}, installed: true, needs_env: false,
      missing: [], warnings: [], state: 'ready', error: '', variant: 'torch', paths: {},
    }],
    health: { status: 'ok', model: 'llm.rl.pt', loaded: true, device: 'cuda', warmup: 'ready' },
    serverOnline: true, serverPhase: 'ready',
    cloud: {
      encryption: false,
      secrets: {
        deepseek: { set: false, hint: '' }, volc: { set: false, hint: '' }, ali: { set: false, hint: '' },
        minimax: { set: false, hint: '' }, asr: { set: false, hint: '' },
      },
      prefs: {
        deepseekModel: 'deepseek-flash', aliRegion: 'cn-beijing', aliWorkspace: '',
        asrProvider: 'ali', asrKeyMode: 'reuse', minimaxRegion: 'cn', minimaxGroupId: '',
      },
    },
    chips: [], customInstruct: '',
  });
  return { theme: window.__cosy.getState().theme, version: window.__cosy.getState().appVersion };
})()`;
const boot = await evaluate(BOOT_STATE, true);

await send('Runtime.evaluate', {
  expression: `(() => {
    const b = [...document.querySelectorAll('.cs-nav-item')].find((el) => el.textContent.trim() === '项目');
    if (!b) throw new Error('项目 nav missing');
    b.click();
    return true;
  })()`,
  awaitPromise: true, returnByValue: true, userGesture: true,
});
await sleep(1200);

const initial = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const main = q('.cs-main');
  const app = q('#app');
  const page = q('.proj-page');
  const left = q('.proj-left .proj-scroll');
  const right = q('.proj-right .proj-scroll');
  const rect = (el) => el ? el.getBoundingClientRect() : null;
  const box = (el) => { const r = rect(el); return r ? { top: r.top, bottom: r.bottom, height: r.height, width: r.width, left: r.left, right: r.right } : null; };
  const segs = document.querySelectorAll('.proj-seg').length;
  const selected = q('.proj-seg.active');
  const pane = q('.proj-pane');
  const cs = (el) => el ? getComputedStyle(el) : null;
  return {
    view: main?.dataset.view || '',
    navLabels: [...document.querySelectorAll('.cs-nav-item')].map((b) => b.textContent.trim()),
    title: q('.proj-title')?.textContent || '',
    chapters: document.querySelectorAll('.proj-chapter').length,
    segs,
    segNo: q('.proj-seg-no')?.textContent || '',
    selectedText: q('.proj-seg.active .proj-seg-txt')?.textContent?.slice(0, 20) || '',
    takeLabel: q('.proj-seg-take')?.textContent || '',
    editorDisabled: q('.proj-editor')?.disabled,
    editorValueLen: q('.proj-editor')?.value?.length || 0,
    docScrollH: document.scrollingElement.scrollHeight,
    docClientH: document.scrollingElement.clientHeight,
    appH: rect(app)?.height,
    mainScrollH: main?.scrollHeight,
    mainClientH: main?.clientHeight,
    mainOverflow: cs(main)?.overflowY,
    mainNoScrollClass: main?.classList.contains('no-scroll'),
    pageRect: box(page),
    workRect: box(q('.proj-work')),
    left: { scrollH: left?.scrollHeight, clientH: left?.clientHeight, overflowY: cs(left)?.overflowY },
    right: { scrollH: right?.scrollHeight, clientH: right?.clientHeight, overflowY: cs(right)?.overflowY },
    mid: { scrollH: q('.proj-editor')?.scrollHeight, clientH: q('.proj-editor')?.clientHeight },
    selBg: cs(selected)?.backgroundColor,
    selColor: cs(selected)?.color,
    paneBg: cs(pane)?.backgroundColor,
    bodyOverflow: cs(document.body)?.overflow,
    innerH: innerHeight, innerW: innerWidth,
  };
})()`);

check(initial.view === 'projects', 'projects view not active', initial.view);
check(initial.title === '测试项目 · 长剧本', 'project title missing', initial.title);
check(initial.chapters === 3, 'expected 3 chapters', String(initial.chapters));
check(initial.segs === 36, 'expected 36 segments', String(initial.segs));
check(initial.takeLabel === '当前 Take 2 · 过期', 'active take should be stale Take 2', initial.takeLabel);
check(initial.editorValueLen > 500, 'long segment text not loaded', String(initial.editorValueLen));
check(initial.mainOverflow === 'hidden', 'projects main should lock outer scroll', initial.mainOverflow);
check(initial.docScrollH <= initial.docClientH + 1, 'page frame scrolls at 1280×800', `${initial.docScrollH}/${initial.docClientH}`);
check(initial.mainScrollH <= initial.mainClientH + 2, 'main scrolls at 1280×800', `${initial.mainScrollH}/${initial.mainClientH}`);
check(initial.pageRect && Math.abs(initial.pageRect.bottom - initial.mainClientH - initial.pageRect.top) < 40, 'project page does not fill main', JSON.stringify(initial.pageRect));
check(initial.left.scrollH > initial.left.clientH + 10 && initial.left.overflowY === 'auto', 'left pane should scroll internally', JSON.stringify(initial.left));
check(initial.mid.scrollH > initial.mid.clientH + 10, 'middle editor should scroll internally', JSON.stringify(initial.mid));
check(initial.selBg !== initial.paneBg, 'selected segment is not inverted', `${initial.selBg} vs ${initial.paneBg}`);
check(initial.navLabels.includes('项目'), '项目 nav missing', initial.navLabels.join(','));
check(boot.theme === 'light', 'boot theme not light', boot.theme);

await shot('proj-01-light.png');

// open the collapsed parameter overrides so the right pane overflows and check it scrolls
await evaluate(`(() => { document.querySelector('.proj-insp-head')?.click(); return true; })()`, true);
await sleep(450);
const rightScroll = await evaluate(`(() => {
  const el = document.querySelector('.proj-right .proj-scroll');
  return { scrollH: el?.scrollHeight, clientH: el?.clientHeight, rows: document.querySelectorAll('.proj-adv-row').length };
})()`);
check(rightScroll.rows >= 8, 'override inspector rows missing', JSON.stringify(rightScroll));
check(rightScroll.scrollH > rightScroll.clientH + 10, 'right pane should scroll with overrides open', JSON.stringify(rightScroll));
await shot('proj-02-inspector.png');

// switch takes
const switchTake1 = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.proj-take')];
  const row = rows.find((r) => r.querySelector('b')?.textContent.trim().startsWith('Take 1'));
  if (!row) return { ok: false, rows: rows.map((r) => r.textContent) };
  row.click();
  return { ok: true };
})()`, true);
await sleep(500);
const afterTake1 = await evaluate(`(() => ({
  label: document.querySelector('.proj-seg-take')?.textContent || '',
  active: [...document.querySelectorAll('.proj-take.active b')].map((b) => b.textContent.trim()),
}))()`);
check(switchTake1.ok, 'Take 1 row not found', JSON.stringify(switchTake1));
check(afterTake1.label === '当前 Take 1 · 过期', 'take switch did not update header', afterTake1.label);
check(afterTake1.active.length === 1 && afterTake1.active[0].startsWith('Take 1'), 'take active state wrong', JSON.stringify(afterTake1));

// lock current segment: textarea disabled, generate disabled, compare/export still available
await evaluate(`(() => { document.querySelector('.proj-lockbtn')?.click(); return true; })()`, true);
await sleep(450);
const locked = await evaluate(`(() => ({
  editorDisabled: document.querySelector('.proj-editor')?.disabled,
  genDisabled: [...document.querySelectorAll('.proj-pane-foot button')].find((b) => b.textContent.includes('生成此片段'))?.disabled,
  badge: document.querySelector('.proj-badge')?.textContent || '',
  lockPressed: document.querySelector('.proj-lockbtn')?.getAttribute('aria-pressed'),
  compareDisabled: [...document.querySelectorAll('.proj-takes-head button')].find((b) => b.textContent.includes('对比'))?.disabled,
  exportDisabled: [...document.querySelectorAll('.proj-bar-right button')].find((b) => b.textContent.trim() === '导出')?.disabled,
  foot: document.querySelector('.proj-seg-foot')?.textContent || '',
}))()`);
check(locked.editorDisabled === true, 'locked segment editor should be disabled');
check(locked.genDisabled === true, 'locked segment generate should be disabled');
check(locked.badge.includes('已锁定'), 'lock badge missing', locked.badge);
check(locked.lockPressed === 'true', 'lock aria-pressed missing');
check(locked.compareDisabled === false, 'lock must not disable compare');
check(locked.exportDisabled === false, 'lock must not disable export');
await shot('proj-03-locked.png');

// blind compare of two takes (same engine, different params)
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.proj-takes-head button')].find((x) => x.textContent.includes('对比'));
  b.click();
  return true;
})()`, true);
await sleep(600);
const cmpOpen = await evaluate(`(() => ({
  open: !!document.querySelector('.compare-modal'),
  pick: document.querySelectorAll('.compare-modal .ab-pick-side').length,
  selects: document.querySelectorAll('.compare-modal select').length,
  text: document.querySelector('.compare-modal .ab-text')?.textContent?.slice(0, 20) || '',
  runDisabled: [...document.querySelectorAll('.compare-modal button')].find((b) => b.textContent.includes('开始对比'))?.disabled,
}))()`);
check(cmpOpen.open, 'compare modal did not open');
check(cmpOpen.pick === 2 && cmpOpen.selects === 0, 'take compare should show two take pickers, not engine selects', JSON.stringify(cmpOpen));
check(cmpOpen.runDisabled === false, 'take compare start should be enabled', JSON.stringify(cmpOpen));

await evaluate(`(() => {
  [...document.querySelectorAll('.compare-modal button')].find((b) => b.textContent.includes('开始对比')).click();
  return true;
})()`, true);
await sleep(1500);
const cmpBlind = await evaluate(`(() => ({
  err: document.querySelector('.compare-modal .ab-err')?.textContent || '',
  audios: document.querySelectorAll('.compare-modal audio').length,
  blindTags: document.querySelectorAll('.compare-modal .ab-blind-tag').length,
  titles: [...document.querySelectorAll('.compare-modal .ab-result-title')].map((b) => b.textContent),
  identities: [...document.querySelectorAll('.compare-modal .ab-identity')].map((d) => ({ hidden: d.classList.contains('hidden'), text: d.textContent })),
  stats: [...document.querySelectorAll('.compare-modal .ab-stats')].map((d) => d.textContent),
}))()`);
check(!cmpBlind.err, 'compare error', cmpBlind.err);
check(cmpBlind.audios === 2, 'compare should render exactly two audio clips', JSON.stringify(cmpBlind));
check(cmpBlind.blindTags === 2, 'blind tags missing', JSON.stringify(cmpBlind));
check(cmpBlind.titles.every((t) => /^音频 [12]$/.test(t)), 'blind titles wrong', JSON.stringify(cmpBlind.titles));
check(cmpBlind.identities.every((i) => i.hidden && i.text === '播放后揭示'), 'identity should be hidden before playback', JSON.stringify(cmpBlind.identities));
check(cmpBlind.stats.every((s) => /时长/.test(s)), 'audio stats missing', JSON.stringify(cmpBlind.stats));
await shot('proj-04-compare-blind.png');

await evaluate(`(() => {
  const a = document.querySelector('.compare-modal audio');
  a?.dispatchEvent(new Event('ended', { bubbles: false }));
  return true;
})()`, true);
await sleep(350);
const cmpReveal = await evaluate(`(() => ({
  blindTags: document.querySelectorAll('.compare-modal .ab-blind-tag').length,
  titles: [...document.querySelectorAll('.compare-modal .ab-result-title')].map((b) => b.textContent),
  identities: [...document.querySelectorAll('.compare-modal .ab-identity')].map((d) => ({ hidden: d.classList.contains('hidden'), text: d.textContent })),
}))()`);
check(cmpReveal.blindTags === 0, 'blind tags should clear after playback');
check(cmpReveal.titles.every((t) => /Take [12]/.test(t)), 'titles not revealed', JSON.stringify(cmpReveal.titles));
check(cmpReveal.identities.every((i) => !i.hidden && i.text.includes('CosyVoice')), 'identity not revealed', JSON.stringify(cmpReveal.identities));
await shot('proj-05-compare-revealed.png');
await evaluate(`(() => { document.querySelector('.compare-modal [aria-label="关闭"]')?.click(); return true; })()`, true);
await sleep(350);

// export dialog labels + action
await evaluate(`(() => {
  [...document.querySelectorAll('.proj-bar-right button')].find((b) => b.textContent.trim() === '导出').click();
  return true;
})()`, true);
await sleep(800);
const exportUi = await evaluate(`(() => {
  const dlg = document.querySelector('.proj-export-dialog');
  return {
    open: !!dlg,
    text: dlg?.textContent || '',
    rows: dlg ? dlg.querySelectorAll('.proj-export-row').length : 0,
    sum: dlg ? [...dlg.querySelectorAll('.proj-export-sum div')].map((d) => d.textContent) : [],
    levelSeg: dlg?.querySelector('.proj-export-sum b.level-seg')?.textContent || '',
    srtRow: dlg ? [...dlg.querySelectorAll('.proj-export-row')].find((r) => r.textContent.includes('SRT'))?.textContent || '' : '',
  };
})()`);
check(exportUi.open, 'export dialog missing');
check(exportUi.rows === 5, 'export rows should be 5', String(exportUi.rows));
check(exportUi.levelSeg === '段落级', 'export summary should mark 段落级', exportUi.levelSeg);
check((exportUi.srtRow.match(/段落级（无逐句对齐）/g) || []).length === 1, 'SRT row should be labelled 段落级（无逐句对齐）', exportUi.srtRow);
check((exportUi.text.match(/段落级（无逐句对齐）/g) || []).length === 2, 'SRT and VTT must both be labelled', exportUi.text);
check(exportUi.text.includes('重采样 1 个 take'), 'resample count missing', exportUi.text);
await shot('proj-06-export.png');

await evaluate(`(() => {
  const row = [...document.querySelectorAll('.proj-export-row')].find((r) => r.textContent.includes('WAV'));
  row.querySelector('button').click();
  return true;
})()`, true);
await sleep(700);
const exportResult = await evaluate(`(() => ({
  note: document.querySelector('.proj-export-note')?.textContent || '',
  err: document.querySelector('.proj-export-note.proj-export-err')?.textContent || '',
}))()`);
check(!exportResult.err && exportResult.note.includes('已导出') && exportResult.note.includes('smoke.wav'), 'WAV export message wrong', JSON.stringify(exportResult));
await evaluate(`(() => { [...document.querySelectorAll('.proj-export-dialog button')].find((b) => b.textContent.trim() === '关闭')?.click(); return true; })()`, true);
await sleep(350);

// delete dialog requires the exact project title
await evaluate(`(() => { document.querySelector('[aria-label="删除项目"]')?.click(); return true; })()`, true);
await sleep(350);
const deleteGuard = await evaluate(`(() => {
  const dlg = document.querySelector('[role="dialog"][aria-label="删除项目"]');
  if (!dlg) return { open: false };
  const input = dlg.querySelector('[aria-label="确认项目名称"]');
  const btn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.includes('确认删除'));
  const setVal = (v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const out = { open: true, initialDisabled: btn?.disabled };
  setVal('测试项目');
  return new Promise((resolve) => setTimeout(() => {
    out.wrongDisabled = btn?.disabled;
    setVal('测试项目 · 长剧本');
    setTimeout(() => {
      out.rightDisabled = btn?.disabled;
      [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === '取消')?.click();
      resolve(out);
    }, 120);
  }, 120));
})()`, true);
check(deleteGuard.open, 'delete dialog missing');
check(deleteGuard.initialDisabled === true && deleteGuard.wrongDisabled === true, 'delete button should require exact title', JSON.stringify(deleteGuard));
check(deleteGuard.rightDisabled === false, 'delete button should enable on exact title', JSON.stringify(deleteGuard));
await sleep(350);

// dark theme layout + initial light screenshots already captured
await evaluate(`(() => { window.__cosy.getState().toggleTheme(); return true; })()`, true);
await sleep(450);
const dark = await evaluate(`(() => {
  const main = document.querySelector('.cs-main');
  const app = document.querySelector('#app');
  const sel = document.querySelector('.proj-seg.active');
  const pane = document.querySelector('.proj-pane');
  const cs = (el) => el ? getComputedStyle(el) : null;
  const left = document.querySelector('.proj-left .proj-scroll');
  const right = document.querySelector('.proj-right .proj-scroll');
  return {
    theme: app?.dataset.theme || '',
    mainScrollH: main?.scrollHeight, mainClientH: main?.clientHeight,
    docScrollH: document.scrollingElement.scrollHeight, docClientH: document.scrollingElement.clientHeight,
    left: { h: left?.scrollHeight, c: left?.clientHeight },
    right: { h: right?.scrollHeight, c: right?.clientHeight },
    selBg: cs(sel)?.backgroundColor, selColor: cs(sel)?.color, paneBg: cs(pane)?.backgroundColor,
    surface: cs(app)?.backgroundColor,
  };
})()`);
check(dark.theme === 'dark', 'dark theme not applied', dark.theme);
check(dark.mainScrollH <= dark.mainClientH + 2 && dark.docScrollH <= dark.docClientH + 1, 'dark theme frame scrolls', JSON.stringify(dark));
check(dark.left.h > dark.left.c + 10 && dark.right.h > dark.right.c + 10, 'dark inner panes should scroll', JSON.stringify(dark));
check(dark.selBg !== dark.paneBg && dark.selColor !== dark.selBg, 'dark selected state not inverted', JSON.stringify(dark));
await shot('proj-07-dark.png');

// synth / clone / train regression at 1280×800
const regressions = {};
for (const label of ['合成', '声音克隆', '训练']) {
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('.cs-nav-item')].find((el) => el.ariaLabel === ${JSON.stringify(label)});
    if (!b) throw new Error('nav missing: ' + ${JSON.stringify(label)});
    b.click();
    return true;
  })()`, true);
  await sleep(900);
  regressions[label] = await evaluate(`(() => {
    const main = document.querySelector('.cs-main');
    return {
      view: main?.dataset.view || '',
      noScroll: main?.classList.contains('no-scroll'),
      overflowY: main ? getComputedStyle(main).overflowY : '',
      scrollH: main?.scrollHeight, clientH: main?.clientHeight,
      docScrollH: document.scrollingElement.scrollHeight, docClientH: document.scrollingElement.clientHeight,
    };
  })()`);
  const key = { 合成: 'synth', 声音克隆: 'clone', 训练: 'train' }[label];
  check(regressions[label].view === key, `${label} page not active`, regressions[label].view);
  check(regressions[label].noScroll === true, `${label} lost no-scroll class`);
  check(regressions[label].overflowY === 'hidden', `${label} main should hide overflow`, regressions[label].overflowY);
  check(regressions[label].scrollH <= regressions[label].clientH + 2, `${label} scrolls at 1280×800`, JSON.stringify(regressions[label]));
  check(regressions[label].docScrollH <= regressions[label].docClientH + 1, `${label} frame scrolls`, JSON.stringify(regressions[label]));
  await shot(`reg-${key}-dark.png`);
}

await evaluate(`(() => { window.__cosy.getState().toggleTheme(); return true; })()`, true);
await sleep(350);
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.cs-nav-item')].find((el) => el.textContent.trim() === '项目');
  b.click();
  return true;
})()`, true);
await sleep(900);
await shot('proj-08-light-return.png');

check(pageErrors.length === 0, 'runtime exceptions', pageErrors.join(' | '));

const report = { initial, boot, rightScroll, afterTake1, locked, cmpOpen, cmpBlind, cmpReveal, exportUi, exportResult, deleteGuard, dark, regressions, pageErrors, problems };
fs.writeFileSync(path.join(OUT_DIR, 'project-smoke.json'), JSON.stringify(report, null, 2));
if (problems.length) {
  console.error('PROJECT SMOKE FAILED:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log('PROJECT SMOKE OK');
console.log(JSON.stringify({ shots: fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.png')) }));
process.exit(0);
