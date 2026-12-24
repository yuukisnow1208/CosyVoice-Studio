// Stage 2: Bailian Qwen3-TTS routing (HTTP path), strict model checks and IPC.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const aliyun = load('electron/cloud/aliyun.ts');
const contract = load('electron/cloud/contract.ts');
const { createCloudService } = load('electron/cloud/ipc.ts');
const { sanitizeCloudVoices } = load('src/cloud/cloudVoices.ts');
const rendererCatalog = load('src/cloud/catalog.ts');

const {
  aliSynthesize,
  aliTest,
  aliQwenUrl,
  assertAliModel,
  buildRunTask,
  buildQwen3Body,
} = aliyun;

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  minimaxRegion: 'cn',
  minimaxGroupId: 'group-123',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const ENV_KEYS = ['COSYVOICE_DASHSCOPE_QWEN3', 'COSYVOICE_DASHSCOPE_WS'];
const envBefore = {};
let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_DASHSCOPE_QWEN3 = mock.qwen3Url;
  // Prove Qwen3 never touches the duplex WebSocket endpoint.
  process.env.COSYVOICE_DASHSCOPE_WS = 'ws://127.0.0.1:9/api-ws/v1/inference';
});
after(async () => {
  for (const key of ENV_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  if (mock) await mock.close();
});

function aliParams(over = {}) {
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
    ...over,
  };
}

function qwenParams(over = {}) {
  return aliParams({ model: 'qwen3-tts-flash', voice: 'Cherry', languageHint: 'zh', ...over });
}

function makeSink() {
  const calls = [];
  const chunks = [];
  return {
    calls,
    chunks,
    start(info) { calls.push(['start', info]); },
    chunk(pcm) { calls.push(['chunk', pcm.length]); chunks.push(Uint8Array.from(pcm)); },
    progress(done, total) { calls.push(['progress', done, total]); },
    timeline(stamps) { calls.push(['timeline', stamps]); },
  };
}

function makeService(keys = {}) {
  const state = { ...keys };
  const events = [];
  const store = {
    keys: state,
    get: (id) => state[id] ?? null,
    prefs: () => ({ ...PREFS }),
  };
  const service = createCloudService({ store, send: (e) => events.push(e) });
  return { service, events };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label = 'condition', timeout = 5000) {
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

// ---------------------------------------------------------------- contract + pure

test('confirmed Qwen3 model is accepted; unknown models are rejected', () => {
  assert.equal(contract.isAliModel('qwen3-tts-flash'), true);
  assert.equal(contract.isAliModel('qwen3-tts-turbo'), false);
  assert.equal(contract.isQwen3Model('qwen3-tts-flash'), true);
  assert.equal(contract.isQwen3Model('qwen-audio-3.1-tts-flash'), false);
  assert.equal(rendererCatalog.QWEN3_VOICES.length, 10);
  assert.ok(rendererCatalog.QWEN3_VOICES.every((v) => v.models?.includes('qwen3-tts-flash')));
  assert.ok(rendererCatalog.ALI_MODELS.some((m) => m.id === 'qwen3-tts-flash'));
  assert.ok(rendererCatalog.voicesForAli('qwen3-tts-flash').length === 10);

  assert.doesNotThrow(() => assertAliModel('qwen3-tts-flash'));
  assert.throws(() => assertAliModel('qwen3-tts-turbo'), /不支持的百炼模型：qwen3-tts-turbo/);
  assert.throws(() => assertAliModel(''), /不支持的百炼模型/);
  assert.throws(() => assertAliModel(null), /不支持的百炼模型/);
});

test('buildRunTask refuses Qwen3 before networking and keeps hot_fix', () => {
  const task = buildRunTask('t-hotfix', aliParams({
    pronunciation: [{ from: '重庆', to: 'chong2 qing4' }],
    replace: [{ from: 'AI', to: '人工智能' }],
  }));
  assert.deepEqual(task.payload.parameters.hot_fix, {
    pronunciation: [{ 重庆: 'chong2 qing4' }],
    replace: [{ AI: '人工智能' }],
  });

  assert.throws(
    () => buildRunTask('t-qwen3', qwenParams()),
    /不支持 WebSocket 任务协议/,
  );
  assert.throws(
    () => buildRunTask('t-bogus', aliParams({ model: 'qwen3-tts-turbo' })),
    /不支持的百炼模型：qwen3-tts-turbo/,
  );
});

test('buildQwen3Body follows the documented HTTP body and rejects non-Qwen3', () => {
  assert.deepEqual(buildQwen3Body('你好世界', qwenParams()), {
    model: 'qwen3-tts-flash',
    input: { text: '你好世界', voice: 'Cherry', language_type: 'Chinese' },
  });
  assert.deepEqual(buildQwen3Body('hello', qwenParams({ languageHint: 'en', voice: 'Ethan' })), {
    model: 'qwen3-tts-flash',
    input: { text: 'hello', voice: 'Ethan', language_type: 'English' },
  });
  const dialect = buildQwen3Body('hello', qwenParams({ languageHint: 'zh-yue' }));
  assert.equal('language_type' in dialect.input, false);

  assert.throws(
    () => buildQwen3Body('你好', aliParams({ model: 'qwen-audio-3.1-tts-flash' })),
    /不是 Qwen3-TTS 模型/,
  );
  assert.throws(
    () => buildQwen3Body('你好', qwenParams({ model: 'qwen3-tts-unknown' })),
    /不支持的百炼模型/,
  );
});

test('aliQwenUrl resolves workspace host, region hosts and env override', () => {
  const saved = process.env.COSYVOICE_DASHSCOPE_QWEN3;
  try {
    delete process.env.COSYVOICE_DASHSCOPE_QWEN3;
    assert.equal(
      aliQwenUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'ws-q3' }),
      'https://ws-q3.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    assert.equal(
      aliQwenUrl({ aliRegion: 'ap-southeast-1', aliWorkspace: '' }),
      'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    assert.throws(() => aliQwenUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }), /业务空间/);
    process.env.COSYVOICE_DASHSCOPE_QWEN3 = 'http://127.0.0.1:9/qwen';
    assert.equal(aliQwenUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }), 'http://127.0.0.1:9/qwen');
  } finally {
    if (saved === undefined) delete process.env.COSYVOICE_DASHSCOPE_QWEN3;
    else process.env.COSYVOICE_DASHSCOPE_QWEN3 = saved;
  }
});

// ---------------------------------------------------------------- direct synth

test('aliSynthesize routes Qwen3 to the HTTP endpoint and decodes WAV', async () => {
  const before = mock.requests.length;
  const sink = makeSink();
  const out = await aliSynthesize({
    apiKey: 'mock-ok',
    text: '你好世界',
    params: qwenParams(),
    sink,
    signal: new AbortController().signal,
    url: '',
    qwenUrl: mock.qwen3Url,
  });
  assert.match(out.requestId, /^qwen3-tts-mock-/);
  assert.deepEqual(sink.calls[0], ['start', { sampleRate: 24000, segments: 0 }]);
  assert.deepEqual(sink.calls.at(-1), ['progress', 1, 1]);
  assert.equal(sink.chunks.length, 1);
  assert.equal(sink.chunks[0].length, 9600); // 4 chars -> 0.2 s at 24 kHz mono 16-bit
  assert.equal(sink.chunks[0][0], 0, 'WAV header stripped, raw PCM starts at 0');

  const req = mock.requests.slice(before).find((r) => r.path === '/api/v1/services/aigc/multimodal-generation/generation');
  assert.ok(req, 'Qwen3 HTTP request recorded');
  assert.match(req.headers.authorization, /^Bearer /);
  assert.deepEqual(req.body, {
    model: 'qwen3-tts-flash',
    input: { text: '你好世界', voice: 'Cherry', language_type: 'Chinese' },
  });
  assert.equal(mock.requests.slice(before).some((r) => r.path.startsWith('/api-ws/')), false);
});

test('aliSynthesize picks Qwen3 URL from env/prefs when qwenUrl is omitted', async () => {
  const sink = makeSink();
  const out = await aliSynthesize({
    apiKey: 'mock-ok',
    text: '测试',
    params: qwenParams({ voice: 'Ethan' }),
    sink,
    signal: new AbortController().signal,
    url: '',
    prefs: PREFS,
  });
  assert.match(out.requestId, /^qwen3-tts-mock-/);
  assert.ok(sink.chunks[0].length > 0);
});

test('aliSynthesize rejects unknown Ali models before any request', async () => {
  const before = mock.requests.length;
  await assert.rejects(
    aliSynthesize({
      apiKey: 'mock-ok',
      text: '你好',
      params: aliParams({ model: 'qwen3-tts-turbo' }),
      sink: makeSink(),
      signal: new AbortController().signal,
      url: '',
      qwenUrl: mock.qwen3Url,
    }),
    /不支持的百炼模型：qwen3-tts-turbo/,
  );
  assert.equal(mock.requests.length, before);
});

test('aliSynthesize Qwen3 cancellation rejects as cancelled', async () => {
  const ctrl = new AbortController();
  const pending = aliSynthesize({
    apiKey: 'mock-slow',
    text: '你好世界',
    params: qwenParams(),
    sink: makeSink(),
    signal: ctrl.signal,
    url: '',
    qwenUrl: mock.qwen3Url,
  });
  await delay(30);
  ctrl.abort();
  await assert.rejects(pending, (err) => err.code === 'cancelled');
});

test('aliTest supports Qwen3 and rejects unknown models', async () => {
  const ok = await aliTest({
    apiKey: 'mock-ok',
    url: '',
    model: 'qwen3-tts-flash',
    voice: 'Cherry',
    prefs: PREFS,
  });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /连接成功/);

  await assert.rejects(
    aliTest({ apiKey: 'mock-ok', url: '', model: 'qwen3-tts-turbo', voice: 'Cherry', prefs: PREFS }),
    /不支持的百炼模型：qwen3-tts-turbo/,
  );
});

// ---------------------------------------------------------------- IPC service

test('service ttsStart routes Qwen3 over HTTP and rejects bad models before network', async () => {
  const { service, events } = makeService({ ali: 'mock-ok' });
  const before = mock.requests.length;
  const bad = service.ttsStart({
    jobId: 'bad-model',
    engine: 'ali',
    text: '你好',
    params: qwenParams({ model: 'qwen3-tts-turbo' }),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_request');
  assert.match(bad.message, /不支持的百炼模型：qwen3-tts-turbo/);
  assert.equal(mock.requests.length, before);

  const ack = service.ttsStart({
    jobId: 'qwen-job',
    engine: 'ali',
    text: '你好世界',
    params: qwenParams(),
  });
  assert.deepEqual(ack, { ok: true });
  const done = await waitFor(
    () => events.find((e) => e.jobId === 'qwen-job' && (e.type === 'done' || e.type === 'error')),
    'qwen job done',
  );
  assert.equal(done.type, 'done', JSON.stringify(done));
  assert.match(done.metrics.requestId, /^qwen3-tts-mock-/);
  const start = events.find((e) => e.jobId === 'qwen-job' && e.type === 'start');
  assert.deepEqual(start, { jobId: 'qwen-job', type: 'start', sampleRate: 24000, segments: 0, ignoredTags: [] });
  const chunks = events.filter((e) => e.jobId === 'qwen-job' && e.type === 'chunk');
  assert.ok(chunks.length >= 1);
  assert.ok(chunks.every((c) => c.pcm instanceof Uint8Array && c.pcm.length % 2 === 0));
  assert.equal(
    mock.requests.slice(before).some((r) => r.path === '/api/v1/services/aigc/multimodal-generation/generation' && r.body?.model === 'qwen3-tts-flash'),
    true,
  );
});

test('service audition and test support Qwen3 and validate models', async () => {
  const { service } = makeService({ ali: 'mock-ok' });

  const audition = await service.audition({
    provider: 'ali',
    reqId: 'aud-q3',
    params: qwenParams({ languageHint: '' }),
  });
  assert.equal(audition.ok, true);
  assert.equal(audition.sampleRate, 24000);
  assert.ok(audition.pcm instanceof Uint8Array && audition.pcm.length > 0);
  assert.ok(audition.durationSec > 0);

  const badAudition = await service.audition({
    provider: 'ali',
    reqId: 'aud-bad',
    params: qwenParams({ model: 'qwen3-tts-turbo' }),
  });
  assert.equal(badAudition.ok, false);
  assert.equal(badAudition.code, 'bad_request');
  assert.match(badAudition.message, /不支持的百炼模型/);

  const tested = await service.test({ provider: 'ali', model: 'qwen3-tts-flash', voice: 'Cherry' });
  assert.equal(tested.ok, true);
  assert.match(tested.message, /连接成功/);

  const badTest = await service.test({ provider: 'ali', model: 'qwen3-tts-turbo', voice: 'Cherry' });
  assert.equal(badTest.ok, false);
  assert.equal(badTest.code, 'bad_request');
  assert.match(badTest.message, /不支持的百炼模型/);
});

// ---------------------------------------------------------------- renderer voices

test('cloudVoices preserves Qwen3 model and designed kind, drops unknown models', () => {
  const rows = sanitizeCloudVoices([
    {
      id: 'design_Voice01_abc',
      name: '设计音色',
      engine: 'ali',
      createdAt: 123,
      model: 'qwen3-tts-flash',
      kind: 'design',
    },
    {
      id: 'clone_old',
      name: '旧克隆',
      engine: 'ali',
      createdAt: 124,
      model: 'qwen3-tts-future',
      kind: 'clone',
    },
    { id: 'mm1', name: 'x', engine: 'minimax', model: 'qwen3-tts-flash', kind: 'design' },
    { id: 'dup', name: 'a', engine: 'ali', model: 'qwen3-tts-flash' },
    { id: 'dup', name: 'b', engine: 'ali', model: 'qwen3-tts-flash' },
  ]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].model, 'qwen3-tts-flash');
  assert.equal(rows[0].kind, 'design');
  assert.equal(rows[1].model, undefined);
  assert.equal(rows[1].kind, 'clone');
  assert.equal(rows[2].model, undefined);
  assert.equal(rows[2].kind, 'design');
  assert.equal(rows[3].name, 'a');
});
