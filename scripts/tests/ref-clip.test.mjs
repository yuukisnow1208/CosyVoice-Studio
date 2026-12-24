// Reference clip selection: intervals, VAD silence boundaries and transcript pairing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  clampClipRange,
  decideClipTranscript,
  detectSilenceRuns,
  normalizeClipRange,
  pickInitialClipRange,
  sliceMonoSamples,
  snapRangeToSilence,
} = load('src/refClip.ts');

function tone(seconds, rate, amplitude = 0) {
  const out = new Float32Array(Math.round(seconds * rate));
  if (amplitude === 0) return out;
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Math.sin((2 * Math.PI * 220 * i) / rate) * amplitude;
  }
  return out;
}

function concat(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const LIMITS = { minSeconds: 3, maxSeconds: 10 };

test('clip range validation reports invalid, too short and too long intervals', () => {
  assert.deepEqual(normalizeClipRange({ start: 0.12345, end: 5.6789 }, 12, LIMITS), {
    ok: true,
    range: { start: 0.123, end: 5.679 },
  });
  assert.equal(normalizeClipRange({ start: 2, end: 2 }, 12, LIMITS).reason, 'invalid');
  assert.equal(normalizeClipRange({ start: -1, end: 4 }, 12, LIMITS).reason, 'invalid');
  assert.equal(normalizeClipRange({ start: 0, end: 12.5 }, 12, LIMITS).reason, 'invalid');
  const short = normalizeClipRange({ start: 0, end: 2 }, 12, LIMITS);
  assert.equal(short.ok, false);
  assert.equal(short.reason, 'too_short');
  assert.ok(short.message.includes('至少 3 秒'));
  const long = normalizeClipRange({ start: 0, end: 11 }, 12, LIMITS);
  assert.equal(long.ok, false);
  assert.equal(long.reason, 'too_long');
  assert.ok(long.message.includes('超过 10 秒'));
});

test('clamping enforces the allowed length and stays inside the audio', () => {
  assert.deepEqual(clampClipRange({ start: 8, end: 14 }, 12, LIMITS), { start: 8, end: 12 });
  assert.deepEqual(clampClipRange({ start: 8, end: 20 }, 20, LIMITS), { start: 8, end: 18 });
  assert.deepEqual(clampClipRange({ start: 0, end: 1 }, 12, LIMITS), { start: 0, end: 3 });
  assert.deepEqual(clampClipRange({ start: 11, end: 11 }, 12, LIMITS), { start: 9, end: 12 });
  assert.deepEqual(clampClipRange({ start: 0, end: 4 }, 0, LIMITS), { start: 0, end: 0 });
});

test('slicing keeps sample boundaries aligned to the chosen interval', () => {
  const samples = new Float32Array(100);
  for (let i = 0; i < samples.length; i += 1) samples[i] = i;
  const sliced = sliceMonoSamples(samples, 10, { start: 1, end: 2.5 });
  assert.equal(sliced.length, 15);
  assert.equal(sliced[0], 10);
  assert.equal(sliced[sliced.length - 1], 24);
  assert.equal(sliceMonoSamples(samples, 10, { start: 20, end: 30 }).length, 0);
  assert.equal(sliceMonoSamples(new Float32Array(0), 10, { start: 0, end: 1 }).length, 0);
});

test('silence detection finds runs at quiet boundaries and ignores short gaps', () => {
  const rate = 1000;
  const samples = concat([
    tone(1.0, rate, 0),
    tone(1.0, rate, 0.4),
    tone(0.5, rate, 0),
    tone(1.0, rate, 0.4),
    tone(0.2, rate, 0),
    tone(1.0, rate, 0.4),
    tone(1.0, rate, 0),
  ]);
  const runs = detectSilenceRuns(samples, rate);
  assert.equal(runs.length, 3);
  assert.ok(Math.abs(runs[0].start - 0) < 0.03);
  assert.ok(Math.abs(runs[0].end - 1.0) < 0.03);
  assert.ok(Math.abs(runs[1].start - 2.0) < 0.03);
  assert.ok(Math.abs(runs[1].end - 2.5) < 0.03);
  assert.ok(Math.abs(runs[2].start - 4.7) < 0.03);
  assert.ok(Math.abs(runs[2].end - 5.7) < 0.03);
  assert.equal(detectSilenceRuns(new Float32Array(0), rate).length, 0);
});

test('range snapping moves edges to nearby silence midpoints only within tolerance', () => {
  const runs = [{ start: 1.8, end: 2.2 }, { start: 9.6, end: 10.0 }];
  const near = snapRangeToSilence({ start: 1.9, end: 9.9 }, runs, 12, LIMITS, 0.6);
  assert.deepEqual(near, { start: 2.0, end: 9.8 });
  const far = snapRangeToSilence({ start: 5, end: 8 }, runs, 12, LIMITS, 0.6);
  assert.deepEqual(far, { start: 5, end: 8 });
  const fallbackRuns = [{ start: 4.8, end: 5.2 }, { start: 7.3, end: 7.7 }];
  const fallback = snapRangeToSilence({ start: 4.8, end: 7.9 }, fallbackRuns, 12, LIMITS, 0.6);
  assert.deepEqual(fallback, { start: 4.8, end: 7.9 });
});

test('initial clip picks a valid segment near a silence boundary when audio exceeds the maximum', () => {
  const rate = 1000;
  const short = concat([tone(8, rate, 0.4), tone(1, rate, 0)]);
  assert.deepEqual(pickInitialClipRange(short, rate, LIMITS), { start: 0, end: 9 });

  const long = concat([tone(9.6, rate, 0.4), tone(0.4, rate, 0), tone(2, rate, 0.4)]);
  const picked = pickInitialClipRange(long, rate, LIMITS);
  assert.ok(picked.start >= 0);
  assert.ok(picked.end - picked.start >= 3);
  assert.ok(picked.end - picked.start <= 10);
  assert.ok(Math.abs(picked.end - 9.8) <= 0.1);

  const noSilence = tone(14, rate, 0.4);
  assert.deepEqual(pickInitialClipRange(noSilence, rate, LIMITS), { start: 0, end: 10 });
});

test('a selected clip requires new text that matches it', () => {
  assert.equal(decideClipTranscript({
    clipApplied: false, text: '', asrAvailable: false, asrAttempted: false, asrCancelled: false, asrText: '',
  }).ok, true);
  assert.equal(decideClipTranscript({
    clipApplied: true, text: '新片段文字', asrAvailable: false, asrAttempted: false, asrCancelled: false, asrText: '',
  }).ok, true);
  const missing = decideClipTranscript({
    clipApplied: true, text: '   ', asrAvailable: true, asrAttempted: false, asrCancelled: false, asrText: '',
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'missing_text');
});

test('a selected clip without any ASR blocks submission and asks for matching text', () => {
  const decision = decideClipTranscript({
    clipApplied: true, text: '', asrAvailable: false, asrAttempted: false, asrCancelled: false, asrText: '',
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'no_asr');
  assert.ok(decision.message.includes('填写与片段一致的参考文本'));
});

test('an empty transcription result is rejected and never accepted as reference text', () => {
  const decision = decideClipTranscript({
    clipApplied: true, text: '', asrAvailable: true, asrAttempted: true, asrCancelled: false, asrText: '  ',
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'empty_asr');
  assert.ok(decision.message.includes('手动填写'));
});

test('cancelling recognition blocks submission until the user supplies text', () => {
  const decision = decideClipTranscript({
    clipApplied: true, text: '', asrAvailable: true, asrAttempted: true, asrCancelled: true, asrText: '',
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'cancelled');
  assert.ok(decision.message.includes('已取消识别'));
  const filled = decideClipTranscript({
    clipApplied: true, text: '手动补充的片段文字', asrAvailable: true, asrAttempted: true, asrCancelled: true, asrText: '',
  });
  assert.equal(filled.ok, true);
});
