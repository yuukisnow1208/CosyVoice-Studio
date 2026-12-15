// Targeted probe: the 服务配置 → 默认音色 dropdown sits at the bottom of a
// grid-rows collapse pane, whose overflow:hidden used to swallow the popup
// entirely (the list looked "empty"). Assert the portaled popup is actually
// visible and lists the seeded voices.
import path from 'node:path';
import fs from 'node:fs';

const PAGE_URL = process.argv[2] || 'http://localhost:4174/';
const PORT = process.argv[3] || '9227';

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

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: PAGE_URL });
await sleep(2400);

// seed voices + open 对外服务 from its 合成 entry, then switch to 服务配置
await evaluate(`(() => {
  const st = window.__cosy;
  st.setState({
    serverOnline: true,
    voices: [
      { id: 'v_zh', name: '中文女', tags: ['女'], hue: 18, art: 'bars' },
      { id: 'v_en', name: '英文男', tags: ['男'], hue: 210, art: 'rings' },
      { id: 'v_clone', name: '我的克隆', tags: ['克隆'], hue: 90, art: 'dots' },
    ],
    currentVoiceId: 'v_zh',
    serviceConfig: {
      tts_enabled: true, port: 51701, configured_port: 51701,
      auth_enabled: false, default_voice_id: '',
      urls: { local: 'http://127.0.0.1:51701', lan: '', lan_ip: '' },
      gen_defaults: { stream: true, speed: 1, top_k: 25, flow_steps: 10, max_ratio: 20, min_ratio: 2, sent_min_len: 18, text_frontend: true },
    },
    view: 'synth',
  });
})()`, true);
await sleep(500);
await evaluate(`(() => {
  document.querySelector('[data-service-entry]')?.click();
  return true;
})()`, true);
await sleep(500);
await evaluate(`(() => {
  [...document.querySelectorAll('.st-tab')].find((t) => t.textContent.includes('服务配置'))?.click();
  return true;
})()`, true);
await sleep(500);

const openResult = await evaluate(`(async () => {
  const btn = document.querySelector('.st-service-body .cs-dd-btn[aria-label="默认音色"]');
  if (!btn) return 'no-voice-dropdown';
  const r = btn.getBoundingClientRect();
  btn.scrollIntoView({ block: 'center' });
  await new Promise((res) => setTimeout(res, 300));
  const r2 = btn.getBoundingClientRect();
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return { before: { bottom: r.bottom }, after: { bottom: r2.bottom, left: r2.left } };
})()`, true);
await sleep(500);

const popState = await evaluate(`(() => {
  // the popup is portaled into the #app root; find it and measure visibility
  const pops = [...document.querySelectorAll('#app > .cs-dd-pop')];
  if (pops.length === 0) return { found: false };
  const pop = pops[pops.length - 1];
  const r = pop.getBoundingClientRect();
  const style = getComputedStyle(pop);
  const opts = [...pop.querySelectorAll('.cs-dd-opt')].map((o) => o.textContent.trim());
  return {
    found: true,
    opts,
    rect: { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    position: style.position,
    visibleInViewport: r.top >= 0 && r.bottom <= innerHeight && r.height > 100,
    clippedByCollapse: !!pop.closest('.collapse-inner'),
  };
})()`, true);

// screenshot for the record
const { data } = await send('Page.captureScreenshot', { format: 'png' });
const out = path.resolve('ui-shots/50-probe-default-voice.png');
fs.writeFileSync(out, Buffer.from(data, 'base64'));

console.log(JSON.stringify({ openResult, popState, shot: out }, null, 2));

if (!popState.found || !popState.visibleInViewport || popState.opts.length < 4) {
  console.error('FAIL: default-voice dropdown popup missing or clipped');
  process.exit(1);
}
console.log('PASS: popup visible with', popState.opts.length, 'options');
process.exit(0);
