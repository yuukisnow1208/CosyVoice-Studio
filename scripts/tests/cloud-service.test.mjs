// Account catalogues + audition service (electron/cloud/catalog.ts, ipc.ts).
// Each test drives a local HTTP stub through the documented env overrides.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { load } from './_load.mjs';

const { cloudCatalog } = load('electron/cloud/catalog.ts');
const { createCloudService } = load('electron/cloud/ipc.ts');

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  minimaxRegion: 'cn',
  minimaxGroupId: 'group-123',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const VOLC_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';

function volcParams(over = {}) {
  return {
    voiceId: VOLC_VOICE,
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
    inlineTags: false,
    silenceMs: 0,
    pronunciation: [],
    ssml: false,
    sessionId: '',
    watermark: false,
    ...over,
  };
}

function makeStore(keys = {}) {
  const state = { ...keys };
  return {
    keys: state,
    get: (id) => state[id] ?? null,
    prefs: () => ({ ...PREFS }),
  };
}

function makeService(keys = {}) {
  return createCloudService({ store: makeStore(keys), send: () => {} });
}

async function startStub(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requests.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
      handler(req, res, { url, body });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function withEnv(env, fn) {
  const before = {};
  for (const key of Object.keys(env)) {
    before[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

const signal = () => new AbortController().signal;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- MiniMax

test('minimax catalogue merges system / clone / design and dedupes', async (t) => {
  const stub = await startStub((req, res, { body }) => {
    assert.equal(body.voice_type, 'all');
    sendJson(res, 200, {
      system_voice: [
        { voice_id: 'mm-sys-1', voice_name: '系统一', gender: 'female' },
        { voice_id: 'mm-sys-1', voice_name: '重复' },
      ],
      voice_cloning: [
        { voice_id: 'mm-clone-1', voice_name: '我的复刻', model: 'speech-02-hd' },
      ],
      voice_generation: [{ voice_id: 'mm-design-1', voice_name: '' }],
      base_resp: { status_code: 0, status_msg: 'success' },
    });
  });
  t.after(() => stub.close());

  const res = await withEnv({ COSYVOICE_MINIMAX_BASE: stub.base }, () =>
    cloudCatalog({ provider: 'minimax', apiKey: 'sk-ok', prefs: PREFS, signal: signal() }));

  assert.equal(res.ok, true);
  assert.equal(res.supported, true);
  assert.deepEqual(res.voices.map((v) => v.id), ['mm-sys-1', 'mm-clone-1', 'mm-design-1']);
  assert.deepEqual(res.voices.map((v) => v.kind), ['system', 'clone', 'design']);
  assert.equal(res.voices[0].gender, 'female');
  assert.match(res.voices[1].desc, /speech-02-hd/);
  assert.equal(res.voices[2].name, 'mm-design-1');
  assert.ok(res.voices.every((v) => v.status === 'available' && v.source === 'account'));
  assert.equal(stub.requests[0].query, '?GroupId=group-123');
});

test('minimax empty catalogue is a success with zero voices', async (t) => {
  const stub = await startStub((_req, res) => {
    sendJson(res, 200, { base_resp: { status_code: 0, status_msg: 'success' } });
  });
  t.after(() => stub.close());

  const res = await withEnv({ COSYVOICE_MINIMAX_BASE: stub.base }, () =>
    cloudCatalog({ provider: 'minimax', apiKey: 'sk-ok', prefs: PREFS, signal: signal() }));
  assert.equal(res.ok, true);
  assert.deepEqual(res.voices, []);
});

test('minimax base_resp auth error becomes a typed failure', async (t) => {
  const stub = await startStub((_req, res) => {
    sendJson(res, 200, { base_resp: { status_code: 1004, status_msg: 'invalid api key' } });
  });
  t.after(() => stub.close());

  await assert.rejects(
    withEnv({ COSYVOICE_MINIMAX_BASE: stub.base }, () =>
      cloudCatalog({ provider: 'minimax', apiKey: 'sk-bad', prefs: PREFS, signal: signal() })),
    (err) => err.code === 'auth',
  );
  // through the service the same error becomes a result object
  const service = makeService({ minimax: 'sk-bad' });
  const res = await service.catalog({ provider: 'minimax' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'auth');
  assert.equal(res.provider, 'minimax');
});

// ---------------------------------------------------------------- Ali

test('ali catalogue maps rows, filters unavailable statuses and pages', async (t) => {
  const pageRows = (page) => {
    if (page === 1) {
      return Array.from({ length: 100 }, (_, i) => ({
        voice_id: `ali-clone-${i}`,
        voice_name: `复刻 ${i}`,
        target_model: i === 0 ? 'qwen-audio-3.1-tts-flash' : 'unknown-model',
        status: i === 1 ? 'ERROR' : 'OK',
      }));
    }
    return [{ voice_id: 'ali-clone-last', voice_name: '最后一页', status: 'AVAILABLE' }];
  };
  const stub = await startStub((_req, res, { body }) => {
    assert.equal(body.model, 'voice-enrollment');
    assert.equal(body.input.action, 'list_voice');
    assert.equal(body.input.page_size, 100);
    sendJson(res, 200, {
      output: { voice_list: pageRows(body.input.page_index) },
      request_id: `req-${body.input.page_index}`,
    });
  });
  t.after(() => stub.close());

  const res = await withEnv({ COSYVOICE_DASHSCOPE_HTTP: stub.base }, () =>
    cloudCatalog({ provider: 'ali', apiKey: 'sk-ok', prefs: PREFS, signal: signal() }));

  assert.equal(res.ok, true);
  assert.equal(res.voices.length, 100);
  assert.equal(stub.requests.length, 2);
  assert.deepEqual(stub.requests.map((r) => r.body.input.page_index), [1, 2]);
  assert.equal(stub.requests[0].headers.authorization, 'Bearer sk-ok');
  assert.ok(!res.voices.some((v) => v.id === 'ali-clone-1'), 'ERROR row must be filtered');
  assert.equal(res.voices[0].model, 'qwen-audio-3.1-tts-flash');
  assert.deepEqual(res.voices[0].models, ['qwen-audio-3.1-tts-flash']);
  assert.equal(res.voices[1].model, undefined);
  assert.equal(res.voices.at(-1).id, 'ali-clone-last');
  assert.ok(res.voices.every((v) => v.kind === 'clone' && v.category === '我的复刻音色'));
});

test('ali catalogue error codes map to auth / forbidden', async (t) => {
  let code = 'InvalidApiKey';
  let status = 401;
  const stub = await startStub((_req, res) => {
    sendJson(res, status, { code, message: 'nope' });
  });
  t.after(() => stub.close());

  await withEnv({ COSYVOICE_DASHSCOPE_HTTP: stub.base }, async () => {
    await assert.rejects(
      cloudCatalog({ provider: 'ali', apiKey: 'sk-bad', prefs: PREFS, signal: signal() }),
      (err) => err.code === 'auth',
    );
    code = 'AccessDenied';
    status = 403;
    await assert.rejects(
      cloudCatalog({ provider: 'ali', apiKey: 'sk-ok', prefs: PREFS, signal: signal() }),
      (err) => err.code === 'forbidden',
    );
  });
});

// ---------------------------------------------------------------- Volc probe

function volcStream(res, { audio = Buffer.from([0, 0, 1, 0]), delayMs = 0 } = {}) {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.write(JSON.stringify({ event: 'ready', session_id: 's-1' }) + '\n');
  if (delayMs > 0) {
    const timer = setTimeout(() => {
      if (res.destroyed) return;
      res.write(JSON.stringify({ event: 'audio', audio: audio.toString('base64') }) + '\n');
      res.end(JSON.stringify({ event: 'final', is_final: true }) + '\n');
    }, delayMs);
    timer.unref?.();
    return;
  }
  res.write(JSON.stringify({ event: 'audio', audio: audio.toString('base64') }) + '\n');
  res.end(JSON.stringify({ event: 'final', is_final: true }) + '\n');
}

test('volc catalogue probes one voice and reports entitlement', async (t) => {
  let deny = false;
  const stub = await startStub((_req, res) => {
    if (deny) {
      return sendJson(res, 403, {
        event: 'error',
        error: { type: 'authorization_error', code: 'voice_access_denied', message: 'no access' },
      });
    }
    volcStream(res);
  });
  t.after(() => stub.close());

  await withEnv({ COSYVOICE_VOLC_BASE: stub.base }, async () => {
    const ok = await cloudCatalog({
      provider: 'volc', apiKey: 'mock-ok', prefs: PREFS, voiceId: VOLC_VOICE, signal: signal(),
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.supported, false);
    assert.deepEqual(ok.voices, []);
    assert.equal(ok.probe.status, 'available');
    assert.match(ok.message, /不能列出账号音色/);

    deny = true;
    const denied = await cloudCatalog({
      provider: 'volc', apiKey: 'mock-ok', prefs: PREFS, voiceId: VOLC_VOICE, signal: signal(),
    });
    assert.equal(denied.ok, true, 'a denied voice must not fail the whole service');
    assert.equal(denied.probe.status, 'denied');
  });
});

test('volc catalogue without a voice id is rejected by the service', async () => {
  const service = makeService({ volc: 'mock-ok' });
  const res = await service.catalog({ provider: 'volc' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'bad_request');
});

// ---------------------------------------------------------------- service gates

test('catalog without a key never calls the network', async () => {
  const service = makeService({});
  for (const provider of ['volc', 'ali', 'minimax']) {
    const res = await service.catalog({ provider, voiceId: provider === 'volc' ? VOLC_VOICE : undefined });
    assert.equal(res.ok, false, provider);
    assert.equal(res.code, 'no_key', provider);
    assert.match(res.message, /还没有填写/);
  }
});

test('catalog rejects unknown providers', async () => {
  const res = await makeService({}).catalog({ provider: 'deepseek' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'bad_request');
});

test('unparseable catalogue response becomes a typed protocol failure', async (t) => {
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{not json');
  });
  t.after(() => stub.close());

  const res = await withEnv({ COSYVOICE_MINIMAX_BASE: stub.base }, () =>
    makeService({ minimax: 'sk-ok' }).catalog({ provider: 'minimax' }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'protocol');
  assert.equal(res.provider, 'minimax');
});

// ---------------------------------------------------------------- audition

test('audition returns PCM16 and ignores odd trailing bytes', async (t) => {
  const stub = await startStub((_req, res) => {
    // three bytes: one complete sample plus a dangling byte that must be dropped
    volcStream(res, { audio: Buffer.from([0, 0, 1]) });
  });
  t.after(() => stub.close());

  const service = makeService({ volc: 'mock-ok' });
  const res = await withEnv({ COSYVOICE_VOLC_BASE: stub.base }, () =>
    service.audition({ reqId: 'au-1', provider: 'volc', params: volcParams() }));

  assert.equal(res.ok, true);
  assert.equal(res.sampleRate, 24000);
  assert.equal(res.pcm.length, 2);
  assert.equal(res.durationSec, 2 / 2 / 24000);
  assert.equal(res.message, '试听成功');
  assert.equal(stub.requests.length, 1);
  const body = stub.requests[0].body;
  assert.equal(body.voice_settings.speed, 1);
  assert.equal(body.voice_settings.instructions, undefined);
});

test('audition without a key is rejected before the network', async () => {
  const res = await makeService({}).audition({
    reqId: 'au-2', provider: 'volc', params: volcParams(),
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'no_key');
});

test('audition validates request shape', async () => {
  const service = makeService({ volc: 'mock-ok', ali: 'mock-ok', minimax: 'mock-ok' });
  const bad = [
    null,
    'x',
    {},
    { reqId: '', provider: 'volc', params: volcParams() },
    { reqId: 'x'.repeat(65), provider: 'volc', params: volcParams() },
    { reqId: 'a', provider: 'deepseek', params: volcParams() },
    { reqId: 'a', provider: 'volc', params: null },
    { reqId: 'a', provider: 'volc', params: volcParams({ voiceId: '' }) },
    { reqId: 'a', provider: 'volc', params: volcParams({ sampleRate: 23000 }) },
  ];
  for (const req of bad) {
    const res = await service.audition(req);
    assert.equal(res.ok, false, JSON.stringify(req));
    assert.equal(res.code, 'bad_request', JSON.stringify(req));
  }
});

test('audition cancel returns cancelled and clears the running job', async (t) => {
  const stub = await startStub((_req, res) => {
    volcStream(res, { delayMs: 60_000 });
  });
  t.after(() => stub.close());

  const service = makeService({ volc: 'mock-ok' });
  const pending = withEnv({ COSYVOICE_VOLC_BASE: stub.base }, () =>
    service.audition({ reqId: 'au-cancel', provider: 'volc', params: volcParams() }));
  await delay(40);
  assert.equal(service.auditionCancel('other-id').ok, false);
  assert.equal(service.auditionCancel('au-cancel').ok, true);
  const res = await pending;
  assert.equal(res.ok, false);
  assert.equal(res.code, 'cancelled');
  assert.equal(service.auditionCancel('au-cancel').ok, false);
});

test('starting a second audition cancels the first', async (t) => {
  let calls = 0;
  const stub = await startStub((_req, res) => {
    calls++;
    volcStream(res, { delayMs: calls === 1 ? 60_000 : 0 });
  });
  t.after(() => stub.close());

  const service = makeService({ volc: 'mock-ok' });
  await withEnv({ COSYVOICE_VOLC_BASE: stub.base }, async () => {
    const first = service.audition({ reqId: 'au-first', provider: 'volc', params: volcParams() });
    await delay(40);
    const second = service.audition({ reqId: 'au-second', provider: 'volc', params: volcParams() });
    const one = await first;
    const two = await second;
    assert.equal(one.ok, false);
    assert.equal(one.code, 'cancelled');
    assert.equal(two.ok, true);
  });
});
