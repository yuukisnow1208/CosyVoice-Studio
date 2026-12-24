// Stage 2: MiniMax voice design (/v1/voice_design) protocol + IPC gating/cancel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const mm = load('electron/cloud/minimax.ts');
const contract = load('electron/cloud/contract.ts');
const { createCloudService } = load('electron/cloud/ipc.ts');
const { minimaxVoiceDesign, normalizeMinimaxDesignRequest } = mm;

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  minimaxRegion: 'cn',
  minimaxGroupId: 'group-mm',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const ENV_KEYS = ['COSYVOICE_MINIMAX_BASE'];
const envBefore = {};
let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_MINIMAX_BASE = mock.minimaxBase;
});
after(async () => {
  for (const key of ENV_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  if (mock) await mock.close();
});

function makeService(keys = {}) {
  const state = { ...keys };
  const store = {
    keys: state,
    get: (id) => state[id] ?? null,
    prefs: () => ({ ...PREFS }),
  };
  return createCloudService({ store, send: () => {} });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function validRequest(over = {}) {
  return {
    reqId: 'mm-design-1',
    prompt: '温柔知性的年轻女声，语速稍慢',
    previewText: '你好，这是声音设计的试听文本。',
    ...over,
  };
}

// ---------------------------------------------------------------- validation

test('normalizeMinimaxDesignRequest validates prompt and preview text', () => {
  const normalized = normalizeMinimaxDesignRequest(validRequest({
    prompt: '  温柔女声  ',
    previewText: '  你好呀  ',
  }));
  assert.deepEqual(normalized, {
    reqId: 'mm-design-1',
    prompt: '温柔女声',
    previewText: '你好呀',
  });
  assert.equal(contract.MINIMAX_DESIGN_PROMPT_MAX, 500);
  assert.equal(contract.MINIMAX_DESIGN_PREVIEW_MAX, 500);

  const bad = [
    [null, /格式不对/],
    [{}, /声音描述/],
    [validRequest({ prompt: '字'.repeat(501) }), /最多 500/],
    [validRequest({ previewText: '' }), /试听文本/],
    [validRequest({ previewText: '字'.repeat(501) }), /最多 500/],
    [validRequest({ reqId: 'x'.repeat(65) }), /任务 ID/],
  ];
  for (const [input, pattern] of bad) {
    assert.throws(() => normalizeMinimaxDesignRequest(input), pattern);
  }
});

// ---------------------------------------------------------------- direct design

test('minimaxVoiceDesign posts prompt/preview_text and parses hex WAV preview', async () => {
  const before = mock.requests.length;
  const result = await minimaxVoiceDesign({
    apiKey: 'mock-ok',
    groupId: 'group-123',
    region: 'cn',
    request: validRequest(),
    signal: new AbortController().signal,
    base: mock.minimaxBase,
  });
  assert.equal(result.ok, true);
  assert.match(result.voiceId, /^mm_design_/);
  assert.equal(result.prompt, '温柔知性的年轻女声，语速稍慢');
  assert.equal(result.previewText, '你好，这是声音设计的试听文本。');
  assert.equal(result.previewFormat, 'wav');
  assert.ok(result.previewAudio instanceof Uint8Array);
  assert.ok(result.previewAudio.length > 44);
  assert.equal(result.previewAudio[0], 0x52);
  assert.equal(result.previewAudio[1], 0x49);
  assert.equal(result.previewAudio[2], 0x46);
  assert.equal(result.previewAudio[3], 0x46);
  assert.equal(Buffer.from(result.previewAudio).toString('base64'), result.previewBase64);
  assert.match(result.traceId, /^mm-design-mock-/);

  const req = mock.requests.slice(before).find((r) => r.path === '/v1/voice_design');
  assert.ok(req, 'voice_design request recorded');
  assert.equal(req.provider, 'minimax');
  assert.match(req.headers.authorization, /^Bearer /);
  assert.deepEqual(req.body, {
    prompt: '温柔知性的年轻女声，语速稍慢',
    preview_text: '你好，这是声音设计的试听文本。',
  });
});

test('minimaxVoiceDesign maps auth/balance/rate errors and missing audio', async () => {
  const call = (apiKey) => minimaxVoiceDesign({
    apiKey,
    groupId: 'group-123',
    region: 'cn',
    request: validRequest(),
    signal: new AbortController().signal,
    base: mock.minimaxBase,
  });
  const bad = await call('mock-bad');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'auth');
  const poor = await call('mock-poor');
  assert.equal(poor.ok, false);
  assert.equal(poor.code, 'balance');
  const busy = await call('mock-busy');
  assert.equal(busy.ok, false);
  assert.equal(busy.code, 'rate_limit');
  const silent = await call('mock-silent');
  assert.equal(silent.ok, false);
  assert.equal(silent.code, 'protocol');
  assert.match(silent.message, /没有返回试听音频/);
});

// ---------------------------------------------------------------- IPC service

test('service minimaxDesign gates key/input and creates voices', async () => {
  const noKey = makeService({});
  const missing = await noKey.minimaxDesign(validRequest());
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'no_key');
  assert.match(missing.message, /MiniMax API Key/);

  const service = makeService({ minimax: 'mock-ok' });
  const invalid = await service.minimaxDesign(validRequest({ prompt: '' }));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'bad_request');

  const noReqId = await service.minimaxDesign(validRequest({ reqId: '' }));
  assert.equal(noReqId.ok, false);
  assert.equal(noReqId.code, 'bad_request');

  const ok = await service.minimaxDesign(validRequest({ reqId: 'service-mm-ok' }));
  assert.equal(ok.ok, true);
  assert.match(ok.voiceId, /^mm_design_/);
  assert.equal(ok.previewFormat, 'wav');
});

test('service minimaxDesignCancel aborts only the matching reqId', async () => {
  const service = makeService({ minimax: 'mock-slow' });
  const pending = service.minimaxDesign(validRequest({ reqId: 'cancel-mm' }));
  await delay(50);
  assert.deepEqual(service.minimaxDesignCancel('other-id'), { ok: false });
  assert.deepEqual(service.minimaxDesignCancel('cancel-mm'), { ok: true });
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, 'cancelled');
  assert.match(cancelled.message, /取消/);
  assert.deepEqual(service.minimaxDesignCancel('cancel-mm'), { ok: false });
});
