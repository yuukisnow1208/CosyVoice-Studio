import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load, ROOT } from './_load.mjs';

const vp = load('electron/voicePackage.ts');
const {
  PACKAGE_SCHEMA, LIMITS, sha256, normalizeText, parseManifest, parseWav,
  validateEntries, buildExportStaging, createZip, inspectPackage,
} = vp;

const SEVEN_ZIP = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
const hasSevenZip = fs.existsSync(SEVEN_ZIP);

// ---------------------------------------------------------------------------
// wav builder

function makeWav({ seconds = 1, rate = 24000, channels = 1, bits = 16, amp = 0.5, freq = 220 }) {
  const frames = Math.round(seconds * rate);
  const bytesPerSample = bits / 8;
  const dataLen = frames * channels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataLen, 40);
  if (bits === 16) {
    for (let i = 0; i < frames; i++) {
      const v = Math.max(-32768, Math.min(32767, Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * amp * 32767)));
      for (let c = 0; c < channels; c++) buf.writeInt16LE(v, 44 + (i * channels + c) * 2);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// manifest

const GOOD_SHA = 'a'.repeat(64);

function baseManifest(over = {}) {
  return {
    schema: PACKAGE_SCHEMA,
    created_at: '2026-12-13T00:00:00.000Z',
    app: { name: 'CosyVoice Studio', version: '0.5.3' },
    voice: { name: '测试音色', tags: ['温柔', '女声'], hue: 24, prompt_text: '你好，世界。', duration_s: 3.2 },
    audio: {
      file: 'prompt.wav', format: 'wav/pcm_s16le', sample_rate: 24000,
      channels: 1, bytes: 144044, sha256: GOOD_SHA,
    },
    ...over,
  };
}

function parse(obj) {
  return parseManifest(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

test('parseManifest accepts a well-formed manifest', () => {
  const r = parse(baseManifest());
  assert.deepEqual(r.errors, []);
  assert.equal(r.manifest.voice.name, '测试音色');
});

test('parseManifest rejects non-JSON and non-object roots', () => {
  assert.match(parse('not json').errors[0], /JSON/);
  assert.match(parse('[]').errors[0], /对象/);
});

test('parseManifest rejects an unknown schema', () => {
  const r = parse(baseManifest({ schema: 'other/9' }));
  assert.match(r.errors[0], /版本不受支持/);
});

test('parseManifest enforces voice limits', () => {
  const long = '字'.repeat(LIMITS.nameChars + 1);
  assert.match(parse(baseManifest({
    voice: { ...baseManifest().voice, name: long },
  })).errors.join(), /名称超过/);

  assert.match(parse(baseManifest({
    voice: { ...baseManifest().voice, tags: ['a', 'b', 'c', 'd', 'e'] },
  })).errors.join(), /标签最多/);

  assert.match(parse(baseManifest({
    voice: { ...baseManifest().voice, prompt_text: '   ' },
  })).errors.join(), /台词为空/);

  assert.match(parse(baseManifest({
    voice: { ...baseManifest().voice, hue: 999 },
  })).errors.join(), /色相/);
});

test('parseManifest enforces audio facts', () => {
  const audio = baseManifest().audio;
  assert.match(parse(baseManifest({ audio: { ...audio, format: 'mp3' } })).errors.join(), /格式/);
  assert.match(parse(baseManifest({ audio: { ...audio, channels: 2 } })).errors.join(), /单声道/);
  assert.match(parse(baseManifest({ audio: { ...audio, sample_rate: 8000 } })).errors.join(), /采样率/);
  assert.match(parse(baseManifest({ audio: { ...audio, bytes: 10 } })).errors.join(), /音频大小/);
  assert.match(parse(baseManifest({ audio: { ...audio, sha256: 'xyz' } })).errors.join(), /校验值/);
});

test('parseManifest validates optional refs and author', () => {
  assert.match(parse(baseManifest({
    sample: { file: 'other.wav', bytes: 10, sha256: GOOD_SHA },
  })).errors.join(), /sample 文件名/);

  assert.match(parse(baseManifest({ author: 42 })).errors.join(), /author/);

  const ok = parse(baseManifest({
    sample: { file: 'sample.wav', bytes: 144044, sha256: GOOD_SHA },
    transcript: { file: 'transcript.txt', bytes: 18, sha256: GOOD_SHA },
    author: '某人',
  }));
  assert.deepEqual(ok.errors, []);
});

// ---------------------------------------------------------------------------
// entries

function entry(name, size = 1000) {
  return { name, size, isDir: false };
}

test('validateEntries accepts the canonical file set', () => {
  assert.deepEqual(validateEntries([entry('manifest.json'), entry('prompt.wav')]), []);
  assert.deepEqual(validateEntries([
    entry('manifest.json'), entry('prompt.wav'), entry('sample.wav'), entry('transcript.txt'),
  ]), []);
});

test('validateEntries rejects unknown names and traversal', () => {
  const r = validateEntries([entry('manifest.json'), entry('prompt.wav'), entry('evil.exe')]);
  assert.match(r.join(), /不允许的文件/);

  const t = validateEntries([entry('manifest.json'), entry('../prompt.wav')]);
  assert.match(t.join(), /可疑路径/);

  const abs = validateEntries([entry('manifest.json'), entry('/prompt.wav')]);
  assert.match(abs.join(), /可疑路径/);
});

test('validateEntries rejects folders, duplicates and missing files', () => {
  assert.match(validateEntries([{ name: 'sub', size: 0, isDir: true }]).join(), /文件夹/);
  assert.match(validateEntries([entry('manifest.json'), entry('prompt.wav'), entry('prompt.wav')]).join(), /重复/);
  assert.match(validateEntries([entry('prompt.wav')]).join(), /manifest\.json/);
  assert.match(validateEntries([entry('manifest.json')]).join(), /prompt\.wav/);
});

test('validateEntries enforces size caps', () => {
  const huge = validateEntries([
    entry('manifest.json'),
    entry('prompt.wav', LIMITS.promptBytes + 1),
  ]);
  assert.match(huge.join(), /参考音频超过/);
});

// ---------------------------------------------------------------------------
// wav parsing

test('parseWav reads a mono 24k file', () => {
  const w = parseWav(makeWav({ seconds: 0.5 }));
  assert.equal(w.ok, true);
  assert.equal(w.sampleRate, 24000);
  assert.equal(w.channels, 1);
  assert.equal(w.bits, 16);
  assert.ok(Math.abs(w.durationS - 0.5) < 0.01);
  assert.ok(w.rms > 0.3 && w.rms < 0.4);
  assert.equal(w.clipRatio, 0);
});

test('parseWav handles stereo frame counting', () => {
  const w = parseWav(makeWav({ seconds: 0.25, rate: 44100, channels: 2 }));
  assert.equal(w.ok, true);
  assert.equal(w.channels, 2);
  assert.ok(Math.abs(w.durationS - 0.25) < 0.01);
});

test('parseWav rejects malformed input', () => {
  assert.equal(parseWav(Buffer.alloc(10)).ok, false);
  assert.match(parseWav(Buffer.from('NOTRIFF....')).error, /WAV|不完整/);
  assert.match(parseWav(makeWav({ bits: 8 })).error, /16 位/);
  const truncated = makeWav({ seconds: 0.1 }).subarray(0, 44);
  assert.equal(parseWav(truncated).ok, false);
});

test('parseWav reports silence and clipping', () => {
  const silent = parseWav(makeWav({ amp: 0 }));
  assert.equal(silent.ok, true);
  assert.equal(silent.rms, 0);

  const loud = parseWav(makeWav({ amp: 1.5 }));
  assert.ok(loud.clipRatio > 0.5);
});

// ---------------------------------------------------------------------------
// text

test('normalizeText folds width, whitespace and case', () => {
  assert.equal(normalizeText('  Ｈｅｌｌｏ\u3000 World \n'), 'hello world');
  assert.equal(normalizeText(''), '');
});

// ---------------------------------------------------------------------------
// export staging

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cvvoice-${label}-`));
}

test('buildExportStaging writes a self-consistent package', () => {
  const voiceDir = tempDir('voice');
  const stageDir = tempDir('stage');
  const prompt = makeWav({ seconds: 3 });
  const sample = makeWav({ seconds: 3, amp: 0.4 });
  fs.writeFileSync(path.join(voiceDir, 'prompt.wav'), prompt);
  fs.writeFileSync(path.join(voiceDir, 'sample.wav'), sample);
  fs.writeFileSync(path.join(voiceDir, 'meta.json'), JSON.stringify({
    id: 'u_test', name: '讲述者', tags: ['男声', '沉稳'], hue: 120,
    prompt_text: '这是一段用于导出的测试台词。', duration: 3,
  }), 'utf8');

  const plan = buildExportStaging({ voiceDir, stageDir, appVersion: '9.9.9', createdAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(plan.manifest.schema, PACKAGE_SCHEMA);
  assert.equal(plan.manifest.audio.sha256, sha256(prompt));
  assert.equal(plan.manifest.audio.bytes, prompt.length);
  assert.equal(plan.manifest.sample.sha256, sha256(sample));
  assert.deepEqual(plan.files, ['manifest.json', 'prompt.wav', 'sample.wav', 'transcript.txt']);

  const reread = parseManifest(fs.readFileSync(path.join(stageDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(reread.errors, []);
  assert.equal(
    normalizeText(fs.readFileSync(path.join(stageDir, 'transcript.txt'), 'utf8')),
    normalizeText(plan.manifest.voice.prompt_text),
  );

  fs.rmSync(voiceDir, { recursive: true, force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
});

test('buildExportStaging omits sample when absent and rejects short audio', () => {
  const voiceDir = tempDir('voice2');
  const stageDir = tempDir('stage2');
  fs.writeFileSync(path.join(voiceDir, 'prompt.wav'), makeWav({ seconds: 3 }));
  fs.writeFileSync(path.join(voiceDir, 'meta.json'), JSON.stringify({
    name: '无样本', tags: [], prompt_text: '台词',
  }), 'utf8');
  const plan = buildExportStaging({ voiceDir, stageDir, appVersion: '0.0.1' });
  assert.deepEqual(plan.files, ['manifest.json', 'prompt.wav', 'transcript.txt']);
  assert.equal(plan.manifest.sample, undefined);

  fs.writeFileSync(path.join(voiceDir, 'prompt.wav'), makeWav({ seconds: 0.4 }));
  assert.throws(
    () => buildExportStaging({ voiceDir, stageDir, appVersion: '0.0.1' }),
    /时长不在/,
  );

  fs.rmSync(voiceDir, { recursive: true, force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
});

test('buildExportStaging clips overlong names and tags', () => {
  const voiceDir = tempDir('voice3');
  const stageDir = tempDir('stage3');
  fs.writeFileSync(path.join(voiceDir, 'prompt.wav'), makeWav({ seconds: 3 }));
  fs.writeFileSync(path.join(voiceDir, 'meta.json'), JSON.stringify({
    name: '名'.repeat(LIMITS.nameChars + 10),
    tags: ['标'.repeat(LIMITS.tagChars + 5), 'a', 'b', 'c', 'd'],
    prompt_text: '台词',
  }), 'utf8');
  const plan = buildExportStaging({ voiceDir, stageDir, appVersion: '0.0.1' });
  assert.equal(Array.from(plan.manifest.voice.name).length, LIMITS.nameChars);
  assert.equal(plan.manifest.voice.tags.length, LIMITS.tags);
  assert.equal(Array.from(plan.manifest.voice.tags[0]).length, LIMITS.tagChars);

  fs.rmSync(voiceDir, { recursive: true, force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// export -> zip -> inspect (uses the real bundled 7za)

function stageVoice() {
  const voiceDir = tempDir('int-voice');
  const stageDir = tempDir('int-stage');
  fs.writeFileSync(path.join(voiceDir, 'prompt.wav'), makeWav({ seconds: 3 }));
  fs.writeFileSync(path.join(voiceDir, 'meta.json'), JSON.stringify({
    name: '集成测试', tags: ['女声'], hue: 24, prompt_text: '这是集成测试的台词。',
  }), 'utf8');
  buildExportStaging({ voiceDir, stageDir, appVersion: '1.0.0' });
  return { voiceDir, stageDir };
}

function cleanup(...dirs) {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

test('zip roundtrip: exported package inspects clean', { skip: !hasSevenZip }, async () => {
  const { voiceDir, stageDir } = stageVoice();
  const work = tempDir('int-work');
  try {
    const archive = path.join(work, 'pkg.cvvoice');
    await createZip(SEVEN_ZIP, stageDir, archive, ['manifest.json', 'prompt.wav', 'transcript.txt']);
    const res = await inspectPackage({ archivePath: archive, sevenZip: SEVEN_ZIP, workDir: work });
    assert.equal(res.ok, true, JSON.stringify(res.report));
    assert.equal(res.manifest.voice.name, '集成测试');
    assert.equal(res.preview.durationS.toFixed(1), '3.0');
    assert.ok(fs.existsSync(res.promptPath));
    assert.ok(res.report.every((r) => r.status !== 'fail'));
  } finally {
    cleanup(voiceDir, stageDir, work);
  }
});

test('zip roundtrip: tampered audio is rejected by hash check', { skip: !hasSevenZip }, async () => {
  const { voiceDir, stageDir } = stageVoice();
  const work = tempDir('int-work2');
  try {
    const archive = path.join(work, 'pkg.cvvoice');
    fs.writeFileSync(path.join(stageDir, 'prompt.wav'), makeWav({ seconds: 3, freq: 440 }));
    await createZip(SEVEN_ZIP, stageDir, archive, ['manifest.json', 'prompt.wav', 'transcript.txt']);
    const res = await inspectPackage({ archivePath: archive, sevenZip: SEVEN_ZIP, workDir: work });
    assert.equal(res.ok, false);
    assert.match(res.report.map((r) => r.detail).join(), /校验失败/);
  } finally {
    cleanup(voiceDir, stageDir, work);
  }
});

test('zip roundtrip: extra entries are refused before extraction', { skip: !hasSevenZip }, async () => {
  const { voiceDir, stageDir } = stageVoice();
  const work = tempDir('int-work3');
  try {
    const archive = path.join(work, 'pkg.cvvoice');
    fs.writeFileSync(path.join(stageDir, 'payload.exe'), 'MZ');
    await createZip(SEVEN_ZIP, stageDir, archive, ['manifest.json', 'prompt.wav', 'transcript.txt', 'payload.exe']);
    const res = await inspectPackage({ archivePath: archive, sevenZip: SEVEN_ZIP, workDir: work });
    assert.equal(res.ok, false);
    assert.match(res.report.map((r) => r.detail).join(), /不允许的文件/);
  } finally {
    cleanup(voiceDir, stageDir, work);
  }
});
