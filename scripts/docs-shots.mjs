// README screenshots for the M3 release.
//
//   npx vite preview --port 4174 &
//   msedge --headless=new --remote-debugging-port=9226 about:blank &
//   node scripts/docs-shots.mjs http://localhost:4174/ 9226 ./docs
//
// Seeds the shipped preset metadata (resources/voices/*/meta.json) plus a
// couple of history rows, then captures the gallery images at 1280×800.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://localhost:4174/';
const PORT = process.argv[3] || '9226';
const OUT_DIR = process.argv[4] || path.resolve('docs');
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
  fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(data, 'base64'));
  console.log('shot', name);
}

// shipped preset metadata, so names / tags / art match a real install
const voicesDir = path.resolve('resources/voices');
const VOICES = fs.readdirSync(voicesDir)
  .filter((id) => fs.existsSync(path.join(voicesDir, id, 'meta.json')))
  .map((id) => {
    const m = JSON.parse(fs.readFileSync(path.join(voicesDir, id, 'meta.json'), 'utf8'));
    return {
      id: m.id, name: m.name, tags: m.tags, cat: m.cat,
      hue: m.hue, art: m.art, duration: m.duration,
      favorite: false,
      source: 'preset',
    };
  });

const TEXT = '在声音的世界里，每一种音色都有自己的温度。今天，我想把这段话送给你，愿它像老朋友的问候一样，轻轻落在你的耳边。';
const CLOUD_TEXT = '夜晚的风穿过街角，路灯把影子拉得很长。愿这句问候，正好落在你回家的路上。';

const CLOUD = {
  encryption: true,
  secrets: {
    deepseek: { set: true, hint: 'sk-…a1b2' },
    volc: { set: true, hint: '…7f3c' },
    ali: { set: true, hint: '…4d8e' },
    asr: { set: false, hint: '' },
  },
  prefs: {
    deepseekModel: 'deepseek-flash', aliRegion: 'cn-beijing', aliWorkspace: '',
    asrProvider: 'ali', asrKeyMode: 'reuse',
  },
};

const BASE = {
  theme: 'light',
  serverOnline: true,
  serverPhase: 'ready',
  health: { status: 'ok', model: 'llm.rl.pt', loaded: true, device: 'cuda', warmup: 'ready' },
  models: [
    { id: 'llm.rl.pt', label: 'CosyVoice3 · RL', file: 'llm.rl.pt', size_gb: 1.9 },
    { id: 'llm.pt', label: 'CosyVoice3 · Base', file: 'llm.pt', size_gb: 1.9 },
  ],
  devices: [
    { id: 'auto', label: '自动选择', available: true },
    { id: 'cuda:0', label: 'GPU 0', name: 'NVIDIA RTX 4070', available: true },
  ],
  activeDevice: 'cuda', devicePref: 'auto', resident: 'cuda', keepMode: 'always',
  sysInfo: {
    os: 'Windows 11', cpu: { name: 'AMD Ryzen 7', cores: 16 }, ram_gb: 32,
    gpus: [{ index: 0, name: 'NVIDIA RTX 4070', vram_gb: 8, vram_used_gb: 6, vram_total_gb: 8, util_pct: 35 }],
    driver: '560.94', cuda_runtime: '12.1', rocm: '', pytorch: '2.5.1+cu121',
    onnxruntime: '1.19', torch_alloc_gb: 5.4,
  },
  voices: VOICES,
  currentVoiceId: 'ci',
  search: '',
  serviceConfig: {
    tts_enabled: true, listen: 'local', port: 51701, configured_port: 51701,
    restart_required: false, auth_enabled: false, default_voice_id: '',
    urls: { local: 'http://127.0.0.1:51701', lan: 'http://192.168.1.5:51701', lan_ip: '192.168.1.5' },
    gen_defaults: {
      stream: true, speed: 1.0, top_k: 25, flow_steps: 10,
      max_ratio: 20, min_ratio: 2, sent_min_len: 18, text_frontend: true,
    },
  },
  history: [
    {
      id: 'h1', voiceId: 'ci', voiceName: '磁器', hue: 16, art: 'rings',
      text: TEXT, chips: ['开心', '稍快'], duration: 8.2,
      createdAt: Date.now() - 3600000,
    },
    {
      id: 'h2', voiceId: 'yue', voiceName: '阿悦', hue: 24, art: 'bars',
      text: '在声音的世界里，每一种音色都有自己的温度。', chips: ['温柔'],
      duration: 5.4, createdAt: Date.now() - 90000000,
    },
  ],
  status: 'idle',
  hasAudio: true,
  waveBars: Array.from({ length: 48 }, (_, i) => 0.18 + 0.62 * Math.abs(Math.sin(i / 4.2))),
  timeLabel: '00:03 / 00:08',
  lastMetrics: { first_ms: 280, total_ms: 2400, duration: 8.2, rtf: 0.29 },
  lastRunSeed: 421337,
  lastSampleRate: 24000,
  cloud: CLOUD,
  tonePresets: [{
    id: 't1', name: '深夜电台', chips: ['平静', '稍慢'],
    customInstruct: '像深夜电台一样娓娓道来。',
    params: { speed: 0.95, topK: 25, flowSteps: 10, maxRatio: 20, minRatio: 2, sentMinLen: 18, textFrontend: true },
    createdAt: Date.now() - 86400000,
  }],
};

async function bootMain(view, extra = '', height = 800) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${PAGE_URL}?shot=${Date.now()}#` });
  await sleep(2200);
  await evaluate(`(() => {
    localStorage.setItem('cosy-studio-theme', 'light');
    localStorage.removeItem('cosy-session');
    const st = window.__cosy.getState();
    if (st.theme === 'dark') st.toggleTheme();
    window.__cosy.setState(${JSON.stringify({ ...BASE, view })});
    window.__cosy.setState({
      text: ${JSON.stringify(TEXT)},
      chips: ['开心', '稍快'],
      customInstruct: '结尾带一点感慨。',
      hasAudio: true,
      polishOpen: false,
    });
    ${extra}
    return 'seeded';
  })()`, true);
  // the "推理服务已就绪" card lingers 1.6 s after the online flag flips
  await sleep(2200);
}

async function panelShot(name, hash, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${PAGE_URL}?shot=${Date.now()}#${hash}` });
  await sleep(2000);
  await evaluate(`(() => {
    localStorage.setItem('cosy-studio-theme', 'light');
    const st = window.__cosy.getState();
    if (st.theme === 'dark') st.toggleTheme();
    window.__cosy.setState(${JSON.stringify({ ...BASE, view: 'synth' })});
    window.__cosy.setState({
      text: ${JSON.stringify(TEXT)},
      chips: ['平静', '稍慢'],
      customInstruct: '像深夜电台一样娓娓道来。',
      synthParams: { speed: 0.95, seed: null, topK: 25, flowSteps: 10, maxRatio: 20, minRatio: 2, sentMinLen: 18, textFrontend: true },
    });
    return 'seeded';
  })()`, true);
  await sleep(800);
  await shot(name);
}

await send('Page.enable');
await send('Runtime.enable');

// 声音广场 — one row of names needs the extra 100 px; the page scrolls anyway
await bootMain('square', '', 900);
await shot('s-square.png');

// 合成工作台
await bootMain('synth');
await shot('s-synth.png');

// 克隆工作台 — drop a small wav so steps 2 and 3 unlock and the ASR button is live
await bootMain('clone');
await evaluate(`(async () => {
  const SR = 16000, SEC = 3, total = SR * SEC;
  const buf = new ArrayBuffer(44 + total * 2);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + total * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(i / SR * 440 * Math.PI * 2) * 6000), true);
  const file = new File([buf], 'sample.wav', { type: 'audio/wav' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const drop = document.querySelector('.clone-drop');
  drop?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  await new Promise((r) => setTimeout(r, 500));
  return !!document.querySelector('.clone-audio-preview');
})()`, true);
await sleep(700);
await shot('s-clone.png');

// 对外服务 — the panel bridge only exists in Electron; stub it so the preview
// note does not end up in the README. The sub-page opens from 合成's own row.
await bootMain('synth', `
  window.studio = Object.assign(window.studio || {}, {
    panel: { open: async () => ({ ok: true }) },
  });
`);
await evaluate(`(() => { document.querySelector('[data-service-entry]')?.click(); return true; })()`, true);
await sleep(600);
await shot('s-stream.png');

// 云端合成（火山引擎）
await bootMain('synth', `
  window.__cosy.setState({
    engine: 'volc',
    text: ${JSON.stringify(CLOUD_TEXT)},
    chips: [],
    runLabel: '小何 3.0 · 火山',
    timeLabel: '00:02 / 00:06',
    lastMetrics: { first_ms: 410, total_ms: 2100, duration: 6.4, rtf: 0.33 },
    hasAudio: true,
  });
`, 1100);
await shot('s-cloud-volc.png');

// AI 润色
await bootMain('synth', `
  window.studio = Object.assign(window.studio || {}, {
    cloud: { config: async () => (${JSON.stringify(CLOUD)}) },
  });
  window.__cosy.setState({
    engine: 'local',
    currentVoiceId: 'ci',
    polishOpen: true,
    polish: {
      status: 'done', reqId: 'p1', target: 'local', source: ${JSON.stringify(TEXT)},
      result: {
        ok: true,
        text: '[breath] 在声音的世界里，每一种音色都有自己的温度。今天，我想把这段话送给你，愿它像<strong>老朋友</strong>的问候一样，轻轻落在你的耳边。[sigh]',
        instruction: '先按捺再释然，结尾带一点感慨。',
        chips: ['开心', '稍快'],
        notes: ['开头换气，表现放松后的开口', '强调「老朋友」，让问候更具体', '结尾叹气，收在感慨上'],
        removedTags: [],
        wordsChanged: false,
        model: 'deepseek-flash',
      },
      error: '', startedAt: Date.now() - 4000, closedSet: false, preserveWords: true,
    },
  });
`, 1080);
await shot('s-polish.png');

// 设置 · 云端服务（含语音识别卡）
await bootMain('settings', '', 1240);
await evaluate(`(() => {
  const tab = [...document.querySelectorAll('.st-tab')].find((b) => b.textContent.trim() === '云端服务');
  tab?.click();
  return true;
})()`);
await sleep(450);
await evaluate(`(() => {
  const main = document.querySelector('.cs-main');
  const block = document.querySelector('.cloud-cards');
  if (main && block) main.scrollTop = Math.max(0, block.getBoundingClientRect().top + main.scrollTop - 100);
  return true;
})()`);
await sleep(500);
await shot('s-cloud.png');

// 语气调音小窗
await panelShot('s-tone.png', 'panel=tone', 520, 720);

// 对外服务小窗
await panelShot('s-stream-panel.png', 'panel=stream&section=api', 620, 720);

ws.close();
console.log('done');
