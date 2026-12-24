// MiniMax T2A v2 client (electron/cloud/minimax.ts).
// Exercises the SSE endpoint and error mapping against a local node:http stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { load } from './_load.mjs';

const mm = load('electron/cloud/minimax.ts');
const {
  buildMinimaxBody,
  splitMinimaxSegments,
  minimaxSynthesize,
  minimaxTest,
} = mm;

const KEY = 'sk-SECRET-mm-KEY-DO-NOT-LEAK-0001';

function params(over = {}) {
  return {
    model: 'speech-02-hd',
    voiceId: 'female-shaonv',
    sampleRate: 24000,
    speed: 1.1,
    volume: 8,
    pitch: -2,
    emotion: 'happy',
    languageBoost: 'Chinese',
    ...over,
  };
}

function makeSink() {
  const calls = [];
  const chunks = [];
  return {
    calls,
    chunks,
    start(info) {
      calls.push(['start', info]);
    },
    chunk(pcm) {
      calls.push(['chunk', pcm.length]);
      chunks.push(Uint8Array.from(pcm));
    },
    progress(done, total) {
      calls.push(['progress', done, total]);
    },
    timeline(stamps) {
      calls.push(['timeline', stamps]);
    },
  };
}

async function startStub(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        body = null;
      }
      requests.push({ url: req.url, headers: req.headers, body });
      res.setHeader('Connection', 'close');
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

const hex = (bytes) => Buffer.from(bytes).toString('hex');

function sse(res, ...events) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  for (const ev of events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  res.end();
}

function synth(base, text, p, sink, extra = {}) {
  return minimaxSynthesize({
    apiKey: KEY,
    groupId: '123456',
    region: 'cn',
    text,
    params: p,
    sink,
    signal: new AbortController().signal,
    base,
    ...extra,
  });
}

// ---------------------------------------------------------------- pure body

test('body maps params and omits empty controls', () => {
  assert.deepEqual(buildMinimaxBody('你好', params()), {
    model: 'speech-02-hd',
    text: '你好',
    stream: true,
    voice_setting: { voice_id: 'female-shaonv', speed: 1.1, vol: 8, pitch: -2, emotion: 'happy' },
    audio_setting: { sample_rate: 24000, bitrate: 128000, format: 'pcm', channel: 1 },
    output_format: 'hex',
    subtitle_enable: true,
    subtitle_type: 'sentence',
    language_boost: 'Chinese',
  });

  const plain = buildMinimaxBody('你好', params({ emotion: '', languageBoost: 'auto', volume: 10 }));
  assert.equal('emotion' in plain.voice_setting, false);
  assert.equal('language_boost' in plain, false);
});

test('long text is split on sentence ends and never mid-surrogate', () => {
  const text = `${'甲'.repeat(1500)}。${'乙'.repeat(1500)}。`;
  const parts = splitMinimaxSegments(text, 2000);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].endsWith('。'));
  assert.equal(parts.join(''), text);

  const emoji = '😀'.repeat(1200);
  const cut = splitMinimaxSegments(emoji, 1000);
  assert.ok(cut.every((s) => !/^[\udc00-\udfff]/.test(s)));
  assert.equal(cut.join(''), emoji);
});

// ---------------------------------------------------------------- streaming

test('SSE audio reaches the sink; request carries key and GroupId', async () => {
  const stub = await startStub((_req, res) =>
    sse(
      res,
      { data: { audio: hex([1, 2]), status: 1 }, trace_id: 'trace-1' },
      { data: { audio: hex([3, 4]), status: 2 }, trace_id: 'trace-1' },
    ),
  );
  try {
    const sink = makeSink();
    const out = await synth(stub.base, '你好', params(), sink);
    assert.deepEqual([...sink.chunks[0], ...sink.chunks[1]], [1, 2, 3, 4]);
    assert.deepEqual(sink.calls[0], ['start', { sampleRate: 24000, segments: 1 }]);
    assert.deepEqual(sink.calls.at(-1), ['progress', 1, 1]);
    assert.equal(out.requestId, 'trace-1');

    const req = stub.requests[0];
    assert.equal(req.url, '/v1/t2a_v2?GroupId=123456');
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    assert.equal(req.body.output_format, 'hex');
    assert.equal(req.body.stream, true);
  } finally {
    await stub.close();
  }
});

test('no GroupId query when the pref is empty', async () => {
  const stub = await startStub((_req, res) =>
    sse(res, { data: { audio: hex([9]), status: 2 }, base_resp: { status_code: 0 } }),
  );
  try {
    const sink = makeSink();
    await minimaxSynthesize({
      apiKey: KEY, groupId: '', region: 'cn', text: 'hi', params: params(), sink,
      signal: new AbortController().signal, base: stub.base,
    });
    assert.equal(stub.requests[0].url, '/v1/t2a_v2');
    assert.deepEqual([...sink.chunks[0]], [9]);
  } finally {
    await stub.close();
  }
});

test('401 maps to auth and never echoes the key', async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ base_resp: { status_code: 1004, status_msg: 'invalid api key' } }));
  });
  try {
    await assert.rejects(
      synth(stub.base, '你好', params(), makeSink()),
      (err) => {
        assert.equal(err.name, 'CloudError');
        assert.equal(err.code, 'auth');
        assert.equal(err.message.includes(KEY), false);
        return true;
      },
    );
  } finally {
    await stub.close();
  }
});

test('base_resp 1008 mid-stream maps to balance', async () => {
  const stub = await startStub((_req, res) =>
    sse(res, {
      data: { audio: '', status: 1 },
      base_resp: { status_code: 1008, status_msg: 'insufficient balance' },
    }),
  );
  try {
    await assert.rejects(
      synth(stub.base, '你好', params(), makeSink()),
      (err) => err.code === 'balance',
    );
  } finally {
    await stub.close();
  }
});

test('abort stops the run', async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ data: { audio: hex([1]), status: 1 } })}\n\n`);
    // leave the stream open: the client must give up on abort
  });
  try {
    const ctrl = new AbortController();
    const sink = makeSink();
    const p = minimaxSynthesize({
      apiKey: KEY, groupId: '', region: 'cn', text: '你好', params: params(), sink,
      signal: ctrl.signal, base: stub.base,
    });
    setTimeout(() => ctrl.abort(), 20);
    await assert.rejects(p, (err) => err.code === 'cancelled');
  } finally {
    await stub.close();
  }
});

test('subtitle data maps to a sentence timeline; old responses stay empty', async () => {
  const stub = await startStub((_req, res) =>
    sse(
      res,
      {
        data: {
          audio: hex(new Uint8Array(4800)),
          status: 1,
          subtitle: { text: '你好。', time_begin: 0, time_end: 400 },
        },
        trace_id: 'trace-sub',
      },
      {
        data: {
          audio: hex(new Uint8Array(2400)),
          status: 2,
          subtitles: [
            { text: '你好。', time_begin: 0, time_end: 400 },
            { text: '世界！', time_begin: 500, time_end: 900 },
          ],
        },
        trace_id: 'trace-sub',
      },
    ),
  );
  try {
    const sink = makeSink();
    await synth(stub.base, '你好。世界！', params(), sink);
    assert.equal(stub.requests[0].body.subtitle_enable, true);
    assert.equal(stub.requests[0].body.subtitle_type, 'sentence');
    assert.deepEqual(sink.calls.filter((c) => c[0] === 'timeline'), [[
      'timeline',
      [
        { index: 0, text: '你好。', start: 0, end: 0.4 },
        { index: 1, text: '世界！', start: 0.5, end: 0.9 },
      ],
    ]]);
  } finally {
    await stub.close();
  }

  const plain = await startStub((_req, res) =>
    sse(
      res,
      { data: { audio: hex([1, 2]), status: 1 }, trace_id: 'trace-plain' },
      { data: { audio: hex([3, 4]), status: 2 }, trace_id: 'trace-plain' },
    ),
  );
  try {
    const sink = makeSink();
    await synth(plain.base, '你好', params(), sink);
    assert.equal(sink.calls.some((c) => c[0] === 'timeline'), false);
  } finally {
    await plain.close();
  }
});

test('per-packet subtitles are used only when the aggregate is absent', async () => {
  const stub = await startStub((_req, res) =>
    sse(
      res,
      {
        data: { audio: hex([1, 2]), status: 1, subtitle: { text: '第一句。', time_begin: 0, time_end: 100 } },
        trace_id: 'trace-one',
      },
      {
        data: { audio: hex([3, 4]), status: 2, subtitle: { text: '第二句。', time_begin: 200, time_end: 300 } },
        trace_id: 'trace-one',
      },
    ),
  );
  try {
    const sink = makeSink();
    await synth(stub.base, '第一句。第二句。', params(), sink);
    assert.deepEqual(sink.calls.filter((c) => c[0] === 'timeline'), [[
      'timeline',
      [
        { index: 0, text: '第一句。', start: 0, end: 0.1 },
        { index: 1, text: '第二句。', start: 0.2, end: 0.3 },
      ],
    ]]);
  } finally {
    await stub.close();
  }
});

test('multi-segment subtitle times are offset by prior audio duration', async () => {
  let request = 0;
  const stub = await startStub((_req, res) => {
    request += 1;
    sse(res, {
      data: {
        audio: hex(new Uint8Array(4800)),
        status: 2,
        subtitles: [{ text: `第${request}段。`, time_begin: 0, time_end: 100 }],
      },
      trace_id: 'trace-multi',
    });
  });
  try {
    const sink = makeSink();
    await synth(stub.base, '甲'.repeat(2001), params(), sink, { longTextAsync: false });
    assert.equal(request, 2);
    const timelines = sink.calls.filter((c) => c[0] === 'timeline').map((c) => c[1]);
    assert.equal(timelines.length, 2);
    assert.deepEqual(timelines[1], [
      { index: 0, text: '第1段。', start: 0, end: 0.1 },
      { index: 1, text: '第2段。', start: 0.1, end: 0.2 },
    ]);
  } finally {
    await stub.close();
  }
});

// ---------------------------------------------------------------- test helper

test('minimaxTest success message and failure mapping', async () => {
  const stub = await startStub((_req, res) =>
    sse(res, { data: { audio: hex(new Uint8Array(48000)), status: 2 }, base_resp: { status_code: 0 } }),
  );
  try {
    const ok = await minimaxTest({
      apiKey: KEY, groupId: '', region: 'cn', voiceId: 'female-shaonv', base: stub.base,
    });
    assert.equal(ok.ok, true);
    assert.match(ok.message, /连接成功/);
    assert.match(ok.message, /1\.0 秒/);
  } finally {
    await stub.close();
  }

  const bad = await startStub((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ base_resp: { status_code: 1004, status_msg: 'bad key' } }));
  });
  try {
    const fail = await minimaxTest({
      apiKey: KEY, groupId: '', region: 'cn', voiceId: 'female-shaonv', base: bad.base,
    });
    assert.equal(fail.ok, false);
    assert.equal(fail.code, 'auth');
  } finally {
    await bad.close();
  }
});
