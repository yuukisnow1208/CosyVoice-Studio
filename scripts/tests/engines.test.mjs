// Task 7: renderer engine defaults, sanitizers, gating and WAV plumbing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const engines = load('src/cloud/engines.ts');

test('engine options name the four transports', () => {
  assert.deepEqual(
    engines.ENGINE_OPTIONS.map((o) => [o.id, o.label, o.short]),
    [
      ['local', '本地 CosyVoice', '本地'],
      ['volc', '火山豆包 Seed-TTS 3.0', '火山'],
      ['ali', '阿里云百炼 Qwen-TTS', '百炼'],
      ['minimax', 'MiniMax Speech', 'MiniMax'],
    ],
  );
});

test('defaults match the contract', () => {
  assert.equal(engines.VOLC_DEFAULTS.sampleRate, 24000);
  assert.equal(engines.VOLC_DEFAULTS.languageCode, 'auto');
  assert.equal(engines.VOLC_DEFAULTS.fidelityBoost, true);
  assert.deepEqual(engines.VOLC_DEFAULTS.pronunciation, []);
  assert.equal(engines.ALI_DEFAULTS.model, 'qwen-audio-3.1-tts-flash');
  assert.equal(engines.ALI_DEFAULTS.voice, 'longanfengyue_v3.1');
  assert.equal(engines.ALI_DEFAULTS.volume, 50);
  assert.equal(engines.ALI_DEFAULTS.seed, null);
  assert.equal(engines.MINIMAX_DEFAULTS.model, 'speech-02-hd');
  assert.equal(engines.MINIMAX_DEFAULTS.voiceId, 'female-shaonv');
  assert.equal(engines.MINIMAX_DEFAULTS.volume, 10);
  assert.equal(engines.MINIMAX_DEFAULTS.languageBoost, 'auto');
});

test('sanitizeVolcParams clamps and snaps', () => {
  const p = engines.sanitizeVolcParams({
    speed: 9,
    sampleRate: 23000,
    volume: -5,
    pitch: 99,
    silenceMs: 99999,
    languageCode: 'zh',
    fidelityBoost: 'yes',
  });
  assert.equal(p.speed, 2);
  assert.equal(p.sampleRate, 24000);
  assert.equal(p.volume, 0.5);
  assert.equal(p.pitch, 12);
  assert.equal(p.silenceMs, 30000);
  assert.equal(p.languageCode, 'zh');
  assert.equal(p.fidelityBoost, engines.VOLC_DEFAULTS.fidelityBoost);
});

test('sanitizeVolcParams garbage is defaults', () => {
  for (const raw of [null, undefined, 42, 'x', [], {}]) {
    assert.deepEqual(engines.sanitizeVolcParams(raw), engines.VOLC_DEFAULTS);
  }
  const bad = engines.sanitizeVolcParams({
    speed: 'fast', sampleRate: 'x', pronunciation: 'nope', voiceId: 3, languageCode: 'not-a-code',
  });
  assert.deepEqual(bad, engines.VOLC_DEFAULTS);
});

test('sample rates snap to the allowed lists', () => {
  assert.equal(engines.sanitizeVolcParams({ sampleRate: 1000 }).sampleRate, 8000);
  assert.equal(engines.sanitizeVolcParams({ sampleRate: 23000 }).sampleRate, 24000);
  assert.equal(engines.sanitizeVolcParams({ sampleRate: 32000 }).sampleRate, 32000);
  assert.equal(engines.sanitizeVolcParams({ sampleRate: 99999 }).sampleRate, 48000);
  assert.equal(engines.sanitizeAliParams({ sampleRate: 23000 }).sampleRate, 24000);
  assert.equal(engines.sanitizeAliParams({ sampleRate: 48000 }).sampleRate, 48000);
  assert.equal(engines.sanitizeMinimaxParams({ sampleRate: 11025 }).sampleRate, 16000);
  assert.equal(engines.sanitizeMinimaxParams({ sampleRate: 99999 }).sampleRate, 44100);
});

test('sanitizeMinimaxParams clamps and falls back', () => {
  const p = engines.sanitizeMinimaxParams({
    model: 'speech-03', voiceId: '', sampleRate: 23000,
    speed: 9, volume: -3, pitch: 99, emotion: 'smug', languageBoost: 'Klingon',
  });
  assert.equal(p.model, engines.MINIMAX_DEFAULTS.model);
  assert.equal(p.voiceId, engines.MINIMAX_DEFAULTS.voiceId);
  assert.equal(p.sampleRate, 24000);
  assert.equal(p.speed, 2);
  assert.equal(p.volume, 0);
  assert.equal(p.pitch, 12);
  assert.equal(p.emotion, '');
  assert.equal(p.languageBoost, 'auto');
  const custom = engines.sanitizeMinimaxParams({ voiceId: 'my_clone_id', emotion: 'happy', languageBoost: 'Chinese' });
  assert.equal(custom.voiceId, 'my_clone_id');
  assert.equal(custom.emotion, 'happy');
  assert.equal(custom.languageBoost, 'Chinese');
  assert.deepEqual(engines.sanitizeMinimaxParams('junk'), engines.MINIMAX_DEFAULTS);
});

test('sanitizeVolcParams drops malformed rules and caps at 100', () => {
  const p = engines.sanitizeVolcParams({
    pronunciation: [
      { from: '北京', to: 'bei3 jing1' },
      { from: '', to: 'x' },
      { from: 'x' },
      'junk',
      null,
      ...[...Array(120)].map((_, i) => ({ from: `a${i}`, to: `b${i}` })),
    ],
  });
  assert.equal(p.pronunciation.length, 100);
  assert.deepEqual(p.pronunciation[0], { from: '北京', to: 'bei3 jing1' });
});

test('sanitizeAliParams model voice fallback', () => {
  const def = engines.ALI_DEFAULTS;

  // unknown explicit models are rejected, never silently substituted
  assert.throws(
    () => engines.sanitizeAliParams({ model: 'nope', voice: 'longanfengyue_v3.1' }),
    /不支持的百炼模型：nope/,
  );
  const missing = engines.sanitizeAliParams({ voice: 'longanfengyue_v3.1' });
  assert.equal(missing.model, def.model);
  assert.equal(missing.voice, 'longanfengyue_v3.1');
  assert.equal(engines.isSupportedAliModel('qwen3-tts-flash'), true);

  // known voice, but not offered by the chosen model -> that model's default
  const wrongModel = engines.sanitizeAliParams({ model: 'qwen-audio-3.0-tts-plus', voice: 'longanfengyue_v3.1' });
  assert.equal(wrongModel.model, 'qwen-audio-3.0-tts-plus');
  assert.equal(wrongModel.voice, 'longanlingxin');

  // id unknown to the catalog = cloned/designed voice, keep it
  const custom = engines.sanitizeAliParams({ model: 'qwen-audio-3.1-tts-flash', voice: 'my_clone_01' });
  assert.equal(custom.voice, 'my_clone_01');

  const clamped = engines.sanitizeAliParams({ rate: 9, pitch: 0, volume: -1, seed: 70000 });
  assert.equal(clamped.rate, 2);
  assert.equal(clamped.pitch, 0.5);
  assert.equal(clamped.volume, 0);
  assert.equal(clamped.seed, 65535);
  assert.equal(engines.sanitizeAliParams({ seed: 'x' }).seed, null);
});

test('canSynthesize matrix', () => {
  const prev = globalThis.window;
  try {
    delete globalThis.window;
    const cloud = {
      encryption: true,
      secrets: {
        deepseek: { set: false, hint: '' },
        volc: { set: true, hint: 'sk-…a1b2' },
        ali: { set: false, hint: '' },
        minimax: { set: false, hint: '' },
      },
      prefs: { deepseekModel: 'deepseek-flash', aliRegion: 'cn-beijing', aliWorkspace: '' },
    };

    assert.equal(engines.canSynthesize({ engine: 'local', serverOnline: true, cloud: null }), true);
    assert.equal(engines.canSynthesize({ engine: 'local', serverOnline: false, cloud }), false);
    // no bridge: a cloud engine can never run
    assert.equal(engines.canSynthesize({ engine: 'volc', serverOnline: true, cloud }), false);

    globalThis.window = { studio: { cloud: {} } };
    assert.equal(engines.canSynthesize({ engine: 'volc', serverOnline: false, cloud }), true);
    assert.equal(engines.canSynthesize({ engine: 'ali', serverOnline: true, cloud }), false);
    assert.equal(engines.canSynthesize({ engine: 'minimax', serverOnline: true, cloud }), false);
    assert.equal(engines.canSynthesize({ engine: 'volc', serverOnline: true, cloud: null }), false);
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
});

test('cloudVoiceName prefers the catalog and falls back to the id', () => {
  assert.equal(engines.cloudVoiceName('volc', 'multi_female_tuanzi_v3_uranus_bigtts'), '团子 3.0');
  assert.equal(engines.cloudVoiceName('volc', 'my_cloned_voice'), 'my_cloned_voice');
  assert.equal(engines.cloudVoiceName('ali', 'longanlingxin'), '龙安灵心');
  assert.equal(engines.cloudVoiceName('ali', 'my_cloned_voice'), 'my_cloned_voice');
  assert.equal(engines.cloudVoiceName('minimax', 'female-shaonv'), '少女');
  assert.equal(engines.cloudVoiceName('minimax', 'my_cloned_voice'), 'my_cloned_voice');
});

test('wav header uses job sample rate', async () => {
  const blob = engines.buildWavBlob([new Int16Array([1, -2, 300])], 48000);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(bytes.length, 44 + 3 * 2);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WAVE');
  assert.equal(view.getUint32(24, true), 48000); // sample rate
  assert.equal(view.getUint32(28, true), 96000); // byte rate = rate * 2
  assert.equal(view.getUint16(32, true), 2); // block align
  assert.equal(view.getUint16(34, true), 16); // bits per sample
  assert.equal(view.getUint32(40, true), 6); // data size
  assert.equal(view.getInt16(44, true), 1);
  assert.equal(view.getInt16(46, true), -2);
  assert.equal(view.getInt16(48, true), 300);
});