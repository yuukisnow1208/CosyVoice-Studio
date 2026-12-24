import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEntry } from './_load.mjs';

globalThis.Audio = class { addEventListener() {} removeEventListener() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {}, studio: undefined };
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
globalThis.indexedDB = { open() { return { onupgradeneeded: null, onsuccess: null, onerror: null }; } };
globalThis.document = {
  addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector() { return null; },
};

const { useStudio, useProjectStore } = loadEntry(
  "export { useStudio } from './src/store.ts'; export { useProjectStore } from './src/projects/store.ts';",
);

const VOICE = {
  id: 'v1', name: '测试音色', tags: ['中文'], cat: 'hot', hue: 24, art: 'bars',
  duration: 6, favorite: false, source: 'preset', engine: 'cosyvoice',
  prompt_text: '测试文本', has_prompt_text: true,
};
const ENGINE = {
  id: 'cosyvoice', name: 'CosyVoice3', short: 'CosyVoice3', description: '', license: '',
  sample_rate: 24000, languages: ['zh'], variants: ['torch'], builtin: true, capabilities: {},
  installed: true, needs_env: false, missing: [], warnings: [], state: 'ready', error: '',
  variant: 'torch', paths: {},
};
const SNAPSHOT = {
  version: 1, kind: 'tts', engine: 'local', localEngine: 'cosyvoice', voiceId: 'v1',
  params: {
    speed: 1, topK: 25, flowSteps: 10, maxRatio: 20, minRatio: 2,
    sentMinLen: 18, sentencePause: 0.3, textFrontend: true, fixedSentenceSeed: true,
    lang: 'auto', seed: 42,
  },
  providerParams: {}, seed: 42, fixedSentenceSeed: true,
  expression: { chips: [], customInstruct: '' },
  appVersion: '0.11.0', adapterVersion: 'test', generatedAt: 1,
};

const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (fn()) return;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

const wsState = {
  behavior: null,
  requests: [],
  sockets: [],
  active: new Set(),
  maxActive: 0,
};

class FakeWebSocket {
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.binaryType = 'blob';
    this.closed = false;
    this.timers = [];
    wsState.sockets.push(this);
    setTimeout(() => { if (!this.closed) this.onopen?.({}); }, 0);
  }

  after(ms, fn) {
    const timer = setTimeout(() => {
      if (!this.closed) fn();
    }, ms);
    this.timers.push(timer);
  }

  send(raw) {
    if (this.closed) return;
    const req = JSON.parse(raw);
    wsState.requests.push(req);
    wsState.active.add(this);
    wsState.maxActive = Math.max(wsState.maxActive, wsState.active.size);
    wsState.behavior?.(req, this);
  }

  emit(data) {
    if (!this.closed) this.onmessage?.({ data });
  }

  sendJson(obj) {
    this.emit(JSON.stringify(obj));
  }

  sendAudio(samples) {
    const frame = Int16Array.from(samples);
    this.emit(frame.buffer.slice(0));
  }

  succeedAfter(ms) {
    this.after(1, () => this.sendJson({ type: 'start', sample_rate: 24000, sentences: 1, ignored_tags: [] }));
    this.after(Math.max(2, ms - 2), () => this.sendAudio([100, -100, 200]));
    this.after(ms, () => this.sendJson({
      type: 'done', first_ms: 10, total_ms: 20, duration: 0.001, rtf: 0.1, timeline: [],
    }));
  }

  failOffline() {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    wsState.active.delete(this);
    this.onerror?.({});
    this.onclose?.({});
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    wsState.active.delete(this);
    this.onclose?.({});
  }
}
globalThis.WebSocket = FakeWebSocket;

let db = new Map();

function installBridge(initialProject) {
  db = new Map([[initialProject.id, clone(initialProject)]]);
  window.studio = {
    app: { info: async () => ({ version: '0.11.0' }) },
    projects: {
      list: async () => ({ ok: true, projects: [] }),
      read: async (id) => ({ ok: true, project: clone(db.get(id)) }),
      save: async (id, project) => {
        db.set(id, clone(project));
        return { ok: true, project: clone(project) };
      },
      writeTake: async (projectId, segmentId, payload) => {
        const take = {
          id: payload.takeId,
          audioFile: `audio/${payload.takeId}.wav`,
          audioHash: `hash-${payload.takeId}`,
          durationMs: 100,
          sampleRate: 24000,
          timeline: payload.timeline || [],
          sourceHash: payload.sourceHash,
          ignoredTags: payload.ignoredTags || [],
          snapshot: payload.snapshot,
          createdAt: Date.now(),
        };
        return { ok: true, take };
      },
      layout: async () => ({ ok: true, layout: null }),
    },
  };
}

function makeSegment(id, over = {}) {
  return {
    id, text: id, locked: false, pauseBeforeMs: 0, pauseAfterMs: 0,
    activeTakeId: '', takes: [], state: 'idle', stateMessage: '', ...over,
  };
}

function makeTake(id) {
  return {
    id, audioFile: `audio/${id}.wav`, audioHash: `hash-${id}`, durationMs: 100,
    sampleRate: 24000, timeline: [], sourceHash: `source-${id}`, ignoredTags: [],
    snapshot: clone(SNAPSHOT), createdAt: 1,
  };
}

function makeProject(segments) {
  return {
    schemaVersion: 1, id: 'p_queue', title: '队列测试', createdAt: 1, updatedAt: 1,
    outputSampleRate: 24000, defaultSnapshot: clone(SNAPSHOT),
    chapters: [{ id: 'ch_1', title: '第一章', order: 0, segments }],
  };
}

function resetState() {
  wsState.behavior = null;
  wsState.requests = [];
  wsState.sockets = [];
  wsState.active = new Set();
  wsState.maxActive = 0;
  useStudio.setState({
    engine: 'local', localEngine: 'cosyvoice', voices: [VOICE], currentVoiceId: 'v1',
    localEngines: [ENGINE], localParams: { cosyvoice: {} }, serverOnline: true,
    cloud: null, cloudCatalogs: {}, inferEngine: 'torch', trainingAssetActive: {},
    health: { status: 'ok', model: 'llm.pt', loaded: true },
  });
  useProjectStore.setState({
    project: null, selectedSegmentId: '', summaries: [], layout: null,
    notice: '', error: '', appVersion: '0.11.0',
    queue: {
      active: false, stopRequested: false, currentSegmentId: null,
      pendingIds: [], total: 0, done: 0, failed: 0, skipped: 0, lastMessage: '',
    },
  });
}

async function startProject(project) {
  installBridge(project);
  await useProjectStore.getState().openProject(project.id);
  assert.equal(useProjectStore.getState().project?.id, project.id);
}

const segmentsOf = () => useProjectStore.getState().project.chapters.flatMap((ch) => ch.segments);

test('serial queue skips locked, continues after failures and keeps old takes', async () => {
  resetState();
  const oldTake = makeTake('t_old');
  await startProject(makeProject([
    makeSegment('锁定', { locked: true, activeTakeId: 't_old', takes: [oldTake] }),
    makeSegment('失败'),
    makeSegment('成功一'),
    makeSegment('成功二'),
  ]));
  wsState.behavior = (req, ws) => {
    if (req.text === '失败') {
      ws.after(4, () => ws.sendJson({ type: 'error', message: '模型没有返回音频' }));
      return;
    }
    ws.succeedAfter(6);
  };

  await useProjectStore.getState().generateAllUnlocked();

  assert.deepEqual(wsState.requests.map((r) => r.text), ['失败', '成功一', '成功二']);
  assert.equal(wsState.maxActive, 1, 'local queue must stay serial');
  const byText = Object.fromEntries(segmentsOf().map((sg) => [sg.text, sg]));
  assert.equal(byText['锁定'].locked, true);
  assert.equal(byText['锁定'].takes.length, 1);
  assert.equal(byText['锁定'].takes[0].id, 't_old');
  assert.equal(byText['失败'].state, 'failed');
  assert.equal(byText['失败'].stateMessage, '模型没有返回音频');
  assert.equal(byText['失败'].takes.length, 0);
  for (const text of ['成功一', '成功二']) {
    assert.equal(byText[text].state, 'idle');
    assert.equal(byText[text].takes.length, 1);
    assert.equal(byText[text].activeTakeId, byText[text].takes[0].id);
  }
  const queue = useProjectStore.getState().queue;
  assert.equal(queue.active, false);
  assert.equal(queue.total, 3);
  assert.equal(queue.done, 2);
  assert.equal(queue.failed, 1);
  assert.equal(queue.skipped, 0);
  assert.equal(queue.lastMessage, '生成结束：成功 2，失败 1');
  assert.equal(useProjectStore.getState().notice, '生成结束：成功 2，失败 1');
  const persisted = db.get('p_queue');
  assert.equal(persisted.chapters[0].segments[2].state, 'idle');
  assert.equal(persisted.chapters[0].segments[2].takes.length, 1);

  // Regenerating adds a take instead of overwriting; the active reference can switch back.
  const firstTakeId = byText['成功一'].takes[0].id;
  wsState.requests = [];
  wsState.behavior = (req, ws) => ws.succeedAfter(6);
  await useProjectStore.getState().generateSegment('成功一');
  const regenerated = segmentsOf().find((sg) => sg.text === '成功一');
  assert.equal(regenerated.takes.length, 2);
  assert.equal(regenerated.takes[0].id, firstTakeId);
  assert.equal(regenerated.activeTakeId, regenerated.takes[1].id);
  useProjectStore.getState().setActiveTake(regenerated.id, firstTakeId);
  const switched = segmentsOf().find((sg) => sg.text === '成功一');
  assert.equal(switched.activeTakeId, firstTakeId);
  assert.equal(switched.takes.length, 2);
  await useProjectStore.getState().closeProject();
});

test('offline interruption leaves unstarted segments idle and continueUnfinished resumes them', async () => {
  resetState();
  const existing = makeTake('t_existing');
  await startProject(makeProject([
    makeSegment('sg1', { activeTakeId: existing.id, takes: [existing] }),
    makeSegment('sg2'),
    makeSegment('sg3'),
    makeSegment('sg4'),
  ]));
  wsState.behavior = (req, ws) => {
    if (req.text === 'sg3') {
      ws.after(4, () => ws.failOffline());
      return;
    }
    ws.succeedAfter(6);
  };

  await useProjectStore.getState().generateFromSegment('sg2');

  assert.deepEqual(wsState.requests.map((r) => r.text), ['sg2', 'sg3']);
  let byText = Object.fromEntries(segmentsOf().map((sg) => [sg.text, sg]));
  assert.equal(byText.sg1.state, 'idle');
  assert.equal(byText.sg1.takes.length, 1);
  assert.equal(byText.sg1.activeTakeId, 't_existing');
  assert.equal(byText.sg2.state, 'idle');
  assert.equal(byText.sg2.takes.length, 1);
  assert.equal(byText.sg3.state, 'interrupted');
  assert.equal(byText.sg3.stateMessage, '推理服务中断');
  assert.equal(byText.sg3.takes.length, 0);
  assert.equal(byText.sg4.state, 'idle');
  assert.equal(byText.sg4.takes.length, 0);
  let queue = useProjectStore.getState().queue;
  assert.equal(queue.active, false);
  assert.equal(queue.lastMessage, '服务中断：成功 1，失败 0');
  assert.equal(db.get('p_queue').chapters[0].segments[2].state, 'interrupted');
  assert.equal(db.get('p_queue').chapters[0].segments[3].state, 'idle');

  wsState.requests = [];
  wsState.behavior = (req, ws) => ws.succeedAfter(6);
  await useProjectStore.getState().continueUnfinished();

  assert.deepEqual(wsState.requests.map((r) => r.text), ['sg3', 'sg4']);
  byText = Object.fromEntries(segmentsOf().map((sg) => [sg.text, sg]));
  assert.equal(byText.sg1.takes.length, 1);
  assert.equal(byText.sg2.takes.length, 1);
  for (const id of ['sg3', 'sg4']) {
    assert.equal(byText[id].state, 'idle');
    assert.equal(byText[id].takes.length, 1);
  }
  queue = useProjectStore.getState().queue;
  assert.equal(queue.lastMessage, '生成结束：成功 2，失败 0');
  await useProjectStore.getState().closeProject();
});

test('stop interrupts the current segment and keeps unstarted ones idle', async () => {
  resetState();
  await startProject(makeProject([
    makeSegment('s1'),
    makeSegment('s2'),
    makeSegment('s3'),
  ]));
  wsState.behavior = (req, ws) => ws.succeedAfter(500);

  const run = useProjectStore.getState().generateAllUnlocked();
  await waitFor(() => wsState.requests.length === 1);
  useProjectStore.getState().stopQueue();
  await run;

  assert.deepEqual(wsState.requests.map((r) => r.text), ['s1']);
  let byText = Object.fromEntries(segmentsOf().map((sg) => [sg.text, sg]));
  assert.equal(byText.s1.state, 'interrupted');
  assert.equal(byText.s1.stateMessage, '已停止');
  assert.equal(byText.s1.takes.length, 0);
  for (const id of ['s2', 's3']) {
    assert.equal(byText[id].state, 'idle');
    assert.equal(byText[id].stateMessage, '');
    assert.equal(byText[id].takes.length, 0);
  }
  let queue = useProjectStore.getState().queue;
  assert.equal(queue.active, false);
  assert.equal(queue.stopRequested, false);
  assert.equal(queue.lastMessage, '已停止：成功 0，失败 0');
  assert.equal(db.get('p_queue').chapters[0].segments[0].state, 'interrupted');

  wsState.requests = [];
  wsState.behavior = (req, ws) => ws.succeedAfter(6);
  await useProjectStore.getState().continueUnfinished();
  assert.deepEqual(wsState.requests.map((r) => r.text), ['s1', 's2', 's3']);
  byText = Object.fromEntries(segmentsOf().map((sg) => [sg.text, sg]));
  for (const id of ['s1', 's2', 's3']) {
    assert.equal(byText[id].state, 'idle');
    assert.equal(byText[id].takes.length, 1);
  }
  queue = useProjectStore.getState().queue;
  assert.equal(queue.lastMessage, '生成结束：成功 3，失败 0');
  await useProjectStore.getState().closeProject();
});

test('multi-chapter batch over 30 segments completes with one take each and leaves locked segments alone', async () => {
  resetState();
  const lockedTake = makeTake('t_locked');
  const chapters = [1, 2, 3].map((ci) => ({
    id: `ch_${ci}`,
    title: `第 ${ci} 章`,
    order: ci - 1,
    segments: Array.from({ length: 12 }, (_, si) => {
      const id = `sg_${ci}_${si + 1}`;
      const locked = ci === 2 && si === 0;
      return makeSegment(id, locked
        ? { locked: true, activeTakeId: lockedTake.id, takes: [lockedTake] }
        : {});
    }),
  }));
  const project = {
    schemaVersion: 1, id: 'p_queue', title: '长项目', createdAt: 1, updatedAt: 1,
    outputSampleRate: 24000, defaultSnapshot: clone(SNAPSHOT), chapters,
  };
  await startProject(project);
  wsState.behavior = (req, ws) => ws.succeedAfter(4);

  await useProjectStore.getState().generateAllUnlocked();

  assert.equal(wsState.requests.length, 35);
  assert.equal(wsState.requests.some((r) => r.text === 'sg_2_1'), false);
  assert.equal(wsState.maxActive, 1);
  const all = segmentsOf();
  assert.equal(all.length, 36);
  const locked = all.find((sg) => sg.id === 'sg_2_1');
  assert.equal(locked.takes.length, 1);
  assert.equal(locked.takes[0].id, 't_locked');
  for (const sg of all.filter((s) => s.id !== 'sg_2_1')) {
    assert.equal(sg.state, 'idle');
    assert.equal(sg.takes.length, 1);
    assert.equal(sg.activeTakeId, sg.takes[0].id);
  }
  const queue = useProjectStore.getState().queue;
  assert.equal(queue.total, 35);
  assert.equal(queue.done, 35);
  assert.equal(queue.failed, 0);
  assert.equal(queue.lastMessage, '生成结束：成功 35，失败 0');
  assert.equal(db.get('p_queue').chapters.reduce((n, ch) => n + ch.segments.length, 0), 36);
  await useProjectStore.getState().closeProject();
});
