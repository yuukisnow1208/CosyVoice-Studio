// Stage 2: Bailian voice design (voice-enrollment create_voice) + IPC gating/cancel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCloud } from '../mock-cloud.mjs';
import { load } from './_load.mjs';

const aliyun = load('electron/cloud/aliyun.ts');
const contract = load('electron/cloud/contract.ts');
const { aliVoiceDesign, normalizeAliDesignRequest } = aliyun;
const { createCloudService } = load('electron/cloud/ipc.ts');
const { aliCustomizationUrl } = load('electron/cloud/clone.ts');

const PREFS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  minimaxRegion: 'cn',
  minimaxGroupId: 'group-123',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
};

const ENV_KEYS = ['COSYVOICE_DASHSCOPE_HTTP', 'COSYVOICE_DASHSCOPE_QWEN3'];
const envBefore = {};
let mock;

before(async () => {
  mock = await startMockCloud();
  for (const key of ENV_KEYS) envBefore[key] = process.env[key];
  process.env.COSYVOICE_DASHSCOPE_HTTP = mock.dashscopeHttp;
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
    reqId: 'design-1',
    targetModel: 'qwen-audio-3.1-tts-flash',
    voicePrompt: '温柔知性的年轻女声，语速稍慢',
    previewText: '你好，这是声音设计的试听文本。',
    prefix: 'Voice01',
    languageHints: ['zh', 'en'],
    sampleRate: 24000,
    responseFormat: 'wav',
    ...over,
  };
}

// ---------------------------------------------------------------- validation

test('normalizeAliDesignRequest fills defaults and rejects bad input', () => {
  const normalized = normalizeAliDesignRequest({
    reqId: 'r1',
    targetModel: 'qwen-audio-3.1-tts-flash',
    voicePrompt: '  温柔女声  ',
    previewText: '  你好，这是足够长的试听文本内容。  ',
  });
  assert.equal(normalized.voicePrompt, '温柔女声');
  assert.equal(normalized.previewText, '你好，这是足够长的试听文本内容。');
  assert.deepEqual(normalized.languageHints, ['zh']);
  assert.equal(normalized.sampleRate, 24000);
  assert.equal(normalized.responseFormat, 'wav');
  assert.equal('prefix' in normalized, false);

  const badTarget = /不支持的声音设计目标模型/;
  const bad = [
    [null, /格式不对/],
    [{}, /目标模型/],
    [validRequest({ targetModel: 'qwen3-tts-turbo' }), badTarget],
    [validRequest({ targetModel: '' }), badTarget],
    [validRequest({ voicePrompt: '' }), /声音描述/],
    [validRequest({ voicePrompt: '字'.repeat(501) }), /最多 500/],
    [validRequest({ previewText: '太短' }), /15–200/],
    [validRequest({ previewText: '字'.repeat(201) }), /15–200/],
    [validRequest({ prefix: 'bad-prefix' }), /字母和数字/],
    [validRequest({ prefix: '12345678901' }), /字母和数字/],
    [validRequest({ languageHints: ['fr'] }), /zh 或 en/],
    [validRequest({ languageHints: 'zh' }), /zh 或 en/],
    [validRequest({ sampleRate: 8000 }), /采样率/],
    [validRequest({ responseFormat: 'ogg' }), /格式/],
    [validRequest({ reqId: 'x'.repeat(65) }), /任务 ID/],
  ];
  for (const [input, pattern] of bad) {
    assert.throws(() => normalizeAliDesignRequest(input), pattern);
  }
  assert.equal(contract.ALI_DESIGN_TARGET_MODELS.includes('qwen-audio-3.1-tts-flash'), true);
  assert.equal(contract.ALI_DESIGN_TARGET_MODELS.includes('qwen-audio-3.1-tts-plus'), true);
  assert.equal(contract.ALI_DESIGN_TARGET_MODELS.includes('qwen3-tts-flash'), false);
  assert.equal(contract.ALI_DESIGN_TARGET_MODELS.includes('qwen-audio-3.0-tts-flash'), false);
  assert.equal(contract.ALI_DESIGN_TARGET_MODELS.includes('bogus'), false);
  assert.throws(
    () => normalizeAliDesignRequest(validRequest({ targetModel: 'qwen3-tts-flash' })),
    /不支持的声音设计目标模型/,
  );
  assert.throws(
    () => normalizeAliDesignRequest(validRequest({ targetModel: 'qwen-audio-3.0-tts-plus' })),
    /不支持的声音设计目标模型/,
  );
});

// ---------------------------------------------------------------- URL resolution

test('customization URL auto-detects workspace host and honors env override', () => {
  const saved = process.env.COSYVOICE_DASHSCOPE_HTTP;
  try {
    delete process.env.COSYVOICE_DASHSCOPE_HTTP;
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'ws-demo' }),
      'https://ws-demo.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'cn-beijing', aliWorkspace: '' }),
      'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    assert.throws(
      () => aliCustomizationUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }),
      /业务空间/,
    );
    process.env.COSYVOICE_DASHSCOPE_HTTP = 'http://127.0.0.1:9/custom';
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }),
      'http://127.0.0.1:9/custom',
    );
  } finally {
    if (saved === undefined) delete process.env.COSYVOICE_DASHSCOPE_HTTP;
    else process.env.COSYVOICE_DASHSCOPE_HTTP = saved;
  }
});

// ---------------------------------------------------------------- direct design

test('aliVoiceDesign sends the confirmed body and parses preview audio', async () => {
  const before = mock.requests.length;
  const result = await aliVoiceDesign({
    apiKey: 'mock-ok',
    prefs: PREFS,
    request: validRequest({ sampleRate: 16000, responseFormat: 'wav' }),
    signal: new AbortController().signal,
  });
  assert.equal(result.ok, true);
  assert.match(result.voiceId, /^design_Voice01_/);
  assert.equal(result.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(result.targetModel, 'qwen-audio-3.1-tts-flash');
  assert.equal(result.status, 'OK');
  assert.equal(result.previewSampleRate, 16000);
  assert.equal(result.previewFormat, 'wav');
  assert.ok(result.previewAudio instanceof Uint8Array);
  assert.ok(result.previewAudio.length > 44);
  assert.equal(result.previewAudio[0], 0x52); // RIFF
  assert.equal(result.previewAudio[1], 0x49);
  assert.equal(result.previewAudio[2], 0x46);
  assert.equal(result.previewAudio[3], 0x46);
  assert.equal(Buffer.from(result.previewAudio).toString('base64'), result.previewBase64);

  const req = mock.requests.slice(before).find((r) => r.path.endsWith('/customization'));
  assert.ok(req, 'design request recorded');
  assert.equal(req.provider, 'ali');
  assert.match(req.headers.authorization, /^Bearer /);
  assert.equal(req.body.model, 'voice-enrollment');
  assert.deepEqual(req.body.input, {
    action: 'create_voice',
    target_model: 'qwen-audio-3.1-tts-flash',
    voice_prompt: '温柔知性的年轻女声，语速稍慢',
    preview_text: '你好，这是声音设计的试听文本。',
    prefix: 'Voice01',
    language_hints: ['zh', 'en'],
  });
  assert.deepEqual(req.body.parameters, { sample_rate: 16000, response_format: 'wav' });
});

test('aliVoiceDesign maps DEPLOYING status and pcm preview bytes', async () => {
  const result = await aliVoiceDesign({
    apiKey: 'mock-deploying',
    prefs: PREFS,
    request: validRequest({ targetModel: 'qwen-audio-3.1-tts-plus', responseFormat: 'pcm' }),
    signal: new AbortController().signal,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'DEPLOYING');
  assert.equal(result.model, 'qwen-audio-3.1-tts-plus');
  assert.equal(result.previewFormat, 'pcm');
  assert.ok(result.previewAudio instanceof Uint8Array);
  assert.ok(result.previewAudio.length > 2);
  assert.notEqual(result.previewAudio[0], 0x52, 'raw pcm preview is not a WAV container');
});

test('aliVoiceDesign maps HTTP errors to typed failures', async () => {
  const bad = await aliVoiceDesign({
    apiKey: 'mock-bad',
    prefs: PREFS,
    request: validRequest(),
    signal: new AbortController().signal,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'auth');

  const poor = await aliVoiceDesign({
    apiKey: 'mock-poor',
    prefs: PREFS,
    request: validRequest(),
    signal: new AbortController().signal,
  });
  assert.equal(poor.ok, false);
  assert.equal(poor.code, 'balance');

  const queue = await aliVoiceDesign({
    apiKey: 'mock-busy',
    prefs: PREFS,
    request: validRequest(),
    signal: new AbortController().signal,
  });
  assert.equal(queue.ok, false);
  assert.equal(queue.code, 'rate_limit');
});

// ---------------------------------------------------------------- IPC service

test('service aliDesign gates key/model/reqId and creates voices', async () => {
  const noKey = makeService({});
  const missing = await noKey.aliDesign(validRequest());
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'no_key');

  const service = makeService({ ali: 'mock-ok' });
  const invalid = await service.aliDesign(validRequest({ targetModel: 'unknown-model' }));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'bad_request');
  assert.match(invalid.message, /不支持的声音设计目标模型：unknown-model/);

  const noReqId = await service.aliDesign(validRequest({ reqId: '' }));
  assert.equal(noReqId.ok, false);
  assert.equal(noReqId.code, 'bad_request');

  const malformed = await service.aliDesign({ reqId: 'x', targetModel: 'qwen3-tts-flash' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.code, 'bad_request');

  const ok = await service.aliDesign(validRequest({ reqId: 'service-ok' }));
  assert.equal(ok.ok, true);
  assert.match(ok.voiceId, /^design_Voice01_/);
});

test('service aliDesignCancel aborts only the matching reqId', async () => {
  const service = makeService({ ali: 'mock-slow' });
  const pending = service.aliDesign(validRequest({ reqId: 'cancel-me' }));
  await delay(50);
  assert.deepEqual(service.aliDesignCancel('other-id'), { ok: false });
  assert.deepEqual(service.aliDesignCancel('cancel-me'), { ok: true });
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, 'cancelled');
  assert.match(cancelled.message, /取消/);
  assert.deepEqual(service.aliDesignCancel('cancel-me'), { ok: false });
});
