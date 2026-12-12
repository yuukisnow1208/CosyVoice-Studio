// Task 6 — encrypted secret store (electron/cloud/secrets.ts).
// The store takes a pluggable cipher so no Electron API is needed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from './_load.mjs';

const { createSecretStore } = load('electron/cloud/secrets.ts');

const DEFAULTS = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
  minimaxRegion: 'cn',
  minimaxGroupId: '',
};

const KEY = 'sk-live-SUPER-SECRET-9999';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cosy-secrets-'));
}

/** Reversible fake cipher; the "ciphertext" is plainly marked so a leak is easy to spot. */
function fakeCipher({ available = true } = {}) {
  return {
    available: () => available,
    encrypt: (s) => Buffer.from('plain:' + s, 'utf8').toString('base64'),
    decrypt: (b64) => {
      const raw = Buffer.from(b64, 'base64').toString('utf8');
      if (!raw.startsWith('plain:')) throw new Error('cannot decrypt');
      return raw.slice('plain:'.length);
    },
  };
}

function newStore(dir, opts) {
  return createSecretStore({ file: path.join(dir, 'cloud.json'), cipher: fakeCipher(opts) });
}

function isCloudError(code) {
  return (err) => {
    assert.equal(err.name, 'CloudError');
    assert.equal(err.code, code);
    return true;
  };
}

test('persist and reload', () => {
  const dir = tmpDir();
  const store = newStore(dir);

  const empty = store.config();
  assert.equal(empty.encryption, true);
  assert.deepEqual(empty.prefs, DEFAULTS);
  for (const id of ['deepseek', 'volc', 'ali', 'minimax', 'asr']) {
    assert.deepEqual(empty.secrets[id], { set: false, hint: '' });
  }

  const cfg = store.set('deepseek', KEY);
  assert.equal(cfg.secrets.deepseek.set, true);
  assert.equal(cfg.secrets.deepseek.hint, 'sk-…9999');
  assert.equal(store.get('deepseek'), KEY);

  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'cloud.json'), 'utf8'));
  assert.equal(onDisk.v, 1);
  assert.equal(typeof onDisk.secrets.deepseek, 'string');
  assert.equal(onDisk.secrets.deepseek.includes(KEY), false);
  assert.deepEqual(onDisk.prefs, DEFAULTS);

  // no temp file left behind by the atomic write
  assert.equal(fs.existsSync(path.join(dir, 'cloud.json.tmp')), false);

  const reloaded = newStore(dir);
  assert.equal(reloaded.get('deepseek'), KEY);
  assert.equal(reloaded.config().secrets.deepseek.set, true);
  assert.equal(reloaded.config().secrets.deepseek.hint, 'sk-…9999');

  // clearing removes it from memory and disk
  reloaded.set('deepseek', '');
  assert.equal(reloaded.get('deepseek'), null);
  const cleared = JSON.parse(fs.readFileSync(path.join(dir, 'cloud.json'), 'utf8'));
  assert.equal('deepseek' in cleared.secrets, false);
  assert.equal(newStore(dir).get('deepseek'), null);

  // null also clears
  reloaded.set('volc', 'sk-volc-1234');
  reloaded.set('volc', null);
  assert.equal(reloaded.get('volc'), null);

  // the ASR slot is independent of the TTS keys and survives a reload
  reloaded.set('asr', 'sk-asr-5678');
  assert.equal(reloaded.config().secrets.asr.set, true);
  assert.equal(reloaded.config().secrets.asr.hint, 'sk-…5678');
  const asrReloaded = newStore(dir);
  assert.equal(asrReloaded.get('asr'), 'sk-asr-5678');
  assert.equal(asrReloaded.get('ali'), null);
});

test('corrupt file falls back to defaults', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cloud.json');

  for (const raw of ['{not json', '', '[]', '{"v":2,"secrets":{},"prefs":{}}']) {
    fs.writeFileSync(file, raw);
    const store = newStore(dir);
    assert.deepEqual(store.prefs(), DEFAULTS, `prefs for ${JSON.stringify(raw)}`);
    assert.equal(store.get('deepseek'), null);
    assert.equal(store.config().encryption, true);
  }

  // an entry that cannot be decrypted is ignored rather than crashing
  fs.writeFileSync(
    file,
    JSON.stringify({ v: 1, secrets: { deepseek: 'bm90LWEtY2lwaGVy' }, prefs: DEFAULTS }),
  );
  const store = newStore(dir);
  assert.equal(store.get('deepseek'), null);
  assert.equal(store.config().secrets.deepseek.set, false);

  // the store still works after recovering
  assert.equal(store.set('deepseek', KEY).secrets.deepseek.set, true);
});

test('no secret in config payload', () => {
  const dir = tmpDir();
  const store = newStore(dir);
  store.set('deepseek', KEY);
  store.set('volc', 'sk-volc-ANOTHER-SECRET-7777');
  store.set('ali', 'sk-ali-THIRD-SECRET-5555');
  store.set('asr', 'sk-asr-FOURTH-SECRET-3333');

  const payload = JSON.stringify(store.config());
  assert.equal(payload.includes(KEY), false);
  assert.equal(payload.includes('ANOTHER-SECRET'), false);
  assert.equal(payload.includes('THIRD-SECRET'), false);
  assert.equal(payload.includes('FOURTH-SECRET'), false);
  assert.equal(payload.includes('sk-live'), false);
  // hints are masked previews only
  assert.ok(payload.includes('sk-…9999'));
  assert.ok(payload.includes('sk-…7777'));
  assert.ok(payload.includes('sk-…5555'));
  assert.ok(payload.includes('sk-…3333'));
});

test('cipher unavailable keeps memory only', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cloud.json');
  const store = newStore(dir, { available: false });

  assert.equal(store.config().encryption, false);
  store.set('ali', 'sk-memory-only-1234');
  assert.equal(store.get('ali'), 'sk-memory-only-1234');
  assert.equal(store.config().secrets.ali.set, true);
  assert.equal(store.config().encryption, false);

  // prefs still work in memory
  store.setPrefs({ deepseekModel: 'deepseek-v4-pro' });
  assert.equal(store.prefs().deepseekModel, 'deepseek-v4-pro');

  // a plaintext secret is never written to disk
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  assert.equal(raw.includes('sk-memory-only-1234'), false);
});

test('prefs persist without a cipher', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cloud.json');
  const store = newStore(dir, { available: false });

  store.setPrefs({ aliRegion: 'ap-southeast-1' });
  assert.equal(fs.existsSync(file), true, 'prefs must be written even without encryption');

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.prefs, { ...DEFAULTS, aliRegion: 'ap-southeast-1' });
  assert.deepEqual(onDisk.secrets, {});

  const reloaded = newStore(dir, { available: false });
  assert.equal(reloaded.prefs().aliRegion, 'ap-southeast-1');
});

test('prefs write preserves raw stored secrets without a cipher', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cloud.json');
  // A pre-existing ciphertext entry must survive untouched and undecoded.
  fs.writeFileSync(file, JSON.stringify({ v: 1, secrets: { volc: 'djEwAAAA' }, prefs: {} }));

  const store = newStore(dir, { available: false });
  store.setPrefs({ deepseekModel: 'deepseek-v4-pro' });

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.secrets.volc, 'djEwAAAA');
  assert.equal(onDisk.prefs.deepseekModel, 'deepseek-v4-pro');

  // Setting a secret this run stays memory-only; neither the new plaintext nor
  // the new value replaces the stored ciphertext.
  store.set('volc', 'sk-plain-123');
  assert.equal(store.get('volc'), 'sk-plain-123');
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.includes('sk-plain-123'), false);
  assert.equal(JSON.parse(raw).secrets.volc, 'djEwAAAA');
});

test('rejects whitespace keys', () => {
  const dir = tmpDir();
  const store = newStore(dir);

  assert.throws(() => store.set('deepseek', 'sk-abc def'), isCloudError('bad_request'));
  assert.throws(() => store.set('deepseek', 'sk-abc\tdef'), isCloudError('bad_request'));
  assert.throws(() => store.set('deepseek', 'a'.repeat(513)), isCloudError('bad_request'));
  assert.throws(
    () => store.set('deepseek', 'a'.repeat(513)),
    (err) => err.message === 'Key 格式不对',
  );

  // surrounding whitespace is trimmed, not rejected
  const cfg = store.set('deepseek', '  sk-trimmed-1234  ');
  assert.equal(cfg.secrets.deepseek.set, true);
  assert.equal(store.get('deepseek'), 'sk-trimmed-1234');

  // exactly 512 characters is allowed
  const max = 'a'.repeat(512);
  assert.equal(store.set('volc', max).secrets.volc.set, true);
  assert.equal(store.get('volc'), max);
});

test('prefs validation', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cloud.json');
  const store = newStore(dir);

  assert.throws(() => store.setPrefs({ deepseekModel: 'gpt-4' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ aliRegion: 'mars' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ aliWorkspace: 'bad workspace' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ aliWorkspace: 'a'.repeat(65) }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ aliWorkspace: '../evil' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ asrProvider: 'openai' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ asrKeyMode: 'shared' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ minimaxRegion: 'us' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ minimaxGroupId: 'g-1' }), isCloudError('bad_request'));
  assert.throws(() => store.setPrefs({ minimaxGroupId: '1'.repeat(33) }), isCloudError('bad_request'));

  const cfg = store.setPrefs({
    deepseekModel: 'deepseek-v4-pro',
    aliWorkspace: 'team-01',
  });
  assert.deepEqual(cfg.prefs, {
    deepseekModel: 'deepseek-v4-pro',
    aliRegion: 'cn-beijing',
    aliWorkspace: 'team-01',
    asrProvider: 'ali',
    asrKeyMode: 'reuse',
    minimaxRegion: 'cn',
    minimaxGroupId: '',
  });

  // empty workspace and the other regions are valid
  store.setPrefs({ aliWorkspace: '', aliRegion: 'ap-southeast-1' });
  assert.equal(store.prefs().aliWorkspace, '');
  assert.equal(store.prefs().aliRegion, 'ap-southeast-1');
  store.setPrefs({ asrKeyMode: 'custom' });
  assert.equal(store.prefs().asrKeyMode, 'custom');
  store.setPrefs({ minimaxRegion: 'intl', minimaxGroupId: '123456' });
  assert.equal(store.prefs().minimaxRegion, 'intl');
  assert.equal(store.prefs().minimaxGroupId, '123456');
  store.setPrefs({ minimaxGroupId: '' });
  assert.equal(store.prefs().minimaxGroupId, '');

  const reloaded = newStore(dir);
  assert.deepEqual(reloaded.prefs(), {
    deepseekModel: 'deepseek-v4-pro',
    aliRegion: 'ap-southeast-1',
    aliWorkspace: '',
    asrProvider: 'ali',
    asrKeyMode: 'custom',
    minimaxRegion: 'intl',
    minimaxGroupId: '',
  });

  // stored prefs that are invalid self-heal field by field
  fs.writeFileSync(
    file,
    JSON.stringify({
      v: 1,
      secrets: {},
      prefs: {
        deepseekModel: 'nope', aliRegion: 'mars', aliWorkspace: '../evil',
        asrProvider: 'openai', asrKeyMode: 'shared',
      },
    }),
  );
  const healed = newStore(dir);
  assert.deepEqual(healed.prefs(), DEFAULTS);
});