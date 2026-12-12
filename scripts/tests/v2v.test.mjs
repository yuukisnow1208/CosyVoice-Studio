// Cloud V2V fallback planner (src/cloud/v2v.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { planCuts } = load('src/cloud/v2v.ts');

function tone(seconds, rate = 16000, amp = 0.4) {
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin((2 * Math.PI * 220 * i) / rate) * amp;
  return out;
}

test('short audio stays one segment', () => {
  const cuts = planCuts(tone(12), 16000);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].start, 0);
  assert.ok(Math.abs(cuts[0].end - 12) < 1e-6);
  assert.equal(cuts[0].hardSplit, false);
});

test('long audio is split at the quiet window and stays contiguous', () => {
  const rate = 16000;
  const samples = tone(70, rate);
  // carve a silent dip around 28.2 s where the planner should cut
  const dip = Math.round(28.2 * rate);
  for (let i = dip; i < dip + Math.round(0.3 * rate); i += 1) samples[i] = 0;

  const cuts = planCuts(samples, rate);
  assert.ok(cuts.length >= 3);
  assert.equal(cuts[0].start, 0);
  assert.ok(Math.abs(cuts[cuts.length - 1].end - 70) < 1e-6);
  for (let i = 1; i < cuts.length; i += 1) {
    assert.ok(Math.abs(cuts[i].start - cuts[i - 1].end) < 1e-6, 'segments must touch');
  }
  for (const c of cuts) {
    assert.ok(c.end > c.start);
    assert.ok(c.end - c.start <= 30 + 1e-6);
  }
  assert.ok(Math.abs(cuts[0].end - 28.2) < 2, 'first cut should land near the dip');
  assert.equal(cuts[0].hardSplit, false);
});

test('constant loud audio cuts on the 30 s boundary and flags the hard cut', () => {
  const cuts = planCuts(tone(61), 16000);
  assert.equal(cuts.length, 3);
  assert.ok(Math.abs(cuts[0].end - 30) < 1e-6);
  assert.equal(cuts[0].hardSplit, true);
  assert.ok(Math.abs(cuts[2].end - 61) < 1e-6);
});

test('empty input plans nothing', () => {
  assert.deepEqual(planCuts(new Float32Array(0), 16000), []);
  assert.deepEqual(planCuts(tone(1), 0), []);
});
