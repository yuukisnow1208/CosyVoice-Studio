// Contract tests for the cloud clients, driven by the independent protocol mock.
//
// This file only knows the public interfaces from the plan (Tasks 1-3) and the
// protocols from pm/research/*.md. It never inspects the client sources, so a
// misreading of a protocol shows up as a failing case rather than as a test
// that was written to match the implementation.
//
// Run: node --test scripts/tests/contract.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const MODULE_PATHS = {
  deepseek: 'electron/cloud/deepseek.ts',
  volc: 'electron/cloud/volc.ts',
  aliyun: 'electron/cloud/aliyun.ts'
};

let mock;
const modules = {};
const loadErrors = {};

before(async () => {
  mock = await startMockCloud();
  for (const [name, rel] of Object.entries(MODULE_PATHS)) {
    try {
      modules[name] = load(rel);
    } catch (err) {
      loadErrors[name] = err;
    }
  }
});

after(async () => {
  if (mock) await mock.close();
});

/** Load a client module, failing the current test with a clear reason if it is not ready yet. */
function mod(name) {
  if (loadErrors[name]) {
    const firstLine = String(loadErrors[name].message || loadErrors[name]).split('\n')[0];
    assert.fail(`cannot load ${MODULE_PATHS[name]}: ${firstLine}`);
  }
  return modules[name];
}

// ---------------------------------------------------------------- helpers

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeSink() {
  const events = [];
  let resolveFirstChunk;
  const firstChunk = new Promise((resolve) => {
    resolveFirstChunk = resolve;
  });
  const sink = {
    events,
    firstChunk,
    start(info) {
      events.push({ type: 'start', info });
    },
    chunk(pcm) {
      const bytes = pcm && pcm.byteLength !== undefined ? pcm.byteLength : pcm.length;
      events.push({ type: 'chunk', bytes, pcm });
      if (resolveFirstChunk) {
        resolveFirstChunk(bytes);
        resolveFirstChunk = null;
      }
    },
    progress(done, total) {
      events.push({ type: 'progress', done, total });
    },
    timeline(stamps) {
      events.push({ type: 'timeline', timeline: stamps });
    }
  };
  return sink;
}

function sinkBytes(sink) {
  return sink.events.filter((e) => e.type === 'chunk').reduce((n, e) => n + e.bytes, 0);
}

function chunkEvents(sink) {
  return sink.events.filter((e) => e.type === 'chunk');
}

function startEvent(sink) {
  return sink.events.find((e) => e.type === 'start');
}

function progressEvents(sink) {
  return sink.events.filter((e) => e.type === 'progress');
}

/** 16-bit mono: 0.05 s of audio per text character (the mock's rule). */
function expectedBytes(text, rate) {
  return Math.round(0.05 * Array.from(text).length * rate) * 2;
}

function assertBytes(actual, expected, label) {
  // "within ±2 samples" = ±4 bytes
  assert.ok(Math.abs(actual - expected) <= 4, `${label}: got ${actual} bytes, expected ${expected} ±4 bytes`);
}

function snapshotStart() {
  return mock.requests.length;
}

function recordsSince(start) {
  return mock.requests.slice(start);
}

function aliAction(rec, action) {
  return (
    rec.provider === 'ali' &&
    rec.body &&
    rec.body.header &&
    rec.body.header.action === action
  );
}

function findAction(recs, action) {
  return recs.find((r) => aliAction(r, action));
}

function countAction(recs, action) {
  return recs.filter((r) => aliAction(r, action)).length;
}

function volcParams(overrides = {}) {
  return {
    voiceId: 'multi_female_tuanzi_v3_uranus_bigtts',
    languageCode: 'zh',
    sampleRate: 24000,
    speed: 1,
    volume: 1,
    pitch: 0,
    instructions: '',
    fidelityBoost: false,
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
    ...overrides
  };
}

function aliParams(overrides = {}) {
  return {
    model: 'qwen-audio-3.1-tts-flash',
    voice: 'longanhuan_v3.1',
    sampleRate: 24000,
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
    ...overrides
  };
}

async function waitFor(fn, timeout = 3000, label = 'condition') {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    await delay(25);
  }
  const value = fn();
  if (value) return value;
  assert.fail(`timed out waiting for ${label}`);
}

async function expectPolishFail(promise, code, key) {
  // deepseek.ts's polish() never throws: every failure is a PolishFail ({ ok:false, code }).
  const res = await promise;
  assert.equal(res.ok, false, `expected a PolishFail with code '${code}', but polish returned ok:true`);
  assert.equal(res.code, code, `expected code '${code}', got '${res.code}': ${res.message}`);
  if (key) {
    assert.ok(!String(res.message || '').includes(key), `error message leaked the key: ${res.message}`);
  }
  return res;
}

async function expectCloudError(promise, code, key) {
  let err;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected rejection with code '${code}', but the call resolved`);
  assert.equal(err.code, code, `expected code '${code}', got '${err.code}': ${err.message}`);
  if (key) {
    assert.ok(!String(err.message || '').includes(key), `error message leaked the key: ${err.message}`);
  }
  return err;
}

// ---------------------------------------------------------------- raw WS helpers
// Used for protocol-shape assertions that must not depend on the client under
// test (the run-task validation case below builds the message itself).

function rawAliSocket(key = 'mock-ok') {
  const ws = new WebSocket(mock.dashscopeWs, { headers: { Authorization: `Bearer ${key}` } });
  const messages = [];
  let closeCode = null;
  ws.on('message', (data, isBinary) => messages.push({ data, isBinary }));
  ws.on('close', (code) => {
    closeCode = code;
  });
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return {
    ws,
    messages,
    opened,
    get closeCode() {
      return closeCode;
    },
    async waitFor(pred, timeout = 3000, label = 'raw Ali WebSocket event') {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const found = messages.find(pred);
        if (found) return found;
        await delay(15);
      }
      const found = messages.find(pred);
      if (found) return found;
      assert.fail(`timed out waiting for ${label}`);
    }
  };
}

function rawJson(item) {
  return JSON.parse(String(item.data));
}

/** A buildRunTask-style message, written from aliyun-tts.md §11, not from the client. */
function rawRunTask(taskId, { header = {}, parameters = {} } = {}) {
  return {
    header: { action: 'run-task', task_id: taskId, streaming: 'duplex', ...header },
    payload: {
      task_group: 'audio',
      task: 'tts',
      function: 'SpeechSynthesizer',
      model: 'qwen-audio-3.1-tts-flash',
      parameters: {
        text_type: 'PlainText',
        voice: 'longanhuan_v3.1',
        format: 'pcm',
        sample_rate: 24000,
        volume: 50,
        rate: 1,
        pitch: 1,
        enable_ssml: false,
        ...parameters
      },
      input: {}
    }
  };
}

// ---------------------------------------------------------------- DeepSeek

test('deepseek polish round trip', { timeout: 30000 }, async () => {
  const { polish } = mod('deepseek');

  const start = snapshotStart();
  const req = {
    reqId: 'contract-volc',
    text: '你好，欢迎使用语音合成。',
    target: 'volc',
    preserveWords: true,
    density: 'medium',
    extra: '',
    volcClosedSet: false
  };
  const res = await polish({
    apiKey: 'mock-ok',
    model: 'deepseek-flash',
    req,
    signal: AbortSignal.timeout(20000),
    base: mock.deepseekBase
  });

  assert.equal(res.ok, true, `polish failed: ${res.code} ${res.message}`);
  assert.equal(res.text, '[happy]' + req.text);
  assert.equal(res.instruction, '自然亲切');
  assert.deepEqual(res.chips, []);
  assert.deepEqual(res.notes, ['模拟润色']);
  assert.deepEqual(res.removedTags, []);
  assert.equal(res.model, 'deepseek-flash');

  const recs = recordsSince(start);
  const chat = recs.find((r) => r.provider === 'deepseek' && r.path === '/chat/completions');
  assert.ok(chat, 'no POST /chat/completions request was recorded');
  const body = typeof chat.body === 'string' ? JSON.parse(chat.body) : chat.body;
  assert.equal(body.thinking && body.thinking.type, 'disabled');
  assert.equal(body.response_format && body.response_format.type, 'json_object');
  assert.ok(Array.isArray(body.messages) && body.messages.length > 0, 'messages must be non-empty');
  const lastUser = [...body.messages].reverse().find((m) => m.role === 'user');
  const userText = typeof lastUser.content === 'string' ? lastUser.content : JSON.stringify(lastUser.content);
  assert.match(userText, /(^|\n)<<<原文\n/, 'user message must contain the <<<原文 delimiter line');
  assert.match(userText, /\n原文>>>(\n|$)/, 'user message must contain the 原文>>> delimiter line');
  assert.ok(!JSON.stringify(recs).includes('mock-ok'), 'the recorded request leaked the API key');

  // The local target makes the system prompt mention <strong>, so the mock wraps
  // the first two CJK characters instead of prefixing [happy].
  const startLocal = snapshotStart();
  const reqLocal = { ...req, reqId: 'contract-local', target: 'local' };
  const local = await polish({
    apiKey: 'mock-ok',
    model: 'deepseek-flash',
    req: reqLocal,
    signal: AbortSignal.timeout(20000),
    base: mock.deepseekBase
  });
  assert.equal(local.ok, true, `local polish failed: ${local.code} ${local.message}`);
  assert.ok(local.text.startsWith('<strong>'), `expected a <strong> wrap, got ${local.text}`);
  assert.equal(local.text.replace(/<\/?strong>/g, ''), reqLocal.text);
  assert.equal(local.wordsChanged, false);
  assert.ok(recordsSince(startLocal).length >= 1);
});

test('deepseek errors', { timeout: 30000 }, async () => {
  const { polish } = mod('deepseek');
  const cases = [
    ['mock-bad', 'auth'],
    ['mock-poor', 'balance'],
    ['mock-trunc', 'truncated']
  ];
  for (const [key, code] of cases) {
    const req = {
      reqId: 'contract-' + key,
      text: '你好世界。',
      target: 'volc',
      preserveWords: true,
      density: 'light',
      extra: '',
      volcClosedSet: false
    };
    await expectPolishFail(
      polish({
        apiKey: key,
        model: 'deepseek-flash',
        req,
        signal: AbortSignal.timeout(20000),
        base: mock.deepseekBase
      }),
      code,
      key
    );
  }
});

// ---------------------------------------------------------------- Volcengine

test('volc stream round trip', { timeout: 30000 }, async () => {
  const { volcSynthesize } = mod('volc');
  const text = '你好，这是一次连接测试。';
  const params = volcParams();
  const sink = makeSink();
  const start = snapshotStart();

  const outcome = await volcSynthesize({
    apiKey: 'mock-ok',
    text,
    params,
    sink,
    signal: AbortSignal.timeout(20000),
    base: mock.volcBase
  });
  assert.ok(outcome && typeof outcome === 'object', 'volcSynthesize must resolve with a SynthOutcome');
  await delay(10);

  const startEv = startEvent(sink);
  assert.ok(startEv, 'sink.start was not called');
  assert.equal(startEv.info.sampleRate, 24000);
  assert.ok(chunkEvents(sink).length >= 3, `expected several audio chunks, got ${chunkEvents(sink).length}`);
  assertBytes(sinkBytes(sink), expectedBytes(text, 24000), 'volc PCM byte count');

  const progress = progressEvents(sink);
  assert.ok(progress.length >= 1, 'sink.progress was not called');
  assert.deepEqual(progress[progress.length - 1], { type: 'progress', done: 1, total: 1 });

  const timeline = sink.events.filter((e) => e.type === 'timeline').at(-1)?.timeline;
  assert.ok(timeline && timeline.length === 1, 'volc alignment must produce a sentence timeline');
  assert.equal(timeline[0].text, text);
  assert.ok(timeline[0].start >= 0 && timeline[0].end >= timeline[0].start);

  const recs = recordsSince(start);
  const rec = recs.find((r) => r.provider === 'volc');
  assert.ok(rec, 'no volc request was recorded');
  assert.match(rec.path, /^\/api\/v3\/text-to-speech\/.+\/streaming$/, `unexpected path ${rec.path}`);
  const body = typeof rec.body === 'string' ? JSON.parse(rec.body) : rec.body;
  assert.equal(body.model_id, 'doubao-seed-tts-3.0');
  assert.equal(body.output_format && body.output_format.format, 'pcm');
  assert.equal(body.output_format && body.output_format.sample_rate, 24000);
  assert.ok(!JSON.stringify(recs).includes('mock-ok'), 'the recorded request leaked the API key');
});

test('volc errors', { timeout: 30000 }, async () => {
  const { volcSynthesize } = mod('volc');
  const text = '你好世界。';
  const cases = [
    ['mock-bad', 'auth'],
    ['mock-poor', 'balance'],
    ['mock-busy', 'rate_limit'],
    ['mock-drop', 'network']
  ];
  for (const [key, code] of cases) {
    const sink = makeSink();
    await expectCloudError(
      volcSynthesize({
        apiKey: key,
        text,
        params: volcParams(),
        sink,
        signal: AbortSignal.timeout(20000),
        base: mock.volcBase
      }),
      code,
      key
    );
  }
});

// ---------------------------------------------------------------- Alibaba Bailian

test('ali stream round trip', { timeout: 30000 }, async () => {
  const { aliSynthesize } = mod('aliyun');
  const text = '你好，这是一次连接测试。';
  const params = aliParams();
  const sink = makeSink();
  const start = snapshotStart();

  const outcome = await aliSynthesize({
    apiKey: 'mock-ok',
    text,
    params,
    sink,
    signal: AbortSignal.timeout(20000),
    url: mock.dashscopeWs
  });
  assert.ok(outcome && typeof outcome === 'object', 'aliSynthesize must resolve with a SynthOutcome');
  await delay(10);

  const startEv = startEvent(sink);
  assert.ok(startEv, 'sink.start was not called');
  assert.equal(startEv.info.sampleRate, 24000);
  assert.equal(startEv.info.segments, 0, 'ali segment count is unknown at start, so it must be 0');
  assertBytes(sinkBytes(sink), expectedBytes(text, 24000), 'ali PCM byte count');
  // §3.3: only sentence-synthesis carries audio, so one continue-task must
  // produce exactly one binary frame even though three result-generated
  // messages arrive. A client that treats every result-generated as audio fails.
  assert.equal(chunkEvents(sink).length, 1, 'one continue-task must yield exactly one binary audio frame');
  assert.ok(progressEvents(sink).length >= 1, 'sink.progress must be emitted for a sentence-end result');

  const timeline = sink.events.filter((e) => e.type === 'timeline').at(-1)?.timeline;
  assert.ok(timeline && timeline.length === 1, 'ali sentence-end timestamps must produce a sentence timeline');
  assert.equal(timeline[0].text, text);
  assert.ok(timeline[0].start >= 0 && timeline[0].end >= timeline[0].start);

  const recs = recordsSince(start);
  const run = findAction(recs, 'run-task');
  assert.ok(run, 'no run-task message was recorded');
  assert.equal(run.body.header.streaming, 'duplex', "run-task header must carry streaming:'duplex'");
  assert.equal(run.body.payload.parameters.format, 'pcm');
  assert.equal(run.body.payload.parameters.sample_rate, 24000);
  const cont = findAction(recs, 'continue-task');
  assert.ok(cont, 'no continue-task message was recorded');
  assert.equal(cont.body.header.task_id, run.body.header.task_id, 'all messages in a task must share the task_id');
  const fin = findAction(recs, 'finish-task');
  assert.ok(fin, 'no finish-task message was recorded');
  assert.equal(fin.body.header.task_id, run.body.header.task_id);
  assert.equal(countAction(recs, 'continue-task'), 1, 'a short text must be one continue-task');
  assert.ok(!JSON.stringify(recs).includes('mock-ok'), 'the recorded request leaked the API key');
});

test('ali bad format rejected', { timeout: 30000 }, async () => {
  // Raw protocol client: every run-task field the mock validates is broken once.
  // 32000 is valid for Volcengine but not for DashScope (aliyun-tts.md §3.8).
  const cases = [
    ['streaming', { header: { streaming: 'simplex' } }],
    ['text_type', { parameters: { text_type: 'SSML' } }],
    ['voice', { parameters: { voice: '' } }],
    ['format', { parameters: { format: 'mp3' } }],
    ['sample_rate', { parameters: { sample_rate: 32000 } }]
  ];
  for (const [label, overrides] of cases) {
    const raw = rawAliSocket('mock-ok');
    await raw.opened;
    raw.ws.send(JSON.stringify(rawRunTask(`bad-${label}`, overrides)));
    const failed = await raw.waitFor(
      (item) => !item.isBinary && rawJson(item).header && rawJson(item).header.event === 'task-failed',
      3000,
      `task-failed for bad ${label}`
    );
    const header = rawJson(failed).header;
    assert.equal(header.error_code, 'InvalidParameter', label);
    assert.equal(header.error_message, 'Request format is invalid!', label);
    try {
      raw.ws.terminate();
    } catch {
      /* ignore */
    }
  }
});

test('ali ssml single continue', { timeout: 30000 }, async () => {
  const { aliSynthesize } = mod('aliyun');
  const text = '你好，世界。';
  const params = aliParams({ ssml: true });
  const sink = makeSink();
  const start = snapshotStart();

  const outcome = await aliSynthesize({
    apiKey: 'mock-ok',
    text,
    params,
    sink,
    signal: AbortSignal.timeout(20000),
    url: mock.dashscopeWs
  });
  assert.ok(outcome);

  const recs = recordsSince(start);
  const run = findAction(recs, 'run-task');
  assert.ok(run, 'no run-task message was recorded');
  assert.equal(run.body.payload.parameters.enable_ssml, true, 'enable_ssml must be true');

  const continues = recs.filter((r) => aliAction(r, 'continue-task'));
  assert.equal(continues.length, 1, `SSML must be exactly one continue-task, got ${continues.length}`);
  const ssml = continues[0].body.payload.input.text;
  assert.match(ssml, /^\s*<speak[\s>]/, 'SSML text must start with <speak>');
  assert.match(ssml, /<\/speak>\s*$/, 'SSML text must end with </speak>');
  assert.ok(sinkBytes(sink) > 0, 'audio frames must reach the sink');
});

test('ali cancel', { timeout: 30000 }, async () => {
  const { aliSynthesize } = mod('aliyun');
  const text = '这是一段用于取消测试的比较长的文本。'.repeat(4);
  const params = aliParams();
  const sink = makeSink();
  const start = snapshotStart();
  const controller = new AbortController();

  const call = aliSynthesize({
    apiKey: 'mock-slow', // stalls after the first audio frame, keeping the task active
    text,
    params,
    sink,
    signal: controller.signal,
    url: mock.dashscopeWs
  });

  await Promise.race([sink.firstChunk, delay(5000)]);
  controller.abort();

  await expectCloudError(call, 'cancelled', 'mock-slow');
  await waitFor(
    () =>
      recordsSince(start).find(
        (r) =>
          aliAction(r, 'finish-task') &&
          r.body.payload &&
          r.body.payload.input &&
          r.body.payload.input.directive === 'cancel'
      ),
    3000,
    "a finish-task with payload.input.directive === 'cancel'"
  );
});

test('ali errors', { timeout: 60000 }, async () => {
  const { aliSynthesize } = mod('aliyun');
  const text = '你好世界。';
  const cases = [
    ['mock-bad', 'auth'],
    ['mock-poor', 'balance'],
    ['mock-busy', 'rate_limit'],
    ['mock-drop', 'network']
  ];
  for (const [key, code] of cases) {
    const sink = makeSink();
    await expectCloudError(
      aliSynthesize({
        apiKey: key,
        text,
        params: aliParams(),
        sink,
        signal: AbortSignal.timeout(20000),
        url: mock.dashscopeWs
      }),
      code,
      key
    );
  }
});

test('ali 48k', { timeout: 30000 }, async () => {
  const { aliSynthesize } = mod('aliyun');
  const text = '你好，这是一次连接测试。';
  const params = aliParams({ sampleRate: 48000 });
  const sink = makeSink();
  const start = snapshotStart();

  await aliSynthesize({
    apiKey: 'mock-ok',
    text,
    params,
    sink,
    signal: AbortSignal.timeout(20000),
    url: mock.dashscopeWs
  });
  await delay(10);

  const startEv = startEvent(sink);
  assert.ok(startEv, 'sink.start was not called');
  assert.equal(startEv.info.sampleRate, 48000, 'the 48 kHz sample rate must be honoured');
  assertBytes(sinkBytes(sink), expectedBytes(text, 48000), 'ali 48 kHz PCM byte count');

  const recs = recordsSince(start);
  const run = findAction(recs, 'run-task');
  assert.ok(run, 'no run-task message was recorded');
  assert.equal(run.body.payload.parameters.sample_rate, 48000);
});