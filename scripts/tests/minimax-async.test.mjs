// Stage 2: MiniMax long-text async protocol (create -> poll -> download), no
// silent fallback / truncation, sentence subtitles, calm emotion and IPC.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const mm = load('electron/cloud/minimax.ts');
const { createCloudService } = load('electron/cloud/ipc.ts');
const engines = load('src/cloud/engines.ts');
const catalog = load('src/cloud/catalog.ts');

const {
  buildMinimaxAsyncBody,
  minimaxSynthesize,
  MINIMAX_SEGMENT_MAX,
  MINIMAX_ASYNC_MAX_TEXT,
  MINIMAX_ASYNC_PREFIX,
} = mm;

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  minimaxRegion: 'cn',
  minimaxGroupId: 'group-mm',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const ENV_KEYS = ['COSYVOICE_MINIMAX_BASE', 'COSYVOICE_MINIMAX_POLL_MS', 'COSYVOICE_MINIMAX_ASYNC_TIMEOUT_MS'];
const envBefore = {};
let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_MINIMAX_BASE = mock.minimaxBase;
  delete process.env.COSYVOICE_MINIMAX_POLL_MS;
  delete process.env.COSYVOICE_MINIMAX_ASYNC_TIMEOUT_MS;
});
after(async () => {
  for (const key of ENV_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  if (mock) await mock.close();
});

function params(over = {}) {
  return {
    model: 'speech-02-hd',
    voiceId: 'female-shaonv',
    sampleRate: 24000,
    speed: 1,
    volume: 10,
    pitch: 0,
    emotion: '',
    languageBoost: 'auto',
    ...over,
  };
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

function synth(apiKey, text, sink, extra = {}) {
  return minimaxSynthesize({
    apiKey,
    groupId: 'group-mm',
    region: 'cn',
    text,
    params: params(),
    sink,
    signal: new AbortController().signal,
    base: mock.minimaxBase,
    ...extra,
  });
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

// 2001 chars, two sentences => async path and two subtitle stamps.
const LONG_TEXT = `${'甲'.repeat(1000)}。${'乙'.repeat(1000)}`;

// ---------------------------------------------------------------- pure body

test('async body omits SSE-only fields but keeps sentence subtitles', () => {
  const body = buildMinimaxAsyncBody(LONG_TEXT, params({ emotion: 'calm', languageBoost: 'Chinese' }));
  assert.equal(body.model, 'speech-02-hd');
  assert.equal(body.text, LONG_TEXT);
  assert.equal('stream' in body, false);
  assert.equal('output_format' in body, false);
  assert.equal(body.subtitle_enable, true);
  assert.equal(body.subtitle_type, 'sentence');
  assert.equal(body.voice_setting.emotion, 'calm');
  assert.equal(body.language_boost, 'Chinese');
  assert.deepEqual(body.audio_setting, { sample_rate: 24000, bitrate: 128000, format: 'pcm', channel: 1 });
});

test('calm emotion is accepted by sanitizer/catalog and ignored when invalid', () => {
  assert.equal(engines.sanitizeMinimaxParams({ emotion: 'calm' }).emotion, 'calm');
  assert.equal(engines.sanitizeMinimaxParams({ emotion: 'smug' }).emotion, '');
  assert.ok(catalog.MINIMAX_EMOTIONS.some((e) => e.value === 'calm'));
});

// ---------------------------------------------------------------- direct paths

test('short text stays on sync; calm emotion reaches the request', async () => {
  const before = mock.requests.length;
  const sink = makeSink();
  const out = await synth('mock-ok', '你好。', sink, {
    params: params({ emotion: 'calm' }),
  });
  assert.match(out.requestId, /^mm-sync-mock-/);
  assert.ok(sink.chunks.length > 0);
  const paths = mock.requests.slice(before).map((r) => r.path);
  assert.equal(paths.includes('/v1/t2a_v2'), true);
  assert.equal(paths.includes('/v1/t2a_async_v2'), false);
  const req = mock.requests.slice(before).find((r) => r.path === '/v1/t2a_v2');
  assert.equal(req.body.voice_setting.emotion, 'calm');
  assert.equal(req.body.stream, true);
  assert.equal(req.body.subtitle_enable, true);
  assert.equal(req.body.subtitle_type, 'sentence');
  const timeline = sink.calls.find((c) => c[0] === 'timeline');
  assert.ok(timeline && timeline[1].length >= 1, 'sync sentence subtitles become timeline stamps');
});

test('text above sync limit creates, polls and downloads async audio + subtitles', async () => {
  const before = mock.requests.length;
  const sink = makeSink();
  const out = await synth('mock-ok', LONG_TEXT, sink, { pollMs: 20, timeoutMs: 5000 });
  assert.match(out.requestId, /^mm-async-mock-/);

  const seen = mock.requests.slice(before);
  const paths = seen.map((r) => r.path);
  assert.equal(paths.includes('/v1/t2a_v2'), false, 'no silent sync fallback');
  assert.equal(paths.includes('/v1/t2a_async_v2'), true);
  assert.equal(paths.filter((p) => p === '/v1/query/t2a_async_query_v2').length, 2);
  assert.equal(paths.some((p) => p.startsWith('/v1/files/download/')), true);

  const create = seen.find((r) => r.path === '/v1/t2a_async_v2');
  assert.equal(create.body.text, LONG_TEXT);
  assert.equal(create.body.stream, undefined);
  assert.equal(create.body.output_format, undefined);
  assert.equal(create.body.subtitle_enable, true);
  assert.equal(create.body.subtitle_type, 'sentence');

  assert.deepEqual(sink.calls[0], ['start', { sampleRate: 24000, segments: 1 }]);
  const chunkCalls = sink.calls.filter((c) => c[0] === 'chunk');
  assert.ok(chunkCalls.length >= 2, 'downloaded WAV is emitted in chunks');
  const total = sink.chunks.reduce((sum, c) => sum + c.length, 0);
  assert.equal(total, 3 * 24000 * 2, 'full 3 s mock WAV PCM is emitted, not truncated');
  assert.ok(chunkCalls.every((c) => c[1] <= 16384));
  assert.ok(sink.calls.some((c) => c[0] === 'progress' && c[1] === 1 && c[2] === 1));

  const timeline = sink.calls.find((c) => c[0] === 'timeline');
  assert.ok(timeline, 'async sentence subtitles become timeline stamps');
  assert.equal(timeline[1].length, 2);
  assert.equal(timeline[1][0].index, 0);
  assert.equal(timeline[1][0].text, `${'甲'.repeat(1000)}。`);
  assert.equal(timeline[1][1].index, 1);
  assert.equal(timeline[1][1].text, '乙'.repeat(1000));
  assert.ok(timeline[1][0].start <= timeline[1][0].end);
  assert.ok(timeline[1][1].start >= timeline[1][0].start);
});

test('async without subtitles emits audio but never invents a timeline', async () => {
  const sink = makeSink();
  const out = await synth('mock-noalign', LONG_TEXT, sink, { pollMs: 20, timeoutMs: 5000 });
  assert.match(out.requestId, /^mm-async-mock-/);
  assert.ok(sink.chunks.length >= 1);
  assert.equal(sink.calls.some((c) => c[0] === 'timeline'), false);
});

// ---------------------------------------------------------------- failures

async function expectAsyncFailure(apiKey, text, pattern, extra = {}) {
  const before = mock.requests.length;
  const sink = makeSink();
  let err;
  try {
    await synth(apiKey, text, sink, { pollMs: 10, timeoutMs: 5000, ...extra });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'expected async failure');
  assert.ok(err.message.startsWith(MINIMAX_ASYNC_PREFIX), `prefixed message: ${err.message}`);
  assert.match(err.message, pattern);
  assert.equal(sink.calls.some((c) => c[0] === 'start' || c[0] === 'chunk'), false);
  const paths = mock.requests.slice(before).map((r) => r.path);
  assert.equal(paths.includes('/v1/t2a_v2'), false, 'must never fall back to sync');
  return { err, paths };
}

test('async create failure reports an explicit reason with no fallback', async () => {
  const { err } = await expectAsyncFailure('mock-bad', LONG_TEXT, /API Key|Key/);
  assert.equal(err.code, 'auth');
});

test('async poll HTTP failure reports an explicit reason with no fallback', async () => {
  const { err, paths } = await expectAsyncFailure('mock-async-poll-error', LONG_TEXT, /1010|mock query error|服务异常/);
  assert.equal(err.code, 'server');
  assert.equal(paths.includes('/v1/t2a_async_v2'), true);
});

test('async failed task reports an explicit reason with no fallback', async () => {
  const { err } = await expectAsyncFailure('mock-async-fail', LONG_TEXT, /任务失败/);
  assert.equal(err.code, 'server');
});

test('async download failure reports an explicit reason with no fallback', async () => {
  const { err, paths } = await expectAsyncFailure('mock-async-download-fail', LONG_TEXT, /下载音频失败/);
  assert.equal(paths.some((p) => p.startsWith('/v1/files/download/')), true);
  assert.equal(err.code, 'server');
});

test('async pending task times out with an explicit reason and no fallback', async () => {
  const { err } = await expectAsyncFailure('mock-async-pending', LONG_TEXT, /超时/, {
    pollMs: 10,
    timeoutMs: 80,
  });
  assert.equal(err.code, 'timeout');
});

test('async rejects over-cap text before networking and never truncates', async () => {
  const before = mock.requests.length;
  const text = '字'.repeat(MINIMAX_ASYNC_MAX_TEXT + 1);
  const sink = makeSink();
  await assert.rejects(
    synth('mock-ok', text, sink, { pollMs: 10, timeoutMs: 500 }),
    (err) => {
      assert.equal(err.code, 'too_long');
      assert.ok(err.message.startsWith(MINIMAX_ASYNC_PREFIX));
      assert.match(err.message, /上限/);
      return true;
    },
  );
  assert.equal(mock.requests.length, before);
  assert.deepEqual(sink.calls, []);
});

test('async cancellation during polling rejects as cancelled', async () => {
  const ctrl = new AbortController();
  const sink = makeSink();
  const before = mock.requests.length;
  const pending = synth('mock-async-pending', LONG_TEXT, sink, {
    signal: ctrl.signal,
    pollMs: 1000,
    timeoutMs: 10000,
  });
  await waitFor(
    () => mock.requests.slice(before).some((r) => r.path === '/v1/query/t2a_async_query_v2'),
    'pending poll start',
  );
  ctrl.abort();
  await assert.rejects(pending, (err) => {
    assert.equal(err.code, 'cancelled');
    assert.match(err.message, /停止/);
    return true;
  });
  assert.equal(sink.chunks.length, 0);
});

test('boundary: exactly sync limit stays sync, one char over goes async', async () => {
  const exact = '甲'.repeat(MINIMAX_SEGMENT_MAX);
  let before = mock.requests.length;
  const sink1 = makeSink();
  await synth('mock-ok', exact, sink1, { pollMs: 10, timeoutMs: 5000 });
  assert.equal(mock.requests.slice(before).some((r) => r.path === '/v1/t2a_v2'), true);
  assert.equal(mock.requests.slice(before).some((r) => r.path === '/v1/t2a_async_v2'), false);

  const over = `${'甲'.repeat(MINIMAX_SEGMENT_MAX)}乙`;
  before = mock.requests.length;
  const sink2 = makeSink();
  await synth('mock-ok', over, sink2, { pollMs: 10, timeoutMs: 5000 });
  assert.equal(mock.requests.slice(before).some((r) => r.path === '/v1/t2a_async_v2'), true);
  assert.equal(mock.requests.slice(before).some((r) => r.path === '/v1/t2a_v2'), false);
});

// ---------------------------------------------------------------- IPC service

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

test('IPC long text uses async, emits chunks/timeline/done and never hits sync', async () => {
  const saved = process.env.COSYVOICE_MINIMAX_POLL_MS;
  process.env.COSYVOICE_MINIMAX_POLL_MS = '10';
  try {
    const { service, events } = makeService({ minimax: 'mock-ok' });
    const before = mock.requests.length;
    const ack = service.ttsStart({
      jobId: 'mm-long',
      engine: 'minimax',
      text: LONG_TEXT,
      params: params(),
    });
    assert.deepEqual(ack, { ok: true });
    const done = await waitFor(
      () => events.find((e) => e.jobId === 'mm-long' && (e.type === 'done' || e.type === 'error')),
      'minimax async done',
    );
    assert.equal(done.type, 'done', JSON.stringify(done));
    assert.match(done.metrics.requestId, /^mm-async-mock-/);
    assert.ok(events.some((e) => e.jobId === 'mm-long' && e.type === 'chunk'));
    const timeline = events.find((e) => e.jobId === 'mm-long' && e.type === 'timeline');
    assert.ok(timeline && timeline.timeline.length === 2);
    const paths = mock.requests.slice(before).map((r) => r.path);
    assert.equal(paths.includes('/v1/t2a_async_v2'), true);
    assert.equal(paths.includes('/v1/t2a_v2'), false);
  } finally {
    if (saved === undefined) delete process.env.COSYVOICE_MINIMAX_POLL_MS;
    else process.env.COSYVOICE_MINIMAX_POLL_MS = saved;
  }
});

test('IPC async failure surfaces the explicit async reason', async () => {
  const saved = process.env.COSYVOICE_MINIMAX_POLL_MS;
  process.env.COSYVOICE_MINIMAX_POLL_MS = '10';
  try {
    const { service, events } = makeService({ minimax: 'mock-async-fail' });
    const before = mock.requests.length;
    service.ttsStart({ jobId: 'mm-fail', engine: 'minimax', text: LONG_TEXT, params: params() });
    const error = await waitFor(
      () => events.find((e) => e.jobId === 'mm-fail' && (e.type === 'error' || e.type === 'done')),
      'minimax async error',
    );
    assert.equal(error.type, 'error');
    assert.ok(error.message.startsWith(MINIMAX_ASYNC_PREFIX));
    assert.match(error.message, /任务失败/);
    assert.equal(mock.requests.slice(before).some((r) => r.path === '/v1/t2a_v2'), false);
  } finally {
    if (saved === undefined) delete process.env.COSYVOICE_MINIMAX_POLL_MS;
    else process.env.COSYVOICE_MINIMAX_POLL_MS = saved;
  }
});
