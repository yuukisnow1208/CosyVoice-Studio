// Task 7: window.studio.cloud -> StreamHandlers adapter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { cloudStreamTts } = load('src/cloud/stream.ts');

const tick = () => new Promise((r) => setImmediate(r));
const req = (jobId = 'j1') => ({ jobId, engine: 'volc', text: '你好', params: {} });

/** A bridge double that records listeners so the test can drive events. */
function fakeBridge(opts = {}) {
  const state = {
    listener: null,
    unsubs: 0,
    starts: [],
    cancels: [],
  };
  const bridge = {
    onTtsEvent(fn) {
      state.listener = fn;
      return () => { state.unsubs += 1; state.listener = null; };
    },
    async ttsStart(r) { state.starts.push(r); return opts.ack ?? { ok: true }; },
    async ttsCancel(jobId) { state.cancels.push(jobId); return { ok: true }; },
  };
  return {
    bridge,
    state,
    emit(e) { state.listener?.(e); },
  };
}

async function withWindow(cloud, fn) {
  const prev = globalThis.window;
  globalThis.window = { studio: { cloud } };
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
}

function recorder() {
  const calls = [];
  return {
    calls,
    handlers: {
      onStart: (rate, sentences, ignoredTags) => calls.push(
        ignoredTags === undefined
          ? ['start', rate, sentences]
          : ['start', rate, sentences, ignoredTags],
      ),
      onChunk: (pcm) => calls.push(['chunk', pcm]),
      onSentence: (done, total) => calls.push(['sentence', done, total]),
      onTimeline: (list) => calls.push(['timeline', list]),
      onDone: (metrics) => calls.push(['done', metrics]),
      onError: (msg) => calls.push(['error', msg]),
    },
  };
}

test('stale job events are ignored', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req('job-a'), rec.handlers);
    await tick();

    f.emit({ jobId: 'job-b', type: 'start', sampleRate: 48000, segments: 9, ignoredTags: [] });
    f.emit({ jobId: 'job-b', type: 'chunk', pcm: new Uint8Array([1, 0]) });
    f.emit({ jobId: 'job-b', type: 'progress', done: 4, total: 9 });
    f.emit({ jobId: 'job-b', type: 'timeline', timeline: [{ index: 0, text: 'x', start: 0, end: 1 }] });
    f.emit({ jobId: 'job-b', type: 'done', metrics: { firstMs: 1, totalMs: 1, durationSec: 1, chars: 1 } });
    f.emit({ jobId: 'job-b', type: 'error', code: 'server', message: 'boom' });
    await tick();
    assert.deepEqual(rec.calls, [], 'events for another job must not reach the handlers');

    f.emit({ jobId: 'job-a', type: 'start', sampleRate: 24000, segments: 2, ignoredTags: [] });
    await tick();
    assert.deepEqual(rec.calls, [['start', 24000, 2, []]]);

    run.cancel();
    await run.promise;
  });
});

test('odd byteOffset chunk copied', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();

    // bytes 1..4 of [0, 1, 0, 2, 0] = 16-bit LE [1, 2]; the view starts at an odd offset
    const backing = new Uint8Array([0, 1, 0, 2, 0]);
    const pcm = backing.subarray(1, 5);
    assert.equal(pcm.byteOffset, 1);
    f.emit({ jobId: 'j1', type: 'chunk', pcm });
    await tick();

    const chunk = rec.calls.find((c) => c[0] === 'chunk')?.[1];
    assert.ok(chunk instanceof Int16Array);
    assert.equal(chunk.byteOffset, 0, 'odd-offset chunk must be copied into a fresh buffer');
    assert.deepEqual([...chunk], [1, 2]);

    run.cancel();
    await run.promise;
  });
});

test('ack failure calls onError once and unsubscribes', async () => {
  const f = fakeBridge({ ack: { ok: false, code: 'auth', message: 'API Key 无效' } });
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();
    await tick();

    f.emit({ jobId: 'j1', type: 'start', sampleRate: 24000, segments: 1, ignoredTags: [] });
    f.emit({ jobId: 'j1', type: 'error', code: 'auth', message: 'late error' });
    await tick();

    assert.deepEqual(rec.calls, [['error', 'API Key 无效']]);
    assert.equal(f.state.unsubs, 1);
    await run.promise;
  });
});

test('maps start, progress and done metrics, then unsubscribes', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();

    f.emit({ jobId: 'j1', type: 'start', sampleRate: 48000, segments: 2, ignoredTags: ['[x]'] });
    f.emit({ jobId: 'j1', type: 'progress', done: 1, total: 2 });
    f.emit({ jobId: 'j1', type: 'chunk', pcm: new Uint8Array([3, 0, 4, 0]) });
    f.emit({
      jobId: 'j1', type: 'done',
      metrics: { firstMs: 120, totalMs: 3000, durationSec: 1.5, chars: 8 },
    });
    await run.promise;

    assert.deepEqual(rec.calls, [
      ['start', 48000, 2, ['[x]']],
      ['sentence', 1, 2],
      ['chunk', rec.calls[2][1]],
      ['done', { first_ms: 120, total_ms: 3000, duration: 1.5, rtf: 2 }],
    ]);
    assert.deepEqual([...rec.calls[2][1]], [3, 4]);
    assert.equal(f.state.unsubs, 1);
  });
});

test('done with zero duration leaves rtf null', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();
    f.emit({
      jobId: 'j1', type: 'done',
      metrics: { firstMs: 0, totalMs: 500, durationSec: 0, chars: 0 },
    });
    await run.promise;
    assert.deepEqual(rec.calls[0], ['done', { first_ms: 0, total_ms: 500, duration: 0, rtf: null }]);
  });
});

test('start passes ignoredTags through to onStart', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();
    f.emit({
      jobId: 'j1', type: 'start', sampleRate: 24000, segments: 1,
      ignoredTags: ['[bored]', '<strong>'],
    });
    await tick();
    assert.deepEqual(rec.calls, [['start', 24000, 1, ['[bored]', '<strong>']]]);
    run.cancel();
    await run.promise;
  });
});

test('timeline events reach onTimeline and empty timelines are skipped', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();
    const stamps = [
      { index: 0, text: '你好。', start: 0, end: 0.4 },
      { index: 1, text: '世界。', start: 0.5, end: 0.9 },
    ];
    f.emit({ jobId: 'j1', type: 'timeline', timeline: [] });
    f.emit({ jobId: 'j1', type: 'timeline', timeline: stamps });
    await tick();
    assert.deepEqual(rec.calls, [['timeline', stamps]]);
    run.cancel();
    await run.promise;
  });
});

test('a synchronous ttsStart throw reports once and unsubscribes', async () => {
  const state = { listener: null, unsubs: 0 };
  const bridge = {
    onTtsEvent(fn) {
      state.listener = fn;
      return () => { state.unsubs += 1; state.listener = null; };
    },
    ttsStart() { throw new Error('boom'); },
    async ttsCancel() { return { ok: true }; },
  };
  await withWindow(bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req(), rec.handlers);
    await tick();
    assert.deepEqual(rec.calls, [['error', '云端合成启动失败']]);
    assert.equal(state.unsubs, 1);
    await run.promise;
  });
});

test('cancel calls ttsCancel(jobId) and swallows later events', async () => {
  const f = fakeBridge();
  await withWindow(f.bridge, async () => {
    const rec = recorder();
    const run = cloudStreamTts(req('job-c'), rec.handlers);
    await tick();
    run.cancel();
    assert.deepEqual(f.state.cancels, ['job-c']);

    f.emit({ jobId: 'job-c', type: 'chunk', pcm: new Uint8Array([1, 0]) });
    await tick();
    assert.deepEqual(rec.calls, []);
    await run.promise;
  });
});