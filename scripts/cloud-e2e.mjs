#!/usr/bin/env node
// Cloud end-to-end harness, Task 10 phase A.
//
// Drives the REAL Electron app over CDP and exercises `window.studio.cloud`
// inside a real Electron runtime: safeStorage/DPAPI, IPC, fetch and ws all run
// in Electron's main process. The cloud endpoints are pointed at
// scripts/mock-cloud.mjs through the three documented env overrides.
//
//   node scripts/cloud-e2e.mjs                     mock-mode bridge checks
//   node scripts/cloud-e2e.mjs --only cancel,tts-ali   run selected steps
//   node scripts/cloud-e2e.mjs --real-negative     invalid keys against the
//                                                  real DeepSeek / Volcengine /
//                                                  Bailian endpoints (auth only)
//   node scripts/cloud-e2e.mjs --real-positive     real-key smoke test (user-run):
//                                                  keys come from DEEPSEEK_API_KEY,
//                                                  VOLC_API_KEY, DASHSCOPE_API_KEY;
//                                                  unset providers are skipped and
//                                                  clips land in ui-shots/real-*.wav
//   node scripts/cloud-e2e.mjs --list              print step names
//
// Phase B (UI clicks) appends to STEPS; no harness changes are needed.
//
// Every check passes/fails independently and prints a `PASS`/`FAIL` line.
// Exit code is 0 only when every check in the selected mode passed.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockCloud } from './mock-cloud.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = path.join(
  ROOT,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron',
);

// ---------------------------------------------------------------- CLI

const argv = process.argv.slice(2);
const REAL_NEGATIVE = argv.includes('--real-negative');
const REAL_POSITIVE = argv.includes('--real-positive');
const LIST_ONLY = argv.includes('--list');
const NO_BUILD = argv.includes('--no-build');

if (REAL_NEGATIVE && REAL_POSITIVE) {
  console.error('[e2e] --real-negative and --real-positive are mutually exclusive');
  process.exit(2);
}

function optionValue(name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
const onlyArg = optionValue('--only');
const only = onlyArg
  ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean))
  : null;

// ---------------------------------------------------------------- catalog constants
// Read from the source so the harness fails loudly if the catalog drifts. The
// script itself cannot import src/cloud/catalog.ts (it is TypeScript/JSX).

const VOLC_DEFAULT_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';
const ALI_MODEL = 'qwen-audio-3.1-tts-flash';
const ALI_DEFAULT_VOICE = 'longanfengyue_v3.1';

function checkCatalogConstants() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'cloud', 'catalog.ts'), 'utf8');
  const problems = [];
  if (!src.includes(`VOLC_DEFAULT_VOICE = '${VOLC_DEFAULT_VOICE}'`)) {
    problems.push(`VOLC_DEFAULT_VOICE is not '${VOLC_DEFAULT_VOICE}' in src/cloud/catalog.ts`);
  }
  if (!new RegExp(`'${ALI_MODEL}':\\s*'${ALI_DEFAULT_VOICE}'`).test(src)) {
    problems.push(`ALI_DEFAULT_VOICE['${ALI_MODEL}'] is not '${ALI_DEFAULT_VOICE}'`);
  }
  if (problems.length) throw new Error(problems.join('; '));
}

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const results = [];
function check(name, ok, evidence = '') {
  results.push({ name, ok: !!ok, evidence });
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}${evidence ? `  — ${evidence}` : ''}`;
  console.log(line);
  return !!ok;
}
function note(label, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  console.log(`      · ${label}: ${text}`);
}
function preview(value, max = 220) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const KEY_ENV_VARS = ['DEEPSEEK_API_KEY', 'VOLC_API_KEY', 'DASHSCOPE_API_KEY'];

/** npm builds and Electron never need the real-key variables; keep them in the harness only. */
function childEnv() {
  const env = { ...process.env };
  for (const key of KEY_ENV_VARS) delete env[key];
  return env;
}

function runNpm(script, { allowFail = false } = {}) {
  console.log(`[e2e] npm run ${script}`);
  if (process.env.COSYVOICE_E2E_FAIL_RENDERER === '1' && script === 'build:renderer') {
    // self-test hook: proves a failed renderer build is fatal for UI runs
    console.log('[e2e] self-test: forcing build:renderer to fail');
    if (!allowFail) throw new Error('build:renderer failed (self-test)');
    return false;
  }
  const res = spawnSync('npm', ['run', script], {
    cwd: ROOT,
    stdio: 'inherit',
    env: childEnv(),
    shell: true,
  });
  if (res.status !== 0 && !allowFail) {
    throw new Error(`npm run ${script} exited with ${res.status}`);
  }
  return res.status === 0;
}

function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) newest = Math.max(newest, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return newest;
}

/**
 * Rebuild the electron main process; rebuild the renderer when dist/ is
 * missing or older than src/. A UI run must never execute against the previous
 * bundle: for a selected ui-* step a renderer build failure is fatal. The
 * restore-and-continue fallback stays only for an explicitly bridge-only
 * subset (e.g. `--only tts-volc`), where preload/main are all that matter.
 */
function ensureBuilds({ uiSelected = false } = {}) {
  runNpm('build:electron');

  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.log('[e2e] dist/index.html missing: building the renderer');
    runNpm('build:renderer');
    return;
  }
  const distAt = fs.statSync(distIndex).mtimeMs;
  const srcAt = fs.existsSync(path.join(ROOT, 'src')) ? newestMtime(path.join(ROOT, 'src')) : 0;
  if (srcAt <= distAt) {
    console.log('[e2e] dist/ is up to date: skipping build:renderer');
    return;
  }
  if (uiSelected) {
    console.log('[e2e] dist/ is stale and ui-* steps are selected: rebuilding the renderer (fatal on failure)');
    runNpm('build:renderer');
    return;
  }
  console.log('[e2e] dist/ is stale: trying build:renderer (another agent may be editing src/)');
  const backup = fs.mkdtempSync(path.join(os.tmpdir(), 'cosyvoice-dist-'));
  fs.cpSync(path.join(ROOT, 'dist'), backup, { recursive: true });
  const ok = runNpm('build:renderer', { allowFail: true });
  if (!ok) {
    console.log('[e2e] build:renderer failed: restoring the previous dist/ and using it');
    fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
    fs.cpSync(backup, path.join(ROOT, 'dist'), { recursive: true });
  }
  fs.rmSync(backup, { recursive: true, force: true });
}

// ---------------------------------------------------------------- CDP

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    };
    ws.onclose = () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP socket closed'));
      this.pending.clear();
    };
  }

  static async connect(port, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    let target = null;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await res.json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) break;
      } catch {
        /* not listening yet */
      }
      await sleep(250);
    }
    if (!target) throw new Error(`no CDP page target on port ${port}`);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket timeout')), 15_000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('CDP websocket error'));
      };
    });
    return new Cdp(ws);
  }

  send(method, params = {}, timeoutMs = 60_000) {
    const id = ++this.nextId;
    const request = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
    return Promise.race([
      request,
      sleep(timeoutMs).then(() => {
        this.pending.delete(id);
        throw new Error(`CDP ${method} timed out after ${timeoutMs} ms`);
      }),
    ]);
  }

  /** Runtime.evaluate with awaitPromise/returnByValue, retrying a dying context. */
  async evaluate(expression, timeoutMs = 60_000) {
    let lastError;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const r = await this.send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true },
          timeoutMs,
        );
        if (r.exceptionDetails) {
          const detail =
            r.exceptionDetails.exception?.description ||
            r.exceptionDetails.text ||
            'Runtime.evaluate exception';
          throw new Error(String(detail).split('\n')[0]);
        }
        return r.result ? r.result.value : undefined;
      } catch (e) {
        lastError = e;
        const text = String(e && e.message);
        if (!/context was destroyed|Cannot find context|Promise was collected/i.test(text)) {
          throw e;
        }
        await sleep(250);
      }
    }
    throw lastError;
  }

  /** Evaluate an expression and JSON-round-trip the value (promises awaited). */
  async json(expression) {
    const raw = await this.evaluate(
      `(async () => { try { return JSON.stringify(await (${expression})) ?? 'null'; } catch (e) { return JSON.stringify({ __error: String(e && e.message || e) }); } })()`,
    );
    const value = JSON.parse(raw ?? 'null');
    if (value && typeof value === 'object' && '__error' in value) {
      throw new Error(value.__error);
    }
    return value;
  }

  async bool(expression, timeoutMs = 60_000) {
    return (await this.evaluate(`(async () => !!(await (${expression})))()`, timeoutMs)) === true;
  }

  async waitFor(expression, timeoutMs = 30_000, interval = 200) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await this.bool(expression, 10_000)) return true;
      } catch {
        /* page/context still settling */
      }
      await sleep(interval);
    }
    return false;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

// ---------------------------------------------------------------- Electron app

class ElectronApp {
  constructor({ cdpPort, profileDir, env, logPath }) {
    this.cdpPort = cdpPort;
    this.profileDir = profileDir;
    this.logPath = logPath;
    this.log = '';
    this.exited = false;
    this.child = spawn(
      ELECTRON,
      [
        '.',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${profileDir}`,
        // A test window on a desktop can be reported as occluded; Chromium then
        // stops compositing frames and throttles rAF, which stalls both
        // captureScreenshot and the UI's own playback loop. Keep it live.
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-features=CalculateNativeWinOcclusion',
      ],
      {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const collect = (chunk) => {
      const text = String(chunk);
      this.log += text;
      try {
        fs.appendFileSync(this.logPath, text);
      } catch {
        /* temp dir gone */
      }
    };
    this.child.stdout.on('data', collect);
    this.child.stderr.on('data', collect);
    this.child.on('exit', () => {
      this.exited = true;
    });
    this.child.on('error', (e) => {
      this.log += `\n[e2e] spawn error: ${e.message}\n`;
    });
  }

  get pid() {
    return this.child.pid;
  }

  async close() {
    // Graceful Browser.close first (the app minimizes to tray on win.close).
    try {
      const version = await (await fetch(`http://127.0.0.1:${this.cdpPort}/json/version`)).json();
      if (version.webSocketDebuggerUrl) {
        const ws = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          ws.onopen = () => {
            ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
            setTimeout(() => {
              clearTimeout(timer);
              resolve();
            }, 500);
          };
          ws.onerror = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* CDP already gone */
    }
    const deadline = Date.now() + 6000;
    while (!this.exited && Date.now() < deadline) await sleep(150);
    if (!this.exited) {
      console.log('[e2e] Browser.close did not exit Electron: killing the process tree');
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(this.pid), '/T', '/F'], { windowsHide: true });
      } else {
        try {
          this.child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      const killDeadline = Date.now() + 5000;
      while (!this.exited && Date.now() < killDeadline) await sleep(100);
    }
    return this.exited;
  }
}

// ---------------------------------------------------------------- page-side helpers

const SETUP_LISTENER = `(() => {
  if (window.__cloudE2e && window.__cloudE2e.unsub) {
    try { window.__cloudE2e.unsub(); } catch {}
  }
  const box = { events: [], unsub: null, capturePcm: false, pcm: {} };
  box.unsub = window.studio.cloud.onTtsEvent((e) => {
    const rec = { type: e && e.type, jobId: e && e.jobId };
    if (!rec.type) { box.events.push({ type: 'unknown' }); return; }
    if (rec.type === 'chunk') {
      const pcm = e.pcm;
      rec.bytes = pcm && typeof pcm.byteLength === 'number' ? pcm.byteLength
        : pcm && typeof pcm.length === 'number' ? pcm.length : 0;
      // --real-positive writes the samples to a WAV; the mock modes keep the
      // box small by storing the byte count only.
      if (box.capturePcm && pcm) {
        let copy = null;
        if (pcm instanceof Uint8Array) copy = new Uint8Array(pcm);
        else if (pcm instanceof ArrayBuffer) copy = new Uint8Array(pcm.slice(0));
        else if (ArrayBuffer.isView(pcm)) {
          copy = new Uint8Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
        }
        if (copy && copy.byteLength) {
          const job = rec.jobId || 'default';
          (box.pcm[job] || (box.pcm[job] = [])).push(copy);
        }
      }
    } else if (rec.type === 'start') {
      rec.sampleRate = e.sampleRate;
      rec.segments = e.segments;
    } else if (rec.type === 'progress') {
      rec.done = e.done;
      rec.total = e.total;
    } else if (rec.type === 'done') {
      rec.metrics = e.metrics;
    } else if (rec.type === 'error') {
      rec.code = e.code;
      rec.message = e.message;
    }
    box.events.push(rec);
  });
  window.__cloudE2e = box;
  return true;
})()`;

// Small page-side DOM toolkit for the UI steps. React controlled inputs need
// the native prototype setter plus a bubbling `input` event; `.click()` is
// enough for every button (Electron's autoplay policy lets the AudioContext
// run without a trusted gesture, verified before these steps were written).
const UI_HELPERS = `(() => {
  const norm = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
  const all = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const byText = (sel, needle, root) =>
    all(sel, root).find((el) => norm(el.textContent).includes(needle)) || null;
  const setValue = (el, value) => {
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    desc.set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  window.__ui = { norm, all, byText, setValue };
  return true;
})()`;

async function resetEvents(cdp) {
  await cdp.evaluate(
    '(() => { window.__cloudE2e.events = []; window.__cloudE2e.pcm = {}; return true; })()',
  );
}

async function getEvents(cdp) {
  return cdp.json('window.__cloudE2e.events');
}

async function waitForEvent(cdp, predicateSrc, timeoutMs) {
  return cdp.bool(
    `new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (window.__cloudE2e.events.some((e) => (${predicateSrc}))) return resolve(true);
        if (Date.now() - t0 > ${timeoutMs}) return resolve(false);
        setTimeout(tick, 25);
      };
      tick();
    })`,
    timeoutMs + 15_000,
  );
}

function formatEventLog(events) {
  return `[${events
    .map((e) => {
      if (e.type === 'chunk') return `chunk(${e.bytes})`;
      if (e.type === 'error') return `error(${e.code}:${e.message})`;
      if (e.type === 'start') return `start(${e.sampleRate})`;
      if (e.type === 'progress') return `progress(${e.done}/${e.total})`;
      return e.type;
    })
    .join(', ')}]`;
}

// ---------------------------------------------------------------- request builders

function volcParams(sampleRate) {
  return {
    voiceId: VOLC_DEFAULT_VOICE,
    languageCode: 'zh',
    sampleRate,
    speed: 1,
    volume: 1,
    pitch: 0,
    instructions: '',
    fidelityBoost: true,
    dialectBoost: false,
    similarityBoost: false,
    textNormalization: true,
    markdownFilter: false,
    inlineTags: true,
    silenceMs: 0,
    pronunciation: [],
    ssml: false,
    sessionId: '',
    watermark: false,
  };
}

function aliParams(sampleRate) {
  return {
    model: ALI_MODEL,
    voice: ALI_DEFAULT_VOICE,
    sampleRate,
    rate: 1,
    pitch: 1,
    volume: 50,
    instruction: '',
    seed: null,
    languageHint: '',
    ssml: false,
    markdownFilter: false,
    pronunciation: [],
    replace: [],
  };
}

const TTS_TEXT = '云端语音合成测试，今天天气很好。'; // 16 chars, well under every segment limit
const TTS_CHARS = Array.from(TTS_TEXT).length;

async function setSecrets(cdp, value, providers = ['deepseek', 'volc', 'ali']) {
  for (const id of providers) {
    await cdp.json(`window.studio.cloud.setSecret(${JSON.stringify(id)}, ${JSON.stringify(value)})`);
  }
}

async function ensureOkKeys(cdp) {
  await setSecrets(cdp, 'mock-ok');
}

async function startJob(cdp, request) {
  return cdp.json(`window.studio.cloud.ttsStart(${JSON.stringify(request)})`);
}

/**
 * Shared assertions for a completed TTS job.
 * Returns { events, bytes, ok } after checking order, chunk alignment, byte total,
 * sample rate and done metrics.
 */
async function assertTtsJob({ cdp, name, jobId, sampleRate, ack, timeoutMs = 20_000 }) {
  check(`${name}: ttsStart ack ok`, ack && ack.ok === true, preview(ack));
  const settled = await waitForEvent(
    cdp,
    `e.type === 'done' || e.type === 'error'`,
    timeoutMs,
  );
  const events = await getEvents(cdp);
  const own = events.filter((e) => !e.jobId || e.jobId === jobId);
  note(`${name} events`, formatEventLog(own));
  if (!settled) {
    check(`${name}: terminal event`, false, `no done/error within ${timeoutMs} ms`);
    return { ok: false, events: own, bytes: 0 };
  }

  const first = own[0];
  const last = own[own.length - 1];
  const chunks = own.filter((e) => e.type === 'chunk');
  const errors = own.filter((e) => e.type === 'error');
  const bytes = chunks.reduce((sum, e) => sum + e.bytes, 0);
  const firstChunkAt = own.findIndex((e) => e.type === 'chunk');
  const lastChunkAt = own.map((e) => e.type).lastIndexOf('chunk');

  check(`${name}: no error event`, errors.length === 0, errors.length ? preview(errors) : '');
  check(`${name}: order start → chunks → done`, first?.type === 'start' && last?.type === 'done',
    `first=${first?.type}, last=${last?.type}`);
  const startAt = own.findIndex((e) => e.type === 'start');
  const doneAt = own.findIndex((e) => e.type === 'done');
  const chunksBeforeStart = firstChunkAt >= 0 && startAt >= 0 && firstChunkAt < startAt;
  const chunksAfterDone = lastChunkAt >= 0 && doneAt >= 0 && lastChunkAt > doneAt;
  check(`${name}: chunks strictly between start and done`, chunks.length > 0 && !chunksBeforeStart && !chunksAfterDone,
    `${chunks.length} chunk(s)`);
  check(`${name}: every chunk has an even byteLength`,
    chunks.every((e) => e.bytes > 0 && e.bytes % 2 === 0),
    chunks.map((e) => e.bytes).join(','));
  check(`${name}: start.sampleRate equals request`, first?.sampleRate === sampleRate,
    `start=${first?.sampleRate}, request=${sampleRate}`);

  // mock-cloud: sinePcm(Math.min(0.05 * chars, 3), rate) -> exactly round(0.05*chars*rate) samples
  const expectedSamples = Math.round(0.05 * TTS_CHARS * sampleRate);
  const actualSamples = bytes / 2;
  check(`${name}: total bytes ≈ 0.05 s × chars × rate × 2 (±2 samples)`,
    Math.abs(actualSamples - expectedSamples) <= 2,
    `samples=${actualSamples}, expected=${expectedSamples}`);

  const done = doneAt >= 0 ? own[doneAt] : undefined;
  if (done && done.type === 'done' && done.metrics) {
    const expectedSec = 0.05 * TTS_CHARS;
    const tolerance = 2 / sampleRate;
    check(`${name}: done.durationSec ≈ 0.05 × chars`,
      Math.abs(done.metrics.durationSec - expectedSec) <= tolerance,
      `durationSec=${done.metrics.durationSec}, expected=${expectedSec.toFixed(4)}`);
    check(`${name}: done.metrics.chars`, done.metrics.chars === TTS_TEXT.length,
      `chars=${done.metrics.chars}, expected=${TTS_TEXT.length}`);
  } else {
    check(`${name}: done carries metrics`, false, preview(done));
  }

  return { ok: true, events: own, bytes };
}

// ---------------------------------------------------------------- UI helpers (phase B)

const UI_TEXT = '今天天气很好，适合出门散步。'; // 16 chars, same shape as TTS_TEXT
const UI_SHOTS = path.join(ROOT, 'ui-shots');
/** Files this suite owns; removed before a UI run so old output cannot satisfy a check. */
const E2E_SHOTS = ['e2e-settings-cloud.png', 'e2e-synth.png', 'e2e-synth-volc.png',
  'e2e-polish-local.png', 'e2e-ali-48k.png', 'e2e-bad-key.png', 'e2e-ignored-tags.png'];
const CARD_NEEDLE = { deepseek: 'DeepSeek', volc: '火山引擎', ali: '阿里云百炼' };

/** Volc tag tokens straight from electron/cloud/markup.ts (the tuple tables). */
function volcTagTokens() {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'cloud', 'markup.ts'), 'utf8');
  const start = src.indexOf('const volcControl');
  const end = src.indexOf('const aliControlPairs');
  const slice = start >= 0 && end > start ? src.slice(start, end) : src;
  const tags = new Set();
  const re = /\[\s*'(\[[^'\]]+\])'\s*,\s*'[^']*'\s*\]/g;
  let m;
  while ((m = re.exec(slice))) tags.add(m[1]);
  return tags;
}

async function pinLightTheme(cdp) {
  await cdp.evaluate(`(() => {
    try { localStorage.setItem('cosy-studio-theme', 'light'); } catch {}
    if (window.__cosy) window.__cosy.setState({ theme: 'light' });
    return document.getElementById('app') ? document.getElementById('app').dataset.theme : null;
  })()`);
  await sleep(200);
  return cdp.json(`document.getElementById('app') ? document.getElementById('app').dataset.theme : null`);
}

async function screenshot(cdp, name) {
  const theme = await pinLightTheme(cdp);
  fs.mkdirSync(UI_SHOTS, { recursive: true });
  // An Electron window that is occluded or minimized can leave the compositor
  // without a fresh frame, and captureScreenshot waits for one. Bring it to the
  // front; if the surface still will not answer, fall back to the view capture,
  // and give a stalled compositor one more full round before failing the step.
  const capture = async () => {
    try {
      return await cdp.send('Page.captureScreenshot', { format: 'png' }, 15_000);
    } catch {
      try {
        return await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: false }, 15_000);
      } catch {
        return null;
      }
    }
  };
  let shot = null;
  for (let attempt = 0; attempt < 2 && !shot; attempt++) {
    try { await cdp.send('Page.bringToFront', {}, 5_000); } catch { /* headless */ }
    shot = await capture();
    if (!shot) await sleep(500);
  }
  if (!shot) throw new Error(`screenshot ${name}: no frame from Chromium`);
  const file = path.join(UI_SHOTS, name);
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  note(`screenshot ${name}`, `${file} (theme=${theme}, ${fs.statSync(file).size} bytes)`);
  return file;
}

/**
 * The wizard opens only when dl.status().modelInstalled is false, after an
 * async IPC. Ask the same source first: 'not-needed' is a settled signal, so a
 * late overlay can no longer be mistaken for "no wizard on this machine".
 */
async function dismissWizard(cdp) {
  let status = null;
  try {
    status = await cdp.json(
      `window.studio.dl.status().then((s) => ({ modelInstalled: !!s.modelInstalled }))`,
    );
  } catch {
    /* browser preview / no dl bridge: fall through to the overlay wait */
  }
  if (status && status.modelInstalled) {
    if (!(await cdp.bool(`!!document.querySelector('.setup-ovl')`))) return 'not-needed';
  } else {
    const appeared = await cdp.waitFor(`!!document.querySelector('.setup-ovl')`, 5000);
    if (!appeared) return 'absent';
  }
  await cdp.evaluate(`(() => {
    const overlay = document.querySelector('.setup-ovl');
    if (!overlay) return false;
    const btn = [...overlay.querySelectorAll('button')].find((b) =>
      (b.getAttribute('aria-label') || '') === '稍后再说'
      || (b.textContent || '').includes('稍后再说'));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  const gone = await cdp.waitFor(`!document.querySelector('.setup-ovl')`, 5000);
  return gone ? 'dismissed' : 'still-open';
}

async function goView(cdp, label, view) {
  await dismissWizard(cdp);
  const clicked = await cdp.bool(`(() => {
    const b = [...document.querySelectorAll('button[aria-label]')]
      .find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) return false;
  return cdp.waitFor(`window.__cosy.getState().view === ${JSON.stringify(view)}`, 5000);
}

async function openCloudSettings(cdp) {
  const reached = await goView(cdp, '设置', 'settings');
  if (!reached) return false;
  const clicked = await cdp.bool(`(() => {
    const b = [...document.querySelectorAll('[role="tab"]')]
      .find((x) => (x.textContent || '').includes('云端服务'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) return false;
  return cdp.waitFor(`window.__cosy.getState().settingsTab === 'cloud'`, 5000);
}

async function switchEngine(cdp, needle, engine) {
  await dismissWizard(cdp);
  const opened = await cdp.bool(`(() => {
    const b = document.querySelector('button[aria-label="合成引擎"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!opened) return false;
  const listed = await cdp.waitFor(`!!document.querySelector('.cs-dd-pop [role="option"]')`, 3000);
  if (!listed) return false;
  const picked = await cdp.bool(`(() => {
    const opts = [...document.querySelectorAll('.cs-dd-pop [role="option"]')];
    const el = opts.find((o) => (o.textContent || '').includes(${JSON.stringify(needle)}));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!picked) return false;
  return cdp.waitFor(`window.__cosy.getState().engine === ${JSON.stringify(engine)}`, 5000);
}

async function typeSynthText(cdp, text) {
  const ok = await cdp.bool(`(() => {
    const el = document.querySelector('textarea[aria-label="合成文本"]');
    if (!el) return false;
    window.__ui.setValue(el, ${JSON.stringify(text)});
    return true;
  })()`);
  if (ok) await cdp.waitFor(`window.__cosy.getState().text === ${JSON.stringify(text)}`, 3000);
  return ok;
}

async function clickButton(cdp, selector, needle) {
  return cdp.bool(`(() => {
    const root = document.querySelector(${JSON.stringify(selector)}) || document;
    const els = [...root.querySelectorAll('button')];
    const el = ${needle === null ? 'els[0]' : `els.find((b) => (b.textContent || '').includes(${JSON.stringify(needle)}))`};
    if (!el || el.disabled) return false;
    el.click();
    return true;
  })()`);
}

async function startSynthesis(cdp) {
  return cdp.bool(`(() => {
    const b = [...document.querySelectorAll('.synth-head-actions button')]
      .find((x) => (x.textContent || '').includes('开始合成'));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
}

async function stopSynthesis(cdp) {
  return cdp.bool(`(() => {
    const b = [...document.querySelectorAll('.synth-head-actions button')]
      .find((x) => (x.textContent || '').includes('停止'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}

async function waitHistory(cdp, before, timeoutMs = 20000) {
  return cdp.waitFor(`window.__cosy.getState().history.length > ${before}`, timeoutMs);
}

async function waitIdle(cdp, timeoutMs = 20000) {
  return cdp.waitFor(`window.__cosy.getState().status === 'idle'`, timeoutMs);
}

async function historyHead(cdp) {
  return cdp.json(`(() => {
    const it = window.__cosy.getState().history[0];
    if (!it) return null;
    return {
      id: it.id,
      engine: it.engine ?? 'local', sampleRate: it.sampleRate ?? null,
      duration: it.duration, chars: Array.from(it.text || '').length,
      voiceName: it.voiceName, text: it.text,
      timeline: Array.isArray(it.timeline) ? it.timeline : null,
    };
  })()`);
}

async function captureRowExportJson(cdp, id) {
  await cdp.evaluate(`(() => {
    window.__exportCapture = null;
    window.__restoreExportFile = window.__cosy.getState().exportFile;
    window.__cosy.setState({
      exportFile: async (name, text, mime) => {
        window.__exportCapture = { name, text, mime };
        return true;
      },
    });
    return true;
  })()`);
  try {
    const opened = await cdp.bool(`(() => {
      const b = [...document.querySelectorAll('button[data-row-export]')]
        .find((x) => x.getAttribute('data-row-export') === ${JSON.stringify(id)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!opened) return null;
    const listed = await cdp.waitFor(`!!document.querySelector('.hist-row-menu')`, 3000);
    if (!listed) return null;
    const clicked = await cdp.bool(`(() => {
      const b = [...document.querySelectorAll('.hist-row-menu button')]
        .find((x) => (x.textContent || '').includes('JSON'));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!clicked) return null;
    const got = await cdp.waitFor(`!!window.__exportCapture`, 3000);
    if (!got) return null;
    const captured = await cdp.json(`window.__exportCapture`);
    try {
      return JSON.parse(captured.text);
    } catch {
      return null;
    }
  } finally {
    await cdp.evaluate(`(() => {
      if (window.__restoreExportFile) {
        window.__cosy.setState({ exportFile: window.__restoreExportFile });
      }
      return true;
    })()`);
  }
}

/** Volc streaming TTS requests the mock has seen, in arrival order. */
function volcStreamRequests(mock) {
  return mock.requests.filter(
    (r) => r.provider === 'volc' && /\/text-to-speech\/[^/]+\/streaming$/.test(r.path),
  );
}

/** Change volc params directly through the zustand store (phase C steps only). */
async function setVolcParams(cdp, patch) {
  return cdp.bool(`(() => {
    const s = window.__cosy.getState();
    window.__cosy.setState({ volcParams: { ...s.volcParams, ...${JSON.stringify(patch)} } });
    return true;
  })()`);
}

/** Text of the 本次结果 card's label (runLabel for a completed cloud run). */
function resultLabelExpr() {
  return `(() => {
    const card = [...document.querySelectorAll('.synth-card')]
      .find((c) => (c.textContent || '').includes('本次结果'));
    const el = card && card.querySelector('.synth-count');
    return el ? el.textContent.trim() : null;
  })()`;
}

/** Text of the ignored-tags notice inside the 本次结果 card, or null.
 *  CloudExpression and CloudParams also use .cloud-note, so scope the query. */
function ignoredNoteExpr() {
  return `(() => {
    const card = [...document.querySelectorAll('.synth-card')]
      .find((c) => (c.textContent || '').includes('本次结果'));
    const el = card && card.querySelector('.cloud-note');
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null;
  })()`;
}

// ---------------------------------------------------------------- settings card helpers

async function cardInputExpr(id) {
  return `[...document.querySelectorAll('.cloud-card input[type="password"]')]
    .find((el) => (el.getAttribute('aria-label') || '').includes(${JSON.stringify(CARD_NEEDLE[id])}))`;
}

async function settingsCard(cdp, id) {
  const input = await cardInputExpr(id);
  return cdp.json(`(() => {
    const input = ${input};
    if (!input) return null;
    const card = input.closest('.cloud-card');
    const test = card.querySelector('.cloud-test');
    return {
      placeholder: input.placeholder,
      value: input.value,
      test: test ? { text: (test.textContent || '').trim(), cls: test.className } : null,
    };
  })()`);
}

async function setCardDraft(cdp, id, value) {
  const input = await cardInputExpr(id);
  return cdp.bool(`(() => {
    const input = ${input};
    if (!input) return false;
    window.__ui.setValue(input, ${JSON.stringify(value)});
    return true;
  })()`);
}

async function clickCardSave(cdp, id) {
  const input = await cardInputExpr(id);
  return cdp.bool(`(() => {
    const input = ${input};
    if (!input) return false;
    const card = input.closest('.cloud-card');
    const save = [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '保存');
    if (!save || save.disabled) return false;
    save.click();
    return true;
  })()`);
}

async function saveCardKey(cdp, id, value) {
  if (!(await setCardDraft(cdp, id, value))) return false;
  await sleep(150); // let React commit the controlled-input state
  return clickCardSave(cdp, id);
}

async function clickCardTest(cdp, id) {
  const input = await cardInputExpr(id);
  return cdp.bool(`(() => {
    const input = ${input};
    if (!input) return false;
    const card = input.closest('.cloud-card');
    const b = [...card.querySelectorAll('button')].find((x) => (x.textContent || '').includes('测试连接'));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
}

async function waitCardTest(cdp, id, needle, timeoutMs = 35000) {
  const input = await cardInputExpr(id);
  return cdp.waitFor(`(() => {
    const input = ${input};
    const card = input && input.closest('.cloud-card');
    const test = card && card.querySelector('.cloud-test');
    return !!test && (test.textContent || '').includes(${JSON.stringify(needle)});
  })()`, timeoutMs);
}

async function setSampleRateUI(cdp, label, expected) {
  const opened = await cdp.bool(`(() => {
    const b = document.querySelector('button[aria-label="采样率"]');
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`);
  if (!opened) return false;
  const listed = await cdp.waitFor(`!!document.querySelector('.cs-dd-pop [role="option"]')`, 3000);
  if (!listed) return false;
  const picked = await cdp.bool(`(() => {
    const opts = [...document.querySelectorAll('.cs-dd-pop [role="option"]')];
    const el = opts.find((o) => (o.textContent || '').includes(${JSON.stringify(label)}));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!picked) return false;
  return cdp.waitFor(`window.__cosy.getState().aliParams.sampleRate === ${expected}`, 3000);
}

/** Make sure the renderer's cloud snapshot reflects the main-process store. */
async function refreshCloudStore(cdp) {
  await cdp.bool(`window.__cosy.getState().refreshCloud().then(() => true)`);
  await sleep(100);
  return cdp.json(`window.__cosy.getState().cloud`);
}

async function ensureCloudKeys(cdp) {
  await setSecrets(cdp, 'mock-ok');
  return refreshCloudStore(cdp);
}

/** Steps that switch to mock-slow / mock-bad must restore mock-ok even on throw. */
async function withRestoredKeys(cdp, fn) {
  try {
    return await fn();
  } finally {
    try {
      await setSecrets(cdp, 'mock-ok');
      await refreshCloudStore(cdp);
      await cdp.bool(`(async () => {
        window.__cosy.setState({ cloudCatalogs: {}, cloudVoiceStatus: {} });
        await Promise.all(['volc', 'ali', 'minimax'].map((p) => window.__cosy.getState().loadCloudCatalog(p, true)));
        return true;
      })()`);
    } catch {
      /* the step's own error is the one worth reporting */
    }
  }
}

// ---------------------------------------------------------------- steps (phase A)

const steps = [
  {
    name: 'isolation',
    run: async ({ cdp, profileDir }) => {
      const info = await cdp.json('window.studio.app.info()');
      note('app.info.userData', info.userData);
      note('app.info.version', info.version);
      const same =
        process.platform === 'win32'
          ? path.resolve(info.userData).toLowerCase() === path.resolve(profileDir).toLowerCase()
          : path.resolve(info.userData) === path.resolve(profileDir);
      check('isolation: --user-data-dir becomes app.getPath("userData")', same,
        `userData=${info.userData}`);
    },
  },

  {
    name: 'fresh-config',
    run: async ({ cdp }) => {
      await setSecrets(cdp, null);
      const config = await cdp.json('window.studio.cloud.config()');
      note('config', config);
      check('config: safeStorage encryption available', config.encryption === true,
        `encryption=${config.encryption}`);
      for (const id of ['deepseek', 'volc', 'ali']) {
        check(`config: fresh ${id} secret is set:false`, config.secrets[id]?.set === false,
          preview(config.secrets[id]));
      }
    },
  },

  {
    name: 'disk-keys',
    run: async ({ cdp, profileDir }) => {
      await ensureOkKeys(cdp);
      const config = await cdp.json('window.studio.cloud.config()');
      note('config after save', config);
      for (const id of ['deepseek', 'volc', 'ali']) {
        const secret = config.secrets[id];
        check(`setSecret: ${id} set:true`, secret?.set === true, preview(secret));
        check(`setSecret: ${id} hint hides the key`,
          typeof secret?.hint === 'string' && secret.hint.length > 0 && !secret.hint.includes('mock-ok'),
          `hint=${JSON.stringify(secret?.hint)}`);
      }
      const file = path.join(profileDir, 'cloud.json');
      const exists = fs.existsSync(file);
      check('cloud.json written to userData', exists, file);
      if (exists) {
        const raw = fs.readFileSync(file, 'utf8');
        note('cloud.json size', `${Buffer.byteLength(raw)} bytes`);
        check('cloud.json does not contain the plaintext key', !raw.includes('mock-ok'),
          `contains plaintext=${raw.includes('mock-ok')}`);
        check('cloud.json carries the v:1 envelope', raw.includes('"v":1'), preview(raw, 160));
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        check('cloud.json secrets are ciphertext strings',
          !!parsed && ['deepseek', 'volc', 'ali'].every((id) => typeof parsed.secrets?.[id] === 'string' && parsed.secrets[id] !== 'mock-ok'),
          parsed ? Object.keys(parsed.secrets || {}).join(',') : 'unparsable');
      }
    },
  },

  {
    name: 'test-connections',
    run: async ({ cdp }) => {
      await ensureOkKeys(cdp);
      const deepseek = await cdp.json(`window.studio.cloud.test({ provider: 'deepseek' })`);
      note('test deepseek', deepseek);
      check('test: deepseek ok:true', deepseek.ok === true, preview(deepseek));

      const volc = await cdp.json(
        `window.studio.cloud.test({ provider: 'volc', voiceId: ${JSON.stringify(VOLC_DEFAULT_VOICE)} })`,
      );
      note('test volc', volc);
      check('test: volc ok:true', volc.ok === true, preview(volc));

      const ali = await cdp.json(
        `window.studio.cloud.test({ provider: 'ali', model: ${JSON.stringify(ALI_MODEL)}, voice: ${JSON.stringify(ALI_DEFAULT_VOICE)} })`,
      );
      note('test ali', ali);
      check('test: ali ok:true', ali.ok === true, preview(ali));
    },
  },

  {
    name: 'polish-volc',
    run: async ({ cdp }) => {
      await ensureOkKeys(cdp);
      const request = {
        reqId: 'e2e-polish-volc-1',
        text: '今天真开心。',
        target: 'volc',
        preserveWords: false,
        density: 'medium',
        extra: '',
        volcClosedSet: true,
      };
      const result = await cdp.json(`window.studio.cloud.polish(${JSON.stringify(request)})`);
      note('polish result', result);
      check('polish: ok:true', result.ok === true, preview(result));
      const text = typeof result.text === 'string' ? result.text : '';
      check('polish: returned text contains a tag', /\[[^\]]+\]/.test(text), `text=${JSON.stringify(text)}`);
      check('polish: still contains the original words', text.includes('今天真开心'), `text=${JSON.stringify(text)}`);
      check('polish: removedTags is an array', Array.isArray(result.removedTags), preview(result.removedTags));
    },
  },

  {
    name: 'tts-volc',
    run: async ({ cdp }) => {
      await ensureOkKeys(cdp);
      await resetEvents(cdp);
      const jobId = 'e2e-tts-volc-24000';
      const ack = await startJob(cdp, {
        jobId,
        engine: 'volc',
        text: TTS_TEXT,
        params: volcParams(24000),
      });
      await assertTtsJob({ cdp, name: 'tts-volc@24000', jobId, sampleRate: 24000, ack });
    },
  },

  {
    name: 'tts-ali',
    run: async ({ cdp }) => {
      await ensureOkKeys(cdp);
      await resetEvents(cdp);
      const jobId = 'e2e-tts-ali-48000';
      const ack = await startJob(cdp, {
        jobId,
        engine: 'ali',
        text: TTS_TEXT,
        params: aliParams(48000),
      });
      await assertTtsJob({ cdp, name: 'tts-ali@48000', jobId, sampleRate: 48000, ack });
    },
  },

  {
    name: 'cancel',
    run: async ({ cdp }) => {
      // mock-slow sends one audio frame, then stalls for 60 s.
      await setSecrets(cdp, 'mock-slow', ['volc']);
      await resetEvents(cdp);
      const jobId = 'e2e-cancel-1';
      const ack = await startJob(cdp, {
        jobId,
        engine: 'volc',
        text: TTS_TEXT,
        params: volcParams(24000),
      });
      check('cancel: ttsStart ack ok', ack && ack.ok === true, preview(ack));
      const gotChunk = await waitForEvent(cdp, `e.type === 'chunk'`, 10_000);
      check('cancel: first chunk arrived before cancelling', gotChunk);
      const before = await getEvents(cdp);
      const cancel = await cdp.json(`window.studio.cloud.ttsCancel(${JSON.stringify(jobId)})`);
      note('ttsCancel ack', cancel);
      check('cancel: ttsCancel reports ok', cancel && cancel.ok === true, preview(cancel));

      // Wait up to 2 s for the job to reach a terminal state.
      const terminal = await waitForEvent(cdp, `e.type === 'done' || e.type === 'error'`, 2_000);
      const at2s = await getEvents(cdp);
      await sleep(3_000);
      const at5s = await getEvents(cdp);

      const own2 = at2s.filter((e) => !e.jobId || e.jobId === jobId);
      const own5 = at5s.filter((e) => !e.jobId || e.jobId === jobId);
      note('cancel events (after 2 s)', formatEventLog(own2));
      note('cancel events (after 5 s)', formatEventLog(own5));

      const doneEvents = own5.filter((e) => e.type === 'done');
      check('cancel: no done event', doneEvents.length === 0, `${doneEvents.length} done`);
      const chunksAtCancel = before.filter((e) => e.type === 'chunk').length;
      const chunksAt5s = own5.filter((e) => e.type === 'chunk').length;
      check('cancel: no audio chunk after ttsCancel', chunksAt5s <= chunksAtCancel,
        `before=${chunksAtCancel}, after=${chunksAt5s}`);
      check('cancel: job reaches idle within 2 s', terminal,
        terminal ? 'terminal event seen' : 'no done/error within 2 s');
      const terminalErrors = own5.filter((e) => e.type === 'error');
      if (terminalErrors.length) {
        // ipc.ts runJob reports an aborted job as CloudError('cancelled'); that is
        // the expected idle signal, not a failure.
        check('cancel: terminal error is code=cancelled',
          terminalErrors.every((e) => e.code === 'cancelled'),
          terminalErrors.map((e) => e.code).join(','));
      }
      check('cancel: nothing else arrives for 3 s after idle', own5.length === own2.length,
        `events at 2 s=${own2.length}, at 5 s=${own5.length}`);

      await setSecrets(cdp, 'mock-ok', ['volc']);
    },
  },

  {
    name: 'bad-key',
    run: async ({ cdp }) => {
      await setSecrets(cdp, 'mock-bad');
      try {
        const deepseek = await cdp.json(`window.studio.cloud.test({ provider: 'deepseek' })`);
        note('bad test deepseek', deepseek);
        check('bad key: deepseek test code=auth', deepseek.ok === false && deepseek.code === 'auth',
          preview(deepseek));

        const volc = await cdp.json(
          `window.studio.cloud.test({ provider: 'volc', voiceId: ${JSON.stringify(VOLC_DEFAULT_VOICE)} })`,
        );
        note('bad test volc', volc);
        check('bad key: volc test code=auth', volc.ok === false && volc.code === 'auth', preview(volc));

        const ali = await cdp.json(
          `window.studio.cloud.test({ provider: 'ali', model: ${JSON.stringify(ALI_MODEL)}, voice: ${JSON.stringify(ALI_DEFAULT_VOICE)} })`,
        );
        note('bad test ali', ali);
        check('bad key: ali test code=auth', ali.ok === false && ali.code === 'auth', preview(ali));

        for (const engine of ['volc', 'ali']) {
          await resetEvents(cdp);
          const jobId = `e2e-bad-${engine}`;
          const sampleRate = engine === 'volc' ? 24000 : 48000;
          const ack = await startJob(cdp, {
            jobId,
            engine,
            text: TTS_TEXT,
            params: engine === 'volc' ? volcParams(sampleRate) : aliParams(sampleRate),
          });
          await waitForEvent(cdp, `e.type === 'error'`, 20_000);
          const events = (await getEvents(cdp)).filter((e) => !e.jobId || e.jobId === jobId);
          note(`bad tts ${engine} events`, formatEventLog(events));
          const errors = events.filter((e) => e.type === 'error');
          check(`bad key: ${engine} ttsStart ack ok (key present, stream fails later)`,
            ack && ack.ok === true, preview(ack));
          check(`bad key: ${engine} tts emits error code=auth`,
            errors.length === 1 && errors[0].code === 'auth', preview(errors));
          check(`bad key: ${engine} tts never emits done`, !events.some((e) => e.type === 'done'));
        }
      } finally {
        await setSecrets(cdp, 'mock-ok');
      }
    },
  },

  // ------------------------------------------------------------ phase B: UI clicks

  {
    name: 'ui-setup-synth',
    run: async ({ cdp }) => {
      const mounted = await cdp.waitFor(
        `window.__cosy && window.__cosy.getState && document.querySelector('.cs-nav')`,
        25_000,
      );
      check('ui: React app mounted', mounted);
      const wizard = await dismissWizard(cdp);
      check('ui: setup wizard settled (dismissed or not needed)',
        wizard === 'dismissed' || wizard === 'not-needed', wizard);
      const reached = await goView(cdp, '合成', 'synth');
      check('ui: reached 合成 page', reached, `view=${await cdp.json('window.__cosy.getState().view')}`);
      const composer = await cdp.bool(`!!document.querySelector('textarea[aria-label="合成文本"]')`);
      check('ui: synth composer visible', composer);
      const theme = await pinLightTheme(cdp);
      check('ui: light theme', theme === 'light', `data-theme=${theme}`);
    },
  },

  {
    name: 'ui-settings-keys',
    run: async ({ cdp }) => {
      const reached = await openCloudSettings(cdp);
      check('ui-settings: reached 设置 → 云端服务', reached);
      const cards = await cdp.waitFor(`document.querySelectorAll('.cloud-card').length >= 3`, 8000);
      check('ui-settings: cloud service cards rendered', cards,
        `cards=${await cdp.json(`document.querySelectorAll('.cloud-card').length`)}`);
      await cdp.waitFor(`window.__cosy.getState().cloud !== null`, 5000);

      for (const id of ['deepseek', 'volc', 'ali']) {
        const saved = await saveCardKey(cdp, id, 'mock-ok');
        check(`ui-settings: ${id} 保存 clicked`, saved);
        const ok = await waitCardTest(cdp, id, '已保存', 10_000);
        const card = await settingsCard(cdp, id);
        check(`ui-settings: ${id} shows the saved state with the masked hint`,
          ok && !!card && card.value === '' && String(card.placeholder).includes('已保存')
            && String(card.placeholder).includes('…') && !String(card.placeholder).includes('mock-ok'),
          JSON.stringify(card));
      }

      // A key with an internal space is a copy/paste mistake: the card must
      // show the error and keep the draft for correction.
      const draft = 'bad key 123';
      await setCardDraft(cdp, 'deepseek', draft);
      await sleep(150);
      const saveBad = await clickCardSave(cdp, 'deepseek');
      check('ui-settings: save of a space-containing key clicked', saveBad);
      const bad = await waitCardTest(cdp, 'deepseek', 'Key 格式不对', 10_000);
      const badCard = await settingsCard(cdp, 'deepseek');
      check('ui-settings: space-containing key shows an error', bad, JSON.stringify(badCard?.test));
      check('ui-settings: rejected draft is kept', badCard && badCard.value === draft,
        `value=${JSON.stringify(badCard && badCard.value)}`);
      await setCardDraft(cdp, 'deepseek', '');

      await cdp.evaluate(`(() => { const el = document.querySelector('.cloud-cards'); if (el) el.scrollIntoView({ block: 'center' }); return true; })()`);
      await sleep(300);
      const shot = await screenshot(cdp, 'e2e-settings-cloud.png');
      check('ui-settings: screenshot written', fs.existsSync(shot), shot);
    },
  },

  {
    name: 'ui-test-connections',
    run: async ({ cdp }) => {
      await ensureCloudKeys(cdp);
      const reached = await openCloudSettings(cdp);
      check('ui-test: reached 设置 → 云端服务', reached);
      await cdp.waitFor(`document.querySelectorAll('.cloud-card').length >= 3`, 8000);
      for (const id of ['deepseek', 'volc', 'ali']) {
        const clicked = await clickCardTest(cdp, id);
        check(`ui-test: ${id} 测试连接 clicked`, clicked);
        const ok = await waitCardTest(cdp, id, '连接成功', 35_000);
        const card = await settingsCard(cdp, id);
        check(`ui-test: ${id} success line`, ok && !!card?.test && card.test.cls.includes('ok'),
          JSON.stringify(card?.test));
      }
    },
  },

  {
    name: 'ui-polish-local',
    run: async ({ cdp }) => {
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const local = await switchEngine(cdp, 'CosyVoice3', 'local');
      check('ui-polish: engine is 本地', local);
      const typed = await typeSynthText(cdp, UI_TEXT);
      check('ui-polish: text typed', typed, UI_TEXT);

      const clicked = await cdp.bool(`(() => {
        const b = document.querySelector('button[aria-label="AI 润色"]');
        if (!b || b.disabled) return false;
        b.click();
        return true;
      })()`);
      check('ui-polish: AI 润色 clicked', clicked);

      const previewReady = await cdp.waitFor(
        `!!document.querySelector('.polish-preview') && document.querySelectorAll('.polish-preview mark.polish-tag').length > 0`,
        20_000,
      );
      const marks = await cdp.json(
        `[...document.querySelectorAll('.polish-preview mark.polish-tag')].map((m) => m.textContent)`,
      );
      note('ui-polish preview marks', marks);
      check('ui-polish: preview shows a tag', previewReady && marks.length > 0, JSON.stringify(marks));
      check('ui-polish: local preview uses <strong> pair tags',
        marks.includes('<strong>') && marks.includes('</strong>'), JSON.stringify(marks));
      await screenshot(cdp, 'e2e-polish-local.png');

      const accepted = await clickButton(cdp, '.polish-actions', '采用');
      check('ui-polish: 采用 clicked', accepted);
      const tagged = await cdp.waitFor(
        `window.__cosy.getState().text.includes('<strong>') && document.querySelector('textarea[aria-label="合成文本"]').value.includes('<strong>')`,
        5000,
      );
      const acceptedValue = await cdp.json(`document.querySelector('textarea[aria-label="合成文本"]').value`);
      check('ui-polish: textarea contains the tag after 采用', tagged, preview(acceptedValue));

      const undone = await clickButton(cdp, '.polish-undo', '撤销');
      check('ui-polish: 撤销 clicked', undone);
      const restored = await cdp.waitFor(
        `window.__cosy.getState().text === ${JSON.stringify(UI_TEXT)} && document.querySelector('textarea[aria-label="合成文本"]').value === ${JSON.stringify(UI_TEXT)}`,
        5000,
      );
      check('ui-polish: 撤销 restores the original text', restored,
        preview(await cdp.json(`document.querySelector('textarea[aria-label="合成文本"]').value`)));
    },
  },

  {
    name: 'ui-tts-volc',
    run: async ({ cdp }) => {
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-volc: engine switched to 火山 through the dropdown', switched,
        `engine=${await cdp.json('window.__cosy.getState().engine')}`);
      await typeSynthText(cdp, TTS_TEXT);

      // A finished run can leave its panel mounted (result or undo bar) after
      // the previous step; close it so this click starts a fresh volc run
      // instead of toggling the old panel.
      await cdp.bool(`(() => {
        const b = [...document.querySelectorAll('.polish-actions button')]
          .find((x) => (x.textContent || '').trim() === '放弃');
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await cdp.waitFor(`!document.querySelector('.polish-panel')`, 3000);

      const clicked = await cdp.bool(`(() => {
        const b = document.querySelector('button[aria-label="AI 润色"]');
        if (!b || b.disabled) return false;
        b.click();
        return true;
      })()`);
      check('ui-volc: AI 润色 clicked', clicked);
      const previewReady = await cdp.waitFor(
        `!!document.querySelector('.polish-preview') && document.querySelectorAll('.polish-preview mark.polish-tag').length > 0`,
        20_000,
      );
      const marks = await cdp.json(
        `[...document.querySelectorAll('.polish-preview mark.polish-tag')].map((m) => ({ text: m.textContent, title: m.getAttribute('title') }))`,
      );
      const tokens = marks.map((m) => m.text);
      const tags = volcTagTokens();
      check('ui-volc: polish preview shows a tag', previewReady && marks.length > 0, JSON.stringify(tokens));
      check('ui-volc: every preview tag is volc-valid',
        marks.length > 0 && tokens.every((t) => tags.has(t)),
        `tokens=${JSON.stringify(tokens)} knownVolcTags=${tags.size}`);
      check('ui-volc: preview marks carry the Chinese label',
        marks.length > 0 && marks.every((m) => !!m.title), JSON.stringify(marks.map((m) => m.title)));
      await clickButton(cdp, '.polish-actions', '放弃');
      await cdp.waitFor(`!document.querySelector('.polish-panel')`, 3000);

      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-volc: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      check('ui-volc: history grew', grew, `history=${h0}→${await cdp.json(`window.__cosy.getState().history.length`)}`);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-volc: idle reached', idle, `status=${await cdp.json('window.__cosy.getState().status')}`);
      const head = await historyHead(cdp);
      note('ui-volc history[0]', head);
      check('ui-volc: history[0].engine is volc', head && head.engine === 'volc', preview(head));
      check('ui-volc: history[0].sampleRate is 24000', head && head.sampleRate === 24000, preview(head));
      check('ui-volc: duration ≈ 0.05 × chars',
        head && Math.abs(head.duration - 0.05 * head.chars) <= 0.01,
        head ? `duration=${head.duration}, chars=${head.chars}` : 'no item');
      const volcTimeline = head && head.timeline;
      check('ui-volc: alignment mapped into history timeline',
        Array.isArray(volcTimeline) && volcTimeline.length > 0
          && volcTimeline.every((s) => typeof s.text === 'string' && s.text.trim()
            && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start),
        preview(volcTimeline));
      const volcClock = await cdp.bool(`!!document.querySelector('button[aria-label="时间轴"]')`);
      check('ui-volc: timeline button visible when alignment exists', volcClock);
      await screenshot(cdp, 'e2e-synth-volc.png');
    },
  },

  {
    name: 'ui-tts-ali48k',
    run: async ({ cdp }) => {
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '百炼', 'ali');
      check('ui-ali: engine switched to 百炼 through the dropdown', switched,
        `engine=${await cdp.json('window.__cosy.getState().engine')}`);
      await typeSynthText(cdp, TTS_TEXT);
      const catalogReady = await cdp.waitFor(
        `window.__cosy.getState().cloudCatalogs.ali?.status === 'ready'`,
        15000,
      );
      check('ui-ali: catalog ready before run', catalogReady);

      const openedParams = await cdp.bool(`(() => {
        const b = document.querySelector('.synth-quick-row');
        if (!b) return false;
        b.click();
        return true;
      })()`);
      const paramsVisible = openedParams && await cdp.waitFor(
        `!!document.querySelector('[role="dialog"][aria-label="合成参数"]')`,
        3000,
      );
      const rateSet = await setSampleRateUI(cdp, '48 kHz', 48000);
      check('ui-ali: 采样率 set to 48 kHz through the dropdown', rateSet,
        `sampleRate=${await cdp.json('window.__cosy.getState().aliParams.sampleRate')}`);
      await cdp.bool(`(() => {
        const d = document.querySelector('[role="dialog"][aria-label="合成参数"]');
        const b = d && d.querySelector('button[aria-label="关闭"]');
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await cdp.waitFor(`!document.querySelector('.params-modal')`, 3000);
      note('ui-ali: params dialog opened', paramsVisible);

      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-ali: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      check('ui-ali: history grew', grew, `history=${h0}→${await cdp.json(`window.__cosy.getState().history.length`)}`);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-ali: idle reached', idle, `status=${await cdp.json('window.__cosy.getState().status')}`);
      const head = await historyHead(cdp);
      note('ui-ali history[0]', head);
      check('ui-ali: history[0].engine is ali', head && head.engine === 'ali', preview(head));
      check('ui-ali: history[0].sampleRate is 48000', head && head.sampleRate === 48000, preview(head));
      const aliTimeline = head && head.timeline;
      check('ui-ali: sentence-end timestamps mapped into history timeline',
        Array.isArray(aliTimeline) && aliTimeline.length > 0
          && aliTimeline.every((s) => typeof s.text === 'string' && s.text.trim()
            && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start),
        preview(aliTimeline));
      const aliClock = await cdp.bool(`!!document.querySelector('button[aria-label="时间轴"]')`);
      check('ui-ali: timeline button visible when timestamps exist', aliClock);
      const wav = await cdp.json(`(async () => {
        const it = window.__cosy.getState().history[0];
        if (!it || !it.audio) return null;
        const buf = await it.audio.arrayBuffer();
        const dv = new DataView(buf);
        return {
          size: buf.byteLength,
          riff: String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)),
          headerRate: dv.getUint32(24, true),
        };
      })()`);
      note('ui-ali WAV header', wav);
      check('ui-ali: WAV header sample rate (bytes 24–27) is 48000',
        wav && wav.riff === 'RIFF' && wav.headerRate === 48000, preview(wav));
      await screenshot(cdp, 'e2e-ali-48k.png');
    },
  },

  {
    name: 'ui-timeline-gating',
    run: async ({ cdp }) => withRestoredKeys(cdp, async () => {
      const withTimeline = await historyHead(cdp);
      check('ui-timeline: previous run carries a timeline', withTimeline && Array.isArray(withTimeline.timeline)
        && withTimeline.timeline.length > 0, preview(withTimeline));

      await goView(cdp, '合成历史', 'history');
      const exportedWith = withTimeline && withTimeline.id
        ? await captureRowExportJson(cdp, withTimeline.id)
        : null;
      const itemWith = exportedWith && exportedWith.items && exportedWith.items[0];
      check('ui-timeline: JSON export keeps timeline when present',
        itemWith && Array.isArray(itemWith.timeline) && itemWith.timeline.length > 0,
        preview(itemWith));

      await setSecrets(cdp, 'mock-noalign', ['volc']);
      await refreshCloudStore(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-timeline: engine is 火山 for no-alignment run', switched);
      await cdp.waitFor(`window.__cosy.getState().cloudCatalogs.volc?.status === 'ready'`, 15000);
      await typeSynthText(cdp, TTS_TEXT);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-timeline: no-alignment run started', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-timeline: no-alignment run completed', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);
      await cdp.waitFor(`!!document.querySelector('.synth-result')`, 3000);
      const noTimeline = await historyHead(cdp);
      check('ui-timeline: history has no timeline when provider omits alignment',
        noTimeline && noTimeline.timeline === null, preview(noTimeline));
      check('ui-timeline: lastTimeline is empty',
        (await cdp.json(`window.__cosy.getState().lastTimeline.length`)) === 0);
      const clockHidden = await cdp.bool(`!document.querySelector('button[aria-label="时间轴"]')`);
      check('ui-timeline: timeline button hidden without alignment', clockHidden);

      await goView(cdp, '合成历史', 'history');
      const exportedWithout = noTimeline && noTimeline.id
        ? await captureRowExportJson(cdp, noTimeline.id)
        : null;
      const itemWithout = exportedWithout && exportedWithout.items && exportedWithout.items[0];
      check('ui-timeline: JSON export omits timeline when unavailable',
        itemWithout && !('timeline' in itemWithout), preview(itemWithout));
    }),
  },

  {
    name: 'ui-cancel',
    run: async ({ cdp }) => withRestoredKeys(cdp, async () => {
      await setSecrets(cdp, 'mock-slow', ['volc']);
      await refreshCloudStore(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-cancel: engine is 火山', switched);
      await typeSynthText(cdp, TTS_TEXT);
      await resetEvents(cdp);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);

      const started = await startSynthesis(cdp);
      check('ui-cancel: 开始合成 clicked', started);
      const generating = await cdp.waitFor(`window.__cosy.getState().status === 'generating'`, 8000);
      check('ui-cancel: generating', generating);
      const chunk = await cdp.waitFor(
        `window.__cloudE2e.events.some((e) => e.type === 'chunk')`,
        10_000,
      );
      check('ui-cancel: first chunk arrived', chunk);
      const buttons = await cdp.json(
        `[...document.querySelectorAll('.synth-head-actions button')].map((b) => ({ text: (b.textContent || '').trim(), disabled: b.disabled }))`,
      );
      note('ui-cancel header buttons', buttons);
      note('ui-cancel events', formatEventLog(await getEvents(cdp)));
      const stopReady = await cdp.waitFor(
        `[...document.querySelectorAll('.synth-head-actions button')].some((b) => (b.textContent || '').includes('停止'))`,
        3000,
      );
      note('ui-cancel stop button visible', stopReady);

      const t0 = Date.now();
      const stopped = await stopSynthesis(cdp);
      check('ui-cancel: 停止 clicked', stopped);
      const idle = await waitIdle(cdp, 2000);
      check('ui-cancel: idle within 2 s', idle, `${Date.now() - t0} ms`);

      await sleep(2000);
      const h1 = await cdp.json(`window.__cosy.getState().history.length`);
      check('ui-cancel: no new history item', h1 === h0, `history=${h0}→${h1}`);
      const doneCount = await cdp.json(
        `window.__cloudE2e.events.filter((e) => e.type === 'done').length`,
      );
      check('ui-cancel: no done event arrived', doneCount === 0, `done=${doneCount}`);
    }),
  },

  {
    name: 'ui-bad-key',
    run: async ({ cdp }) => withRestoredKeys(cdp, async () => {
      await setSecrets(cdp, 'mock-bad');
      const reached = await openCloudSettings(cdp);
      check('ui-bad: reached 设置 → 云端服务', reached);
      await cdp.waitFor(`document.querySelectorAll('.cloud-card').length >= 3`, 8000);
      const saved = await saveCardKey(cdp, 'volc', 'mock-bad');
      check('ui-bad: volc 保存 clicked', saved);
      await waitCardTest(cdp, 'volc', '已保存', 10_000);

      const clicked = await clickCardTest(cdp, 'volc');
      check('ui-bad: 测试连接 clicked', clicked);
      const bad = await waitCardTest(cdp, 'volc', 'API Key 无效', 35_000);
      const card = await settingsCard(cdp, 'volc');
      check('ui-bad: 测试连接 shows 「API Key 无效」',
        bad && !!card?.test && card.test.cls.includes('bad'), JSON.stringify(card?.test));
      await screenshot(cdp, 'e2e-bad-key.png');

      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-bad: synth engine is 火山', switched);
      await typeSynthText(cdp, TTS_TEXT);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const catalogError = await cdp.waitFor(
        `window.__cosy.getState().cloudCatalogs.volc?.status === 'error'`, 20_000,
      );
      check('ui-bad: catalog probe rejects the bad key', catalogError,
        `catalog=${JSON.stringify(await cdp.json(`window.__cosy.getState().cloudCatalogs.volc`))}`);
      const gateText = await cdp.waitFor(
        `/API Key 无效/.test(document.querySelector('.cloud-unavailable')?.textContent || '')`, 10_000,
      );
      const gateNode = await cdp.json(`document.querySelector('.cloud-unavailable')?.textContent ?? null`);
      check('ui-bad: synth gate shows the auth message', gateText, `gate=${gateNode}`);
      const startDisabled = await cdp.bool(`(() => {
        const b = [...document.querySelectorAll('.synth-head-actions button')]
          .find((x) => (x.textContent || '').includes('开始合成'));
        return !!b && b.disabled;
      })()`);
      check('ui-bad: 开始合成 is disabled until the key verifies', startDisabled);
      const h1 = await cdp.json(`window.__cosy.getState().history.length`);
      check('ui-bad: blocked run adds no history item', h1 === h0, `history=${h0}→${h1}`);
    }),
  },

  {
    name: 'ui-stop-empty-text',
    run: async ({ cdp }) => withRestoredKeys(cdp, async () => {
      // Fix R3: while a run is in flight the header button says 停止 and must
      // stop the job even when the textarea has been cleared.
      await setSecrets(cdp, 'mock-slow', ['volc']);
      await refreshCloudStore(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-stop-empty: engine is 火山', switched);
      await typeSynthText(cdp, TTS_TEXT);
      await resetEvents(cdp);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);

      const started = await startSynthesis(cdp);
      check('ui-stop-empty: 开始合成 clicked', started);
      const chunk = await cdp.waitFor(
        `window.__cloudE2e.events.some((e) => e.type === 'chunk')`, 10_000,
      );
      check('ui-stop-empty: first chunk arrived', chunk);

      const cleared = await cdp.bool(`(() => {
        const el = document.querySelector('textarea[aria-label="合成文本"]');
        if (!el) return false;
        window.__ui.setValue(el, '');
        return true;
      })()`);
      check('ui-stop-empty: textarea cleared', cleared);
      const emptied = await cdp.waitFor(`window.__cosy.getState().text === ''`, 3000);
      check('ui-stop-empty: store text is empty', emptied,
        `text=${JSON.stringify(await cdp.json(`window.__cosy.getState().text`))}`);

      const t0 = Date.now();
      const stopped = await stopSynthesis(cdp);
      check('ui-stop-empty: 停止 clicked', stopped);
      const idle = await waitIdle(cdp, 2000);
      check('ui-stop-empty: idle within 2 s', idle,
        `${Date.now() - t0} ms, status=${await cdp.json(`window.__cosy.getState().status`)}`);

      await sleep(2000);
      const h1 = await cdp.json(`window.__cosy.getState().history.length`);
      check('ui-stop-empty: no new history item', h1 === h0, `history=${h0}→${h1}`);
      const doneCount = await cdp.json(
        `window.__cloudE2e.events.filter((e) => e.type === 'done').length`,
      );
      check('ui-stop-empty: no done event arrived', doneCount === 0, `done=${doneCount}`);
    }),
  },

  {
    name: 'ui-double-click',
    run: async ({ cdp, mock }) => {
      // Fix R4: both buttons still read 开始合成 during the start-up window.
      // Two clicks in the same JS task must produce exactly one billed job.
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-double: engine is 火山', switched);
      await typeSynthText(cdp, TTS_TEXT);
      await resetEvents(cdp);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const requestsBefore = volcStreamRequests(mock).length;

      const clicked = await cdp.bool(`(() => {
        const b = [...document.querySelectorAll('.synth-head-actions button')]
          .find((x) => (x.textContent || '').includes('开始合成'));
        if (!b || b.disabled) return false;
        b.click();
        b.click(); // same JS task: well inside the 50 ms window
        return true;
      })()`);
      check('ui-double: two clicks dispatched in one task', clicked);

      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-double: run completed and reached idle', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);
      const h1 = await cdp.json(`window.__cosy.getState().history.length`);
      check('ui-double: exactly one new history item', h1 === h0 + 1, `history=${h0}→${h1}`);
      const requestsAfter = volcStreamRequests(mock).length;
      check('ui-double: exactly one volc streaming request', requestsAfter - requestsBefore === 1,
        `requests=${requestsBefore}→${requestsAfter}`);
    },
  },

  {
    name: 'ui-ignored-tags',
    run: async ({ cdp, mock }) => {
      // Fix R2: tags outside the 36-token closed set (音质优先) are removed
      // before synthesis and the 本次结果 card says so.
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-ignored: engine is 火山', switched);
      const boost = await setVolcParams(cdp, { fidelityBoost: true, ssml: false });
      check('ui-ignored: 音质优先 on (closed set)', boost
        && (await cdp.json(`window.__cosy.getState().volcParams.fidelityBoost`)) === true);
      await typeSynthText(cdp, '[bored][happy]今天天气很好。');
      await resetEvents(cdp);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const requestsBefore = volcStreamRequests(mock).length;

      const started = await startSynthesis(cdp);
      check('ui-ignored: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-ignored: run completed and reached idle', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);

      const sent = volcStreamRequests(mock).slice(requestsBefore)
        .map((r) => r.body && r.body.text).filter((t) => typeof t === 'string');
      const requestText = sent[sent.length - 1] ?? null;
      note('ui-ignored request text', requestText);
      check('ui-ignored: request drops [bored]', typeof requestText === 'string'
        && !requestText.includes('[bored]'), JSON.stringify(requestText));
      check('ui-ignored: request keeps the closed-set tag [happy]',
        typeof requestText === 'string' && requestText.includes('[happy]'), JSON.stringify(requestText));

      const noteAppeared = await cdp.waitFor(`(() => {
        const card = [...document.querySelectorAll('.synth-card')]
          .find((c) => (c.textContent || '').includes('本次结果'));
        const el = card && card.querySelector('.cloud-note');
        const t = el ? el.textContent || '' : '';
        return t.includes('不支持这些标记') && t.includes('[bored]');
      })()`, 5000);
      const noteText = await cdp.json(ignoredNoteExpr());
      check('ui-ignored: result card shows the ignored-tags notice', noteAppeared,
        `note=${JSON.stringify(noteText)}`);
      await cdp.evaluate(`(() => {
        const card = [...document.querySelectorAll('.synth-card')]
          .find((c) => (c.textContent || '').includes('本次结果'));
        if (card) card.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      await sleep(300);
      await screenshot(cdp, 'e2e-ignored-tags.png');

      // The next run has nothing unsupported: the notice must disappear.
      await typeSynthText(cdp, '[happy]今天天气很好。');
      const h1 = await cdp.json(`window.__cosy.getState().history.length`);
      const started2 = await startSynthesis(cdp);
      check('ui-ignored: second (clean) run started', started2);
      const grew2 = await waitHistory(cdp, h1, 20_000);
      const idle2 = grew2 ? await waitIdle(cdp, 20_000) : false;
      check('ui-ignored: second run completed', grew2 && idle2,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);
      const noteGone = await cdp.waitFor(`(() => {
        const card = [...document.querySelectorAll('.synth-card')]
          .find((c) => (c.textContent || '').includes('本次结果'));
        return !!card && !card.querySelector('.cloud-note');
      })()`, 5000);
      check('ui-ignored: notice cleared on the next clean run', noteGone,
        `note=${JSON.stringify(await cdp.json(ignoredNoteExpr()))}`);
    },
  },

  {
    name: 'ui-ssml-local-tags',
    run: async ({ cdp, mock }) => {
      // Fix M1: SSML mode strips every known token (bracket and angle) and
      // leaves real SSML elements alone; Volc disables inline tags.
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-ssml: engine is 火山', switched);
      const on = await setVolcParams(cdp, { ssml: true });
      check('ui-ssml: SSML mode on', on
        && (await cdp.json(`window.__cosy.getState().volcParams.ssml`)) === true);
      await typeSynthText(cdp, '<strong>好</strong>的<break time="300ms"/>');
      await resetEvents(cdp);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const requestsBefore = volcStreamRequests(mock).length;

      const started = await startSynthesis(cdp);
      check('ui-ssml: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-ssml: run completed and reached idle', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);

      const bodies = volcStreamRequests(mock).slice(requestsBefore)
        .map((r) => r.body).filter((b) => b && typeof b === 'object');
      const body = bodies[bodies.length - 1] ?? null;
      const ssml = body && typeof body.ssml === 'string' ? body.ssml : null;
      note('ui-ssml request', body ? { ssml, enable_inline_tag: body.enable_inline_tag, text: body.text } : null);
      check('ui-ssml: request carries an ssml field', typeof ssml === 'string' && ssml.length > 0);
      check('ui-ssml: ssml has no <strong>', typeof ssml === 'string' && !ssml.includes('<strong>'),
        JSON.stringify(ssml));
      check('ui-ssml: ssml keeps <break time="300ms"/>',
        typeof ssml === 'string' && ssml.includes('<break time="300ms"/>'), JSON.stringify(ssml));
      check('ui-ssml: enable_inline_tag is false', !!body && body.enable_inline_tag === false,
        JSON.stringify(body && body.enable_inline_tag));
    },
  },

  {
    name: 'ui-result-label',
    run: async ({ cdp }) => {
      // Fix R8: the 本次结果 label belongs to the completed run; switching the
      // engine afterwards must not relabel the audio.
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-result: engine is 火山', switched);
      await setVolcParams(cdp, { ssml: false });
      await typeSynthText(cdp, TTS_TEXT);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-result: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-result: run completed and reached idle', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);

      const label = await cdp.json(resultLabelExpr());
      note('ui-result label after the volc run', label);
      check('ui-result: label names the volc voice and 火山',
        typeof label === 'string' && label.includes('团子') && label.includes('火山'),
        JSON.stringify(label));

      const ali = await switchEngine(cdp, '百炼', 'ali');
      check('ui-result: engine switched to 百炼 afterwards', ali);
      const after = await cdp.json(resultLabelExpr());
      note('ui-result label after switching to 百炼', after);
      check('ui-result: label still names 火山, not 百炼',
        after === label && typeof after === 'string'
          && after.includes('火山') && !after.includes('百炼'), JSON.stringify(after));
    },
  },

  {
    name: 'ui-screenshots',
    run: async ({ cdp }) => {
      const theme = await pinLightTheme(cdp);
      check('ui-shots: light theme pinned', theme === 'light', `data-theme=${theme}`);
      const cloudTab = await openCloudSettings(cdp);
      check('ui-shots: 设置 → 云端服务 opened', cloudTab);
      await cdp.waitFor(`document.querySelectorAll('.cloud-card').length >= 3`, 8000);
      await refreshCloudStore(cdp);
      await cdp.evaluate(`(() => { const el = document.querySelector('.cloud-cards'); if (el) el.scrollIntoView({ block: 'center' }); return true; })()`);
      await sleep(300);
      await screenshot(cdp, 'e2e-settings-cloud.png');
      await goView(cdp, '合成', 'synth');
      await sleep(300);
      await screenshot(cdp, 'e2e-synth.png');
      const expected = ['e2e-settings-cloud.png', 'e2e-synth.png', 'e2e-synth-volc.png',
        'e2e-polish-local.png', 'e2e-ali-48k.png', 'e2e-bad-key.png',
        'e2e-ignored-tags.png'];
      const missing = expected.filter((name) => !fs.existsSync(path.join(UI_SHOTS, name)));
      check('ui-shots: all e2e screenshots exist', missing.length === 0, `missing=${missing.join(',') || 'none'}`);
    },
  },

  {
    name: 'ui-history-reopen',
    run: async ({ cdp, profileDir }) => {
      await ensureCloudKeys(cdp);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, '火山', 'volc');
      check('ui-reopen: engine is 火山', switched);
      await cdp.waitFor(`window.__cosy.getState().cloudCatalogs.volc?.status === 'ready'`, 15000);
      await setVolcParams(cdp, { ssml: false });
      const reopenText = '关闭重开验证：这条记录需要在重新打开应用后复现。';
      await typeSynthText(cdp, reopenText);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-reopen: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 20_000);
      const idle = grew ? await waitIdle(cdp, 20_000) : false;
      check('ui-reopen: run completed and reached idle', grew && idle,
        `status=${await cdp.json(`window.__cosy.getState().status`)}`);
      const head = await historyHead(cdp);
      const id = head && head.id;
      check('ui-reopen: generated history item carries engine/timeline/text',
        !!id && head.engine === 'volc' && head.text === reopenText
          && Array.isArray(head.timeline) && head.timeline.length > 0,
        preview(head));
      const before = id ? await cdp.json(`(async () => {
        const it = window.__cosy.getState().history.find((x) => x.id === ${JSON.stringify(id)});
        if (!it) return null;
        const blob = it.audio || null;
        return {
          hasSnapshot: !!it.snapshot,
          hasBlob: !!blob,
          bytes: blob ? blob.size : 0,
          duration: it.duration,
        };
      })()`) : null;
      note('ui-reopen before close', before);
      check('ui-reopen: item has snapshot and non-empty audio before close',
        !!before && before.hasSnapshot === true && before.hasBlob === true && before.bytes > 44,
        preview(before));

      const reopened = await relaunchElectronForStep();
      const info = await reopened.json('window.studio.app.info()');
      check('ui-reopen: relaunched with the same userData profile',
        path.resolve(String(info?.userData || '')).toLowerCase() === path.resolve(profileDir).toLowerCase(),
        `userData=${info?.userData}`);
      const hydrated = await reopened.waitFor(
        `window.__cosy && window.__cosy.getState().history.some((x) => x.id === ${JSON.stringify(id)})`,
        20_000,
      );
      check('ui-reopen: history item survived the restart', hydrated);
      const persisted = await reopened.json(`(() => {
        const it = window.__cosy.getState().history.find((x) => x.id === ${JSON.stringify(id)});
        if (!it) return null;
        return {
          engine: it.engine ?? null,
          text: it.text,
          duration: it.duration,
          hasSnapshot: !!it.snapshot,
          hasInlineAudio: !!it.audio,
          timeline: Array.isArray(it.timeline) ? it.timeline.length : 0,
        };
      })()`);
      note('ui-reopen persisted item', persisted);
      check('ui-reopen: persisted metadata keeps snapshot/timeline without inline blob',
        !!persisted && persisted.hasSnapshot === true && persisted.hasInlineAudio === false
          && persisted.timeline > 0 && persisted.text === reopenText,
        preview(persisted));
      const cloudLoaded = await reopened.waitFor(
        `window.__cosy.getState().cloud && window.__cosy.getState().cloud.secrets.volc.set === true`,
        10_000,
      );
      check('ui-reopen: saved cloud key reloaded after restart', cloudLoaded);

      await goView(reopened, '合成历史', 'history');
      const rowReady = await reopened.waitFor(`(() => {
        const rows = [...document.querySelectorAll('.hist-row')];
        return rows.some((r) => (r.querySelector('.hist-text')?.textContent || '') === ${JSON.stringify(reopenText)}
          && !!r.querySelector('button[aria-label="复现"]'));
      })()`, 10_000);
      check('ui-reopen: history row with 复现 action rendered after restart', rowReady);
      const clicked = await reopened.bool(`(() => {
        const rows = [...document.querySelectorAll('.hist-row')];
        const row = rows.find((r) => (r.querySelector('.hist-text')?.textContent || '') === ${JSON.stringify(reopenText)});
        const b = row && row.querySelector('button[aria-label="复现"]');
        if (!b || b.disabled) return false;
        b.click();
        return true;
      })()`);
      check('ui-reopen: 复现 clicked after restart', clicked);
      const exact = await reopened.waitFor(
        `(() => {
          const note = document.querySelector('.hist-note span');
          return !!note && (note.textContent || '').includes('完全一致，已复用原结果');
        })()`,
        15_000,
      );
      check('ui-reopen: reproduction reports 完全一致，已复用原结果', exact);
      const playing = await reopened.waitFor(
        `(() => {
          const s = window.__cosy.getState();
          return s.histId === ${JSON.stringify(id)} && s.histError === null && s.histDuration > 0;
        })()`,
        10_000,
      );
      const state = await reopened.json(`(() => {
        const s = window.__cosy.getState();
        return {
          histId: s.histId,
          histPlaying: s.histPlaying,
          histError: s.histError,
          histDuration: s.histDuration,
        };
      })()`);
      note('ui-reopen playback state', state);
      check('ui-reopen: reproduced clip loaded from the persisted blob',
        playing && state.histError === null && state.histDuration > 0,
        preview(state));
      await reopened.bool(`window.__cosy.getState().stopHistory() || true`);
    },
  },

  {
    name: 'ui-history-reopen-local',
    run: async ({ cdp, profileDir }) => {
      const online = await cdp.waitFor(
        `window.__cosy.getState().serverOnline === true && window.__cosy.getState().voices.length > 0`,
        90_000,
      );
      check('ui-reopen-local: local backend online with voices', online,
        `online=${await cdp.json('window.__cosy.getState().serverOnline')}, voices=${await cdp.json('window.__cosy.getState().voices.length')}`);
      await goView(cdp, '合成', 'synth');
      const switched = await switchEngine(cdp, 'CosyVoice3', 'local');
      check('ui-reopen-local: engine is 本地 CosyVoice3', switched,
        `engine=${await cdp.json('window.__cosy.getState().engine')}`);
      const voiceReady = await cdp.waitFor(
        `window.__cosy.getState().localEngine === 'cosyvoice' && !!window.__cosy.getState().currentVoiceId`,
        8000,
      );
      check('ui-reopen-local: local voice selected', voiceReady,
        `voice=${await cdp.json('window.__cosy.getState().currentVoiceId')}`);
      const localText = '本地真实历史验证：关闭应用重新打开后，这条记录仍然可以复现。';
      await typeSynthText(cdp, localText);
      const h0 = await cdp.json(`window.__cosy.getState().history.length`);
      const started = await startSynthesis(cdp);
      check('ui-reopen-local: 开始合成 clicked', started);
      const grew = await waitHistory(cdp, h0, 120_000);
      check('ui-reopen-local: real local synthesis produced history', grew,
        `history=${h0}→${await cdp.json(`window.__cosy.getState().history.length`)}`);
      const idle = grew ? await waitIdle(cdp, 120_000) : false;
      check('ui-reopen-local: idle reached', idle,
        `status=${await cdp.json('window.__cosy.getState().status')}`);
      const head = await historyHead(cdp);
      const localHead = await cdp.json(`(() => {
        const it = window.__cosy.getState().history[0];
        return it ? { engine: it.engine, localEngine: it.localEngine, duration: it.duration,
          timeline: Array.isArray(it.timeline) ? it.timeline.length : 0,
          bytes: it.audio ? it.audio.size : 0 } : null;
      })()`);
      note('ui-reopen-local history[0]', localHead);
      const id = head && head.id;
      check('ui-reopen-local: real local item has engine, duration, timeline and audio',
        !!id && localHead && localHead.engine === 'local' && localHead.duration > 0
          && localHead.timeline > 0 && localHead.bytes > 44,
        preview(localHead));
      const before = await cdp.json(`(async () => {
        const it = window.__cosy.getState().history.find((x) => x.id === ${JSON.stringify(id)});
        return it ? { hasSnapshot: !!it.snapshot } : null;
      })()`);
      check('ui-reopen-local: item has snapshot before close',
        !!before && before.hasSnapshot === true, preview(before));

      const reopened = await relaunchElectronForStep();
      const info = await reopened.json('window.studio.app.info()');
      check('ui-reopen-local: relaunched with the same userData profile',
        path.resolve(String(info?.userData || '')).toLowerCase() === path.resolve(profileDir).toLowerCase(),
        `userData=${info?.userData}`);
      const hydrated = await reopened.waitFor(
        `window.__cosy && window.__cosy.getState().history.some((x) => x.id === ${JSON.stringify(id)})`,
        20_000,
      );
      check('ui-reopen-local: history item survived the restart', hydrated);
      const online2 = await reopened.waitFor(
        `window.__cosy.getState().serverOnline === true && window.__cosy.getState().voices.length > 0`,
        90_000,
      );
      check('ui-reopen-local: backend and voices reloaded after restart', online2);
      const persisted = await reopened.json(`(() => {
        const it = window.__cosy.getState().history.find((x) => x.id === ${JSON.stringify(id)});
        if (!it) return null;
        return { engine: it.engine ?? null, localEngine: it.localEngine ?? null, text: it.text,
          duration: it.duration, hasSnapshot: !!it.snapshot, hasInlineAudio: !!it.audio,
          timeline: Array.isArray(it.timeline) ? it.timeline.length : 0 };
      })()`);
      note('ui-reopen-local persisted item', persisted);
      check('ui-reopen-local: persisted metadata keeps snapshot/timeline',
        !!persisted && persisted.engine === 'local' && persisted.hasSnapshot === true
          && persisted.hasInlineAudio === false && persisted.timeline > 0 && persisted.text === localText,
        preview(persisted));
      await goView(reopened, '合成历史', 'history');
      const rowReady = await reopened.waitFor(`(() => {
        const rows = [...document.querySelectorAll('.hist-row')];
        return rows.some((r) => (r.querySelector('.hist-text')?.textContent || '') === ${JSON.stringify(localText)}
          && !!r.querySelector('button[aria-label="复现"]'));
      })()`, 10_000);
      check('ui-reopen-local: history row with 复现 action rendered after restart', rowReady);
      const clicked = await reopened.bool(`(() => {
        const rows = [...document.querySelectorAll('.hist-row')];
        const row = rows.find((r) => (r.querySelector('.hist-text')?.textContent || '') === ${JSON.stringify(localText)});
        const b = row && row.querySelector('button[aria-label="复现"]');
        if (!b || b.disabled) return false;
        b.click();
        return true;
      })()`);
      check('ui-reopen-local: 复现 clicked after restart', clicked);
      const exact = await reopened.waitFor(
        `(() => {
          const note = document.querySelector('.hist-note span');
          return !!note && (note.textContent || '').includes('完全一致，已复用原结果');
        })()`,
        20_000,
      );
      check('ui-reopen-local: reproduction reports 完全一致，已复用原结果', exact);
      const playing = await reopened.waitFor(
        `(() => {
          const s = window.__cosy.getState();
          return s.histId === ${JSON.stringify(id)} && s.histError === null && s.histDuration > 0;
        })()`,
        15_000,
      );
      const state = await reopened.json(`(() => {
        const s = window.__cosy.getState();
        return { histId: s.histId, histPlaying: s.histPlaying, histError: s.histError,
          histDuration: s.histDuration };
      })()`);
      note('ui-reopen-local playback state', state);
      check('ui-reopen-local: reproduced real clip loaded from persisted blob',
        playing && state.histError === null && state.histDuration > 0, preview(state));
      await reopened.bool(`window.__cosy.getState().stopHistory() || true`);
    },
  },
];

// ---------------------------------------------------------------- real-negative steps

const realNegativeSteps = [
  {
    name: 'real-negative',
    run: async ({ cdp }) => {
      await setSecrets(cdp, 'invalid-probe-000');
      const config = await cdp.json('window.studio.cloud.config()');
      note('config after invalid keys', config);
      check('real-negative: all three keys stored locally',
        ['deepseek', 'volc', 'ali'].every((id) => config.secrets[id]?.set === true));

      const cases = [
        ['deepseek', `window.studio.cloud.test({ provider: 'deepseek' })`],
        ['volc', `window.studio.cloud.test({ provider: 'volc', voiceId: ${JSON.stringify(VOLC_DEFAULT_VOICE)} })`],
        ['ali', `window.studio.cloud.test({ provider: 'ali', model: ${JSON.stringify(ALI_MODEL)}, voice: ${JSON.stringify(ALI_DEFAULT_VOICE)} })`],
      ];
      for (const [provider, expression] of cases) {
        const result = await cdp.json(expression);
        note(`real test ${provider}`, result);
        check(`real-negative: ${provider} test code=auth`,
          result.ok === false && result.code === 'auth', preview(result));
        check(`real-negative: ${provider} has a Chinese message`,
          typeof result.message === 'string' && /[一-鿿]/.test(result.message),
          preview(result.message));
      }
    },
  },
];

// ---------------------------------------------------------------- real-positive mode
// User-run smoke test for the day real keys exist. Keys are read from the
// environment, stored through the bridge and never printed (the harness never
// logs config/secrets, only set/hint booleans). A provider with no env var is
// skipped, so `--real-positive` with an empty environment exits cleanly.

const REAL_PROVIDERS = [
  { id: 'deepseek', label: 'DeepSeek', env: 'DEEPSEEK_API_KEY' },
  { id: 'volc', label: 'Volcengine', env: 'VOLC_API_KEY' },
  { id: 'ali', label: 'Bailian', env: 'DASHSCOPE_API_KEY' },
];

/** 44-byte RIFF header for 16-bit little-endian mono PCM. */
function writeWavFile(file, pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, pcm]));
}

/** Read the PCM the page-side listener captured for one job as base64. */
async function readCapturedPcm(cdp, jobId) {
  return cdp.json(`(async () => {
    const parts = (window.__cloudE2e.pcm[${JSON.stringify(jobId)}] || []);
    const total = parts.reduce((n, p) => n + p.byteLength, 0);
    if (!total) return { bytes: 0, base64: '' };
    const all = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.byteLength; }
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < all.length; i += step) {
      bin += String.fromCharCode.apply(null, all.subarray(i, i + step));
    }
    return { bytes: total, base64: btoa(bin) };
  })()`);
}

/**
 * Real-service TTS assertions. Unlike the mock helper this cannot predict the
 * sample count; it checks the event shape, the real duration and writes a WAV.
 */
async function assertRealTtsJob({ cdp, name, jobId, sampleRate, ack, provider }) {
  check(`${name}: ttsStart ack ok`, ack && ack.ok === true, preview(ack));
  if (!ack || ack.ok !== true) return { ok: false };
  const settled = await waitForEvent(cdp, `e.type === 'done' || e.type === 'error'`, 150_000);
  const events = await getEvents(cdp);
  const own = events.filter((e) => !e.jobId || e.jobId === jobId);
  note(`${name} events`, formatEventLog(own));
  if (!settled) {
    check(`${name}: terminal event`, false, 'no done/error within 150 s');
    return { ok: false };
  }

  const first = own[0];
  const last = own[own.length - 1];
  const chunks = own.filter((e) => e.type === 'chunk');
  const errors = own.filter((e) => e.type === 'error');
  check(`${name}: no error event`, errors.length === 0, errors.length ? preview(errors) : '');
  check(`${name}: order start → chunks → done`, first?.type === 'start' && last?.type === 'done',
    `first=${first?.type}, last=${last?.type}`);
  check(`${name}: chunks received`, chunks.length > 0, `${chunks.length} chunk(s)`);
  check(`${name}: start.sampleRate equals request`, first?.sampleRate === sampleRate,
    `start=${first?.sampleRate}, request=${sampleRate}`);
  const duration = last?.type === 'done' ? last.metrics?.durationSec : undefined;
  check(`${name}: done durationSec > 0.5`, typeof duration === 'number' && duration > 0.5,
    `durationSec=${duration}`);
  const bytes = chunks.reduce((sum, e) => sum + e.bytes, 0);
  check(`${name}: PCM bytes received`, bytes > 0 && bytes % 2 === 0, `${bytes} bytes`);

  const captured = await readCapturedPcm(cdp, jobId);
  check(`${name}: captured PCM matches event bytes`, captured.bytes === bytes && captured.bytes > 0,
    `captured=${captured.bytes}, events=${bytes}`);
  const pcm = Buffer.from(captured.base64, 'base64');
  let file = null;
  if (pcm.length > 0) {
    file = path.join(UI_SHOTS, `real-${provider}.wav`);
    writeWavFile(file, pcm, sampleRate);
    check(`${name}: WAV written`, fs.existsSync(file) && fs.statSync(file).size === 44 + pcm.length,
      `${file} (${fs.statSync(file).size} bytes)`);
  }
  return {
    ok: errors.length === 0 && first?.type === 'start' && last?.type === 'done'
      && chunks.length > 0 && typeof duration === 'number' && duration > 0.5,
    duration,
    file,
  };
}

function printRealTable(rows) {
  const w1 = Math.max(8, ...rows.map((r) => r.provider.length));
  const w2 = Math.max(6, ...rows.map((r) => r.status.length));
  console.log('\n===== real-positive results =====');
  console.log(`${'Provider'.padEnd(w1)}  ${'Result'.padEnd(w2)}  Detail`);
  console.log(`${'-'.repeat(w1)}  ${'-'.repeat(w2)}  ${'-'.repeat(24)}`);
  for (const row of rows) {
    console.log(`${row.provider.padEnd(w1)}  ${row.status.padEnd(w2)}  ${row.detail}`);
  }
}

const realPositiveSteps = [
  {
    name: 'real-positive',
    run: async ({ cdp }) => {
      if (await cdp.bool('typeof window.__cloudE2e === "object"')) {
        await cdp.evaluate('(() => { window.__cloudE2e.capturePcm = true; return true; })()');
      }
      const rows = [];
      for (const provider of REAL_PROVIDERS) {
        const key = (process.env[provider.env] || '').trim();
        if (!key) {
          console.log(`[real-positive] ${provider.label}: skipped (env var not set)`);
          rows.push({ provider: provider.label, status: 'SKIP', detail: 'skipped (env var not set)' });
          continue;
        }

        const start = results.length;
        const info = [];
        let stored = false;
        try {
          const config = await cdp.json(
            `window.studio.cloud.setSecret(${JSON.stringify(provider.id)}, ${JSON.stringify(key)})`,
          );
          stored = !!(config && config.secrets && config.secrets[provider.id]
            && config.secrets[provider.id].set === true);
          check(`${provider.label}: key stored`, stored, stored ? 'set:true' : 'set:false');
        } catch (e) {
          check(`${provider.label}: key stored`, false, String(e && e.message || e));
        }

        if (stored) {
          try {
            const testExpr = provider.id === 'deepseek'
              ? `window.studio.cloud.test({ provider: 'deepseek' })`
              : provider.id === 'volc'
                ? `window.studio.cloud.test({ provider: 'volc', voiceId: ${JSON.stringify(VOLC_DEFAULT_VOICE)} })`
                : `window.studio.cloud.test({ provider: 'ali', model: ${JSON.stringify(ALI_MODEL)}, voice: ${JSON.stringify(ALI_DEFAULT_VOICE)} })`;
            const test = await cdp.json(testExpr);
            const testOk = check(`${provider.label}: test ok`, test.ok === true, preview(test));

            if (testOk && provider.id === 'deepseek') {
              const request = {
                reqId: `real-polish-${Date.now()}`,
                text: '今天天气真不错，我们出去走走吧。',
                target: 'volc',
                preserveWords: false,
                density: 'medium',
                extra: '',
                volcClosedSet: false,
              };
              const polished = await cdp.json(`window.studio.cloud.polish(${JSON.stringify(request)})`);
              const polishOk = check('DeepSeek: polish ok', polished.ok === true, preview(polished));
              const text = typeof polished.text === 'string' ? polished.text : '';
              const tags = text.match(/\[[^\]]+\]/g) || [];
              const known = volcTagTokens();
              const valid = tags.length > 0 && tags.every((t) => known.has(t));
              check('DeepSeek: polished text contains a valid volc tag', valid,
                `tags=${JSON.stringify(tags)} knownVolcTags=${known.size}`);
              info.push(polishOk ? `test ok; polish ok${valid ? ` (${tags[0]})` : ''}` : 'test ok; polish failed');
            } else if (testOk && provider.id === 'volc') {
              await resetEvents(cdp);
              const jobId = `real-volc-${Date.now()}`;
              const ack = await startJob(cdp, {
                jobId,
                engine: 'volc',
                text: '你好，[happy]今天天气真不错！',
                params: volcParams(24000),
              });
              const job = await assertRealTtsJob({
                cdp, name: 'Volcengine', jobId, sampleRate: 24000, ack, provider: 'volc',
              });
              info.push(`test ok; TTS ${job.duration == null ? 'failed' : `${job.duration.toFixed(2)} s`}`
                + `${job.file ? ` -> ${path.relative(ROOT, job.file)}` : ''}`);
            } else if (testOk && provider.id === 'ali') {
              await resetEvents(cdp);
              const jobId = `real-ali-${Date.now()}`;
              const params = aliParams(24000);
              params.instruction = '用开心的语气';
              const ack = await startJob(cdp, {
                jobId,
                engine: 'ali',
                text: '你好，今天天气真不错！',
                params,
              });
              const job = await assertRealTtsJob({
                cdp, name: 'Bailian', jobId, sampleRate: 24000, ack, provider: 'ali',
              });
              info.push(`test ok; TTS ${job.duration == null ? 'failed' : `${job.duration.toFixed(2)} s`}`
                + `${job.file ? ` -> ${path.relative(ROOT, job.file)}` : ''}`);
            } else if (!testOk) {
              info.push('test failed');
            }
          } catch (e) {
            check(`${provider.label}: provider flow`, false, String(e && e.message || e));
          }
        }

        const failedHere = results.slice(start).filter((r) => !r.ok);
        if (failedHere.length) {
          rows.push({
            provider: provider.label,
            status: 'FAIL',
            detail: `${failedHere[0].name}${failedHere[0].evidence ? ` — ${failedHere[0].evidence}` : ''}`,
          });
        } else {
          rows.push({ provider: provider.label, status: 'PASS', detail: info.join('; ') || 'test ok' });
        }
      }
      printRealTable(rows);
    },
  },
];

async function relaunchElectronForStep() {
  if (!launchEnv || !profileDir || !launchLogPath) {
    throw new Error('relaunch: Electron launch parameters are unavailable');
  }
  if (cdp) {
    cdp.close();
    cdp = null;
  }
  if (app) {
    const exited = await app.close();
    if (!exited) throw new Error('relaunch: Electron did not exit');
    app = null;
  }
  await sleep(600);
  const cdpPort = await freePort();
  app = new ElectronApp({
    cdpPort, profileDir, env: launchEnv, logPath: launchLogPath,
  });
  cdp = await Cdp.connect(cdpPort);
  const bridgeReady = await cdp.waitFor('window.studio && window.studio.app', 30_000);
  if (!bridgeReady) throw new Error('relaunch: window.studio bridge never appeared');
  await sleep(500);
  const listener = await cdp.evaluate(SETUP_LISTENER);
  if (listener !== true) throw new Error('relaunch: could not register onTtsEvent listener');
  const uiHelpers = await cdp.evaluate(UI_HELPERS);
  if (uiHelpers !== true) throw new Error('relaunch: could not install UI helpers');
  try {
    await cdp.send('Page.enable');
  } catch {
    /* screenshots still work without it */
  }
  return cdp;
}

// ---------------------------------------------------------------- main

let mock = null;
let app = null;
let cdp = null;
let profileDir = null;
let launchEnv = null;
let launchLogPath = null;
let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (cdp) {
    cdp.close();
    cdp = null;
  }
  if (app) {
    const exited = await app.close();
    if (!exited) console.log('[e2e] WARNING: Electron process still alive');
    app = null;
  }
  if (mock) {
    await mock.close();
    mock = null;
  }
  if (profileDir) {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch (e) {
      // Windows can keep a handle open; a DPAPI-encrypted key may remain, so say so.
      console.log(`[e2e] WARNING: could not remove temp profile ${profileDir}: ${e && e.message || e}`);
    }
    profileDir = null;
  }
}

process.on('SIGINT', () => {
  void shutdown().then(() => process.exit(130));
});
process.on('SIGTERM', () => {
  void shutdown().then(() => process.exit(143));
});

async function main() {
  checkCatalogConstants();
  if (LIST_ONLY) {
    console.log('steps:');
    for (const step of [...steps, ...realNegativeSteps, ...realPositiveSteps]) {
      console.log(`  - ${step.name}`);
    }
    return;
  }

  const selected = REAL_NEGATIVE ? realNegativeSteps
    : REAL_POSITIVE ? realPositiveSteps
      : steps;
  const runSteps = only ? selected.filter((step) => only.has(step.name)) : selected;
  if (only && runSteps.length === 0) {
    console.error(`[e2e] --only matched no step in this mode: ${[...only].join(', ')}`);
    process.exitCode = 2;
    return;
  }
  const uiSelected = !REAL_NEGATIVE && !REAL_POSITIVE
    && runSteps.some((step) => step.name.startsWith('ui-'));
  if (uiSelected) {
    // The aggregate screenshot check must only see files written by this run.
    for (const name of E2E_SHOTS) {
      try { fs.rmSync(path.join(UI_SHOTS, name), { force: true }); } catch { /* ignore */ }
    }
  }

  if (!NO_BUILD) ensureBuilds({ uiSelected });

  const cdpPort = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosyvoice-e2e-'));
  const logPath = path.join(profileDir, 'main-process.log');
  console.log(`[e2e] profile: ${profileDir}`);
  console.log(`[e2e] CDP port: ${cdpPort}`);

  const env = childEnv();
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV;
  if (REAL_POSITIVE) {
    const stripped = KEY_ENV_VARS.every((key) => env[key] === undefined);
    console.log(`[e2e] real-key env vars stripped from Electron/npm children: ${stripped}`);
  }

  if (REAL_NEGATIVE || REAL_POSITIVE) {
    // Real services on purpose. --real-negative sends a deliberately invalid
    // key; --real-positive uses the user's keys and real synthesis.
    delete env.COSYVOICE_DEEPSEEK_BASE;
    delete env.COSYVOICE_VOLC_BASE;
    delete env.COSYVOICE_DASHSCOPE_WS;
    delete env.COSYVOICE_DASHSCOPE_HTTP;
    console.log(REAL_POSITIVE
      ? '[e2e] mode: --real-positive (no endpoint overrides; keys from env, unset providers skipped)'
      : '[e2e] mode: --real-negative (no endpoint overrides, real network)');
  } else {
    mock = await startMockCloud();
    env.COSYVOICE_DEEPSEEK_BASE = mock.deepseekBase;
    env.COSYVOICE_VOLC_BASE = mock.volcBase;
    env.COSYVOICE_DASHSCOPE_WS = mock.dashscopeWs;
    env.COSYVOICE_DASHSCOPE_HTTP = mock.dashscopeHttp;
    console.log(`[e2e] mode: mock (${mock.base})`);
    console.log(`[e2e]   COSYVOICE_DEEPSEEK_BASE=${mock.deepseekBase}`);
    console.log(`[e2e]   COSYVOICE_VOLC_BASE=${mock.volcBase}`);
    console.log(`[e2e]   COSYVOICE_DASHSCOPE_WS=${mock.dashscopeWs}`);
    console.log(`[e2e]   COSYVOICE_DASHSCOPE_HTTP=${mock.dashscopeHttp}`);
  }

  launchEnv = env;
  launchLogPath = logPath;
  app = new ElectronApp({ cdpPort, profileDir, env, logPath });
  console.log(`[e2e] electron pid ${app.pid}`);

  cdp = await Cdp.connect(cdpPort);
  // The page may still be loading when the first target appears; wait for the
  // preload bridge to be exposed.
  const bridgeReady = await cdp.waitFor('window.studio && window.studio.app', 30_000);
  if (!bridgeReady) {
    throw new Error('window.studio bridge never appeared');
  }
  await sleep(500);

  // Register the tts:cloudEvent collector once.
  const listener = await cdp.evaluate(SETUP_LISTENER);
  if (listener !== true) throw new Error('could not register onTtsEvent listener');
  const uiHelpers = await cdp.evaluate(UI_HELPERS);
  if (uiHelpers !== true) throw new Error('could not install UI helpers');
  try {
    await cdp.send('Page.enable');
  } catch {
    /* screenshots still work without it */
  }

  // Fail closed in every mode: the first steps store secrets through this
  // profile. If Electron ever ignored --user-data-dir, the mock run would wipe
  // the developer's real cloud.json and the real-key modes would overwrite it.
  // COSYVOICE_E2E_ISOLATION_PROBE is a self-test knob: a different path makes
  // this precondition fail on purpose so the abort path can be exercised.
  const appInfo = await cdp.json('window.studio.app.info()');
  const actualUserData = path.resolve(String(appInfo?.userData || ''));
  const expectedUserData = process.env.COSYVOICE_E2E_ISOLATION_PROBE
    ? path.resolve(process.env.COSYVOICE_E2E_ISOLATION_PROBE)
    : path.resolve(profileDir);
  note('app.info.userData', actualUserData);
  const isolated = actualUserData === expectedUserData;
  check('isolation: userData is the temp profile', isolated,
    isolated ? actualUserData : `actual=${actualUserData}, expected=${expectedUserData}`);
  if (!isolated) {
    throw new Error(
      `userData isolation failed (actual=${actualUserData}, expected=${expectedUserData});`
      + ' aborting before any step can read or overwrite secrets',
    );
  }

  for (const step of runSteps) {
    console.log(`\n===== ${step.name} =====`);
    try {
      await step.run({ cdp, profileDir, mock });
    } catch (e) {
      check(`${step.name}: step completed without an exception`, false, String(e && e.message || e));
      console.error(e);
    }
  }

  if (mock) {
    const requests = await (await fetch(`${mock.base}/__requests`)).json();
    const byProvider = {};
    for (const r of requests) byProvider[r.provider] = (byProvider[r.provider] || 0) + 1;
    note('mock requests by provider', byProvider);
  }

  const failed = results.filter((r) => !r.ok);
  // shutdown() removes the profile directory, so read the log while it exists.
  const tail = failed.length ? appTail(logPath) : '';

  console.log('\n===== cleanup =====');
  await shutdown();

  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    for (const f of failed) console.log(`  FAILED: ${f.name}${f.evidence ? `  — ${f.evidence}` : ''}`);
    if (tail) {
      console.log('\n--- electron main-process log (tail) ---');
      console.log(tail);
    }
  }
  process.exitCode = failed.length ? 1 : 0;
}

function appTail(logPath) {
  try {
    const text = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    return text.split(/\r?\n/).slice(-40).join('\n').trim();
  } catch {
    return '';
  }
}

main().catch(async (e) => {
  console.error('[e2e] fatal:', e);
  try {
    await shutdown();
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
});