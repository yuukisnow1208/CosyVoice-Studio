import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load, ROOT } from './_load.mjs';

const model = load('electron/projectModel.ts');
const storeMod = load('electron/projectStore.ts');
const exportMod = load('electron/projectExport.ts');
const pkg = load('electron/voicePackage.ts');

const SEVEN = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');

function tmpRoot(prefix = 'cosy-proj-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeWav(frames, rate, value = 1200) {
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i += 1) data.writeInt16LE(value, i * 2);
  const buf = Buffer.alloc(44 + data.length);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + data.length, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(data.length, 40);
  data.copy(buf, 44);
  return buf;
}

function snapshot(over = {}) {
  return {
    version: 1,
    kind: 'tts',
    engine: 'local',
    localEngine: 'cosyvoice',
    voiceId: 'v_demo',
    reference: { voiceId: 'v_demo', promptSha256: 'abc', promptText: '你好', duration: 2, promptLang: 'zh' },
    params: { speed: 1, top_k: 25 },
    providerParams: {},
    seed: 42,
    fixedSentenceSeed: true,
    text: { originalHash: 'h1', normalizedHash: 'h1', ignoredTags: [] },
    expression: { chips: [], customInstruct: '' },
    appVersion: '0.11.0',
    adapterVersion: 'test',
    generatedAt: 123,
    ...over,
  };
}

function baseProject(store, title = '测试项目') {
  return store.create({ title, defaultSnapshot: snapshot(), outputSampleRate: 24000 });
}

function addChapter(project, chapterId, title, segments) {
  return {
    ...project,
    chapters: [...project.chapters, {
      id: chapterId,
      title,
      order: project.chapters.length,
      segments,
    }],
  };
}

function seg(id, text, over = {}) {
  return {
    id,
    text,
    locked: false,
    pauseBeforeMs: 0,
    pauseAfterMs: 0,
    activeTakeId: '',
    takes: [],
    state: 'idle',
    stateMessage: '',
    ...over,
  };
}

test('project schema migration backs up the old file before rewriting', async () => {
  const root = tmpRoot();
  const dir = path.join(root, 'p_legacy');
  fs.mkdirSync(dir, { recursive: true });
  const v0 = {
    schemaVersion: 0,
    id: 'p_legacy',
    title: '旧项目',
    createdAt: 1000,
    updatedAt: 2000,
    chapters: [{
      title: '第一章',
      segments: [{ text: '旧片段', takes: [{ id: 't_old', audioFile: 'audio/t_old.wav', durationMs: 100, sampleRate: 24000, snapshot: snapshot() }] }],
    }],
  };
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(v0), 'utf8');
  const store = new storeMod.ProjectStore({ root, now: () => 3000 });
  const project = await store.read('p_legacy');
  assert.equal(project.schemaVersion, 1);
  assert.equal(project.outputSampleRate, 24000);
  assert.match(project.chapters[0].id, /^ch_/);
  assert.match(project.chapters[0].segments[0].id, /^sg_/);
  assert.equal(project.chapters[0].segments[0].activeTakeId, 't_old');
  assert.equal(project.chapters[0].segments[0].takes[0].audioFile, 'audio/t_old.wav');
  const backup = path.join(dir, 'backup', 'project.v0.json');
  assert.equal(fs.existsSync(backup), true);
  assert.equal(JSON.parse(fs.readFileSync(backup, 'utf8')).schemaVersion, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  assert.equal(saved.schemaVersion, 1);
});

test('project paths and IDs stay inside the project directory', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  const project = await baseProject(store);
  await assert.rejects(() => store.read('../escape'), /无效的项目 ID/);
  await assert.rejects(() => store.readAudio(project.id, '../x'), /无效的 take ID/);
  const bad = addChapter(project, 'ch_1', 'C1', [seg('sg_1', 'a', {
    takes: [{
      id: 't_1', audioFile: '../evil.wav', audioHash: '', durationMs: 1, sampleRate: 24000,
      timeline: [], sourceHash: 'x', ignoredTags: [], snapshot: snapshot(), createdAt: 1,
    }],
    activeTakeId: 't_1',
  })]);
  await assert.rejects(() => store.save(project.id, bad), /音频路径无效/);
  // A traversal attempt in an id is rejected before touching the filesystem.
  await assert.rejects(() => store.writeTake(project.id, 'sg/../x', {
    takeId: 't_1', audio: makeWav(100, 24000), snapshot: snapshot(),
  }), /无效的片段 ID/);
  // Atomic write leaves no temp files behind.
  const files = fs.readdirSync(path.join(root, project.id));
  assert.equal(files.some((f) => f.includes('.tmp-')), false);
});

test('take writes are atomic, keep old takes and strip secrets from snapshots', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  let project = await baseProject(store);
  project = addChapter(project, 'ch_1', '第一章', [seg('sg_1', '第一句'), seg('sg_2', '锁定句', { locked: true })]);
  project = await store.save(project.id, project);

  const secretSnap = snapshot({
    params: { speed: 1, apiKey: 'should-not-save', nested: { token: 'nope', keep: 1 } },
    cloud: { apiKey: 'secret', modelId: 'm' },
  });
  const wav1 = makeWav(2400, 24000, 1000);
  const r1 = await store.writeTake(project.id, 'sg_1', {
    takeId: 't_1', audio: wav1, sourceHash: 'hash1', snapshot: secretSnap,
    timeline: [{ index: 0, text: '第一句', start: 0, end: 0.1 }],
  });
  assert.equal(r1.take.sampleRate, 24000);
  assert.equal(r1.take.durationMs, 100);
  assert.equal(r1.take.audioFile, 'audio/t_1.wav');
  assert.equal(r1.take.audioHash.length, 64);
  assert.equal(r1.project.chapters[0].segments[0].activeTakeId, 't_1');
  const savedText = fs.readFileSync(path.join(root, project.id, 'project.json'), 'utf8');
  assert.equal(/should-not-save|nope|"secret"/.test(savedText), false);
  assert.equal(r1.take.snapshot.params.nested.keep, 1);

  const wav2 = makeWav(4800, 24000, 2000);
  const r2 = await store.writeTake(project.id, 'sg_1', {
    takeId: 't_2', audio: wav2, sourceHash: 'hash2', snapshot: snapshot({ seed: 7 }),
  });
  const sg1 = r2.project.chapters[0].segments[0];
  assert.equal(sg1.takes.length, 2);
  assert.equal(sg1.takes[0].id, 't_1');
  assert.equal(sg1.activeTakeId, 't_2');
  // Switching active take only changes the reference.
  const switched = {
    ...r2.project,
    chapters: r2.project.chapters.map((ch) => ({
      ...ch,
      segments: ch.segments.map((s) => (s.id === 'sg_1' ? { ...s, activeTakeId: 't_1' } : s)),
    })),
  };
  const saved = await store.save(project.id, switched);
  assert.equal(saved.chapters[0].segments[0].activeTakeId, 't_1');
  assert.equal(saved.chapters[0].segments[0].takes.length, 2);

  await assert.rejects(() => store.writeTake(project.id, 'sg_2', {
    takeId: 't_3', audio: makeWav(100, 24000), snapshot: snapshot(),
  }), /已锁定/);
  await assert.rejects(() => store.writeTake(project.id, 'sg_1', {
    takeId: 't_1', audio: makeWav(100, 24000), snapshot: snapshot(),
  }), /take ID 重复/);
  await assert.rejects(() => store.writeTake(project.id, 'sg_1', {
    takeId: 't_4', audio: Buffer.from('not a wav'), snapshot: snapshot(),
  }), /WAV/);

  const audio = await store.readAudio(project.id, 't_1');
  assert.deepEqual(Buffer.from(audio), wav1);
  // Corrupting the file on disk makes playback fail closed.
  fs.writeFileSync(path.join(root, project.id, 'audio', 't_1.wav'), makeWav(2400, 24000, 999));
  assert.equal(await store.readAudio(project.id, 't_1'), null);
});

test('interrupted segments recover without touching completed takes', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  let project = await baseProject(store);
  project = addChapter(project, 'ch_1', 'C1', [
    seg('sg_done', 'done', { activeTakeId: 't_done', state: 'idle', takes: [{
      id: 't_done', audioFile: 'audio/t_done.wav', audioHash: 'a'.repeat(64), durationMs: 10, sampleRate: 24000,
      timeline: [], sourceHash: 'h', ignoredTags: [], snapshot: snapshot(), createdAt: 1,
    }] }),
    seg('sg_run', 'running', { state: 'generating', stateMessage: '生成中' }),
    seg('sg_wait', 'waiting', { state: 'queued' }),
    seg('sg_later', 'later', { state: 'idle' }),
  ]);
  project = await store.save(project.id, project);
  // Simulate an abrupt exit with queued/generating state persisted.
  const changed = store.markRunningInterrupted();
  assert.equal(changed, 1);
  const after = await store.read(project.id);
  const byId = Object.fromEntries(after.chapters[0].segments.map((s) => [s.id, s]));
  assert.equal(byId.sg_run.state, 'interrupted');
  assert.equal(byId.sg_wait.state, 'interrupted');
  assert.equal(byId.sg_done.state, 'idle');
  assert.equal(byId.sg_done.takes.length, 1);
  assert.equal(byId.sg_later.state, 'idle');
  assert.equal(byId.sg_later.takes.length, 0);
  // A second pass is a no-op.
  assert.equal(store.markRunningInterrupted(), 0);
});

test('delete protection requires the exact title and moves to trash', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  const project = await baseProject(store, '保留项目');
  await assert.rejects(() => store.delete(project.id, '保留'), /名称不匹配/);
  assert.equal(fs.existsSync(path.join(root, project.id)), true);
  const res = await store.delete(project.id, '保留项目');
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(path.join(root, project.id)), false);
  const trash = path.join(root, '.trash', res.trashName);
  assert.equal(fs.existsSync(path.join(trash, 'project.json')), true);
  await assert.rejects(() => store.read(project.id), /不存在/);
});

test('source hash tracks text, parameters, voice/reference and requested seed', () => {
  const baseSnap = snapshot();
  const h0 = model.projectSourceHash({ text: '你好', snapshot: baseSnap, requestedSeed: 42 });
  assert.equal(h0, model.projectSourceHash({ text: '你好', snapshot: snapshot({ generatedAt: 999, appVersion: 'x' }), requestedSeed: 42 }));
  assert.notEqual(h0, model.projectSourceHash({ text: '你好！', snapshot: baseSnap, requestedSeed: 42 }));
  assert.notEqual(h0, model.projectSourceHash({ text: '你好', snapshot: snapshot({ params: { speed: 1.2, top_k: 25 } }), requestedSeed: 42 }));
  assert.notEqual(h0, model.projectSourceHash({ text: '你好', snapshot: snapshot({ voiceId: 'v_other' }), requestedSeed: 42 }));
  assert.notEqual(h0, model.projectSourceHash({
    text: '你好',
    snapshot: snapshot({ reference: { voiceId: 'v_demo', promptSha256: 'zzz', promptText: '你好', duration: 2, promptLang: 'zh' } }),
    requestedSeed: 42,
  }));
  assert.notEqual(h0, model.projectSourceHash({ text: '你好', snapshot: baseSnap, requestedSeed: 43 }));
  assert.equal(model.isTakeStale({ sourceHash: h0 }, h0), false);
  assert.equal(model.isTakeStale({ sourceHash: h0 }, 'changed'), true);
});

test('wav export unifies sample rates, applies pauses and aligns subtitles', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  let project = await baseProject(store);
  project = addChapter(project, 'ch_1', 'C1', [
    seg('sg_1', '第一段', { pauseBeforeMs: 100, pauseAfterMs: 200 }),
    seg('sg_2', '第二段'),
  ]);
  project = await store.save(project.id, project);
  await store.writeTake(project.id, 'sg_1', {
    takeId: 't_1', audio: makeWav(24000, 24000, 1000), sourceHash: 'h1', snapshot: snapshot(),
  });
  await store.writeTake(project.id, 'sg_2', {
    takeId: 't_2', audio: makeWav(48000, 48000, -1000), sourceHash: 'h2', snapshot: snapshot(),
  });
  const loaded = await store.read(project.id);
  const dir = store.resolveProjectPath(project.id);
  const layout = exportMod.computeProjectLayout(loaded, dir);
  assert.equal(layout.outputSampleRate, 24000);
  assert.equal(layout.subtitleLevel, 'segment');
  assert.equal(layout.hasAlignment, false);
  assert.deepEqual(layout.resampledTakes, [{ takeId: 't_2', from: 48000, to: 24000 }]);
  assert.equal(layout.segments.length, 2);
  assert.equal(layout.segments[0].audioStartMs, 100);
  assert.equal(layout.segments[0].audioEndMs, 1100);
  assert.equal(layout.segments[1].audioStartMs, 1300);
  assert.equal(layout.segments[1].audioEndMs, 2300);
  assert.equal(layout.totalSamples, 55200);
  assert.equal(layout.totalMs, 2300);

  const outWav = path.join(root, 'out.wav');
  const res = exportMod.exportProjectWav(loaded, dir, outWav);
  assert.equal(res.layout.totalSamples, 55200);
  const buf = fs.readFileSync(outWav);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.readUInt32LE(24), 24000);
  assert.equal(buf.readUInt32LE(40), 55200 * 2);
  assert.equal(buf.length, 44 + 55200 * 2);
  assert.equal(buf.readInt16LE(44 + 100), 0); // first 100ms is silence
  assert.equal(buf.readInt16LE(44 + 2400 * 2), 1000); // segment 1 starts after 100ms
  assert.equal(buf.readInt16LE(44 + (2400 + 24000 + 10) * 2), 0); // 200ms pause after segment 1
  assert.equal(buf.readInt16LE(44 + (2400 + 24000 + 4800) * 2), -1000); // resampled segment 2

  const srtPath = path.join(root, 'out.srt');
  exportMod.exportProjectSubtitles(loaded, dir, srtPath, 'srt');
  const srt = fs.readFileSync(srtPath, 'utf8');
  assert.match(srt, /1\n00:00:00,100 --> 00:00:01,100\n第一段/);
  assert.match(srt, /2\n00:00:01,300 --> 00:00:02,300\n第二段/);
  const vttPath = path.join(root, 'out.vtt');
  exportMod.exportProjectSubtitles(loaded, dir, vttPath, 'vtt');
  const vtt = fs.readFileSync(vttPath, 'utf8');
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:00\.100 --> 00:00:01\.100/);
});

test('sentence level subtitles are used only when real alignment exists', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  let project = await baseProject(store);
  project = addChapter(project, 'ch_1', 'C1', [seg('sg_1', '甲。乙。', { pauseBeforeMs: 50 })]);
  project = await store.save(project.id, project);
  await store.writeTake(project.id, 'sg_1', {
    takeId: 't_1',
    audio: makeWav(24000, 24000, 500),
    sourceHash: 'h1',
    snapshot: snapshot(),
    timeline: [
      { index: 0, text: '甲。', start: 0.0, end: 0.4 },
      { index: 1, text: '乙。', start: 0.4, end: 1.0 },
    ],
  });
  const loaded = await store.read(project.id);
  const dir = store.resolveProjectPath(project.id);
  const layout = exportMod.computeProjectLayout(loaded, dir);
  assert.equal(layout.subtitleLevel, 'sentence');
  const cues = exportMod.buildSubtitleCues(loaded, layout);
  assert.deepEqual(cues, [
    { startMs: 50, endMs: 450, text: '甲。' },
    { startMs: 450, endMs: 1050, text: '乙。' },
  ]);
  const srt = path.join(root, 's.srt');
  exportMod.exportProjectSubtitles(loaded, dir, srt, 'srt');
  const text = fs.readFileSync(srt, 'utf8');
  assert.match(text, /00:00:00,050 --> 00:00:00,450\n甲。/);
  assert.match(text, /00:00:00,450 --> 00:00:01,050\n乙。/);
});

test('project package exports and imports audio, snapshots and checksums', async () => {
  const root = tmpRoot();
  const store = new storeMod.ProjectStore({ root });
  let project = await baseProject(store, '可迁移项目');
  project = addChapter(project, 'ch_1', '第一章', [seg('sg_1', '第一句'), seg('sg_2', '第二句')]);
  project = await store.save(project.id, project);
  const wav1 = makeWav(2400, 24000, 111);
  const wav2 = makeWav(4800, 24000, 222);
  await store.writeTake(project.id, 'sg_1', { takeId: 't_1', audio: wav1, sourceHash: 'h1', snapshot: snapshot(), timeline: [{ index: 0, text: '第一句', start: 0, end: 0.1 }] });
  await store.writeTake(project.id, 'sg_2', { takeId: 't_2', audio: wav2, sourceHash: 'h2', snapshot: snapshot({ seed: 9 }) });
  const loaded = await store.read(project.id);
  const archive = path.join(root, 'project.cvproj');
  const exported = await exportMod.exportProjectPackage({
    project: loaded,
    projectDir: store.resolveProjectPath(project.id),
    destPath: archive,
    sevenZip: SEVEN,
    appVersion: '0.11.0',
  });
  assert.equal(exported.manifest.schema, 'cosyvoice.project-package/1');
  assert.equal(exported.manifest.files.length, 3);
  assert.equal(fs.existsSync(archive), true);

  const cleanRoot = tmpRoot('cosy-clean-');
  const cleanStore = new storeMod.ProjectStore({ root: cleanRoot });
  const imported = await exportMod.importProjectPackage({
    archivePath: archive,
    projectsRoot: cleanRoot,
    sevenZip: SEVEN,
  });
  assert.equal(imported.project.title, '可迁移项目');
  assert.equal(imported.project.chapters[0].segments.length, 2);
  assert.equal(imported.project.chapters[0].segments[0].takes[0].snapshot.seed, 42);
  assert.equal(imported.project.chapters[0].segments[1].takes[0].snapshot.seed, 9);
  assert.deepEqual(Buffer.from(await cleanStore.readAudio(imported.project.id, 't_1')), wav1);
  assert.deepEqual(Buffer.from(await cleanStore.readAudio(imported.project.id, 't_2')), wav2);
  await assert.rejects(() => exportMod.importProjectPackage({
    archivePath: archive,
    projectsRoot: cleanRoot,
    sevenZip: SEVEN,
  }), /已存在/);

  // Path traversal and duplicate names are rejected at the archive gate.
  const badEntries = [
    { name: 'manifest.json', size: 1, isDir: false },
    { name: 'project.json', size: 1, isDir: false },
    { name: '../evil.wav', size: 1, isDir: false },
  ];
  assert.match(exportMod.validateProjectPackageEntries(badEntries).join('|'), /可疑路径/);
  const dupEntries = [
    { name: 'manifest.json', size: 1, isDir: false },
    { name: 'project.json', size: 1, isDir: false },
    { name: 'audio/t_1.wav', size: 1, isDir: false },
    { name: 'audio/t_1.wav', size: 1, isDir: false },
  ];
  assert.match(exportMod.validateProjectPackageEntries(dupEntries).join('|'), /重复文件/);
});

test('package import rejects duplicate project IDs inside the manifest', async () => {
  const root = tmpRoot();
  const stage = path.join(root, 'stage');
  fs.mkdirSync(path.join(stage, 'audio'), { recursive: true });
  const badProject = {
    schemaVersion: 1,
    id: 'p_dup',
    title: 'Duplicate',
    createdAt: 1,
    updatedAt: 1,
    outputSampleRate: 24000,
    defaultSnapshot: {},
    chapters: [{
      id: 'ch_1', title: 'C', order: 0,
      segments: [
        { id: 'sg_dup', text: 'a', locked: false, pauseBeforeMs: 0, pauseAfterMs: 0, activeTakeId: '', takes: [] },
        { id: 'sg_dup', text: 'b', locked: false, pauseBeforeMs: 0, pauseAfterMs: 0, activeTakeId: '', takes: [] },
      ],
    }],
  };
  const projectText = JSON.stringify(badProject);
  fs.writeFileSync(path.join(stage, 'project.json'), projectText, 'utf8');
  const manifest = {
    schema: 'cosyvoice.project-package/1',
    createdAt: new Date().toISOString(),
    project: { id: 'p_dup', title: 'Duplicate', schemaVersion: 1 },
    files: [{ path: 'project.json', bytes: Buffer.byteLength(projectText), sha256: pkg.sha256(Buffer.from(projectText)) }],
  };
  fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  const archive = path.join(root, 'dup.cvproj');
  await pkg.createZip(SEVEN, stage, archive, ['manifest.json', 'project.json']);
  const projectsRoot = path.join(root, 'projects');
  await assert.rejects(() => exportMod.importProjectPackage({
    archivePath: archive,
    projectsRoot,
    sevenZip: SEVEN,
  }), /重复的片段 ID/);
  assert.equal(fs.existsSync(path.join(projectsRoot, 'p_dup')), false);
});
