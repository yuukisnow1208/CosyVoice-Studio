// R1: the streaming player must settle even when every chunk lands while the
// AudioContext clock is still exactly 0 (a freshly rebuilt context does that).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { StreamPlayer } = load('src/audio.ts');

class FakeAudioContext {
  static instances = [];
  constructor(opts = {}) {
    this.sampleRate = opts.sampleRate ?? 48000;
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
    this.audioWorklet = { addModule: async () => {} };
    FakeAudioContext.instances.push(this);
  }
  async close() { this.state = 'closed'; }
  async resume() { this.state = 'running'; }
  suspend() { this.state = 'suspended'; }
}

class FakeAudioWorkletNode {
  constructor() { this.port = { postMessage() {} }; }
  connect() {}
  disconnect() {}
}

async function withFakes(fn) {
  const prevCtx = globalThis.AudioContext;
  const prevNode = globalThis.AudioWorkletNode;
  globalThis.AudioContext = FakeAudioContext;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  FakeAudioContext.instances = [];
  try {
    return await fn();
  } finally {
    globalThis.AudioContext = prevCtx;
    globalThis.AudioWorkletNode = prevNode;
  }
}

test('done settles when chunks arrive before the context clock moves', async () => {
  await withFakes(async () => {
    const player = new StreamPlayer();
    await player.ensure(24000);
    const ctx = FakeAudioContext.instances.at(-1);
    assert.equal(ctx.currentTime, 0);

    // three seconds of 24 kHz PCM, all pushed while currentTime is still 0
    const chunk = new Int16Array(24000);
    player.push(chunk);
    player.push(chunk);
    player.push(chunk);
    assert.equal(player.receivedSec, 3);
    assert.ok(player.playedSec <= 0.05, 'nothing has played yet (the player grants a 50 ms lead)');
    assert.equal(player.done, false, 'not done while the clock has not moved');

    ctx.currentTime = 3.5;
    assert.ok(player.playedSec >= 3, `playedSec should advance, got ${player.playedSec}`);
    assert.equal(player.done, true, 'the player must settle once the clock passes the audio');
  });
});

test('a rate change rebuilds the graph and restarts the clock', async () => {
  await withFakes(async () => {
    const player = new StreamPlayer();
    await player.ensure(24000);
    const first = FakeAudioContext.instances.at(-1);
    player.push(new Int16Array(24000));
    first.currentTime = 1.2;
    assert.equal(player.done, true);

    await player.ensure(48000);
    const second = FakeAudioContext.instances.at(-1);
    assert.notEqual(second, first, 'a different rate must build a new context');
    assert.equal(player.playedSec, 0);
    player.push(new Int16Array(48000));
    assert.equal(player.done, false, 'the rebuilt context starts a fresh clock');
    second.currentTime = 0.5;
    assert.equal(player.done, false, 'one second of audio is not done at 0.5 s');
    second.currentTime = 1.5;
    assert.equal(player.done, true);
  });
});

test('clear resets the clock and the received sample count', async () => {
  await withFakes(async () => {
    const player = new StreamPlayer();
    await player.ensure(24000);
    player.push(new Int16Array(24000));
    player.clear();
    assert.equal(player.receivedSamples, 0);
    assert.equal(player.receivedSec, 0);
    assert.equal(player.playedSec, 0);
    assert.equal(player.done, false);
  });
});