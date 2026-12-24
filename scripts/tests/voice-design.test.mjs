// Stage 2: voice-design capability gating, models, origin/bindings and storage safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const vd = load('src/voiceDesign.ts');
const contract = load('electron/cloud/contract.ts');
const catalog = load('src/cloud/catalog.ts');
const cv = load('src/cloud/cloudVoices.ts');

const CLOUD = {
  secrets: { ali: { set: true }, minimax: { set: true }, volc: { set: false }, asr: { set: false } },
};

function withWindow(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = value;
  try {
    return fn();
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

test('voice-design model list matches the confirmed protocol models', () => {
  assert.deepEqual([...vd.ALI_DESIGN_MODEL_IDS].sort(), [...contract.ALI_DESIGN_TARGET_MODELS].sort());
  assert.equal(vd.isAliDesignModel('qwen-audio-3.1-tts-flash'), true);
  assert.equal(vd.isAliDesignModel('qwen-audio-3.1-tts-plus'), true);
  assert.equal(vd.isAliDesignModel('qwen3-tts-flash'), false);
  assert.equal(vd.isAliDesignModel('qwen-audio-3.0-tts-flash'), false);
  assert.equal(vd.ALI_DESIGN_MODELS.length, 2);
  for (const model of vd.ALI_DESIGN_MODELS) {
    assert.ok(catalog.ALI_MODELS.some((m) => m.id === model.id), `${model.id} exists in catalog`);
  }
  assert.ok(vd.ALI_DESIGN_MODEL_IDS.includes(vd.ALI_DESIGN_DEFAULT_MODEL));
});

test('design engine options require capability, runtime bridge and credentials', () => {
  const voxReady = {
    id: 'voxcpm', installed: true, needs_env: false,
  };
  const voxMissing = { id: 'voxcpm', installed: false, needs_env: true };
  const aliOnly = { aliDesign: () => Promise.resolve({ ok: false }) };
  const both = { aliDesign: aliOnly.aliDesign, minimaxDesign: () => Promise.resolve({ ok: false }) };

  assert.deepEqual(
    withWindow(undefined, () => vd.designEngineOptions(null, [voxReady])).map((o) => o.id),
    ['voxcpm'],
  );
  assert.deepEqual(
    withWindow(undefined, () => vd.designEngineOptions(CLOUD, [voxMissing])).map((o) => o.id),
    [],
  );
  assert.deepEqual(
    withWindow({ studio: { cloud: aliOnly } }, () => vd.designEngineOptions(CLOUD, [voxReady])).map((o) => o.id),
    ['voxcpm', 'ali'],
  );
  assert.deepEqual(
    withWindow({ studio: { cloud: both } }, () => vd.designEngineOptions(CLOUD, [voxReady])).map((o) => o.id),
    ['voxcpm', 'ali', 'minimax'],
  );
  assert.deepEqual(
    withWindow({ studio: { cloud: aliOnly } }, () => vd.designEngineOptions({
      secrets: { ali: { set: false }, minimax: { set: false } },
    }, [voxMissing])).map((o) => o.id),
    [],
  );
});

test('designed voices save as ordinary voices with provenance and engine bindings', () => {
  assert.equal(vd.designSaveEngine('voxcpm'), 'voxcpm');
  assert.equal(vd.designSaveEngine('ali'), 'cosyvoice');
  assert.equal(vd.designSaveEngine('minimax'), 'cosyvoice');

  const origin = vd.designOrigin({
    engine: 'ali',
    model: ' qwen-audio-3.1-tts-plus ',
    prompt: '  温柔女声  ',
    previewText: ' 你好，这是试听。 ',
  });
  assert.deepEqual(origin, {
    source: 'design',
    engine: 'ali',
    model: 'qwen-audio-3.1-tts-plus',
    prompt: '温柔女声',
    preview_text: '你好，这是试听。',
  });
  const vox = vd.designOrigin({ engine: 'voxcpm', prompt: 'x'.repeat(600), previewText: 'y' });
  assert.equal('model' in vox, false);
  assert.equal(vox.prompt.length, 500);

  assert.deepEqual(vd.designBinding('ali', 'voice-1', 'qwen-audio-3.1-tts-plus'), {
    ali: { id: 'voice-1', model: 'qwen-audio-3.1-tts-plus' },
  });
  assert.deepEqual(vd.designBinding('ali', 'voice-1', 'qwen3-tts-flash'), { ali: { id: 'voice-1' } });
  assert.deepEqual(vd.designBinding('minimax', 'voice-2'), { minimax: { id: 'voice-2' } });
  assert.equal(vd.designBinding('voxcpm', 'voice-3'), null);
  assert.equal(vd.designBinding('ali', '', 'qwen-audio-3.1-tts-flash'), null);

  const aliRec = vd.designCloudRecord('ali', 'voice-1', '  设计音色  ', 'qwen-audio-3.1-tts-plus', 123);
  assert.deepEqual(aliRec, {
    id: 'voice-1', name: '设计音色', engine: 'ali', createdAt: 123, kind: 'design',
    model: 'qwen-audio-3.1-tts-plus',
  });
  const mmRec = vd.designCloudRecord('minimax', 'voice-2', '', 'qwen3-tts-flash', 124);
  assert.deepEqual(mmRec, {
    id: 'voice-2', name: 'voice-2', engine: 'minimax', createdAt: 124, kind: 'design',
  });
  assert.equal(vd.designCloudRecord('voxcpm', 'voice-3', 'x', undefined, 125), null);
});

test('cloud voice storage tolerates corrupt data and keeps design records', () => {
  const prev = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage')
    ? globalThis.localStorage
    : undefined;
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  try {
    globalThis.localStorage = {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('blocked'); },
    };
    assert.deepEqual(cv.loadCloudVoices(), []);

    globalThis.localStorage = { getItem: () => '{not-json', setItem() {} };
    assert.deepEqual(cv.loadCloudVoices(), []);

    const raw = JSON.stringify([
      null,
      { id: '', engine: 'ali' },
      { id: 'v1', name: '设计', engine: 'minimax', kind: 'design' },
      { id: 'v2', name: '坏类型', engine: 'minimax', kind: 'weird' },
      { id: 'v3', name: '坏引擎', engine: 'deepseek' },
      { id: 'v4', name: '坏模型', engine: 'ali', model: 'qwen-fake', kind: 'design' },
      { id: 'v1', name: '重复', engine: 'minimax' },
    ]);
    let stored = null;
    globalThis.localStorage = {
      getItem: () => raw,
      setItem: (_k, v) => { stored = v; },
    };
    const rows = cv.loadCloudVoices();
    assert.equal(rows.length, 3);
    assert.equal(rows[0].id, 'v1');
    assert.equal(rows[0].kind, 'design');
    assert.equal(rows[1].id, 'v2');
    assert.equal(rows[1].kind, undefined);
    assert.equal(rows[2].id, 'v4');
    assert.equal(rows[2].model, undefined);
    assert.ok(stored, 'sanitized list written back');
  } finally {
    if (had) globalThis.localStorage = prev;
    else delete globalThis.localStorage;
  }
});
