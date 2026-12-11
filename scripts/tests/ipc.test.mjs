// Task 6 — IPC cloud service layer (electron/cloud/ipc.ts), driven by the
// independent protocol mock. `electron` is external and must not be touched at
// import time (in plain Node require('electron') returns a path string).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const { createCloudService } = load('electron/cloud/ipc.ts');
const { CLOUD_MAX_CHARS } = load('electron/cloud/contract.ts');

const PREFS = { deepseekModel: 'deepseek-flash', aliRegion: 'cn-beijing', aliWorkspace: '' };

const envBefore = {};
const ENV_KEYS = ['COSYVOICE_DEEPSEEK_BASE', 'COSYVOICE_VOLC_BASE', 'COSYVOICE_DASHSCOPE_WS'];

let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_DEEPSEEK_BASE = mock.deepseekBase;
  process.env.COSYVOICE_VOLC_BASE = mock.volcBase;
  process.env.COSYVOICE_DASHSCOPE_WS = mock.dashscopeWs;
});

after(async () => {
  for (const key of ENV_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  if (mock) await mock.close();
});

// ---------------------------------------------------------------- helpers

function makeStore(keys = {}) {
  const state = { ...keys };
  return {
    keys: state,
    get: (id) => state[id] ?? null,
    prefs: () => ({ ...PREFS }),
  };
}

function makeService(keys = {}) {
  const events = [];
  const store = makeStore(keys);
  const service = createCloudService({ store, send: (e) => events.push(e) });
  return { service, events, store };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 5000, label = 'condition') {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    await delay(10);
  }
  const value = fn();
  if (value) return value;
  assert.fail(`timed out waiting for ${label}`);
}

const VOLC_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';
const ALI_VOICE = 'longanhuan_v3.1';

function volcParams(over = {}) {
  return {
    voiceId: VOLC_VOICE,
    languageCode: 'zh',
    sampleRate: 24000,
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
    ...over,
  };
}

function aliParams(over = {}) {
  return {
    model: 'qwen-audio-3.1-tts-flash',
    voice: ALI_VOICE,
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
    ...over,
  };
}

function volcJob(jobId, text, params = volcParams()) {
  return { jobId, engine: 'volc', text, params };
}

function aliJob(jobId, text, params = aliParams()) {
  return { jobId, engine: 'ali', text, params };
}

// ---------------------------------------------------------------- ttsStart

test('ttsStart validates', () => {
  const { service, events } = makeService({ volc: 'mock-ok', ali: 'mock-ok' });

  const invalid = [
    null,
    undefined,
    'not an object',
    { jobId: 'j', engine: 'local', text: '你好', params: volcParams() },
    { jobId: 'j', engine: 'nope', text: '你好', params: volcParams() },
    { jobId: 'x'.repeat(65), engine: 'volc', text: '你好', params: volcParams() },
    { jobId: 7, engine: 'volc', text: '你好', params: volcParams() },
    { jobId: 'j', engine: 'volc', text: '', params: volcParams() },
    { jobId: 'j', engine: 'volc', text: '字'.repeat(CLOUD_MAX_CHARS + 1), params: volcParams() },
    { jobId: 'j', engine: 'volc', text: '你好', params: null },
    { jobId: 'j', engine: 'volc', text: '你好', params: { sampleRate: 24000 } },
    { jobId: 'j', engine: 'volc', text: '你好', params: volcParams({ voiceId: '' }) },
    { jobId: 'j', engine: 'volc', text: '你好', params: volcParams({ sampleRate: 23000 }) },
    { jobId: 'j', engine: 'ali', text: '你好', params: aliParams({ voice: '' }) },
    { jobId: 'j', engine: 'ali', text: '你好', params: aliParams({ sampleRate: 32000 }) },
  ];

  for (const req of invalid) {
    const ack = service.ttsStart(req);
    assert.equal(ack.ok, false, `expected a rejection for ${JSON.stringify(req)?.slice(0, 70)}`);
    assert.equal(ack.code, 'bad_request', JSON.stringify(req)?.slice(0, 70));
    assert.equal(typeof ack.message, 'string');
    assert.ok(ack.message.length > 0);
  }
  assert.equal(events.length, 0, 'invalid requests must not emit events');

  // every documented sample rate is accepted
  for (const rate of [8000, 16000, 22050, 24000, 32000, 44100, 48000]) {
    const one = makeService({ volc: 'mock-ok' });
    const ack = one.service.ttsStart(volcJob('rate-' + rate, '你好', volcParams({ sampleRate: rate })));
    assert.equal(ack.ok, true, `volc sample rate ${rate}`);
    one.service.ttsCancel('rate-' + rate);
  }
  for (const rate of [8000, 16000, 22050, 24000, 44100, 48000]) {
    const one = makeService({ ali: 'mock-ok' });
    const ack = one.service.ttsStart(aliJob('ali-' + rate, '你好', aliParams({ sampleRate: rate })));
    assert.equal(ack.ok, true, `ali sample rate ${rate}`);
    one.service.ttsCancel('ali-' + rate);
  }
});

test('no_key ack', async () => {
  const { service, events } = makeService();

  assert.deepEqual(service.ttsStart(volcJob('j1', '你好')), {
    ok: false,
    code: 'no_key',
    message: '还没有填写 火山引擎 API Key',
  });
  assert.deepEqual(service.ttsStart(aliJob('j2', '你好')), {
    ok: false,
    code: 'no_key',
    message: '还没有填写 百炼 API Key',
  });

  assert.deepEqual(await service.test({ provider: 'deepseek' }), {
    ok: false,
    code: 'no_key',
    message: '还没有填写 DeepSeek API Key',
  });
  assert.deepEqual(await service.test({ provider: 'volc', voiceId: VOLC_VOICE }), {
    ok: false,
    code: 'no_key',
    message: '还没有填写 火山引擎 API Key',
  });
  assert.deepEqual(await service.test({ provider: 'ali', model: 'qwen-audio-3.1-tts-flash', voice: ALI_VOICE }), {
    ok: false,
    code: 'no_key',
    message: '还没有填写 百炼 API Key',
  });

  const polished = await service.polish({
    reqId: 'r1',
    text: '你好',
    target: 'volc',
    preserveWords: true,
    density: 'medium',
    extra: '',
    volcClosedSet: false,
  });
  assert.deepEqual(polished, { ok: false, code: 'no_key', message: '还没有填写 DeepSeek API Key' });

  assert.equal(events.length, 0);
});

test('odd byte re-aligned', async () => {
  const lines =
    [
      JSON.stringify({ event: 'ready', session_id: 'sess-odd' }),
      JSON.stringify({ event: 'audio', audio: Buffer.from([1, 2, 3]).toString('base64') }),
      JSON.stringify({ event: 'audio', audio: Buffer.from([4, 5, 6, 7]).toString('base64') }),
      JSON.stringify({ event: 'final', is_final: true }),
    ].join('\n') + '\n';

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(lines, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'x-request-id': 'req-odd' },
    });
  try {
    const { service, events } = makeService({ volc: 'mock-ok' });
    const ack = service.ttsStart(volcJob('odd', '你好世界'));
    assert.equal(ack.ok, true);

    const done = await waitFor(
      () => events.find((e) => e.jobId === 'odd' && e.type === 'done'),
      5000,
      'done',
    );
    const chunks = events
      .filter((e) => e.jobId === 'odd' && e.type === 'chunk')
      .map((e) => Array.from(e.pcm));

    for (const c of chunks) assert.equal(c.length % 2, 0, 'every emitted chunk must be even');
    // 3 bytes then 4 bytes: emit [1,2], carry 3 into the next chunk -> [3,4,5,6],
    // the final lone byte 7 has no following chunk and is dropped.
    assert.deepEqual(chunks, [[1, 2], [3, 4, 5, 6]]);

    assert.equal(done.metrics.durationSec, 6 / 2 / 24000);
    assert.equal(done.metrics.requestId, 'req-odd');
    assert.equal(done.metrics.chars, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ignoredTags in start', async () => {
  const { service, events } = makeService({ volc: 'mock-ok' });
  const text = '[breath]你好世界';
  const ack = service.ttsStart(volcJob('tags', text));
  assert.equal(ack.ok, true);

  const start = await waitFor(
    () => events.find((e) => e.jobId === 'tags' && e.type === 'start'),
    5000,
    'start',
  );
  assert.deepEqual(start.ignoredTags, ['[breath]']);
  assert.equal(start.sampleRate, 24000);
  assert.ok(start.segments >= 1);

  await waitFor(() => events.find((e) => e.jobId === 'tags' && e.type === 'done'), 5000, 'done');

  const rec = [...mock.requests]
    .reverse()
    .find((r) => r.provider === 'volc' && r.body && r.body.text === '你好世界');
  assert.ok(rec, 'the engine must receive the sanitized text');
});

test('nothing speakable emits bad_request', async () => {
  const { service, events } = makeService({ volc: 'mock-ok' });
  const ack = service.ttsStart(volcJob('empty', '[breath]'));
  assert.equal(ack.ok, true);

  const err = await waitFor(
    () => events.find((e) => e.jobId === 'empty' && e.type === 'error'),
    3000,
    'error',
  );
  assert.equal(err.code, 'bad_request');
  assert.equal(err.message, '去掉不支持的标记后没有可合成的文字');
});

test('second job cancels first', async () => {
  const { service, events, store } = makeService({ volc: 'mock-slow' });

  assert.deepEqual(service.ttsStart(volcJob('first', '第一份文本')), { ok: true });
  await waitFor(() => events.find((e) => e.jobId === 'first' && e.type === 'start'), 5000, 'first start');

  store.keys.volc = 'mock-ok';
  assert.deepEqual(service.ttsStart(volcJob('second', '第二份文本')), { ok: true });

  await waitFor(() => events.find((e) => e.jobId === 'second' && e.type === 'done'), 5000, 'second done');
  const firstError = await waitFor(
    () => events.find((e) => e.jobId === 'first' && e.type === 'error'),
    5000,
    'first cancelled',
  );
  assert.equal(firstError.code, 'cancelled');
});

test('done metrics', async () => {
  const { service, events } = makeService({ volc: 'mock-ok' });
  const text = '你好世界';
  const ack = service.ttsStart(volcJob('metrics', text, volcParams({ sampleRate: 48000 })));
  assert.equal(ack.ok, true);

  const start = await waitFor(
    () => events.find((e) => e.jobId === 'metrics' && e.type === 'start'),
    5000,
    'start',
  );
  assert.equal(start.sampleRate, 48000);

  const done = await waitFor(
    () => events.find((e) => e.jobId === 'metrics' && e.type === 'done'),
    5000,
    'done',
  );
  const bytes = events
    .filter((e) => e.jobId === 'metrics' && e.type === 'chunk')
    .reduce((n, e) => n + e.pcm.byteLength, 0);

  assert.equal(done.metrics.chars, text.length);
  assert.ok(done.metrics.firstMs >= 0);
  assert.ok(done.metrics.totalMs >= done.metrics.firstMs);
  assert.equal(done.metrics.durationSec, bytes / 2 / 48000);
  assert.ok(Math.abs(done.metrics.durationSec - 0.2) < 1e-9, 'mock: 0.05 s per character');
  assert.match(done.metrics.requestId, /^[0-9a-f-]{36}$/i);
});

test('unknown error is generic', async () => {
  const { service, events } = makeService({ volc: 'mock-ok' });

  // Passes the trust-boundary check (voice id + sample rate) but makes the
  // client throw a TypeError; the renderer must only see the generic message.
  const ack = service.ttsStart(volcJob('unknown', '你好', { voiceId: VOLC_VOICE, sampleRate: 24000 }));
  assert.equal(ack.ok, true);
  const err = await waitFor(
    () => events.find((e) => e.jobId === 'unknown' && e.type === 'error'),
    3000,
    'generic error',
  );
  assert.equal(err.code, 'server');
  assert.equal(err.message, '云端合成失败');
  assert.equal(err.message.includes('trim'), false);

  // A CloudError keeps its own code and Chinese message.
  const second = makeService({ volc: 'mock-bad' });
  second.service.ttsStart(volcJob('auth', '你好'));
  const auth = await waitFor(
    () => second.events.find((e) => e.jobId === 'auth' && e.type === 'error'),
    5000,
    'auth error',
  );
  assert.equal(auth.code, 'auth');
  assert.equal(auth.message, '火山引擎 API Key 无效，请在「设置 → 云端服务」重新填写');
});

test('polish reaches the mock with the configured model', async () => {
  const { service } = makeService({ deepseek: 'mock-ok' });
  const result = await service.polish({
    reqId: 'polish-1',
    text: '今天天气不错。',
    target: 'volc',
    preserveWords: true,
    density: 'light',
    extra: '',
    volcClosedSet: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, '[happy]今天天气不错。');

  const rec = [...mock.requests]
    .reverse()
    .find((r) => r.provider === 'deepseek' && r.path === '/chat/completions');
  assert.ok(rec, 'the polish request must reach DeepSeek');
  assert.equal(rec.body.model, 'deepseek-flash');
});

test('test reaches each provider', async () => {
  const { service } = makeService({ deepseek: 'mock-ok', volc: 'mock-ok', ali: 'mock-ok' });

  const deepseek = await service.test({ provider: 'deepseek' });
  assert.equal(deepseek.ok, true);
  assert.equal(deepseek.message, '连接成功，余额 ¥110.00');

  const volc = await service.test({ provider: 'volc', voiceId: VOLC_VOICE });
  assert.equal(volc.ok, true);
  assert.match(volc.message, /^连接成功，已合成 0\.6 秒测试音频$/);

  const ali = await service.test({
    provider: 'ali',
    model: 'qwen-audio-3.1-tts-flash',
    voice: ALI_VOICE,
  });
  assert.equal(ali.ok, true);
  assert.match(ali.message, /^连接成功，已合成 0\.6 秒测试音频$/);
});