// Task 6 — IPC cloud service layer (electron/cloud/ipc.ts), driven by the
// independent protocol mock. `electron` is external and must not be touched at
// import time (in plain Node require('electron') returns a path string).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const { createCloudService } = load('electron/cloud/ipc.ts');
const { CLOUD_MAX_CHARS } = load('electron/cloud/contract.ts');

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const envBefore = {};
const ENV_KEYS = [
  'COSYVOICE_DEEPSEEK_BASE',
  'COSYVOICE_VOLC_BASE',
  'COSYVOICE_DASHSCOPE_WS',
  'COSYVOICE_DASHSCOPE_ASR',
];

let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_DEEPSEEK_BASE = mock.deepseekBase;
  process.env.COSYVOICE_VOLC_BASE = mock.volcBase;
  process.env.COSYVOICE_DASHSCOPE_WS = mock.dashscopeWs;
  process.env.COSYVOICE_DASHSCOPE_ASR = mock.asrUrl;
});

after(async () => {
  for (const key of ENV_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  if (mock) await mock.close();
});

// ---------------------------------------------------------------- helpers

function makeStore(keys = {}, prefs = {}) {
  const state = { ...keys };
  return {
    keys: state,
    get: (id) => state[id] ?? null,
    prefs: () => ({ ...PREFS, ...prefs }),
  };
}

function makeService(keys = {}, prefs = {}) {
  const events = [];
  const store = makeStore(keys, prefs);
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

test('volc ignored tags follow fidelityBoost', async () => {
  const { service, events } = makeService({ volc: 'mock-ok' });

  assert.equal(service.ttsStart(volcJob('closed', '[bored]你好', volcParams({ fidelityBoost: true }))).ok, true);
  const closedStart = await waitFor(
    () => events.find((e) => e.jobId === 'closed' && e.type === 'start'),
    5000,
    'closed start',
  );
  assert.deepEqual(closedStart.ignoredTags, ['[bored]']);
  await waitFor(() => events.find((e) => e.jobId === 'closed' && e.type === 'done'), 5000, 'closed done');

  assert.equal(service.ttsStart(volcJob('open', '[bored]你好', volcParams({ fidelityBoost: false }))).ok, true);
  const openStart = await waitFor(
    () => events.find((e) => e.jobId === 'open' && e.type === 'start'),
    5000,
    'open start',
  );
  assert.deepEqual(openStart.ignoredTags, []);
  await waitFor(() => events.find((e) => e.jobId === 'open' && e.type === 'done'), 5000, 'open done');

  const closedReq = [...mock.requests].reverse().find((r) => r.provider === 'volc' && r.body && r.body.text === '你好');
  const openReq = [...mock.requests].reverse().find((r) => r.provider === 'volc' && r.body && r.body.text === '[bored]你好');
  assert.ok(closedReq, 'closed mode must strip the open-only tag before the request');
  assert.equal(closedReq.body.voice_settings.fidelity_boost, true);
  assert.ok(openReq, 'open mode must keep the tag');
  assert.equal(openReq.body.voice_settings.fidelity_boost, false);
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

test('cloud timeline events are forwarded before done for volc and ali', async () => {
  for (const [jobId, job] of [
    ['timeline-volc', volcJob('timeline-volc', '你好世界。')],
    ['timeline-ali', aliJob('timeline-ali', '你好世界。')],
  ]) {
    const { service, events } = makeService({ volc: 'mock-ok', ali: 'mock-ok' });
    assert.equal(service.ttsStart(job).ok, true);
    await waitFor(() => events.find((e) => e.jobId === jobId && e.type === 'done'), 5000, `${jobId} done`);
    const timeline = events.filter((e) => e.jobId === jobId && e.type === 'timeline').at(-1);
    assert.ok(timeline, `${jobId} must emit a timeline event`);
    assert.ok(timeline.timeline.length >= 1);
    for (const stamp of timeline.timeline) {
      assert.equal(typeof stamp.index, 'number');
      assert.ok(stamp.text.length > 0);
      assert.ok(Number.isFinite(stamp.start) && Number.isFinite(stamp.end));
      assert.ok(stamp.end >= stamp.start);
    }
    const order = events.filter((e) => e.jobId === jobId && (e.type === 'timeline' || e.type === 'done'));
    assert.equal(order.at(-1).type, 'done');
  }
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

// ---------------------------------------------------------------- ASR

const ASR_PATH = '/api/v1/services/aigc/multimodal-generation/generation';

/** 16 kHz mono PCM16 WAV; only the header bytes matter to the IPC layer. */
function wavBytes(frames = 1600) {
  const buf = Buffer.alloc(44 + frames * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + frames * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(frames * 2, 40);
  return new Uint8Array(buf);
}

test('asr transcribes with the Bailian key', async () => {
  const { service } = makeService({ ali: 'mock-ok' });
  const audio = wavBytes();
  const result = await service.asrTranscribe({ reqId: 'asr-1', audio, language: 'zh' });
  assert.equal(result.ok, true);
  assert.equal(result.text, '这是模拟识别的文字。');
  assert.equal(result.language, 'zh');
  assert.equal(result.durationSec, 1);
  assert.match(result.requestId, /^asr-mock-/);

  const rec = [...mock.requests].reverse().find((r) => r.provider === 'asr');
  assert.ok(rec, 'the ASR request must reach the mock');
  assert.equal(rec.path, ASR_PATH);
  assert.equal(rec.body.model, 'qwen3-asr-flash');
  assert.deepEqual(rec.body.parameters, { asr_options: { enable_itn: false, language: 'zh' } });
  const data = rec.body.input.messages[0].content[0].audio;
  assert.match(data, /^data:audio\/wav;base64,/);
  assert.equal(Buffer.from(data.slice(data.indexOf(',') + 1), 'base64').length, audio.byteLength);
});

test('asr key mode uses the custom slot', async () => {
  const reuse = makeService({ ali: 'mock-bad', asr: 'mock-ok' });
  const auth = await reuse.service.asrTranscribe({ reqId: 'asr-auth', audio: wavBytes(), language: '' });
  assert.equal(auth.ok, false);
  assert.equal(auth.code, 'auth');

  const custom = makeService({ ali: 'mock-bad', asr: 'mock-ok' }, { asrKeyMode: 'custom' });
  const ok = await custom.service.asrTranscribe({ reqId: 'asr-custom', audio: wavBytes(), language: '' });
  assert.equal(ok.ok, true);

  const missing = makeService({}, { asrKeyMode: 'custom' });
  assert.deepEqual(
    await missing.service.asrTranscribe({ reqId: 'asr-none', audio: wavBytes(), language: '' }),
    { ok: false, code: 'no_key', message: '还没有填写语音识别 API Key' },
  );

  const reuseMissing = makeService();
  assert.deepEqual(
    await reuseMissing.service.asrTranscribe({ reqId: 'asr-reuse-none', audio: wavBytes(), language: '' }),
    { ok: false, code: 'no_key', message: '还没有填写百炼 API Key' },
  );
});

test('asr rejects bad requests and maps errors', async () => {
  const { service } = makeService({ ali: 'mock-ok' });
  const good = wavBytes();

  const invalid = [
    null,
    {},
    { reqId: '', audio: good, language: '' },
    { reqId: 'x'.repeat(65), audio: good, language: '' },
    { reqId: 'a', audio: new Uint8Array(20), language: '' },
    { reqId: 'a', audio: new TextEncoder().encode('not a wav file at all'.repeat(4)), language: '' },
    { reqId: 'a', audio: good, language: 'zhongwen' },
  ];
  for (const req of invalid) {
    const result = await service.asrTranscribe(req);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'bad_request', JSON.stringify(req)?.slice(0, 60));
  }

  const silent = makeService({ ali: 'mock-silent' });
  const noSpeech = await silent.service.asrTranscribe({ reqId: 'asr-silent', audio: good, language: '' });
  assert.equal(noSpeech.ok, false);
  assert.equal(noSpeech.code, 'no_speech');
  assert.equal(noSpeech.message, '没有识别到语音，请换一段清晰人声');

  const poor = makeService({ ali: 'mock-poor' });
  assert.equal(
    (await poor.service.asrTranscribe({ reqId: 'asr-poor', audio: good, language: '' })).code,
    'balance',
  );

  const busy = makeService({ ali: 'mock-busy' });
  assert.equal(
    (await busy.service.asrTranscribe({ reqId: 'asr-busy', audio: good, language: '' })).code,
    'rate_limit',
  );
});

test('asr cancel stops the in-flight request', async () => {
  const { service } = makeService({ ali: 'mock-slow' });
  const pending = service.asrTranscribe({ reqId: 'asr-slow', audio: wavBytes(), language: '' });
  assert.equal(service.asrCancel('asr-slow').ok, true);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'cancelled');
  assert.equal(service.asrCancel('asr-slow').ok, false);
});

test('asr test uses the bundled sample', async () => {
  const { service } = makeService({ ali: 'mock-ok' });
  const result = await service.asrTest();
  assert.equal(result.ok, true);
  assert.match(result.message, /^连接成功，识别结果：这是模拟识别的文字/);
  assert.match(result.detail, /^请求 ID：asr-mock-/);

  const empty = makeService();
  assert.deepEqual(await empty.service.asrTest(), {
    ok: false,
    code: 'no_key',
    message: '还没有填写百炼 API Key',
  });

  const custom = makeService({ ali: 'mock-bad', asr: 'mock-ok' }, { asrKeyMode: 'custom' });
  assert.equal((await custom.service.asrTest()).ok, true);
});