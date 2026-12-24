// M3 redesign visual + structural smoke test over CDP.
//
//   npx vite preview --port 4174 &
//   msedge --headless=new --remote-debugging-port=9226 about:blank &
//   node scripts/m3-smoke.mjs http://localhost:4174/ 9226 ./ui-shots
//
// Seeds fake voices/history so every page has content, then asserts the M3
// anatomy (rail, top app bar, cards, FAB, dialogs) and captures screenshots.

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
await sleep(2400);

// The theme is persisted in localStorage, so a previous dark run would leave the
// page dark and make the "dark sweep changes the surface" check pass/fail by
// accident. Pin the light theme first: every run must start from the same state.
await evaluate(`(() => {
  const st = window.__cosy.getState();
  if (st.theme === 'dark') st.toggleTheme();
  return st.theme;
})()`, true);
await sleep(400);

const VOICES = [
  { id: 'v1', name: '温柔女声', tags: ['中文', '温柔', '治愈'], cat: 'hot', hue: 24, art: 'bars', duration: 6, favorite: false, source: 'preset' },
  { id: 'v2', name: '磁性男声', tags: ['中文', '磁性', '沉稳'], cat: 'hot', hue: 210, art: 'rings', duration: 6, favorite: true, source: 'preset' },
  { id: 'v3', name: '粤语阿明', tags: ['粤语', '亲切'], cat: 'dialect', hue: 150, art: 'petals', duration: 6, favorite: false, source: 'preset' },
  { id: 'v4', name: '川妹子', tags: ['四川话', '活泼'], cat: 'dialect', hue: 340, art: 'dots', duration: 6, favorite: false, source: 'preset' },
  { id: 'v5', name: 'English Ava', tags: ['英语', '自然'], cat: 'lang', hue: 265, art: 'sunburst', duration: 6, favorite: false, source: 'preset' },
  { id: 'v6', name: '开心果', tags: ['开心', '活泼'], cat: 'emo', hue: 48, art: 'zigzag', duration: 6, favorite: false, source: 'preset' },
  { id: 'v7', name: '我的主播腔', tags: ['中文', '我的'], cat: 'user', hue: 12, art: 'bars', duration: 6, favorite: true, source: 'user' },
];

const seed = await evaluate(`(() => {
  const st = window.__cosy.getState();
  localStorage.setItem('cosy-studio-theme', 'light');
  // probes may have left a session behind — the smoke run simulates a fresh
  // install: drop the file AND the fields the store already hydrated from it
  // (boot ran before this seed, so the leftover chips are live state)
  localStorage.removeItem('cosy-session');
  window.__cosy.setState({ chips: [], customInstruct: '', text: '' });
  window.__cosy.setState({
    voices: ${JSON.stringify(VOICES)},
    currentVoiceId: 'v1',
    models: [{ id: 'llm.rl.pt', label: 'CosyVoice3 · RL', file: 'llm.rl.pt', size_gb: 1.9 }, { id: 'llm.pt', label: 'CosyVoice3 · Base', file: 'llm.pt', size_gb: 1.9 }],
    health: { status: 'ok', model: 'llm.rl.pt', loaded: true, device: 'cuda', warmup: 'ready' },
    serverOnline: true, serverPhase: 'ready',
    engines: [
      { id: 'torch', label: 'PyTorch', hint: '使用 NVIDIA 独显（CUDA）加速，速度最快', available: true, reason: '' },
      { id: 'openvino', label: 'OpenVINO', hint: '使用核显或 CPU，不占用独显', available: false, reason: '需要下载 OpenVINO 模型（2.7 GB）' },
    ],
    devices: [{ id: 'cuda:0', label: 'CUDA · 8 GB', name: 'NVIDIA RTX 4070', available: true }, { id: 'cpu', label: 'CPU', available: true }, { id: 'auto', label: '自动选择', available: true }],
    activeDevice: 'cuda', devicePref: 'auto', resident: 'cuda', keepMode: 'always',
    sysInfo: { os: 'Windows 11', cpu: { name: 'AMD Ryzen 7', cores: 16 }, ram_gb: 32, gpus: [{ index: 0, name: 'NVIDIA RTX 4070', vram_gb: 8, vram_used_gb: 6, vram_total_gb: 8, util_pct: 35 }], driver: '560.94', cuda_runtime: '12.1', rocm: '', pytorch: '2.5.1+cu121', onnxruntime: '1.19', torch_alloc_gb: 5.4 },
    serviceConfig: { tts_enabled: true, listen: 'local', port: 51701, configured_port: 51701, restart_required: false, auth_enabled: false, default_voice_id: '', urls: { local: 'http://127.0.0.1:51701', lan: '', lan_ip: '192.168.1.5' }, gen_defaults: { stream: true, speed: 1.0, top_k: 25, flow_steps: 10, max_ratio: 20, min_ratio: 2, sent_min_len: 18, text_frontend: true } },
    history: [
      { id: 'h1', voiceId: 'v1', voiceName: '温柔女声', hue: 24, art: 'bars', text: '收到好友从远方寄来的生日礼物，那份意外的惊喜让我心中充满了甜蜜的快乐。', chips: ['开心'], duration: 6, createdAt: Date.now() - 3600000 },
      { id: 'h2', voiceId: 'v2', voiceName: '磁性男声', hue: 210, art: 'rings', text: '第二段合成记录，用来验证列表与筛选。', chips: ['语速慢'], duration: 4, createdAt: Date.now() - 90000000 },
    ],
    status: 'idle', hasAudio: true, waveBars: Array.from({ length: 48 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 5))), timeLabel: '00:03 / 00:06',
    lastMetrics: { first_ms: 320, total_ms: 2100, duration: 6, rtf: 0.35 },
  });
  return 'seeded';
})()`);
await sleep(700);

const problems = [];
const shots = [];

const anatomy = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const rail = q('.cs-side');
  const item = q('.cs-nav-item');
  const ind = q('.cs-nav-item .cs-nav-ind');
  const bar = q('.cs-titlebar');
  const send = q('.cs-send');
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const app = q('#app');
  return {
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
    railBg: cs(rail)?.backgroundColor || '',
    navCount: document.querySelectorAll('.cs-nav-item').length,
    navLabels: [...document.querySelectorAll('.cs-nav-item')].map((b) => b.textContent.trim()),
    indRadius: cs(ind)?.borderRadius || '',
    indSize: ind ? [Math.round(ind.getBoundingClientRect().width), Math.round(ind.getBoundingClientRect().height)] : [],
    barHeight: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
    sendRadius: cs(send)?.borderRadius || '',
    sendSize: send ? [Math.round(send.getBoundingClientRect().width), Math.round(send.getBoundingClientRect().height)] : [],
    sendBg: cs(send)?.backgroundColor || '',
    dockField: q('.cs-input-field')?.tagName || '',
    searchInBar: !!q('.cs-titlebar .cs-search'),
    searchOnPage: !!q('.cs-page .cs-searchbar'),
    bodyBg: cs(app)?.backgroundColor || '',
    cards: document.querySelectorAll('.cs-card').length,
    playsBadges: document.querySelectorAll('.cv-plays').length,
    mine: !!q('.cs-page .cs-sec h2') && [...document.querySelectorAll('.cs-page .cs-sec h2')].map((h) => h.textContent),
  };
})()`);

if (anatomy.railWidth > 120) problems.push('rail is not compact: ' + anatomy.railWidth);
if (anatomy.navCount !== 7) problems.push('expected six work destinations + settings on the rail, got ' + anatomy.navCount);
if (!anatomy.navLabels.includes('合成')) problems.push('composer destination missing from the rail: ' + anatomy.navLabels);
// the rail tile sits on --shape-squircle (38%): proportional, so the 64px
// fullscreen tile and the 58px short-window tile share one silhouette.
// Chromium echoes the percentage back through getComputedStyle.
if (!/^(38%|\d+(\.\d+)?px)$/.test(anatomy.indRadius) ||
    (anatomy.indRadius.endsWith('px') && Math.abs(parseFloat(anatomy.indRadius) / (anatomy.indSize[0] || 1) - 0.38) > 0.01))
  problems.push('nav indicator is not on the 38% squircle: ' + anatomy.indRadius);
if (anatomy.indSize[0] !== 64 || anatomy.indSize[1] !== 64) problems.push('nav indicator is not 64x64 at the tall tier (28px would clamp to a circle on 56): ' + anatomy.indSize);
if (anatomy.searchInBar) problems.push('global search still in the top app bar');
if (!anatomy.searchOnPage) problems.push('search bar missing on the square page');
if (anatomy.sendSize[0] !== 40 || anatomy.sendSize[1] !== 40) problems.push('docked send button is not 40x40: ' + anatomy.sendSize);
if (anatomy.sendRadius !== '28px') problems.push('docked send button is off the one radius: ' + anatomy.sendRadius);
if (anatomy.dockField !== 'INPUT') problems.push('docked bar is not typeable: ' + anatomy.dockField);
if (!anatomy.mine.includes('我的音色')) problems.push('"我的音色" section missing from the square page: ' + anatomy.mine);
// the play-count pill was a fabricated metric (the backend always sends ''),
// so the card must not grow it back
if (anatomy.playsBadges !== 0) problems.push('fabricated play-count badge is back on the voice cards: ' + anatomy.playsBadges);
shots.push(await shot('30-m3-square.png'));

// selected voice badge
const selBadge = await evaluate(`document.querySelector('.cs-card.sel .cv-badge')?.textContent || ''`);
if (!/使用中/.test(selBadge)) problems.push('selected voice badge missing: ' + selBadge);

// every card carries a remove button, and a preset asks to be *hidden* (its
// files ship with the installer) rather than deleted outright
const delCount = await evaluate(`(() => {
  const cards = document.querySelectorAll('.cs-card').length;
  const btns = document.querySelectorAll('.cv-del');
  if (btns.length) btns[0].click();
  return { cards, btns: btns.length };
})()`);
await sleep(250);
const del = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  return {
    title: q('.dialog-title')?.textContent || '',
    msg: q('.dialog-msg')?.textContent || '',
    confirm: q('.dialog-actions .cs-primary')?.textContent || '',
  };
})()`);
if (delCount.btns !== delCount.cards) problems.push('voice cards without a remove button: ' + delCount.btns + '/' + delCount.cards);
if (!/移除|删除/.test(del.title)) problems.push('remove button did not ask for confirmation: ' + JSON.stringify(del.title));
if (!/预设音色/.test(del.msg)) problems.push('preset removal does not explain what happens to the files: ' + JSON.stringify(del.msg));
if (del.confirm.trim() !== '彻底删除') problems.push('preset removal is not labelled 彻底删除 (real deletion, not hide): ' + JSON.stringify(del.confirm));
await evaluate(`(() => { document.querySelector('.dialog-actions .cs-text')?.click(); return null; })()`);
await sleep(300);
if (await evaluate(`!!document.querySelector('.dialog-card')`)) problems.push('remove dialog did not close on cancel');

// removed presets leave a restore door on the library header
await evaluate(`(() => { window.__cosy.setState({ hiddenVoices: ['zz-preset'] }); return null; })()`);
await sleep(250);
const restore = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.cs-square-meta .cs-more, .cs-sec-head .cs-more')].find((b) => /恢复已移除的预设/.test(b.textContent));
  const text = btn ? btn.textContent.trim() : '';
  window.__cosy.setState({ hiddenVoices: [] });
  return { text };
})()`);
await sleep(200);
if (!restore.text) problems.push('no way to restore hidden presets from the library header');
else if (!/1/.test(restore.text)) problems.push('restore affordance does not show how many are hidden: ' + restore.text);

// the composer is a destination of its own, but the dock can now finish the job
const dockType = await evaluate(`(() => {
  const f = document.querySelector('.cs-input-field');
  if (!f) return { ok: false };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(f, '底部栏直接输入');
  f.dispatchEvent(new Event('input', { bubbles: true }));
  const st = window.__cosy.getState();
  return { ok: true, typed: f.value, store: st.text, view: st.view };
})()`, true);
if (!dockType.ok) problems.push('docked composer field missing');
else {
  if (dockType.store !== '底部栏直接输入') problems.push('typing in the docked bar does not reach the store: ' + JSON.stringify(dockType.store));
  if (dockType.view !== 'square') problems.push('typing in the docked bar navigated away: ' + dockType.view);
}
await evaluate(`window.__cosy.getState().setText(''); null`);
await evaluate(`(() => { document.querySelector('.cs-expand').click(); return true; })()`, true);
await sleep(600);
const composer = await evaluate(`(() => {
  const ta = document.querySelector('.synth-textarea');
  if (!ta) return { found: false };
  const btn = document.querySelector('.synth-head .cs-primary');
  return {
    found: true,
    view: window.__cosy.getState().view,
    value: ta.value,
    tags: document.querySelectorAll('.synth-tag').length,
    oldList: !!document.querySelector('.synth-voices'),
    current: document.querySelector('.synth-current-meta b')?.textContent?.trim() || '',
    toneStrip: !!document.querySelector('.synth-tone'),
    params: !!document.querySelector('.synth-disclose'),
    streamSwGone: !document.querySelector('.synth-stream-head'),
    railActive: document.querySelector('.cs-nav-item.active')?.textContent.trim() || '',
    headPos: document.querySelector('.synth-head') ? getComputedStyle(document.querySelector('.synth-head')).position : '',
    btnTop: btn ? Math.round(btn.getBoundingClientRect().top) : -1,
    taTop: Math.round(ta.getBoundingClientRect().top),
    noScroll: document.querySelector('.cs-main')?.classList.contains('no-scroll') || false,
    tailAction: !!document.querySelector('.synth-actions'),
    fab: !!document.querySelector('.cs-gen'),
  };
})()`);
if (!composer.found) problems.push('composer page did not open from the docked bar');
else {
  if (composer.view !== 'synth') problems.push('docked bar did not navigate to the composer page: ' + composer.view);
  if (composer.value !== '') problems.push('composer still ships prefilled text: ' + JSON.stringify(composer.value));
  if (composer.tags < 5) problems.push('insert tags missing on the composer page: ' + composer.tags);
  if (composer.oldList) problems.push('old voice list is still on the composer page');
  if (composer.current !== '温柔女声') problems.push('current voice card does not show the selected voice: ' + composer.current);
  if (!composer.toneStrip) problems.push('tone summary strip missing on the composer');
  if (!composer.streamSwGone) problems.push('streaming switch still lives on the composer (it belongs to the service page)');
  if (composer.railActive !== '合成') problems.push('rail does not mark the composer as active: ' + composer.railActive);
  if (composer.fab) problems.push('docked FAB duplicates the composer primary action on its own page');
  if (composer.headPos !== 'static') problems.push('composer page should not pin its head inside a short window: ' + composer.headPos);
  if (composer.btnTop < 0 || composer.btnTop > composer.taTop) problems.push('composer primary action is not above the text box: ' + composer.btnTop + ' vs ' + composer.taTop);
  if (composer.tailAction) problems.push('composer still needs a scroll to reach its primary action');
  if (!composer.noScroll) problems.push('composer page should fit without a page scrollbar at this size');
}

// 语气调音: in the browser preview it opens as a modal with the full editor
await evaluate(`(() => { document.querySelector('.synth-tone .cs-tonal')?.click(); return true; })()`, true);
await sleep(450);
const toneModal = await evaluate(`(() => {
  const m = document.querySelector('.tone-modal');
  if (!m) return { found: false };
  return {
    found: true,
    chips: m.querySelectorAll('.synth-chips .chip').length,
    presetRow: !!m.querySelector('.synth-preset-row'),
    ddBtn: !!m.querySelector('.synth-chip-row .cs-dd-btn'),
    custom: !!m.querySelector('.synth-input[aria-label="自定义指令"]'),
    radius: getComputedStyle(m).borderRadius,
    blurred: (() => {
      const mask = m.closest('.ovl-mask');
      return mask ? getComputedStyle(mask).backdropFilter : '';
    })(),
  };
})()`);
if (!toneModal.found) problems.push('tone editor modal did not open from the composer');
else {
  if (toneModal.chips < 18) problems.push('tone chips are too thin — the reference webui exposes many more: ' + toneModal.chips);
  if (!toneModal.presetRow) problems.push('语气 preset row missing');
  if (!toneModal.ddBtn) problems.push('dialect dropdown button missing on the tone editor');
  if (!toneModal.custom) problems.push('free-form instruct field missing');
  if (toneModal.radius !== '28px') problems.push('tone modal is off the one radius: ' + toneModal.radius);
  if (!/blur/.test(toneModal.blurred)) problems.push('tone modal backdrop is not blurred: ' + toneModal.blurred);
}

// the dialect picker is a Dropdown now: open it and count real options
// (click and read are separate evaluates — React renders the popup async;
// the chip rows start with the preset row, so target the row labelled 方言)
await evaluate(`(() => {
  const row = [...document.querySelectorAll('.synth-chip-row')].find((r) => r.querySelector('.synth-chip-label')?.textContent === '方言');
  row?.querySelector('.cs-dd-btn')?.click();
  return true;
})()`, true);
await sleep(200);
// the popup is portaled to the #app root (fixed coordinates), so options are
// queried globally — only one dropdown popup is open at a time
const ddDialects = await evaluate(`JSON.parse(JSON.stringify([...document.querySelectorAll('.cs-dd-pop .cs-dd-opt-txt')].map((o) => o.textContent))).length`);
await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`, true);
await sleep(120);
if (ddDialects < 18) problems.push('dialect dropdown list is incomplete: ' + ddDialects);
shots.push(await shot('31-m3-composer.png'));

// 语气预设: save the current tone, make sure it survives a restart, and that
// touching a knob drops the match instead of pretending it is still applied.
await evaluate(`(() => {
  const st = window.__cosy.getState();
  st.toggleChip('开心', 'e');
  st.setCustomInstruct('像哄小孩一样温柔一点');
  st.setSynthParams({ speed: 1.25 });
  st.saveTonePreset('深夜电台');
  return true;
})()`, true);
await sleep(400);
// the preset picker is a Dropdown: read its pill label, then open the popup
const presetLabel = await evaluate(`document.querySelector('.synth-preset-edit .cs-dd-btn .cs-dd-label')?.textContent.trim() || ''`);
await evaluate(`document.querySelector('.synth-preset-edit .cs-dd-btn')?.click(); true`, true);
await sleep(200);
const ddOpts = await evaluate(`[...document.querySelectorAll('.cs-dd-pop .cs-dd-opt-txt')].map((o) => o.textContent.trim())`);
await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`, true);
await sleep(120);
const presetA = await evaluate(`(() => {
  const st = window.__cosy.getState();
  return {
    count: st.tonePresets.length,
    name: st.tonePresets[0]?.name || '',
    speed: st.tonePresets[0]?.params?.speed ?? -1,
    hasSeed: st.tonePresets[0] ? 'seed' in st.tonePresets[0].params : true,
    stored: JSON.parse(localStorage.getItem('cosy-tone-presets') || '[]').length,
  };
})()`);
presetA.label = presetLabel;
presetA.opts = ddOpts;
if (presetA.count !== 1) problems.push('tone preset was not saved: ' + JSON.stringify(presetA));
if (presetA.name !== '深夜电台') problems.push('tone preset lost its name: ' + presetA.name);
if (!presetA.opts.includes('深夜电台')) problems.push('saved preset is not offered in the picker: ' + presetA.opts);
if (presetA.label !== '深夜电台') problems.push('a freshly saved preset should read as the one in use: ' + presetA.label);
if (presetA.stored !== 1) problems.push('tone preset did not reach localStorage: ' + presetA.stored);
// a preset is a way of speaking, not a way of reproducing one take
if (presetA.hasSeed) problems.push('tone preset should not freeze the random seed');

// edit a knob -> the select must fall back to 不套用
await evaluate(`window.__cosy.getState().setSynthParams({ speed: 1.8 }); true`, true);
await sleep(300);
const presetBLabel = await evaluate(`document.querySelector('.synth-preset-edit .cs-dd-btn .cs-dd-label')?.textContent.trim() || 'missing'`);
await evaluate(`document.querySelector('.synth-preset-edit .cs-dd-btn')?.click(); true`, true);
await sleep(200);
const presetBFirst = await evaluate(`[...document.querySelectorAll('.cs-dd-pop .cs-dd-opt-txt')].map((o) => o.textContent.trim())[0] || ''`);
await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`, true);
await sleep(120);
if (presetBLabel !== '不套用预设') problems.push('edited tone still claims to be a preset: ' + presetBLabel);
if (presetBFirst !== '不套用预设') problems.push('preset picker lost its fallback label: ' + presetBFirst);

// apply it back: chips, free-form line and speed all return
await evaluate(`(() => {
  const st = window.__cosy.getState();
  st.setSynthParams({ speed: 1.8 });
  st.applyTonePreset(st.tonePresets[0].id);
  return true;
})()`, true);
await sleep(400);
const presetC = await evaluate(`(() => {
  const st = window.__cosy.getState();
  return {
    chips: st.chips,
    custom: st.customInstruct,
    speed: st.synthParams.speed,
    active: document.querySelector('.synth-preset-edit .cs-dd-label')?.textContent.trim() || '',
    chipOn: !!document.querySelector('.synth-chips .chip.on'),
  };
})()`);
if (!presetC.chips.includes('开心')) problems.push('applying a preset did not restore its chips: ' + presetC.chips);
if (presetC.custom !== '像哄小孩一样温柔一点') problems.push('applying a preset did not restore the free-form line');
if (presetC.speed !== 1.25) problems.push('applying a preset did not restore speed: ' + presetC.speed);
if (!presetC.active) problems.push('applied preset is not reflected in the select');
shots.push(await shot('31b-m3-tone-preset.png'));

// tidy up so the next run starts from the same place
await evaluate(`(() => {
  const st = window.__cosy.getState();
  st.tonePresets.forEach((t) => st.deleteTonePreset(t.id));
  st.setCustomInstruct('');
  // resetSynthParams also clears the persisted override, so the next run still
  // starts on 跟随服务默认
  st.resetSynthParams();
  return true;
})()`, true);
await sleep(200);
const presetD = await evaluate(`(() => ({
  count: window.__cosy.getState().tonePresets.length,
  stored: JSON.parse(localStorage.getItem('cosy-tone-presets') || '[]').length,
  delBtn: !!document.querySelector('.synth-preset-edit .cs-iconbtn'),
}))()`);
if (presetD.count !== 0 || presetD.stored !== 0) problems.push('deleting a tone preset left it behind: ' + JSON.stringify(presetD));
if (presetD.delBtn) problems.push('delete button stays visible with no preset applied');

// close the tone modal before touching the composer behind it
await evaluate(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`, true);
await sleep(300);
const toneClosed = await evaluate(`!document.querySelector('.tone-modal')`);
if (!toneClosed) problems.push('Escape did not close the tone modal');


// insert tags must honour the caret. Clicking used to pull focus out of the
// text area, so every tag landed at the end of the text. Real mouse events
// here, because only a real press can move focus away from the field.
// Text is seeded first and the caret placed on the next tick: a controlled
// textarea resets its selection when React writes a new value into it.
await evaluate(`(() => { window.__cosy.getState().setText('前后'); return null; })()`);
await sleep(150);
const tagPoint = await evaluate(`(() => {
  const ta = document.querySelector('.synth-textarea');
  ta.focus();
  ta.setSelectionRange(1, 1);
  const tag = document.querySelectorAll('.synth-tag')[0];
  tag.scrollIntoView({ block: 'center' });
  const r = tag.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), caret: ta.selectionStart };
})()`, true);
await sleep(120);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tagPoint.x, y: tagPoint.y, button: 'none', clickCount: 0 });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tagPoint.x, y: tagPoint.y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tagPoint.x, y: tagPoint.y, button: 'left', clickCount: 1 });
await sleep(250);
const inserted = await evaluate(`(() => {
  const ta = document.querySelector('.synth-textarea');
  return { text: window.__cosy.getState().text, caret: ta.selectionStart, focused: document.activeElement === ta };
})()`);
if (tagPoint.caret !== 1) problems.push('could not place the caret for the insert test: ' + tagPoint.caret);
if (inserted.text !== '前[breath]后') problems.push('insert tag ignored the caret position: ' + JSON.stringify(inserted.text));
if (inserted.caret !== 9) problems.push('caret is not parked right after the inserted tag: ' + inserted.caret);
if (!inserted.focused) problems.push('insert tag stole focus from the text area');
await shot('31b-tag-at-caret.png');

// paired tags drop the caret between the brackets so typing lands inside
await evaluate(`(() => { window.__cosy.getState().setText('AB'); return null; })()`);
await sleep(150);
const paired = await evaluate(`(() => {
  const ta = document.querySelector('.synth-textarea');
  ta.focus();
  ta.setSelectionRange(1, 1);
  const btn = [...document.querySelectorAll('.synth-tag')].find((b) => b.textContent.trim() === 'strong');
  btn.click();
  return { text: window.__cosy.getState().text, caret: ta.selectionStart };
})()`, true);
await sleep(200);
const pairedCaret = await evaluate(`document.querySelector('.synth-textarea').selectionStart`);
if (paired.text !== 'A<strong></strong>B') problems.push('paired tag was not inserted in place: ' + JSON.stringify(paired.text));
if (pairedCaret !== 9) problems.push('paired tag left the caret outside the tags: ' + pairedCaret);

// keyboard path: tabbing to the button blurs the field, so the remembered
// caret has to carry the position instead of the field's live selection
await evaluate(`(() => { window.__cosy.getState().setText('XY'); return null; })()`);
await sleep(150);
const keyed = await evaluate(`(() => {
  const ta = document.querySelector('.synth-textarea');
  ta.focus();
  ta.setSelectionRange(1, 1);
  const btn = document.querySelectorAll('.synth-tag')[0];
  btn.focus();
  btn.click();
  return window.__cosy.getState().text;
})()`, true);
await sleep(150);
if (keyed !== 'X[breath]Y') problems.push('blurred field lost its caret for the insert: ' + JSON.stringify(keyed));
await evaluate(`(() => { window.__cosy.getState().setText(''); return null; })()`);

// one shape language: 28px everywhere (the dialog corner), plus the
// proportional --shape-squircle (38%) on icon tiles and rail indicators.
// Anything shorter than 56px clamps to a pill on its own, so the 28px number
// never changes - the element's size does. scripts/shape-audit.mjs checks
// all views; this keeps the composer honest inside the main smoke run.
const shapes = await evaluate(`(() => {
  const allowed = new Set(['28px', '38%']);
  const bad = [];
  document.querySelectorAll('#app *').forEach((el) => {
    const cs = getComputedStyle(el);
    const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
    if (corners.every((v) => v === '0px')) return;
    if (el.closest('.cs-drawer') || el.classList.contains('sq')) return;
    if (new Set(corners).size > 1) { bad.push('mixed ' + corners.join(' ')); return; }
    if (!allowed.has(corners[0])) bad.push(corners[0] + ' on ' + (el.className || el.tagName));
  });
  const r = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).borderRadius : ''; };
  return {
    bad: bad.slice(0, 6),
    textarea: r('.synth-textarea'),
    card: r('.synth-card'),
    field: r('.synth-tone .cs-tonal'),
    chip: r('.synth-tone .chip'),
    voice: r('.synth-current'),
    action: r('.synth-head .cs-primary'),
  };
})()`);
if (shapes.bad.length) problems.push('off-radius corner on the composer: ' + shapes.bad.join(', '));
if (shapes.textarea !== '28px') problems.push('composer text area is off the one radius: ' + shapes.textarea);
if (shapes.field !== '28px') problems.push('composer select is off the one radius: ' + shapes.field);
if (shapes.card !== '28px') problems.push('composer card is off the one radius: ' + shapes.card);
if (shapes.chip !== '28px') problems.push('composer chip is off the one radius: ' + shapes.chip);
if (shapes.voice !== '28px') problems.push('current-voice card is off the one radius: ' + shapes.voice);
if (shapes.action !== '28px') problems.push('composer primary action is off the one radius: ' + shapes.action);

// every knob the reference webui had must be reachable here (speed, seed,
// top_k, flow steps, length ratios, chunking, frontend) — now in the params dialog
await evaluate(`(() => {
  [...document.querySelectorAll('.synth-quick-row')].find((b) => b.textContent.includes('合成参数'))?.click();
  return true;
})()`, true);
await sleep(450);
const paramsOpen = await evaluate(`(() => {
  const m = document.querySelector('.params-modal');
  return { found: !!m, flag: m?.querySelector('.synth-flag')?.textContent || '', radius: m ? getComputedStyle(m).borderRadius : '' };
})()`);
if (!paramsOpen.found) problems.push('synthesis parameters dialog did not open');
else if (paramsOpen.radius !== '28px') problems.push('params dialog is off the one radius: ' + paramsOpen.radius);
if (paramsOpen.found) {
  const before = await evaluate(`(() => ({
    seed: !!document.querySelector('.params-modal .synth-input[aria-label="随机种子"]'),
    disclose: document.querySelector('.params-modal .synth-disclose')?.getAttribute('aria-expanded') || '',
    flag: document.querySelector('.params-modal .synth-flag')?.textContent || '',
  }))()`);
  if (!before.seed) problems.push('seed control missing from the params dialog');
  if (before.disclose !== 'false') problems.push('advanced params should start folded');
  if (before.flag !== '跟随服务默认') problems.push('params dialog does not show its default state: ' + before.flag);
}
await evaluate(`(() => { document.querySelector('.params-modal .synth-disclose')?.click(); return true; })()`, true);
await sleep(450);
const tparams = await evaluate(`(() => ({
  sliders: [...document.querySelectorAll('.params-modal input[type=range]')].map((s) => s.getAttribute('aria-label')),
  switchLabels: [...document.querySelectorAll('.params-modal .synth-adv-switch b')].map((b) => b.textContent || ''),
  disclose: document.querySelector('.params-modal .synth-disclose')?.getAttribute('aria-expanded') || '',
}))()`);
if (tparams.disclose !== 'true') problems.push('advanced parameter disclosure did not expand');
for (const want of ['语速', '推理步数', '采样 Top-K', '长度上限', '长度下限', '切分长度']) {
  if (!tparams.sliders.includes(want)) problems.push(`composer slider missing: ${want} (${tparams.sliders})`);
}
if (!tparams.switchLabels.includes('文本正则化')) problems.push('text frontend switch missing from the composer: ' + tparams.switchLabels);
if (!tparams.switchLabels.includes('固定分句种子')) problems.push('sentence seed switch missing from the composer: ' + tparams.switchLabels);
shots.push(await shot('31b-m3-composer-params.png'));

// moving a knob flips the panel from "mirrors the server" to "overridden"
await evaluate(`(() => { document.querySelector('.params-modal .synth-step[aria-label="语速调快"]')?.click(); return true; })()`, true);
await sleep(300);
const dirty = await evaluate(`(() => ({
  flag: document.querySelector('.params-modal .synth-flag')?.textContent || '',
  on: document.querySelector('.params-modal .synth-flag')?.classList.contains('on') || false,
  speed: window.__cosy.getState().synthParams.speed,
  stored: !!localStorage.getItem('cosy-synth-params'),
}))()`);
if (!dirty.on || dirty.flag !== '已调整') problems.push('parameter panel did not switch to the overridden state: ' + dirty.flag);
if (dirty.speed <= 1) problems.push('speed stepper did not change the value: ' + dirty.speed);
if (!dirty.stored) problems.push('parameter overrides are not persisted');
await evaluate(`(() => {
  window.__cosy.getState().resetSynthParams();
  return true;
})()`, true);
await sleep(200);
await evaluate(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`, true);
await sleep(300);
if (await evaluate(`!!document.querySelector('.params-modal')`)) problems.push('Escape did not close the params dialog');

await evaluate(`(() => { window.__cosy.getState().setView('square'); return true; })()`, true);
await sleep(450);

// voice picker menu
await evaluate(`(() => { document.querySelector('.cs-cur').click(); return true; })()`, true);
await sleep(450);
const pop = await evaluate(`(() => {
  const p = document.querySelector('.cs-voice-pop');
  if (!p) return { found: false };
  const act = p.querySelector('.cs-vitem.active');
  const idle = p.querySelector('.cs-vitem:not(.active)');
  return {
    found: true,
    radius: getComputedStyle(p).borderRadius,
    items: p.querySelectorAll('.cs-vitem').length,
    sections: [...p.querySelectorAll('.cs-voice-pop-sec-head')].map((h) => h.textContent),
    // the selected row must be unmistakable: inverted surface, not a tint
    activeBg: act ? getComputedStyle(act).backgroundColor : '',
    idleBg: idle ? getComputedStyle(idle).backgroundColor : '',
  };
})()`);
if (!pop.found || pop.items < 5) problems.push('voice picker missing items: ' + JSON.stringify(pop));
else if (pop.activeBg === pop.idleBg || /rgba?\([^)]*,\s*0\)/.test(pop.activeBg))
  problems.push('selected voice row is not visually distinct: ' + pop.activeBg + ' vs ' + pop.idleBg);
shots.push(await shot('32-m3-voice-picker.png'));
await evaluate(`(() => { document.querySelector('.cs-cur').click(); return true; })()`, true);
await sleep(300);

// 对外服务 is a dialog over 合成 like 合成参数: pill tabs on top, selected
// form directly below, shared master switch, no old tiles/accordion
await evaluate(`(() => { window.__cosy.getState().setView('synth'); return true; })()`, true);
await sleep(500);
await evaluate(`(() => { document.querySelector('[data-service-entry]')?.click(); return true; })()`, true);
await sleep(700);
const service = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const wrap = q('.service-modal');
  const body = q('.st-service-body');
  const mark = q('.st-tabs-mark');
  const trail = q('.st-tabs-trail');
  return {
    opened: !!wrap,
    role: wrap?.getAttribute('role') || '',
    masked: !!wrap?.closest('.ovl-mask.dialog-ovl'),
    view: window.__cosy.getState().view,
    titles: [...document.querySelectorAll('.st-tab')].map((t) => t.textContent.trim()),
    tiles: document.querySelectorAll('.st-tile').length,
    oldSecs: document.querySelectorAll('.st-sec').length,
    dialogTitle: q('.service-modal .synth-card-head > b')?.textContent.trim() || '',
    headTitle: q('.st-service-head > b')?.textContent.trim() || '',
    bodyText: body?.textContent || '',
    bodySwitches: body ? body.querySelectorAll('.cs-switch').length : 0,
    cardRadius: q('.st-service-card') ? getComputedStyle(q('.st-service-card')).borderRadius : '',
    master: !!q('.st-master.st-master-sm'),
    masterPos: (() => { const m = q('.st-master'); return m ? getComputedStyle(m).position : ''; })(),
    masterGap: (() => {
      const tabs = q('.st-tabs');
      const m = q('.st-master');
      return tabs && m ? Math.round(m.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom) : -1;
    })(),
    markOpacity: mark ? getComputedStyle(mark).opacity : '',
    markBg: mark ? getComputedStyle(mark).backgroundColor : '',
    activeTabColor: q('.st-tab.on') ? getComputedStyle(q('.st-tab.on')).color : '',
    trail: !!trail,
    dialogHelp: !!q('.service-modal .synth-card-head .cs-help-btn'),
    closeBtn: !!q('.service-modal .synth-card-head .cs-iconbtn[aria-label="关闭"]'),
    noScroll: q('.cs-main')?.classList.contains('no-scroll') || false,
    wrapOver: wrap ? wrap.scrollHeight - wrap.clientHeight : -1,
    bodyOver: body ? body.scrollHeight - body.clientHeight : -1,
    knobW: (() => {
      const src = q('.st-master .cs-switch');
      if (!src) return 0;
      const c = src.cloneNode(true);
      c.classList.add('on');
      c.style.visibility = 'hidden';
      src.after(c);
      const k = c.querySelector('.cs-switch-knob');
      const w = k ? Math.round(k.getBoundingClientRect().width) : 0;
      c.remove();
      return w;
    })(),
  };
})()`);
const wantTiles = ['API 入口', 'API 鉴权', '接入示例', '运行指标'];
if (!service.opened) problems.push('service dialog did not open from the synth quick entry');
if (service.role !== 'dialog' || !service.masked) problems.push('service dialog is not a masked modal: ' + JSON.stringify({ role: service.role, masked: service.masked }));
if (service.view !== 'synth') problems.push('service dialog should live over 合成, got view ' + service.view);
if (JSON.stringify(service.titles) !== JSON.stringify(wantTiles))
  problems.push('service dialog should show exactly the four pill tabs: ' + service.titles);
if (service.tiles) problems.push('old service tiles are still rendered');
if (service.oldSecs) problems.push('old accordion sections are still rendered');
if (service.dialogTitle !== '对外服务') problems.push('service dialog header title missing: ' + service.dialogTitle);
if (!service.dialogHelp) problems.push('service dialog header lost its help affordance');
if (!service.closeBtn) problems.push('service dialog has no close button');
if (service.headTitle !== 'API 入口') problems.push('service dialog did not open on API 入口: ' + service.headTitle);
if (!service.bodyText.includes('流式输出') || !service.bodySwitches)
  problems.push('first service tab does not show its form directly');
if (service.cardRadius !== '28px') problems.push('service card is off the one radius: ' + service.cardRadius);
if (!service.master) problems.push('shared master switch missing from the service dialog');
if (service.masterPos === 'sticky' || service.masterPos === 'fixed') problems.push('master card should not stick: ' + service.masterPos);
if (service.masterGap < 6) problems.push('master switch tucks under the tab bar: ' + service.masterGap + 'px');
if (service.knobW !== 24) problems.push('switch handle does not grow to 24px when on: ' + service.knobW);
if (service.markOpacity !== '1') problems.push('service tab marker is not visible: ' + service.markOpacity);
if (!service.trail) problems.push('service tab trail glow missing');
if (!service.noScroll) problems.push('synth page should stay in no-scroll fit mode behind the service dialog');
if (service.wrapOver > 2)
  problems.push('service dialog shell overflows its bounds: ' + service.wrapOver);
shots.push(await shot('33-m3-service.png'));

// tab switch: same slide indicator moved, form content swapped in place
const firstMark = await evaluate(`document.querySelector('.st-tabs-mark')?.style.transform || ''`);
await evaluate(`(() => { [...document.querySelectorAll('.st-tab')].find((t) => t.textContent.includes('API 鉴权'))?.click(); return true; })()`, true);
await sleep(550);
const serviceTab = await evaluate(`(() => {
  const body = document.querySelector('.st-service-body');
  return {
    head: document.querySelector('.st-service-head > b')?.textContent.trim() || '',
    bodyText: body?.textContent || '',
    mark: document.querySelector('.st-tabs-mark')?.style.transform || '',
    bodyOver: body ? body.scrollHeight - body.clientHeight : -1,
  };
})()`);
if (serviceTab.head !== 'API 鉴权') problems.push('service tab switch did not change the card header: ' + serviceTab.head);
if (!serviceTab.bodyText.includes('启用 API Key')) problems.push('auth tab did not show its own form');
if (serviceTab.mark === firstMark) problems.push('service tab marker did not travel to the new tab');
if (serviceTab.bodyOver > 2) problems.push('auth form overflows its card: ' + serviceTab.bodyOver);
shots.push(await shot('33b-m3-service-config.png'));

// close returns to the composer (the synth page stays mounted behind the mask)
await evaluate(`(() => { document.querySelector('.service-modal .synth-card-head .cs-iconbtn')?.click(); return true; })()`, true);
await sleep(450);
if (await evaluate(`!!document.querySelector('.service-modal')`)) problems.push('close button did not close the service dialog');
if (!(await evaluate(`!!document.querySelector('.synth-wrap')`))) problems.push('closing the service dialog did not return to the synth composer');

// clone page
await evaluate(`(() => { window.__cosy.getState().setView('clone'); return true; })()`, true);
await sleep(600);
const clone = await evaluate(`(() => ({
  steps: [...document.querySelectorAll('.clone-steps .clone-step')].map((s) => s.textContent.trim()),
  modes: [...document.querySelectorAll('.clone-modes .clone-step')].map((s) => s.textContent.trim()),
  cards: document.querySelectorAll('.clone-card').length,
}))()`);
if (clone.steps.length !== 3) problems.push('clone stepper is not labelled 3 steps: ' + clone.steps);
if (clone.modes.length !== 2) problems.push('clone page lost its local/cloud mode switch: ' + clone.modes);
shots.push(await shot('34-m3-clone.png'));

// titlebar device button jumps straight to the inference performance sub-page
await evaluate(`(() => { window.__cosy.getState().setView('square'); return true; })()`, true);
await sleep(300);
await evaluate(`(() => { document.querySelector('.cs-gpu')?.click(); return true; })()`, true);
await sleep(400);
const titleJump = await evaluate(`(() => ({
  active: document.querySelector('.st-tabs .st-tab.on')?.textContent.trim() || '',
  perf: !!document.querySelector('.set-modes .set-mode'),
}))()`);
if (titleJump.active !== '推理性能' || !titleJump.perf) problems.push('titlebar device button did not open 推理性能: ' + JSON.stringify(titleJump));

// settings page
await evaluate(`(() => { window.__cosy.getState().setView('settings'); return true; })()`, true);
await sleep(700);
const settings = await evaluate(`(() => ({
  tabs: [...document.querySelectorAll('.st-tabs .st-tab')].map((b) => b.textContent.trim()),
  // regression: a bare ".set-row span { margin-top: 2px }" once outranked the
  // knob rule and shoved the off-state handle out of the track bottom.
  // The live switch may be on, so clone one into the off state for measuring.
  knobMargin: (() => {
    const src = document.querySelector('.set-row .cs-switch');
    if (!src) return 'missing';
    const c = src.cloneNode(true);
    c.classList.remove('on');
    c.style.visibility = 'hidden';
    src.after(c);
    const k = c.querySelector('.cs-switch-knob');
    const m = getComputedStyle(k).marginTop;
    c.remove();
    return m;
  })(),
  knobDy: (() => {
    const src = document.querySelector('.set-row .cs-switch');
    if (!src) return -1;
    const c = src.cloneNode(true);
    c.classList.remove('on');
    c.style.visibility = 'hidden';
    src.after(c);
    const k = c.querySelector('.cs-switch-knob');
    const t = c.getBoundingClientRect();
    const r = k.getBoundingClientRect();
    const dy = +(r.y - t.y).toFixed(2);
    c.remove();
    return dy;
  })(),
  knobCheckW: (() => { const s = document.querySelector('.cs-switch.on .cs-switch-knob svg'); return s ? Math.round(s.getBoundingClientRect().width) : 0; })(),
}))()`);
const expectedSettingsTabs = ['Studio设置', '推理性能', '云端服务', '朗读词典', '诊断', '下载管理', '详情'];
if (JSON.stringify(settings.tabs) !== JSON.stringify(expectedSettingsTabs)) problems.push('settings sub-page tabs wrong: ' + settings.tabs);
if (settings.knobMargin !== '-8px') problems.push('off-state switch knob margin-top was overridden (a container span rule is leaking): ' + settings.knobMargin);
if (settings.knobDy < 6 || settings.knobDy > 10) problems.push('off-state switch knob is not vertically centered in its track: ' + settings.knobDy);
if (settings.knobCheckW !== 0 && settings.knobCheckW !== 14) problems.push('switch check mark should be 14px, #app svg.lucide must not win: ' + settings.knobCheckW);
const clickSettingTab = (label) => evaluate(`(() => { const b = [...document.querySelectorAll('.st-tabs .st-tab')].find((x) => x.textContent.trim() === '${label}'); b?.click(); return !!b; })()`, true);
await clickSettingTab('推理性能');
await sleep(350);
const perf = await evaluate(`(() => ({
  radios: document.querySelectorAll('.set-modes .set-mode').length,
  collapsed: document.querySelectorAll('.set-choice-edit, .set-choice-summary, .set-choice-opts').length,
}))()`);
if (perf.radios < 5) problems.push('device/keep-mode radio rows missing: ' + perf.radios);
if (perf.collapsed !== 0) problems.push('inference performance still uses collapsed option rows: ' + perf.collapsed);
await clickSettingTab('Studio设置');
await sleep(350);
const machine = await evaluate(`(() => ({ sysRows: document.querySelectorAll('.sys-row').length }))()`);
if (machine.sysRows < 10) problems.push('system info rows missing: ' + machine.sysRows);
await clickSettingTab('详情');
await sleep(350);
const aboutEmbedded = await evaluate(`(() => ({ cards: document.querySelectorAll('.about-card').length, sidebarAbout: !!document.querySelector('.cs-side-foot .cs-nav-item[aria-label="详情"]') }))()`);
if (aboutEmbedded.cards !== 4) problems.push('detail sub-page missing cards: ' + aboutEmbedded.cards);
if (aboutEmbedded.sidebarAbout) problems.push('sidebar still shows a separate 详情 destination');
await clickSettingTab('推理性能');
await sleep(350);
shots.push(await shot('35-m3-settings.png'));

// history page
await evaluate(`(() => { window.__cosy.getState().setView('history'); return true; })()`, true);
await sleep(700);
const history = await evaluate(`(() => ({
  rows: document.querySelectorAll('.hist-row').length,
  groups: [...document.querySelectorAll('.hist-group-head b')].map((b) => b.textContent),
  selects: [...document.querySelectorAll('.cs-dd-btn')].map((s) => s.getAttribute('aria-label')),
}))()`);
if (history.rows !== 2) problems.push('history rows missing: ' + history.rows);
if (history.selects.length < 3) problems.push('history filters missing: ' + history.selects);
shots.push(await shot('36-m3-history.png'));

// dialog
await evaluate(`(() => { window.__cosy.getState().showDialog({ tone: 'warn', title: '安装包名称不符合规范', message: '当前文件：cosy_env_backup.7z\\n官方命名：CosyVoice_Env_GPU_<版本>.7z', confirmLabel: '仍要安装', cancelLabel: '取消' }); return true; })()`);
await sleep(450);
const dlg = await evaluate(`(() => {
  const c = document.querySelector('.dialog-card');
  if (!c) return { found: false };
  return { found: true, radius: getComputedStyle(c).borderRadius, mark: !!c.querySelector('.dialog-mark svg'), buttons: [...c.querySelectorAll('.dialog-actions button')].map((b) => b.textContent.trim()), justify: getComputedStyle(c.querySelector('.dialog-actions')).justifyContent };
})()`);
if (!dlg.found) problems.push('dialog missing');
else {
  if (dlg.radius !== '28px') problems.push('dialog radius is not 28px: ' + dlg.radius);
  if (!dlg.mark) problems.push('dialog has no icon');
  if (!/end$/.test(dlg.justify)) problems.push('dialog actions are not end-aligned: ' + dlg.justify);
}
shots.push(await shot('37-m3-dialog.png'));
await evaluate(`(() => { window.__cosy.getState().closeDialog(); return true; })()`);
await sleep(250);

// headings: explanatory copy is opt-in behind a "?" next to each title
const helpAudit = [];
for (const view of ['square', 'synth', 'clone', 'history', 'settings']) {
  await evaluate(`(() => { window.__cosy.getState().setView('${view}'); return true; })()`, true);
  await sleep(500);
  helpAudit.push(await evaluate(`(() => ({
    view: window.__cosy.getState().view,
    h1: document.querySelector('.cs-h1')?.textContent.trim() || '',
    h1Help: !!document.querySelector('.cs-h1 .cs-help-btn'),
    standing: document.querySelectorAll('.cs-page-head > p, .st-page-sub').length,
  }))()`));
}
const missingHelp = helpAudit.filter((h) => !h.h1Help).map((h) => h.view);
if (missingHelp.length) problems.push('headings without a help affordance: ' + missingHelp.join(', '));
const standing = helpAudit.filter((h) => h.standing > 0);
if (standing.length) problems.push('standing explanatory paragraphs are back: ' + JSON.stringify(standing));

await evaluate(`(() => { window.__cosy.getState().setView('settings'); return true; })()`, true);
await sleep(500);
await evaluate(`(() => { document.querySelector('.cs-h1 .cs-help-btn').click(); return true; })()`, true);
await sleep(320);
const helpTip = await evaluate(`(() => {
  const p = document.querySelector('.cs-help-pop');
  if (!p) return { found: false };
  const r = p.getBoundingClientRect();
  return {
    found: true, radius: getComputedStyle(p).borderRadius, chars: p.textContent.trim().length,
    bg: getComputedStyle(p).backgroundColor,
    inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
  };
})()`);
if (!helpTip.found) problems.push('help tip did not open');
else {
  if (helpTip.radius !== '28px') problems.push('help tip is off the one radius: ' + helpTip.radius);
  if (!helpTip.inView) problems.push('help tip rendered outside the viewport');
  if (helpTip.chars < 10) problems.push('help tip copy is empty');
  if (!/rgb/.test(helpTip.bg || '')) problems.push('help tip lost its surface: ' + helpTip.bg);
}
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(250);
if (!(await evaluate(`!document.querySelector('.cs-help-pop')`))) problems.push('help tip does not close on Escape');

// dark theme sweep
await evaluate(`(() => { const st = window.__cosy.getState(); if (st.theme !== 'dark') st.toggleTheme(); st.setView('square'); return true; })()`, true);
await sleep(700);
const dark = await evaluate(`(() => ({
  bodyBg: getComputedStyle(document.querySelector('#app')).backgroundColor,
  onSurface: getComputedStyle(document.querySelector('#app')).color,
  cardBg: getComputedStyle(document.querySelector('.cs-card')).backgroundColor,
}))()`);
if (dark.bodyBg === anatomy.bodyBg) problems.push('dark theme did not change the surface colour');
shots.push(await shot('38-m3-square-dark.png'));

await evaluate(`(() => { const st = window.__cosy.getState(); st.setView('settings'); return true; })()`, true);
await sleep(600);
shots.push(await shot('39-m3-settings-dark.png'));

// 合成 / 声音克隆 must fit 1280×800 without a page scrollbar;
// 声音广场 / 合成历史 / 下载管理 / 设置 (including 详情) keep the page scroll
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
const fit = [];
for (const [view, root] of [['synth', '.synth-wrap'], ['clone', '.clone-wrap']]) {
  await evaluate(`(() => { window.__cosy.getState().setView('${view}'); return true; })()`, true);
  await sleep(600);
  fit.push(await evaluate(`(() => {
    const main = document.querySelector('.cs-main');
    const el = document.querySelector('${root}');
    return {
      view: window.__cosy.getState().view,
      noScroll: main?.classList.contains('no-scroll') || false,
      hidden: main ? getComputedStyle(main).overflowY : '',
      over: el ? el.scrollHeight - el.clientHeight : -1,
      tall: el ? Math.round(el.getBoundingClientRect().height) : -1,
      room: main ? main.clientHeight : -1,
    };
  })()`));
  shots.push(await shot(`42-m3-fit-1280-${view}.png`));
}
// 下载管理 may grow taller when an update card shows release notes, so it must
// stay page-scrollable at 1280×800 instead of clipping its lower blocks.
await evaluate(`(() => { window.__cosy.getState().setView('downloads'); return true; })()`, true);
await sleep(600);
const dlScroll = await evaluate(`(() => {
  const main = document.querySelector('.cs-main');
  return {
    noScroll: main?.classList.contains('no-scroll') || false,
    overflowY: main ? getComputedStyle(main).overflowY : '',
  };
})()`);
if (dlScroll.noScroll || dlScroll.overflowY !== 'auto')
  problems.push('downloads page should allow page scrolling at 1280×800: ' + JSON.stringify(dlScroll));
// the service dialog over 合成 must also fit every tab inside 1280×800:
// its shell stays within the viewport, the form body scrolls inside if needed
await evaluate(`(() => { window.__cosy.getState().setView('synth'); return true; })()`, true);
await sleep(500);
await evaluate(`(() => { document.querySelector('[data-service-entry]')?.click(); return true; })()`, true);
await sleep(650);
const serviceFit = await evaluate(`(async () => {
  const tabs = [...document.querySelectorAll('.st-tab')];
  const out = [];
  for (const tab of tabs) {
    tab.click();
    await new Promise((r) => setTimeout(r, 320));
    const main = document.querySelector('.cs-main');
    const wrap = document.querySelector('.service-modal');
    const body = document.querySelector('.st-service-body');
    const r = wrap ? wrap.getBoundingClientRect() : null;
    out.push({
      tab: tab.textContent.trim(),
      noScroll: main?.classList.contains('no-scroll') || false,
      hidden: main ? getComputedStyle(main).overflowY : '',
      shellOver: wrap ? wrap.scrollHeight - wrap.clientHeight : -1,
      bodyOver: body ? body.scrollHeight - body.clientHeight : -1,
      bodyScroll: body ? getComputedStyle(body).overflowY : '',
      top: r ? Math.round(r.top) : -1,
      bottom: r ? Math.round(r.bottom) : -1,
      vh: window.innerHeight,
      tall: r ? Math.round(r.height) : -1,
      room: window.innerHeight,
    });
  }
  return out;
})()`);
for (const f of serviceFit) {
  fit.push({
    view: `service:${f.tab}`,
    noScroll: f.noScroll,
    hidden: f.hidden,
    over: f.shellOver,
    tall: f.tall,
    room: f.room,
  });
  if (f.top < 0 || f.bottom > f.vh + 1)
    problems.push(`service:${f.tab} dialog is clipped by the viewport: ${f.top}..${f.bottom} in ${f.vh}`);
  if (f.bodyScroll !== 'auto' && f.bodyScroll !== 'scroll')
    problems.push(`service:${f.tab} form body cannot scroll internally: overflow-y ${f.bodyScroll}`);
}
shots.push(await shot('42-m3-fit-1280-service.png'));

// AI 润色 uses the same dialog shell over 合成; long results scroll inside it
await evaluate(`(() => { document.querySelector('.service-modal .synth-card-head .cs-iconbtn')?.click(); return true; })()`, true);
await sleep(300);
await evaluate(`(() => {
  const cloud = {
    encryption: true,
    secrets: {
      deepseek: { set: true, hint: 'sk-…a1b2' },
      volc: { set: false, hint: '' }, ali: { set: false, hint: '' }, asr: { set: false, hint: '' },
    },
    prefs: { deepseekModel: 'deepseek-flash', aliRegion: 'cn-beijing', aliWorkspace: '', asrProvider: 'ali', asrKeyMode: 'reuse' },
  };
  const result = {
    ok: true,
    text: '[breath] 在声音的世界里，每一种音色都有自己的温度。[sigh]',
    instruction: '先按捺再释然，结尾带一点感慨。',
    chips: ['开心', '稍快'],
    notes: Array.from({ length: 32 }, (_, i) => '建议 ' + (i + 1) + '：保持停顿自然，让整段听起来更从容。'),
    removedTags: [], wordsChanged: false, model: 'deepseek-flash',
  };
  window.studio = Object.assign(window.studio || {}, {
    cloud: {
      config: async () => cloud,
      polish: async () => result,
      cancelPolish: async () => ({ ok: true }),
    },
  });
  window.__cosy.setState({
    text: '在声音的世界里，每一种音色都有自己的温度。',
    cloud, polishUndo: null, polishOpen: false,
    polish: { status: 'idle', reqId: '', target: 'local', source: '', result: null, error: '', startedAt: 0, closedSet: false, preserveWords: true },
  });
  return true;
})()`, true);
await sleep(300);
await evaluate(`(() => { document.querySelector('.polish-btn')?.click(); return true; })()`, true);
await sleep(700);
const polishFit = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const m = q('.polish-modal');
  const body = q('.polish-modal-body');
  const main = q('.cs-main');
  const wrap = q('.synth-wrap');
  const r = m?.getBoundingClientRect();
  const btn = [...document.querySelectorAll('.polish-actions button')].find((b) => b.textContent.trim() === '采用');
  if (body) body.scrollTop = body.scrollHeight;
  const br = btn?.getBoundingClientRect();
  const mr = m?.getBoundingClientRect();
  return {
    opened: !!m,
    role: m?.getAttribute('role') || '',
    masked: !!m?.closest('.ovl-mask.dialog-ovl'),
    title: q('.polish-modal .synth-card-head > b')?.textContent.trim() || '',
    help: !!q('.polish-modal .synth-card-head .cs-help-btn'),
    closeBtn: !!q('.polish-modal .synth-card-head .cs-iconbtn[aria-label="关闭"]'),
    radius: m ? getComputedStyle(m).borderRadius : '',
    shellOver: m ? m.scrollHeight - m.clientHeight : -1,
    bodyOver: body ? body.scrollHeight - body.clientHeight : -1,
    bodyScroll: body ? getComputedStyle(body).overflowY : '',
    top: r ? Math.round(r.top) : -1,
    bottom: r ? Math.round(r.bottom) : -1,
    vh: window.innerHeight,
    noScroll: main?.classList.contains('no-scroll') || false,
    hidden: main ? getComputedStyle(main).overflowY : '',
    wrapOver: wrap ? wrap.scrollHeight - wrap.clientHeight : -1,
    actionInModal: !!mr && !!br && br.top >= mr.top && br.bottom <= mr.bottom,
    previewMarks: document.querySelectorAll('.polish-preview .polish-tag').length,
  };
})()`);
if (!polishFit.opened) problems.push('polish dialog did not open from the AI 润色 button');
if (polishFit.role !== 'dialog' || !polishFit.masked) problems.push('polish dialog is not a masked modal');
if (polishFit.title !== 'AI 润色') problems.push('polish dialog title missing: ' + polishFit.title);
if (!polishFit.help || !polishFit.closeBtn) problems.push('polish dialog header lost help or close affordance');
if (polishFit.radius !== '28px') problems.push('polish dialog is off the one radius: ' + polishFit.radius);
if (polishFit.top < 0 || polishFit.bottom > polishFit.vh + 1)
  problems.push('polish dialog is clipped by the viewport: ' + polishFit.top + '..' + polishFit.bottom + ' in ' + polishFit.vh);
if (polishFit.shellOver > 2) problems.push('polish dialog shell overflows its bounds: ' + polishFit.shellOver);
if (polishFit.bodyOver <= 0 || (polishFit.bodyScroll !== 'auto' && polishFit.bodyScroll !== 'scroll'))
  problems.push('polish result body should scroll internally: ' + JSON.stringify({ over: polishFit.bodyOver, scroll: polishFit.bodyScroll }));
if (!polishFit.noScroll || polishFit.hidden !== 'hidden')
  problems.push('synth page lost no-scroll fit mode behind the polish dialog');
if (polishFit.wrapOver > 2) problems.push('polish dialog pushed the composer out of its card: ' + polishFit.wrapOver);
if (!polishFit.actionInModal) problems.push('polish actions are not reachable inside the dialog after scrolling');
if (polishFit.previewMarks < 1) problems.push('polish preview did not highlight any tags');
shots.push(await shot('42-m3-fit-1280-polish.png'));
await evaluate(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
await sleep(300);
if (await evaluate(`!!document.querySelector('.polish-modal')`)) problems.push('Escape did not close the polish dialog');
await evaluate(`(() => {
  window.__cosy.setState({
    text: '', cloud: null, polishUndo: null, polishOpen: false,
    polish: { status: 'idle', reqId: '', target: 'local', source: '', result: null, error: '', startedAt: 0, closedSet: false, preserveWords: true },
  });
  if (window.studio) delete window.studio.cloud;
  return true;
})()`, true);
for (const f of fit) {
  if (!f.noScroll) problems.push(`${f.view} page lost its no-scroll fit mode at 1280×800`);
  if (f.hidden !== 'hidden') problems.push(`${f.view} page can still page-scroll at 1280×800: overflow-y ${f.hidden}`);
  if (f.over > 2) problems.push(`${f.view} content overflows its page by ${f.over}px at 1280×800 (${f.tall} tall in ${f.room})`);
}

// narrow window: rail must stay, content must not overflow horizontally
await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 800, deviceScaleFactor: 1, mobile: false });
await evaluate(`(() => { const st = window.__cosy.getState(); if (st.theme === 'dark') st.toggleTheme(); st.setView('square'); return true; })()`, true);
await sleep(700);
const narrow = await evaluate(`(() => ({
  overflow: document.querySelector('.cs-main').scrollWidth - document.querySelector('.cs-main').clientWidth,
  rail: Math.round(document.querySelector('.cs-side').getBoundingClientRect().width),
}))()`);
if (narrow.overflow > 2) problems.push('horizontal overflow at 1080px: ' + narrow.overflow);
shots.push(await shot('40-m3-narrow.png'));

// smallest allowed window: the rail destinations must still fit without
// squashing. They used to shrink and draw labels under the next tile.
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 660, deviceScaleFactor: 1, mobile: false });
await sleep(700);
const railFit = await evaluate(`(() => {
  const rail = document.querySelector('.cs-side');
  const items = [...document.querySelectorAll('.cs-nav-item')];
  const boxes = items.map((el) => el.getBoundingClientRect());
  let overlap = 0;
  for (let i = 1; i < boxes.length; i++) overlap = Math.max(overlap, boxes[i - 1].bottom - boxes[i].top);
  const tile = document.querySelector('.cs-nav-item .cs-nav-ind').getBoundingClientRect();
  return {
    items: items.length,
    overlap: +overlap.toFixed(1),
    overflow: rail.scrollHeight - rail.clientHeight,
    tile: Math.round(tile.width) + 'x' + Math.round(tile.height),
    labels: getComputedStyle(document.querySelector('.cs-nav-label')).display !== 'none',
  };
})()`);
if (railFit.items !== 7) problems.push('rail lost a destination: ' + railFit.items);
if (railFit.overlap > 0) problems.push('rail items overlap by ' + railFit.overlap + 'px at 660px tall');
if (railFit.overflow > 1) problems.push('rail overflows by ' + railFit.overflow + 'px at 660px tall');
// 58px is the icon-only tier tile (28px would clamp to a circle below 56)
if (parseInt(railFit.tile, 10) < 58) problems.push('rail tile shrank below 58 and rounds to a circle: ' + railFit.tile);
shots.push(await shot('41-m3-rail-660.png'));

console.log(JSON.stringify({ seed, anatomy, composer, pop, service, serviceTab, polishFit, clone, settings, history, helpAudit, helpTip, dlg, dark, narrow, fit, railFit, problems, shots }, null, 2));
ws.close();
process.exit(problems.length ? 1 : 0);
