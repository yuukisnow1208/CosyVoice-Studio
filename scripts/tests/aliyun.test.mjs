// Tests for electron/cloud/aliyun.ts: Alibaba Bailian Qwen-Audio-TTS WebSocket client.
// Runs a real `ws` WebSocketServer on an ephemeral port; the client under test is
// bundled by _load.mjs with `ws` external, so it talks to the same server.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { load } from './_load.mjs';

const { aliWsUrl, buildRunTask, splitAliChunks, aliSynthesize, aliTest } =
  load('electron/cloud/aliyun.ts');

const AUTH_MESSAGE = '百炼 API Key 无效，或与所选地域不匹配';
const NETWORK_MESSAGE = '与百炼的连接意外断开';
const IDLE_MESSAGE = '百炼长时间没有返回数据，请稍后再试';

// ---------------------------------------------------------------- helpers

function baseParams(over = {}) {
  return {
    model: 'qwen-audio-3.1-tts-flash',
    voice: 'longanhuan_v3.1',
    sampleRate: 24000,
    rate: 1,
    pitch: 1,
    volume: 50,
    instruction: '',
    seed: null,
    languageHint: '',
    ssml: false,
    markdownFilter: false,
    pronunciation: [],
    replace: [],
    ...over,
  };
}

function nullSink() {
  return { start() {}, chunk() {}, progress() {} };
}

async function rejection(promise) {
  let err;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'expected the promise to reject');
  return err;
}

// Ordered message queue over one server-side socket.
function makeInbox(ws) {
  const items = [];
  const waiters = [];
  ws.on('message', (data, isBinary) => {
    const item = isBinary ? { binary: Buffer.from(data) } : { json: JSON.parse(data.toString()) };
    const waiter = waiters.shift();
    if (waiter) waiter(item);
    else items.push(item);
  });
  return { next: () => (items.length ? Promise.resolve(items.shift()) : new Promise((r) => waiters.push(r))) };
}

async function startServer(onConnection) {
  const wss = new WebSocketServer({ port: 0 });
  wss.on('connection', (ws) => onConnection(ws, wss));
  await once(wss, 'listening');
  const { port } = wss.address();
  return {
    url: `ws://127.0.0.1:${port}/api-ws/v1/inference`,
    async close() {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {}
      }
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}

/** A raw HTTP upgrade responder: rejects the handshake with `status` and a JSON body. */
function startHandshakeStub(status, body) {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.on('upgrade', (_req, socket) => {
      const payload = Buffer.from(body);
      socket.write(
        `HTTP/1.1 ${status} Handshake\r\n` +
          `Content-Type: application/json\r\n` +
          `Content-Length: ${payload.length}\r\n` +
          `Connection: close\r\n\r\n`,
      );
      socket.end(payload);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `ws://127.0.0.1:${server.address().port}/api-ws/v1/inference`,
        close: () =>
          new Promise((done) => {
            server.close(done);
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function taskStarted(taskId, uuid) {
  return JSON.stringify({
    header: { task_id: taskId, task_uuid: uuid, event: 'task-started' },
    payload: {},
  });
}

function taskFinished(taskId) {
  return JSON.stringify({ header: { task_id: taskId, event: 'task-finished' }, payload: {} });
}

function consume(ws, handler) {
  const box = makeInbox(ws);
  (async () => {
    for (;;) {
      const item = await box.next();
      if (item.json) await handler(item.json, ws);
    }
  })().catch(() => {});
  return box;
}

// ---------------------------------------------------------------- URL resolution

test('aliWsUrl resolution', () => {
  const saved = process.env.COSYVOICE_DASHSCOPE_WS;
  try {
    process.env.COSYVOICE_DASHSCOPE_WS = 'ws://127.0.0.1:9999/custom-inference';
    assert.equal(
      aliWsUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'ws-abc' }),
      'ws://127.0.0.1:9999/custom-inference',
    );
  } finally {
    if (saved === undefined) delete process.env.COSYVOICE_DASHSCOPE_WS;
    else process.env.COSYVOICE_DASHSCOPE_WS = saved;
  }

  assert.equal(
    aliWsUrl({ aliRegion: 'cn-beijing', aliWorkspace: '' }),
    'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
  );
  assert.equal(
    aliWsUrl({ aliRegion: 'ap-southeast-1', aliWorkspace: '' }),
    'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference',
  );
  assert.equal(
    aliWsUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'my-space' }),
    'wss://my-space.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference',
  );
  assert.equal(
    aliWsUrl({ aliRegion: 'ap-southeast-1', aliWorkspace: 'sg1' }),
    'wss://sg1.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference',
  );
  assert.equal(
    aliWsUrl({ aliRegion: 'eu-central-1', aliWorkspace: 'frankfurt' }),
    'wss://frankfurt.eu-central-1.maas.aliyuncs.com/api-ws/v1/inference',
  );
  assert.throws(
    () => aliWsUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }),
    (e) => e.code === 'bad_request' && e.message === '法兰克福地域需要填写业务空间 ID',
  );
  assert.throws(
    () => aliWsUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'bad space' }),
    (e) => e.code === 'bad_request' && e.message === '业务空间 ID 格式不对',
  );
});

// ---------------------------------------------------------------- run-task body

test('run-task parameters: exact parameters for a full params object', () => {
  const p = baseParams({
    model: 'qwen-audio-3.1-tts-flash',
    voice: 'longanhuan_v3.1',
    sampleRate: 24000,
    rate: 1.2,
    pitch: 0.9,
    volume: 60,
    instruction: '用温柔的语气',
    seed: 42,
    languageHint: 'zh-sh',
    ssml: true,
    markdownFilter: true,
    pronunciation: [{ from: '天气', to: 'tian1 qi4' }],
    replace: [{ from: '今天', to: '金天' }],
  });

  assert.deepEqual(buildRunTask('task-1', p), {
    header: { action: 'run-task', task_id: 'task-1', streaming: 'duplex' },
    payload: {
      task_group: 'audio',
      task: 'tts',
      function: 'SpeechSynthesizer',
      model: 'qwen-audio-3.1-tts-flash',
      parameters: {
        text_type: 'PlainText',
        voice: 'longanhuan_v3.1',
        format: 'pcm',
        sample_rate: 24000,
        volume: 60,
        rate: 1.2,
        pitch: 0.9,
        word_timestamp_enabled: true,
        seed: 42,
        language_hints: ['zh-sh'],
        instruction: '用温柔的语气',
        enable_ssml: true,
        enable_markdown_filter: true,
        hot_fix: {
          pronunciation: [{ 天气: 'tian1 qi4' }],
          replace: [{ 今天: '金天' }],
        },
      },
      input: {},
    },
  });
});

test('run-task parameters: optional fields omitted', () => {
  const p = baseParams({ model: 'qwen-audio-3.0-tts-flash', voice: 'longwan', sampleRate: 8000, volume: 0 });
  assert.deepEqual(buildRunTask('task-2', p), {
    header: { action: 'run-task', task_id: 'task-2', streaming: 'duplex' },
    payload: {
      task_group: 'audio',
      task: 'tts',
      function: 'SpeechSynthesizer',
      model: 'qwen-audio-3.0-tts-flash',
      parameters: {
        text_type: 'PlainText',
        voice: 'longwan',
        format: 'pcm',
        sample_rate: 8000,
        volume: 0,
        rate: 1,
        pitch: 1,
        word_timestamp_enabled: true,
        enable_ssml: false,
        enable_markdown_filter: false,
      },
      input: {},
    },
  });
});

test('run-task parameters: hot_fix keeps only non-empty lists', () => {
  const pronunciationOnly = buildRunTask('t', baseParams({ pronunciation: [{ from: '天气', to: 'tian1 qi4' }] }));
  assert.deepEqual(pronunciationOnly.payload.parameters.hot_fix, {
    pronunciation: [{ 天气: 'tian1 qi4' }],
  });

  const replaceOnly = buildRunTask('t', baseParams({ replace: [{ from: '今天', to: '金天' }] }));
  assert.deepEqual(replaceOnly.payload.parameters.hot_fix, {
    replace: [{ 今天: '金天' }],
  });

  const none = buildRunTask('t', baseParams());
  assert.equal('hot_fix' in none.payload.parameters, false);
});

// ---------------------------------------------------------------- chunking

test('splitAliChunks cuts at sentence ends and never inside brackets', () => {
  assert.deepEqual(splitAliChunks(''), []);
  assert.deepEqual(splitAliChunks('短文本。'), ['短文本。']);
  assert.deepEqual(splitAliChunks('abcdef', 4), ['abcd', 'ef']);

  const sentences = 'ab。'.repeat(700); // 2100 chars, last 。 at index 2099
  const chunks = splitAliChunks(sentences);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(''), sentences);
  for (const c of chunks) assert.ok(c.length <= 2000);
  assert.ok(chunks[0].endsWith('。'));

  const bracketed = 'a'.repeat(1998) + '[excited]' + 'b'.repeat(100);
  const split = splitAliChunks(bracketed);
  assert.equal(split.join(''), bracketed);
  assert.equal(split[0], 'a'.repeat(1998));
  assert.equal(split[1], '[excited]' + 'b'.repeat(100));
});

test('splitAliChunks never splits a surrogate pair', () => {
  const cases = [
    'a'.repeat(1999) + '😀' + 'b'.repeat(10), // cut at 2000 would fall inside the pair
    'a'.repeat(2000) + '😀' + 'b'.repeat(10), // cut at 2000 lands just before the pair
  ];
  for (const text of cases) {
    const chunks = splitAliChunks(text);
    assert.equal(chunks.join(''), text);
    for (const chunk of chunks) {
      assert.equal(Buffer.from(chunk, 'utf8').toString('utf8'), chunk);
    }
  }
  const first = splitAliChunks(cases[0]);
  assert.deepEqual(first.map((c) => c.length), [1999, 12]);
  assert.equal(first[1].startsWith('😀'), true);

  // max === 1 cannot fit half a pair: the pair is kept together.
  assert.deepEqual(splitAliChunks('😀b', 1), ['😀', 'b']);
});

// ---------------------------------------------------------------- transport

test('handshake 401 maps to auth and the message has no key', { timeout: 8000 }, async () => {
  const key = 'sk-invalid-probe-000';
  const wss = new WebSocketServer({
    port: 0,
    verifyClient: (info, cb) => cb(false, 401, 'Invalid API-key provided.'),
  });
  await once(wss, 'listening');
  const url = `ws://127.0.0.1:${wss.address().port}/api-ws/v1/inference`;
  try {
    const err = await rejection(
      aliSynthesize({
        apiKey: key,
        text: '你好。',
        params: baseParams(),
        sink: nullSink(),
        signal: new AbortController().signal,
        url,
      }),
    );
    assert.equal(err.name, 'CloudError');
    assert.equal(err.code, 'auth');
    assert.equal(err.message, AUTH_MESSAGE);
    assert.ok(!err.message.includes(key));
    assert.ok(!(err.detail ?? '').includes(key));
  } finally {
    await new Promise((resolve) => wss.close(resolve));
  }
});

test('handshake statuses map to auth, forbidden and not_found', { timeout: 8000 }, async () => {
  const key = 'sk-handshake-probe-000';
  const cases = [
    [401, 'InvalidApiKey', 'auth', AUTH_MESSAGE],
    [
      403,
      'AccessDenied',
      'forbidden',
      '百炼拒绝访问：请确认 Key 与所选地域一致，并已在百炼控制台开通该模型',
    ],
    [404, 'WorkSpaceNotFound', 'not_found', '找不到百炼服务：请检查地域和业务空间 ID'],
  ];

  for (const [status, serverCode, code, message] of cases) {
    const stub = await startHandshakeStub(status, JSON.stringify({ code: serverCode, message: 'mock' }));
    try {
      const err = await rejection(
        aliSynthesize({
          apiKey: key,
          text: '你好。',
          params: baseParams(),
          sink: nullSink(),
          signal: new AbortController().signal,
          url: stub.url,
        }),
      );
      assert.equal(err.name, 'CloudError', `HTTP ${status}`);
      assert.equal(err.code, code, `HTTP ${status}`);
      assert.equal(err.message, message, `HTTP ${status}`);
      assert.equal(err.detail, serverCode, `HTTP ${status}`);
      assert.ok(!err.message.includes(key));
      assert.ok(!(err.detail ?? '').includes(key));
    } finally {
      await stub.close();
    }
  }
});

test('waits for task-started before continue-task', { timeout: 8000 }, async () => {
  let started = false;
  let continueBeforeStart = false;
  const actions = [];

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (!action) return;
      actions.push(action);
      if (action === 'run-task') {
        setTimeout(() => {
          started = true;
          ws.send(taskStarted(msg.header.task_id, 'uuid-started'));
        }, 100);
      } else if (action === 'continue-task') {
        if (!started) continueBeforeStart = true;
      } else if (action === 'finish-task') {
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    const outcome = await aliSynthesize({
      apiKey: 'sk-test',
      text: '你好。',
      params: baseParams(),
      sink: nullSink(),
      signal: new AbortController().signal,
      url: srv.url,
    });
    assert.equal(continueBeforeStart, false);
    assert.deepEqual(actions, ['run-task', 'continue-task', 'finish-task']);
    assert.equal(outcome.requestId, 'uuid-started');
  } finally {
    await srv.close();
  }
});

test('long text becomes several continue-task', { timeout: 8000 }, async () => {
  const text = '测'.repeat(4500);
  const continues = [];
  let finishSeen = false;

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') {
        ws.send(taskStarted(msg.header.task_id, 'uuid-long'));
      } else if (action === 'continue-task') {
        continues.push(msg.payload.input.text);
      } else if (action === 'finish-task') {
        finishSeen = true;
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    const outcome = await aliSynthesize({
      apiKey: 'sk-test',
      text,
      params: baseParams(),
      sink: nullSink(),
      signal: new AbortController().signal,
      url: srv.url,
    });
    assert.equal(continues.length, 3);
    assert.deepEqual(continues.map((c) => c.length), [2000, 2000, 500]);
    assert.equal(continues.join(''), text);
    assert.equal(finishSeen, true);
    assert.equal(outcome.requestId, 'uuid-long');
  } finally {
    await srv.close();
  }
});

test('ssml sends exactly one continue-task', { timeout: 8000 }, async () => {
  const continues = [];
  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') {
        ws.send(taskStarted(msg.header.task_id, 'uuid-ssml'));
      } else if (action === 'continue-task') {
        continues.push(msg.payload.input.text);
      } else if (action === 'finish-task') {
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    await aliSynthesize({
      apiKey: 'sk-test',
      text: '你好，欢迎使用。',
      params: baseParams({ ssml: true }),
      sink: nullSink(),
      signal: new AbortController().signal,
      url: srv.url,
    });
    assert.deepEqual(continues, ['<speak>你好，欢迎使用。</speak>']);
  } finally {
    await srv.close();
  }
});

test('ssml over 20000 characters gives too_long', async () => {
  const err = await rejection(
    aliSynthesize({
      apiKey: 'sk-test',
      text: 'a'.repeat(20001),
      params: baseParams({ ssml: true }),
      sink: nullSink(),
      signal: new AbortController().signal,
      url: 'ws://127.0.0.1:1/api-ws/v1/inference',
    }),
  );
  assert.equal(err.code, 'too_long');
});

test('binary frames reach sink', { timeout: 8000 }, async () => {
  const events = [];
  const sink = {
    start(info) {
      events.push(['start', info]);
    },
    chunk(pcm) {
      events.push(['chunk', Buffer.from(pcm)]);
    },
    progress(done, total) {
      events.push(['progress', done, total]);
    },
  };

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') {
        ws.send(taskStarted(msg.header.task_id, 'uuid-binary'));
      } else if (action === 'continue-task') {
        ws.send(Buffer.from([1, 2, 3]));
        ws.send(
          JSON.stringify({
            header: { task_id: msg.header.task_id, event: 'result-generated' },
            payload: { output: { type: 'sentence-end', sentence: { index: 0 } }, usage: {} },
          }),
        );
        ws.send(Buffer.from([4, 5]));
      } else if (action === 'finish-task') {
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    const outcome = await aliSynthesize({
      apiKey: 'sk-test',
      text: '你好。',
      params: baseParams(),
      sink,
      signal: new AbortController().signal,
      url: srv.url,
    });
    assert.deepEqual(events, [
      ['start', { sampleRate: 24000, segments: 0 }],
      ['chunk', Buffer.from([1, 2, 3])],
      ['progress', 1, 0],
      ['chunk', Buffer.from([4, 5])],
    ]);
    assert.equal(outcome.requestId, 'uuid-binary');
  } finally {
    await srv.close();
  }
});

test('sentence-end word timestamps map to a sentence timeline', { timeout: 8000 }, async () => {
  const events = [];
  const sink = {
    start() {},
    chunk() {},
    progress(done, total) {
      events.push(['progress', done, total]);
    },
    timeline(stamps) {
      events.push(['timeline', stamps]);
    },
  };

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') {
        ws.send(taskStarted(msg.header.task_id, 'uuid-timeline'));
      } else if (action === 'continue-task') {
        ws.send(Buffer.from([1, 2]));
        ws.send(
          JSON.stringify({
            header: { task_id: msg.header.task_id, event: 'result-generated' },
            payload: {
              output: {
                type: 'sentence-end',
                original_text: '你好，世界。',
                sentence: {
                  index: 0,
                  words: [
                    { text: '你', begin_time: 80, end_time: 240 },
                    { text: '好', begin_time: 240, end_time: 320 },
                    { text: '，', begin_time: 320, end_time: 400 },
                    { text: '世', begin_time: 400, end_time: 560 },
                    { text: '界', begin_time: 560, end_time: 720 },
                    { text: '。', begin_time: 720, end_time: 800 },
                  ],
                },
              },
              usage: {},
            },
          }),
        );
        ws.send(
          JSON.stringify({
            header: { task_id: msg.header.task_id, event: 'result-generated' },
            payload: {
              output: {
                type: 'sentence-end',
                original_text: '空时间戳。',
                sentence: { index: 1, words: [] },
              },
              usage: {},
            },
          }),
        );
      } else if (action === 'finish-task') {
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    await aliSynthesize({
      apiKey: 'sk-test',
      text: '你好，世界。',
      params: baseParams(),
      sink,
      signal: new AbortController().signal,
      url: srv.url,
    });
    assert.deepEqual(events, [
      ['progress', 1, 0],
      ['timeline', [{ index: 0, text: '你好，世界。', start: 0.08, end: 0.8 }]],
      ['progress', 2, 0],
    ]);
  } finally {
    await srv.close();
  }
});

test('task-failed maps codes', { timeout: 20000 }, async () => {
  const cases = [
    ['InvalidApiKey', 'Invalid API-key provided.', 'auth', AUTH_MESSAGE],
    ['Arrearage', '账户欠费', 'balance', '百炼账户欠费或余额不足'],
    ['Throttling.RateQuota', 'too many requests', 'rate_limit', '请求太频繁，请稍后再试'],
    ['AccessDenied.Unpurchased', 'no access', 'forbidden', '当前账号没有开通这个模型或音色'],
    ['Model.AccessDenied', 'no access', 'forbidden', '当前账号没有开通这个模型或音色'],
    ['DataInspectionFailed', 'unsafe text', 'bad_request', '文本没有通过内容安全审核'],
    [
      'InvalidParameter',
      'Request format is invalid!',
      'bad_request',
      '参数有误：Request format is invalid!（请确认音色属于所选模型）',
    ],
    ['ModelNotFound', 'no such model', 'not_found', '模型或音色不存在'],
    ['InternalError', 'boom', 'server', '百炼合成失败：InternalError'],
  ];

  for (const [errorCode, errorMessage, expectedCode, expectedMessage] of cases) {
    const srv = await startServer((ws) => {
      consume(ws, (msg) => {
        if (msg.header?.action !== 'run-task') return;
        ws.send(
          JSON.stringify({
            header: {
              task_id: msg.header.task_id,
              event: 'task-failed',
              error_code: errorCode,
              error_message: errorMessage,
            },
            payload: {},
          }),
        );
      });
    });
    try {
      const starts = [];
      const err = await rejection(
        aliSynthesize({
          apiKey: 'sk-test-fail',
          text: '你好。',
          params: baseParams(),
          sink: { start() { starts.push(1); }, chunk() {}, progress() {} },
          signal: new AbortController().signal,
          url: srv.url,
        }),
      );
      assert.equal(err.name, 'CloudError', errorCode);
      assert.equal(err.code, expectedCode, errorCode);
      assert.equal(err.message, expectedMessage, errorCode);
      assert.equal(err.detail, errorMessage, errorCode);
      assert.equal(starts.length, 0, `${errorCode}: task-failed must not start the sink`);
      assert.ok(!JSON.stringify({ m: err.message, d: err.detail }).includes('sk-test-fail'));
    } finally {
      await srv.close();
    }
  }
});

test('cancel sends finish-task directive cancel', { timeout: 8000 }, async () => {
  let cancelMsg;
  let resolveRunTask;
  const runTaskSeen = new Promise((r) => {
    resolveRunTask = r;
  });

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') resolveRunTask(msg);
      else if (action === 'finish-task') cancelMsg = msg;
    });
  });

  try {
    const ac = new AbortController();
    const promise = aliSynthesize({
      apiKey: 'sk-test',
      text: '这是一段很长的文字，需要立刻停止。',
      params: baseParams(),
      sink: nullSink(),
      signal: ac.signal,
      url: srv.url,
    });

    await runTaskSeen;
    const t0 = Date.now();
    ac.abort();
    const err = await rejection(promise);
    assert.equal(err.name, 'CloudError');
    assert.equal(err.code, 'cancelled');
    assert.equal(err.message, '已停止合成');
    assert.ok(Date.now() - t0 < 1500, 'abort must settle within 1.5 s');

    for (let i = 0; i < 100 && !cancelMsg; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(cancelMsg, 'server never received the cancel finish-task');
    assert.equal(cancelMsg.header.action, 'finish-task');
    assert.deepEqual(cancelMsg.payload.input, { directive: 'cancel' });
  } finally {
    await srv.close();
  }
});

test('premature close maps to network', { timeout: 8000 }, async () => {
  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      if (msg.header?.action !== 'run-task') return;
      ws.send(taskStarted(msg.header.task_id, 'uuid-close'));
      setTimeout(() => ws.close(), 30);
    });
  });

  try {
    const err = await rejection(
      aliSynthesize({
        apiKey: 'sk-test',
        text: '你好。',
        params: baseParams(),
        sink: nullSink(),
        signal: new AbortController().signal,
        url: srv.url,
      }),
    );
    assert.equal(err.name, 'CloudError');
    assert.equal(err.code, 'network');
    assert.equal(err.message, NETWORK_MESSAGE);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------- aliTest

test('aliTest success message', { timeout: 8000 }, async () => {
  let runTask;
  const continues = [];

  const srv = await startServer((ws) => {
    consume(ws, (msg) => {
      const action = msg.header?.action;
      if (action === 'run-task') {
        runTask = msg;
        ws.send(taskStarted(msg.header.task_id, 'uuid-test'));
      } else if (action === 'continue-task') {
        continues.push(msg.payload.input.text);
        ws.send(Buffer.alloc(48000)); // 48000 bytes / 2 = 24000 samples -> 1.0 s at 24 kHz
      } else if (action === 'finish-task') {
        ws.send(taskFinished(msg.header.task_id));
      }
    });
  });

  try {
    const result = await aliTest({
      apiKey: 'sk-test',
      url: srv.url,
      model: 'qwen-audio-3.1-tts-flash',
      voice: 'longanhuan_v3.1',
    });
    assert.equal(result.ok, true);
    assert.equal(result.message, '连接成功，已合成 1.0 秒测试音频');
    assert.equal(result.code, undefined);
    assert.equal(result.detail, undefined);

    assert.equal(runTask.payload.model, 'qwen-audio-3.1-tts-flash');
    assert.deepEqual(runTask.payload.parameters, {
      text_type: 'PlainText',
      voice: 'longanhuan_v3.1',
      format: 'pcm',
      sample_rate: 24000,
      volume: 50,
      rate: 1,
      pitch: 1,
      word_timestamp_enabled: true,
      enable_ssml: false,
      enable_markdown_filter: false,
    });
    assert.deepEqual(continues, ['你好，这是一次连接测试。']);
  } finally {
    await srv.close();
  }
});

test('aliTest maps a handshake error to ok false', { timeout: 8000 }, async () => {
  const wss = new WebSocketServer({
    port: 0,
    verifyClient: (info, cb) => cb(false, 401, 'Invalid API-key provided.'),
  });
  await once(wss, 'listening');
  const url = `ws://127.0.0.1:${wss.address().port}/api-ws/v1/inference`;
  try {
    const result = await aliTest({
      apiKey: 'sk-invalid-probe-000',
      url,
      model: 'qwen-audio-3.1-tts-flash',
      voice: 'longanhuan_v3.1',
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'auth');
    assert.equal(result.message, AUTH_MESSAGE);
    assert.ok(!JSON.stringify(result).includes('sk-invalid-probe-000'));
  } finally {
    await new Promise((resolve) => wss.close(resolve));
  }
});

// Keep the exported idle-timeout text referenced so the expected copy is pinned
// in one place if a timeout test is added later.
test('timeout copy', () => {
  assert.equal(IDLE_MESSAGE, '百炼长时间没有返回数据，请稍后再试');
});