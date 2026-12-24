// Engine reference limits and shared-voice fit (GPT-SoVITS V5 is 3~10 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  providerPromptAutoTrim,
  providerPromptMaxSeconds,
  providerPromptMinSeconds,
} = load('src/providers.ts');
const { voiceFit, voiceFitTitle } = load('src/voiceFit.ts');

function voice(duration, extra = {}) {
  return {
    id: 'v', name: '测试', duration, prompt_text: '样本文字', source: 'preset', ...extra,
  };
}

test('GPT-SoVITS V5 declares its real 3~10 s reference window without auto-trim', () => {
  assert.equal(providerPromptMinSeconds('gsv5'), 3);
  assert.equal(providerPromptMaxSeconds('gsv5'), 10);
  assert.equal(providerPromptAutoTrim('gsv5'), false);
  assert.equal(providerPromptMinSeconds('cosyvoice'), 0);
  assert.equal(providerPromptAutoTrim('cosyvoice'), false);
});

test('a shared 12 s voice is blocked on GPT-SoVITS V5 until a clip is selected', () => {
  const fit = voiceFit(voice(12), 'gsv5');
  assert.equal(fit.status, 'blocked');
  assert.equal(fit.overLimit, true);
  assert.ok(fit.reason.includes('上限 10 秒'));
  assert.ok(fit.hints.some((h) => h.includes('需选择片段')));
  assert.ok(voiceFitTitle(fit).includes('上限 10 秒'));
  assert.equal(voiceFit(voice(12), 'cosyvoice').status, 'ready');
});

test('a voice shorter than the GPT-SoVITS V5 minimum is blocked with the real bound', () => {
  const fit = voiceFit(voice(2.5), 'gsv5');
  assert.equal(fit.status, 'blocked');
  assert.ok(fit.reason.includes('下限 3 秒'));
  assert.equal(voiceFit(voice(8.76), 'gsv5').status, 'ready');
});

test('voiceFit reports concrete audio metrics and issues without an opaque grade', () => {
  const clean = {
    duration: 8, rate: 24000, peakDb: -3, rmsDb: -20, noiseDb: -55, snrDb: 35,
    clippingPct: 0, silencePct: 0.1, leadSilence: 0.1, tailSilence: 0.1,
  };
  const ok = voiceFit(voice(8), 'cosyvoice', { quality: clean });
  assert.equal(ok.status, 'ready');
  assert.equal(ok.quality.metrics, clean);
  assert.deepEqual(ok.quality.checks.map((c) => c.key), ['duration', 'rate', 'silence', 'clipping', 'loudness', 'snr']);
  assert.ok(ok.quality.checks.every((c) => c.status === 'ok'));
  assert.ok(ok.quality.checks.find((c) => c.key === 'duration').value.includes('上限 30 秒'));
  assert.equal(ok.quality.checks.find((c) => c.key === 'silence').value, '10%');
  assert.equal(ok.quality.checks.find((c) => c.key === 'loudness').value, '-20.0 dB');

  const dirty = {
    duration: 8, rate: 8000, peakDb: 0, rmsDb: -42, noiseDb: -48, snrDb: 6,
    clippingPct: 2.5, silencePct: 0.75, leadSilence: 0.1, tailSilence: 0.1,
  };
  const warn = voiceFit(voice(8), 'cosyvoice', { quality: dirty });
  assert.equal(warn.status, 'warn');
  assert.equal(warn.reason, '');
  assert.deepEqual(warn.quality.issues.sort(), ['clipping', 'lowRate', 'lowVolume', 'noisy', 'silence'].sort());
  const byKey = Object.fromEntries(warn.quality.checks.map((c) => [c.key, c]));
  assert.equal(byKey.rate.status, 'warn');
  assert.ok(byKey.rate.detail.includes('8 kHz'));
  assert.equal(byKey.clipping.status, 'bad');
  assert.ok(byKey.clipping.detail.includes('2.50%'));
  assert.equal(byKey.silence.status, 'warn');
  assert.ok(byKey.silence.detail.includes('75%'));
  assert.equal(byKey.loudness.status, 'warn');
  assert.ok(byKey.loudness.detail.includes('-42.0 dB'));
  assert.equal(byKey.snr.status, 'warn');
  assert.ok(byKey.snr.detail.includes('6.0 dB'));
  assert.ok(voiceFitTitle(warn).includes('采样率偏低（8 kHz）'));
  assert.ok(voiceFitTitle(warn).includes('存在削波失真（2.50%）'));

  const silent = voiceFit(voice(8), 'cosyvoice', {
    quality: { ...clean, rmsDb: -70, noiseDb: -70, snrDb: 0 },
  });
  assert.deepEqual(silent.quality.issues, ['silent']);
  assert.equal(silent.quality.checks.find((c) => c.key === 'loudness').status, 'bad');
  assert.ok(voiceFitTitle(silent).includes('几乎没有声音（响度 -70.0 dB）'));

  const long = voiceFit(voice(12), 'gsv5', {
    quality: { ...clean, duration: 12 },
  });
  assert.equal(long.status, 'blocked');
  const dur = long.quality.checks.find((c) => c.key === 'duration');
  assert.equal(dur.status, 'bad');
  assert.ok(dur.detail.includes('12.0 秒'));

  // No metrics means no fabricated quality checks.
  const plain = voiceFit(voice(8), 'cosyvoice');
  assert.equal(plain.quality, null);
});
