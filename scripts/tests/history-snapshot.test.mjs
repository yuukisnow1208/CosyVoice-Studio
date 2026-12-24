// Generation snapshot builder, parser/migration, limits, diff and restore tests (Stage 0.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const hf = load('src/historyFormat.ts');

const BASE_VOICE = {
  id: 'voice-1',
  name: '测试音色',
  tags: [],
  cat: 'user',
  hue: 12,
  art: 'rings',
  duration: 8,
  favorite: false,
  source: 'user',
  engine: 'gsv5',
  prompt_lang: 'auto',
  prompt_text: '参考文本',
  prompt_sha256: 'a'.repeat(64),
};

function localParams(overrides = {}) {
  return {
    voice_id: 'voice-1',
    text: '测试文本',
    seed: 123,
    fixed_sentence_seed: true,
    sent_min_len: 10,
    sentence_pause: 0.2,
    text_frontend: true,
    stream: true,
    timestamps: true,
    engine: 'gsv5',
    speed: 1.05,
    lang: 'auto',
    prompt_lang: '',
    text_split_method: 'cut1',
    fragment_interval: 0,
    top_k: 15,
    top_p: 1,
    temperature: 1,
    repetition_penalty: 1.35,
    ...overrides,
  };
}

function localSnapshot(overrides = {}) {
  const localEngine = overrides.localEngine || 'gsv5';
  const voice = 'voice' in overrides ? overrides.voice : BASE_VOICE;
  return hf.buildGenerationSnapshot({
    kind: 'tts',
    engine: 'local',
    localEngine,
    text: overrides.text ?? '测试文本',
    voice,
    params: overrides.params ?? localParams(),
    providerParams: overrides.providerParams,
    expression: overrides.expression,
    seed: overrides.seed === undefined ? 123 : overrides.seed,
    fixedSentenceSeed: overrides.fixedSentenceSeed === undefined ? true : overrides.fixedSentenceSeed,
    variant: overrides.variant,
    model: overrides.model,
    weights: overrides.weights,
    appVersion: overrides.appVersion ?? '0.9.2',
    adapterVersion: overrides.adapterVersion,
    generatedAt: overrides.generatedAt ?? 1700000000000,
  });
}

function builtinSnapshot(overrides = {}) {
  const params = {
    voice_id: 'voice-1',
    text: '你好',
    instruct: '',
    seed: 5,
    fixed_sentence_seed: true,
    speed: 1,
    top_k: 25,
    flow_steps: 10,
    max_ratio: 20,
    min_ratio: 1,
    sent_min_len: 10,
    sentence_pause: 0.2,
    text_frontend: true,
    lang: 'auto',
    stream: false,
    timestamps: false,
    engine: 'local',
    ...overrides.params,
  };
  return hf.buildGenerationSnapshot({
    kind: overrides.kind ?? 'tts',
    engine: 'local',
    localEngine: 'cosyvoice',
    text: overrides.text ?? '你好',
    voice: overrides.voice === undefined ? { ...BASE_VOICE, engine: 'cosyvoice', duration: 30, prompt_text: '原始参考文本' } : overrides.voice,
    params,
    expression: overrides.expression === undefined ? { chips: [], customInstruct: '' } : overrides.expression,
    seed: overrides.seed === undefined ? 5 : overrides.seed,
    fixedSentenceSeed: overrides.fixedSentenceSeed === undefined ? true : overrides.fixedSentenceSeed,
    variant: overrides.variant ?? 'torch',
    model: overrides.model ?? 'Fun-CosyVoice3-0.5B / cosy',
    weights: overrides.weights,
    appVersion: overrides.appVersion ?? '0.9.2',
    generatedAt: overrides.generatedAt ?? 1700000000000,
  });
}

function cloudSnapshot(engine, params, overrides = {}) {
  return hf.buildGenerationSnapshot({
    kind: overrides.kind ?? 'tts',
    engine,
    text: overrides.text ?? '你好',
    params,
    seed: overrides.seed === undefined ? null : overrides.seed,
    fixedSentenceSeed: overrides.fixedSentenceSeed ?? null,
    ignoredTags: overrides.ignoredTags,
    cloud: overrides.cloud,
    appVersion: overrides.appVersion ?? '0.9.2',
    generatedAt: overrides.generatedAt ?? 1700000000000,
  });
}

test('builtin snapshot keeps raw reference, expression, effective params and round-trips', () => {
  const snap = builtinSnapshot({
    expression: { chips: ['开心'], customInstruct: '轻柔一点' },
    params: { instruct: '开心：轻柔一点' },
  });
  assert.equal(snap.version, hf.SNAPSHOT_VERSION);
  assert.equal(snap.kind, 'tts');
  assert.equal(snap.engine, 'local');
  assert.equal(snap.localEngine, 'cosyvoice');
  assert.equal(snap.variant, 'torch');
  assert.equal(snap.voiceId, 'voice-1');
  assert.equal(snap.reference.promptText, '原始参考文本');
  assert.equal(snap.reference.duration, 30);
  assert.equal(snap.reference.promptSha256, 'a'.repeat(64));
  assert.equal(snap.reference.promptLang, 'auto');
  assert.deepEqual(snap.expression, { chips: ['开心'], customInstruct: '轻柔一点' });
  assert.equal(snap.params.instruct, '开心：轻柔一点');
  assert.equal(snap.params.speed, 1);
  assert.equal(snap.params.top_k, 25);
  assert.equal(snap.params.voice_id, undefined);
  assert.equal(snap.params.text, undefined);
  assert.equal(snap.seed, 5);
  assert.equal(snap.fixedSentenceSeed, true);
  assert.equal(snap.appVersion, '0.9.2');
  assert.equal(snap.adapterVersion, 'builtin:cosyvoice@FunAudioLLM/Fun-CosyVoice3-0.5B-2512');
  assert.equal(snap.generatedAt, 1700000000000);
  assert.deepEqual(hf.parseGenerationSnapshot(JSON.parse(JSON.stringify(snap))), snap);
  assert.deepEqual(hf.diffGenerationSnapshots(snap, builtinSnapshot({
    expression: { chips: ['开心'], customInstruct: '轻柔一点' },
    params: { instruct: '开心：轻柔一点' },
  })), []);
});

test('reference snapshot records the real gsv5 clip, text and effective prompt language', () => {
  const prompt = '第一段参考文本 第二段参考文本 第三段参考文本 第四段参考文本 第五段参考文本';
  const voice = {
    ...BASE_VOICE,
    duration: 20,
    prompt_text: prompt,
    prompt_lang: 'en',
    prompt_sha256: undefined,
    origin: { audio_sha256: 'b'.repeat(64) },
  };
  const snap = localSnapshot({
    voice,
    localEngine: 'gsv5',
    variant: 'v5turbo',
    params: localParams({ prompt_lang: 'zh' }),
  });
  assert.equal(snap.reference.duration, 20);
  assert.equal(snap.reference.promptText, prompt.trim());
  assert.equal(snap.reference.promptSha256, 'b'.repeat(64));
  assert.equal(snap.reference.promptLang, 'zh');
  assert.equal(snap.variant, 'v5turbo');

  const fallback = localSnapshot({
    voice,
    localEngine: 'gsv5',
    params: localParams({ prompt_lang: '' }),
  });
  assert.equal(fallback.reference.promptLang, 'en');
  assert.equal(fallback.reference.duration, 20);
  assert.equal(fallback.reference.promptText, prompt.trim());
});

test('cloud snapshot strips secrets, records cloud contract and sanitizes runtime tags', () => {
  const volc = cloudSnapshot('volc', {
    voiceId: 'zh_male_test',
    sampleRate: 24000,
    apiKey: 'sk-secret-volc',
    token: 'secret-token',
    headers: { Authorization: 'Bearer secret' },
    extra: 'drop-me',
  }, { cloud: { sampleRate: 16000 } });
  const serialized = JSON.stringify(volc);
  for (const secret of ['sk-secret-volc', 'secret-token', 'Bearer secret', 'drop-me']) {
    assert.ok(!serialized.includes(secret), `snapshot leaked ${secret}`);
  }
  assert.equal(volc.voiceId, 'zh_male_test');
  assert.deepEqual(volc.cloud, {
    provider: 'volc',
    modelId: 'doubao-seed-tts-3.0',
    requestMode: 'http-jsonl',
    outputFormat: 'pcm_s16le',
    sampleRate: 16000,
  });
  assert.equal(volc.adapterVersion, 'cloud:volc@doubao-seed-tts-3.0');
  assert.deepEqual(hf.parseGenerationSnapshot(JSON.parse(serialized)), volc);

  const tampered = { ...volc, params: { ...volc.params, apiKey: 'sk-tampered' } };
  assert.ok(!JSON.stringify(hf.parseGenerationSnapshot(tampered)).includes('sk-tampered'));

  const ali = cloudSnapshot('ali', { voice: 'custom_voice_1', model: 'qwen-audio-3.1-tts-plus' }, { seed: 42 });
  assert.equal(ali.voiceId, 'custom_voice_1');
  assert.equal(ali.cloud.provider, 'ali');
  assert.equal(ali.cloud.modelId, 'qwen-audio-3.1-tts-plus');
  assert.equal(ali.cloud.requestMode, 'websocket');
  assert.equal(ali.seed, 42);
  assert.equal(ali.adapterVersion, 'cloud:ali@qwen-audio-3.0-tts-flash');

  const minimaxText = cloudSnapshot('minimax', { voiceId: 'female-shaonv' }, { text: '你好[happy]世界' });
  assert.deepEqual(minimaxText.text.ignoredTags, ['[happy]']);
  assert.equal(minimaxText.text.normalizedHash, hf.hashText('你好世界'));
  assert.equal(minimaxText.text.originalHash, hf.hashText('你好[happy]世界'));
  const overridden = cloudSnapshot('minimax', { voiceId: 'female-shaonv' }, {
    text: '你好[happy]世界',
    ignoredTags: ['[runtime]'],
  });
  assert.deepEqual(overridden.text.ignoredTags, ['[runtime]']);
});

test('snapshot sanitizer strips forbidden keys and caps nested values', () => {
  const raw = JSON.parse(`{
    "instruct": "",
    "speed": 1,
    "big": "${'x'.repeat(9000)}",
    "arr": ${JSON.stringify(Array.from({ length: 260 }, () => 'v'))},
    "deep": { "l1": { "l2": { "l3": { "l4": "deep-secret" } } } },
    "__proto__": { "polluted": true },
    "constructor": { "prototype": { "polluted": true } }
  }`);
  const snap = localSnapshot({ localEngine: 'cosyvoice' });
  const built = hf.buildGenerationSnapshot({
    kind: 'tts',
    engine: 'local',
    localEngine: 'cosyvoice',
    text: '你好',
    voice: { ...BASE_VOICE, engine: 'cosyvoice' },
    params: raw,
    seed: 1,
    fixedSentenceSeed: true,
    appVersion: '0.9.2',
  });
  assert.equal(snap.version, 1);
  assert.equal(built.params.big.length, hf.SNAPSHOT_LIMITS.string);
  assert.equal(built.params.arr.length, hf.SNAPSHOT_LIMITS.array);
  assert.ok(!JSON.stringify(built).includes('deep-secret'));
  assert.ok(!JSON.stringify(built).includes('polluted'));
  assert.equal(Object.prototype.hasOwnProperty.call(built.params, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(built.params, 'constructor'), false);
  assert.equal(({}).polluted, undefined);
});

test('parser rejects malformed and future snapshots, migrates v0 records', () => {
  const valid = builtinSnapshot();
  assert.deepEqual(hf.parseGenerationSnapshot(JSON.parse(JSON.stringify(valid))), valid);
  assert.equal(hf.parseGenerationSnapshot(null), null);
  assert.equal(hf.parseGenerationSnapshot('x'), null);
  assert.equal(hf.parseGenerationSnapshot([]), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, version: 2 }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, version: -1 }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, version: '1' }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, kind: 'other' }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, engine: 'unknown' }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, params: [] }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, localEngine: 'unknown' }), null);
  const noRef = { ...valid };
  delete noRef.reference;
  assert.equal(hf.parseGenerationSnapshot(noRef), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, text: { originalHash: '', normalizedHash: 'x', ignoredTags: [] } }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, fixedSentenceSeed: 'yes' }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...valid, seed: '1' }), null);

  const cloud = cloudSnapshot('ali', { voice: 'custom_voice_1' });
  const noCloud = { ...cloud };
  delete noCloud.cloud;
  assert.equal(hf.parseGenerationSnapshot(noCloud), null);
  assert.equal(hf.parseGenerationSnapshot({ ...cloud, cloud: { ...cloud.cloud, provider: 'volc' } }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...cloud, cloud: { ...cloud.cloud, requestMode: 'bogus' } }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...cloud, cloud: { ...cloud.cloud, outputFormat: 'mp3' } }), null);
  assert.equal(hf.parseGenerationSnapshot({ ...cloud, cloud: { ...cloud.cloud, sampleRate: 10 } }), null);

  const v0cloud = hf.parseGenerationSnapshot({
    kind: 'tts',
    engine: 'ali',
    params: { voice: 'custom_voice_1', apiKey: 'sk-v0' },
    seed: null,
    fixedSentenceSeed: null,
    text: '你好',
    voiceId: '',
    appVersion: '',
    generatedAt: 100,
  });
  assert.ok(v0cloud);
  assert.equal(v0cloud.version, hf.SNAPSHOT_VERSION);
  assert.equal(v0cloud.voiceId, 'custom_voice_1');
  assert.equal(v0cloud.cloud.provider, 'ali');
  assert.equal(v0cloud.cloud.requestMode, 'websocket');
  assert.equal(v0cloud.cloud.outputFormat, 'pcm_s16le');
  assert.equal(v0cloud.cloud.sampleRate, 24000);
  assert.equal(v0cloud.text.originalHash, hf.hashText('你好'));
  assert.equal(v0cloud.text.normalizedHash, hf.hashText('你好'));
  assert.deepEqual(v0cloud.text.ignoredTags, []);
  assert.equal(v0cloud.reference, null);
  assert.equal(v0cloud.adapterVersion, 'cloud:ali@qwen-audio-3.0-tts-flash');
  assert.equal(v0cloud.generatedAt, 100);
  assert.ok(!JSON.stringify(v0cloud).includes('sk-v0'));

  const v0local = hf.parseGenerationSnapshot({
    version: 0,
    kind: 'tts',
    engine: 'local',
    localEngine: 'gsv5',
    params: {
      voice_id: 'voice-1',
      text: '旧文本',
      seed: 7,
      fixed_sentence_seed: false,
      stream: true,
      timestamps: true,
      engine: 'gsv5',
      speed: 1.2,
      lang: 'zh',
    },
    seed: 7,
    fixedSentenceSeed: false,
    text: '旧文本',
    reference: null,
    appVersion: '0.9.1',
  });
  assert.ok(v0local);
  assert.equal(v0local.version, hf.SNAPSHOT_VERSION);
  assert.equal(v0local.localEngine, 'gsv5');
  assert.equal(v0local.params.speed, 1.2);
  assert.equal(v0local.params.lang, 'zh');
  assert.equal(v0local.params.voice_id, undefined);
  assert.equal(v0local.params.text, undefined);
  assert.equal(v0local.params.seed, undefined);
  assert.equal(v0local.params.stream, undefined);
  assert.equal(v0local.seed, 7);
  assert.equal(v0local.fixedSentenceSeed, false);
  assert.equal(v0local.adapterVersion, 'worker:worker@lj1995/GPT-SoVITS@8f88575');
});

test('diff reports engine, reference, weights, params, expression and cloud changes', () => {
  const base = builtinSnapshot();
  assert.deepEqual(hf.diffGenerationSnapshots(base, builtinSnapshot()), []);

  const vc = hf.buildGenerationSnapshot({
    kind: 'vc', engine: 'local', localEngine: 'cosyvoice', text: '',
    voice: { ...BASE_VOICE, engine: 'cosyvoice' },
    params: { speed: 1, seed: 5, flow_steps: 10 }, seed: 5, fixedSentenceSeed: null,
    variant: 'torch', model: 'm', appVersion: '0.9.2',
  });
  assert.deepEqual(hf.diffGenerationSnapshots(base, vc).map((d) => d.key), ['kind']);

  const gsv = localSnapshot();
  assert.deepEqual(hf.diffGenerationSnapshots(gsv, localSnapshot({ localEngine: 'voxcpm' })).map((d) => d.key), ['localEngine']);

  const voiceChanged = {
    ...BASE_VOICE,
    name: '改名音色',
    duration: 6,
    prompt_text: '新参考文本',
    prompt_lang: 'zh',
    prompt_sha256: 'c'.repeat(64),
  };
  const diffs = hf.diffGenerationSnapshots(localSnapshot(), localSnapshot({ voice: voiceChanged }));
  const keys = new Set(diffs.map((d) => d.key));
  for (const key of ['reference:sha256', 'reference:promptText', 'reference:duration', 'reference:promptLang', 'voice:name']) {
    assert.ok(keys.has(key), `missing diff ${key}`);
  }
  assert.ok(!keys.has('voice'));

  const otherVoice = hf.diffGenerationSnapshots(localSnapshot(), localSnapshot({ voice: { ...BASE_VOICE, id: 'voice-2' } }));
  assert.ok(otherVoice.some((d) => d.key === 'voice'));

  const weightDiffs = hf.diffGenerationSnapshots(
    localSnapshot({ weights: { kind: 'trained', assetId: 'a1', name: '角色A', gpt: 'a.ckpt', sovits: 'a.pth' } }),
    localSnapshot({ weights: { kind: 'custom', gpt: 'b.ckpt' } }),
  );
  assert.ok(weightDiffs.some((d) => d.key === 'weights'));
  assert.deepEqual(hf.diffGenerationSnapshots(
    localSnapshot({ weights: { kind: 'base' } }),
    localSnapshot({ weights: undefined }),
  ), []);

  const paramSaved = builtinSnapshot({ params: { flow_steps: 10 }, expression: { chips: ['开心'], customInstruct: '' } });
  const paramCurrent = builtinSnapshot({ params: { flow_steps: 12, min_ratio: undefined, instruct: '其他' }, expression: { chips: ['难过'], customInstruct: '' } });
  const paramDiffs = hf.diffGenerationSnapshots(paramSaved, paramCurrent);
  const paramTitles = new Set(paramDiffs.map((d) => d.title));
  assert.ok(paramTitles.has('参数 · 采样步数'));
  assert.ok(paramTitles.has('参数 · 最小倍率'));
  assert.ok(!paramTitles.has('参数 · 语气指令'));
  assert.ok(paramDiffs.some((d) => d.key === 'expression:chips'));
  const degree = paramDiffs.find((d) => d.key === 'param:flow_steps');
  assert.deepEqual([degree.from, degree.to], ['10', '12']);

  const cloudSaved = cloudSnapshot('minimax', { model: 'speech-02-hd', sampleRate: 24000, voiceId: 'female-shaonv' });
  const cloudCurrent = cloudSnapshot('minimax', {
    model: 'speech-02-turbo', sampleRate: 16000, voiceId: 'male-qn-qingse',
  });
  const cloudDiffs = hf.diffGenerationSnapshots(cloudSaved, cloudCurrent);
  const cloudKeys = new Set(cloudDiffs.map((d) => d.key));
  for (const key of ['cloud:modelId', 'cloud:sampleRate', 'voice']) assert.ok(cloudKeys.has(key), `missing ${key}`);
  assert.ok(!cloudKeys.has('param:model'));
  assert.ok(!cloudKeys.has('param:sampleRate'));

  const versionDiffs = hf.diffGenerationSnapshots(
    localSnapshot({ adapterVersion: 'old', appVersion: '0.9.2' }),
    localSnapshot({ adapterVersion: 'new', appVersion: '0.9.3' }),
  );
  assert.ok(versionDiffs.some((d) => d.key === 'adapterVersion'));
  assert.ok(versionDiffs.some((d) => d.key === 'appVersion'));
  const legacy = hf.parseGenerationSnapshot({
    version: 0,
    kind: 'tts',
    engine: 'local',
    localEngine: 'cosyvoice',
    params: { speed: 1, instruct: '' },
    seed: 5,
    fixedSentenceSeed: true,
    text: '你好',
    reference: null,
    appVersion: '',
    variant: 'torch',
    model: 'Fun-CosyVoice3-0.5B / cosy',
    generatedAt: 1,
  });
  const legacyDiffs = hf.diffGenerationSnapshots(legacy, builtinSnapshot({ appVersion: '0.9.3' }));
  assert.ok(!legacyDiffs.some((d) => d.key === 'appVersion'));
});

test('restore helpers clamp params and only apply matching engine knobs', () => {
  const builtin = builtinSnapshot({
    params: {
      speed: 1.25,
      top_k: 20,
      flow_steps: 12,
      max_ratio: 18,
      min_ratio: 2,
      sent_min_len: 12,
      sentence_pause: 0.35,
      text_frontend: false,
      lang: 'zh',
    },
    seed: 42,
    fixedSentenceSeed: false,
  });
  assert.deepEqual(hf.synthParamsFromSnapshot(builtin), {
    seed: 42,
    fixedSentenceSeed: false,
    speed: 1.25,
    sentMinLen: 12,
    sentencePause: 0.35,
    textFrontend: false,
    topK: 20,
    flowSteps: 12,
    maxRatio: 18,
    minRatio: 2,
    lang: 'zh',
  });

  const clamped = builtinSnapshot({
    params: {
      speed: 9,
      top_k: 0,
      flow_steps: 100,
      max_ratio: 100,
      min_ratio: 0,
      sent_min_len: 1000,
      sentence_pause: 9,
      text_frontend: 'yes',
      lang: 'xx',
    },
    seed: null,
    fixedSentenceSeed: null,
  });
  const clampedOut = hf.synthParamsFromSnapshot(clamped);
  assert.equal(clampedOut.seed, null);
  assert.equal(clampedOut.fixedSentenceSeed, undefined);
  assert.equal(clampedOut.speed, 2);
  assert.equal(clampedOut.topK, 1);
  assert.equal(clampedOut.flowSteps, 40);
  assert.equal(clampedOut.maxRatio, 60);
  assert.equal(clampedOut.minRatio, 1);
  assert.equal(clampedOut.sentMinLen, 80);
  assert.equal(clampedOut.sentencePause, 3);
  assert.equal(clampedOut.textFrontend, undefined);
  assert.equal(clampedOut.lang, undefined);

  const worker = localSnapshot({
    seed: 77,
    fixedSentenceSeed: true,
    params: localParams({ speed: 1.15, sent_min_len: 14, sentence_pause: 0.4, text_frontend: false }),
  });
  const workerOut = hf.synthParamsFromSnapshot(worker);
  assert.equal(workerOut.speed, 1.15);
  assert.equal(workerOut.sentMinLen, 14);
  assert.equal(workerOut.sentencePause, 0.4);
  assert.equal(workerOut.textFrontend, false);
  assert.equal(workerOut.seed, 77);
  assert.equal(workerOut.fixedSentenceSeed, true);
  assert.equal(workerOut.topK, undefined);

  const vcLocal = hf.buildGenerationSnapshot({
    kind: 'vc', engine: 'local', localEngine: 'cosyvoice', text: '',
    voice: { ...BASE_VOICE, engine: 'cosyvoice' },
    params: { source_id: 's', voice_id: 'voice-1', speed: 1.2, seed: 9, flow_steps: 8, stream: false },
    seed: 99, fixedSentenceSeed: null, appVersion: '0.9.2',
  });
  assert.deepEqual(hf.vcParamsFromSnapshot(vcLocal), { speed: 1.2, flowSteps: 8, seed: 99 });
  assert.deepEqual(hf.synthParamsFromSnapshot(vcLocal), {});

  const vcCloud = cloudSnapshot('minimax', { voiceId: 'female-shaonv' }, { kind: 'vc', text: '', seed: null });
  assert.deepEqual(hf.vcParamsFromSnapshot(vcCloud), { seed: null });
  const vcCloudSeed = cloudSnapshot('ali', { voice: 'v' }, { kind: 'vc', text: '', seed: 12 });
  assert.deepEqual(hf.vcParamsFromSnapshot(vcCloudSeed), { seed: 12 });
});
