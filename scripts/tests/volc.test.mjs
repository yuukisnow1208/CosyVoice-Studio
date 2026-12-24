// Task 2 — Volcengine Seed-TTS 3.0 client (electron/cloud/volc.ts).
// Exercises the native HTTP JSONL endpoint against a local node:http stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { load } from './_load.mjs';

const volc = load('electron/cloud/volc.ts');
const {
  VOLC_DEFAULT_BASE,
  volcBase,
  buildVolcBody,
  splitVolcSegments,
  volcSynthesize,
  volcTest,
} = volc;

const VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';
const KEY = 'sk-SECRET-kEY-DO-NOT-LEAK-0001';
const TTS_TEXT = '你好，这是一次连接测试。';

function fullParams(over = {}) {
  return {
    voiceId: VOICE,
    languageCode: 'zh',
    sampleRate: 24000,
    speed: 1.1,
    volume: 0.9,
    pitch: 2,
    instructions: '温柔自然',
    fidelityBoost: false,
    dialectBoost: true,
    similarityBoost: true,
    textNormalization: true,
    markdownFilter: true,
    inlineTags: false,
    silenceMs: 1200,
    pronunciation: [
      { from: '北京', to: '(bei3)(jing1)' },
      { from: 'omg', to: 'oh my god' },
    ],
    ssml: false,
    sessionId: 'sess-1',
    watermark: true,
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

// Starts a local HTTP stub; handler(req, res, body) is called once the request
// body has been fully read.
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

function jsonl(res, ...events) {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  for (const ev of events) {
    res.write(JSON.stringify(ev) + '\n');
  }
}

const AUDIO = (bytes) => Buffer.from(bytes).toString('base64');
const FINAL = { event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' };
const READY = { event: 'ready', session_id: 'sess-1' };

function synth(base, text, params, sink, extra = {}) {
  return volcSynthesize({
    apiKey: KEY,
    text,
    params,
    sink,
    signal: new AbortController().signal,
    base,
    ...extra,
  });
}

// ---------------------------------------------------------------- pure body

test('body maps params', () => {
  const body = buildVolcBody('你好', fullParams(), {
    sessionId: 'sess-1',
    last: true,
  });
  assert.deepEqual(body, {
    text: '你好',
    model_id: 'doubao-seed-tts-3.0',
    language_code: 'zh',
    output_format: { format: 'pcm', sample_rate: 24000 },
    voice_settings: {
      speed: 1.1,
      volume: 0.9,
      pitch: 2,
      fidelity_boost: false,
      dialect_boost: true,
      similarity_boost: true,
      instructions: ['温柔自然'],
    },
    text_normalization: true,
    enable_markdown_filter: true,
    enable_subtitle: true,
    enable_inline_tag: false,
    silence_duration: 1200,
    pronunciation_dictionary: {
      tone: ['北京/(bei3)(jing1)', 'omg/oh my god'],
    },
    session_id: 'sess-1',
    watermark: { aigc_watermark: true },
  });
  // voice id travels in the URL, never in the body
  assert.equal('voiceId' in body, false);

  const mid = buildVolcBody(
    '你好',
    fullParams({ instructions: '   ', pronunciation: [], watermark: false }),
    { sessionId: 'sess-1', last: false },
  );
  assert.equal('instructions' in mid.voice_settings, false);
  assert.equal('pronunciation_dictionary' in mid, false);
  assert.equal('silence_duration' in mid, false);
  assert.equal('watermark' in mid, false);
});

test('body keeps silence_duration 0 on the last segment', () => {
  const body = buildVolcBody('你好', fullParams({ silenceMs: 0 }), {
    sessionId: 'sess-1',
    last: true,
  });
  assert.equal(body.silence_duration, 0);
});

test('ssml wraps speak and uses ssml field', () => {
  const p = fullParams({ ssml: true });
  const wrapped = buildVolcBody('你好，世界。', p, { sessionId: 's', last: true });
  assert.equal(wrapped.ssml, '<speak>你好，世界。</speak>');
  assert.equal('text' in wrapped, false);

  const already = buildVolcBody('  <speak>你好</speak>  ', p, { sessionId: 's', last: true });
  assert.equal(already.ssml, '<speak>你好</speak>');

  assert.throws(
    () => buildVolcBody('字'.repeat(10001), p, { sessionId: 's', last: true }),
    (err) => err.code === 'too_long',
  );
});

test('ssml disables inline tags', () => {
  // The docs call SSML and audio-tag modes mutually exclusive.
  const ssml = buildVolcBody('你好', fullParams({ ssml: true, inlineTags: true }), {
    sessionId: 's',
    last: true,
  });
  assert.equal(ssml.enable_inline_tag, false);
  assert.ok(ssml.ssml);

  const plain = buildVolcBody('你好', fullParams({ ssml: false, inlineTags: true }), {
    sessionId: 's',
    last: true,
  });
  assert.equal(plain.enable_inline_tag, true);

  const plainOff = buildVolcBody('你好', fullParams({ ssml: false, inlineTags: false }), {
    sessionId: 's',
    last: true,
  });
  assert.equal(plainOff.enable_inline_tag, false);
});

// ---------------------------------------------------------------- wire protocol

test('request goes to the v3 streaming path with the documented headers', async (t) => {
  const stub = await startStub((req, res) => jsonl(res, READY, FINAL));
  t.after(() => stub.close());

  await synth(stub.base, '你好', fullParams({ sessionId: 'sess-1' }), makeSink());

  assert.equal(stub.requests.length, 1);
  const { url, headers } = stub.requests[0];
  assert.equal(url, `/api/v3/text-to-speech/${encodeURIComponent(VOICE)}/streaming`);
  assert.equal(headers['x-api-key'], KEY);
  assert.match(headers['content-type'], /^application\/json/);
  assert.match(
    headers['x-request-id'],
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
});

test('jsonl split across chunks parses', async (t) => {
  const chunks = [[1, 2, 3], [4, 5, 6]];
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    const lines = [
      JSON.stringify(READY) + '\n',
      JSON.stringify({ event: 'audio', audio: AUDIO(chunks[0]) }) + '\n',
      JSON.stringify({ event: 'alignment', text: '你好', words: [], phonemes: [] }) + '\n',
      JSON.stringify({ event: 'audio', audio: AUDIO(chunks[1]) }) + '\n',
      JSON.stringify(FINAL) + '\n',
    ];
    for (const line of lines) {
      const mid = Math.floor(line.length / 2);
      res.write(line.slice(0, mid));
      res.write(line.slice(mid));
    }
    res.end();
  });
  t.after(() => stub.close());

  const sink = makeSink();
  await synth(stub.base, '你好', fullParams(), sink);

  assert.deepEqual([...sink.chunks[0]], [1, 2, 3]);
  assert.deepEqual([...sink.chunks[1]], [4, 5, 6]);
  assert.deepEqual(sink.calls.at(-1), ['progress', 1, 1]);
});

test('audio events reach sink in order', async (t) => {
  const stub = await startStub((req, res) => {
    jsonl(
      res,
      READY,
      { event: 'audio', audio: AUDIO([1, 2, 3]) },
      { event: 'alignment', text: 'x', words: [], phonemes: [] },
      { event: 'audio', audio: AUDIO([4, 5]) },
      { event: 'audio', audio: AUDIO([6]) },
      FINAL,
    );
    res.end();
  });
  t.after(() => stub.close());

  const sink = makeSink();
  const outcome = await synth(stub.base, '你好', fullParams({ sampleRate: 48000 }), sink);

  assert.deepEqual(
    sink.calls.map((c) => c[0]),
    ['start', 'chunk', 'chunk', 'chunk', 'progress'],
  );
  assert.deepEqual(sink.calls[0], ['start', { sampleRate: 48000, segments: 1 }]);
  const pcm = new Uint8Array(sink.chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of sink.chunks) {
    pcm.set(c, at);
    at += c.length;
  }
  assert.deepEqual([...pcm], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(sink.calls.at(-1), ['progress', 1, 1]);
  assert.deepEqual(outcome, {});
});

test('alignment maps to sentence timeline with per-segment audio offset', async (t) => {
  let call = 0;
  const stub = await startStub((req, res) => {
    call += 1;
    const pcm = call === 1 ? new Uint8Array(4800).fill(1) : new Uint8Array(2400).fill(2);
    jsonl(
      res,
      READY,
      { event: 'audio', audio: AUDIO(pcm) },
      {
        event: 'alignment',
        text: '你好。世界！',
        words: [
          { word: '你好', startTime: 0, endTime: 0.2 },
          { word: '世界', startTime: 0.3, endTime: 0.5 },
        ],
        phonemes: [],
      },
      FINAL,
    );
    res.end();
  });
  t.after(() => stub.close());

  const text = '你好。世界！' + '甲'.repeat(3000);
  const sink = makeSink();
  await synth(stub.base, text, fullParams({ sampleRate: 24000 }), sink);
  assert.equal(stub.requests.length, 2);
  assert.equal(stub.requests[0].body.enable_subtitle, true);

  const timelines = sink.calls.filter((c) => c[0] === 'timeline');
  assert.ok(timelines.length >= 2);
  assert.deepEqual(timelines[0][1], [
    { index: 0, text: '你好。', start: 0, end: 0.2 },
    { index: 1, text: '世界！', start: 0.3, end: 0.5 },
  ]);
  const last = timelines.at(-1)[1];
  assert.deepEqual(last.slice(0, 2), timelines[0][1]);
  assert.ok(last.length >= 4);
  assert.ok(last[2].start >= 0.1, 'second segment must be offset by the first segment audio');
  assert.deepEqual(last.map((s) => s.index), last.map((_, i) => i));
});

test('alignment without words emits no timeline', async (t) => {
  const stub = await startStub((req, res) => {
    jsonl(
      res,
      READY,
      { event: 'alignment', text: '你好。', words: [], phonemes: [] },
      { event: 'alignment', text: '你好。', words: [{ word: '你', startTime: 0, endTime: 0 }], phonemes: [] },
      FINAL,
    );
    res.end();
  });
  t.after(() => stub.close());

  const sink = makeSink();
  await synth(stub.base, '你好。', fullParams(), sink);
  assert.equal(sink.calls.some((c) => c[0] === 'timeline'), false);
});

// ---------------------------------------------------------------- segmentation

test('long text is segmented at sentence ends', async (t) => {
  // 7000 chars: [sad] then 69 sentences of 99 甲 + 。 then 95 乙.
  let text = '[sad]';
  while (text.length + 100 <= 6999) text += '甲'.repeat(99) + '。';
  text += '乙'.repeat(7000 - text.length);
  assert.equal(text.length, 7000);

  const stub = await startStub((req, res) => {
    jsonl(res, READY, { event: 'audio', audio: AUDIO([0, 0]) }, FINAL);
    res.end();
  });
  t.after(() => stub.close());

  const sink = makeSink();
  await synth(stub.base, text, fullParams({ sessionId: '' }), sink);

  assert.equal(stub.requests.length, 3);
  const bodies = stub.requests.map((r) => r.body);
  for (const b of bodies) assert.ok(b.text.length <= 3000, `segment ${b.text.length} > 3000`);
  const ids = new Set(bodies.map((b) => b.session_id));
  assert.equal(ids.size, 1);
  assert.ok([...ids][0]);

  // control tag starts the text and is carried into later segments
  assert.ok(bodies[0].text.startsWith('[sad]'));
  assert.ok(bodies[1].text.startsWith('[sad]'));
  assert.ok(bodies[2].text.startsWith('[sad]'));
  // cuts land after sentence punctuation
  assert.ok(bodies[0].text.endsWith('。'));
  assert.ok(bodies[1].text.endsWith('。'));

  assert.deepEqual(
    sink.calls.filter((c) => c[0] === 'progress'),
    [
      ['progress', 1, 3],
      ['progress', 2, 3],
      ['progress', 3, 3],
    ],
  );
  assert.deepEqual(sink.calls[0], ['start', { sampleRate: 24000, segments: 3 }]);
});

test('ssml is sent whole, without segmentation', async (t) => {
  const stub = await startStub((req, res) => {
    jsonl(res, READY, FINAL);
    res.end();
  });
  t.after(() => stub.close());

  const ssml = '<speak>' + '你'.repeat(4000) + '</speak>';
  await synth(stub.base, ssml, fullParams({ ssml: true }), makeSink());

  assert.equal(stub.requests.length, 1);
  assert.equal(stub.requests[0].body.ssml, ssml);
  assert.equal('text' in stub.requests[0].body, false);
});

// ---------------------------------------------------------------- errors

test('401 maps to auth and the message has no key', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        event: 'error',
        error: {
          type: 'authentication_error',
          code: 'invalid_api_key',
          message: 'invalid api key: ' + KEY,
          param: '',
          request_id: 'req_auth',
        },
      }),
    );
  });
  t.after(() => stub.close());

  await assert.rejects(
    synth(stub.base, '你好', fullParams(), makeSink()),
    (err) => {
      assert.equal(err.name, 'CloudError');
      assert.equal(err.code, 'auth');
      assert.equal(err.message, '火山引擎 API Key 无效，请在「设置 → 云端服务」重新填写');
      assert.equal(err.detail, 'req_auth');
      assert.equal(err.message.includes(KEY), false);
      assert.equal(String(err.detail).includes(KEY), false);
      return true;
    },
  );
});

test('error event mid-stream maps to code', async (t) => {
  const stub = await startStub((req, res) => {
    jsonl(
      res,
      READY,
      { event: 'audio', audio: AUDIO([1, 2]) },
      {
        event: 'error',
        error: {
          type: 'rate_limit_error',
          code: 'rate_limit_exceeded',
          message: 'too many requests',
          param: null,
          request_id: 'req_mid',
        },
      },
    );
    res.end();
  });
  t.after(() => stub.close());

  await assert.rejects(
    synth(stub.base, '你好', fullParams(), makeSink()),
    (err) => {
      assert.equal(err.code, 'rate_limit');
      assert.equal(err.message, '请求太频繁或并发已满，请稍后再试');
      assert.equal(err.detail, 'req_mid');
      return true;
    },
  );
});

test('abort stops reading', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.write(JSON.stringify(READY) + '\n');
    const timer = setInterval(() => {
      if (!res.destroyed) {
        res.write(JSON.stringify({ event: 'audio', audio: AUDIO([0, 0]) }) + '\n');
      }
    }, 20);
    res.on('close', () => clearInterval(timer));
  });
  t.after(() => stub.close());

  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 80);
  const started = Date.now();
  await assert.rejects(
    volcSynthesize({
      apiKey: KEY,
      text: '你好',
      params: fullParams(),
      sink: makeSink(),
      signal: ctrl.signal,
      base: stub.base,
    }),
    (err) => {
      assert.equal(err.code, 'cancelled');
      assert.equal(err.message, '已停止合成');
      return true;
    },
  );
  assert.ok(Date.now() - started < 1000, 'abort should settle within 1s');
});

test('stall timeout', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.write(JSON.stringify(READY) + '\n');
    // never send another byte, never end
  });
  t.after(() => stub.close());

  const started = Date.now();
  await assert.rejects(
    synth(stub.base, '你好', fullParams(), makeSink(), { stallMs: 150 }),
    (err) => {
      assert.equal(err.code, 'timeout');
      assert.equal(err.message, '火山引擎长时间没有返回数据，请稍后再试');
      return true;
    },
  );
  assert.ok(Date.now() - started < 1000, 'timeout should settle within 1s');
});

// ---------------------------------------------------------------- 404 mapping

function notFoundStub(code) {
  return startStub((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        event: 'error',
        error: { type: 'not_found', code, message: 'not found', request_id: `req_${code}` },
      }),
    );
  });
}

const NOT_FOUND_CASES = [
  ['voice_not_found', `音色不存在：${VOICE}`],
  ['model_not_found', '模型不可用：请确认账号已开通豆包语音合成 3.0'],
  ['pronunciation_dictionary_not_found', '发音词典不存在，请检查发音规则'],
  ['resource_not_found', '火山引擎找不到请求的资源（resource_not_found）'],
];

for (const [code, message] of NOT_FOUND_CASES) {
  test(`404 ${code} maps to its own copy`, async (t) => {
    const stub = await notFoundStub(code);
    t.after(() => stub.close());
    await assert.rejects(
      synth(stub.base, '你好', fullParams(), makeSink()),
      (err) => {
        assert.equal(err.name, 'CloudError');
        assert.equal(err.code, 'not_found');
        assert.equal(err.message, message);
        assert.equal(err.detail, `req_${code}`);
        return true;
      },
    );
  });
}

// ---------------------------------------------------------------- volcTest

test('volcTest success message', async (t) => {
  const pcm = Buffer.alloc(72000); // 1.5 s at 24 kHz, 16-bit mono
  const stub = await startStub((req, res) => {
    jsonl(res, READY, { event: 'audio', audio: pcm.toString('base64') }, FINAL);
    res.end();
  });
  t.after(() => stub.close());

  const result = await volcTest({ apiKey: KEY, voiceId: VOICE, base: stub.base });

  assert.deepEqual(result, { ok: true, message: '连接成功，已合成 1.5 秒测试音频' });
  assert.equal(stub.requests.length, 1);
  const body = stub.requests[0].body;
  assert.equal(body.text, TTS_TEXT);
  assert.equal(body.language_code, 'zh');
  assert.equal(body.output_format.sample_rate, 24000);
  assert.equal(body.voice_settings.fidelity_boost, true);
  assert.equal(body.voice_settings.dialect_boost, false);
  assert.equal(body.voice_settings.similarity_boost, false);
  assert.equal(body.enable_inline_tag, true);
  assert.equal(body.enable_markdown_filter, false);
  assert.equal(body.watermark, undefined);
  assert.equal(body.silence_duration, 0);
});

test('volcTest maps failures to a CloudTestResult', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        event: 'error',
        error: {
          type: 'authentication_error',
          code: 'invalid_api_key',
          message: 'bad key',
          request_id: 'req_test_fail',
        },
      }),
    );
  });
  t.after(() => stub.close());

  const result = await volcTest({ apiKey: KEY, voiceId: VOICE, base: stub.base });
  assert.deepEqual(result, {
    ok: false,
    code: 'auth',
    message: '火山引擎 API Key 无效，请在「设置 → 云端服务」重新填写',
    detail: 'req_test_fail',
  });
});

// ---------------------------------------------------------------- base / splitting

test('volcBase honours the environment override', () => {
  assert.equal(VOLC_DEFAULT_BASE, 'https://voice.cn-beijing.volces.com');
  const before = process.env.COSYVOICE_VOLC_BASE;
  try {
    delete process.env.COSYVOICE_VOLC_BASE;
    assert.equal(volcBase(), VOLC_DEFAULT_BASE);
    process.env.COSYVOICE_VOLC_BASE = 'https://example.test/volc///';
    assert.equal(volcBase(), 'https://example.test/volc');
  } finally {
    if (before === undefined) delete process.env.COSYVOICE_VOLC_BASE;
    else process.env.COSYVOICE_VOLC_BASE = before;
  }
});

test('splitVolcSegments keeps bracket groups intact', () => {
  // the hard cut at 10 would land inside [tag], so it moves before the tag
  const parts = splitVolcSegments('abcdef[tag]ghij', 10);
  assert.deepEqual(parts, ['abcdef', '[tag]ghij']);
  assert.deepEqual(splitVolcSegments('短文本', 3000), ['短文本']);
});

test('hard cuts never split a surrogate pair', () => {
  const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
  const isLow = (code) => code >= 0xdc00 && code <= 0xdfff;

  const inputs = [
    'a'.repeat(2999) + '😀' + 'b'.repeat(10),
    'a'.repeat(3000) + '😀' + 'b'.repeat(10),
  ];
  for (const input of inputs) {
    const parts = splitVolcSegments(input);
    assert.equal(parts.join(''), input, 'segments must reassemble the input');
    for (const part of parts) {
      assert.ok(part.length > 0);
      assert.equal(isLow(part.charCodeAt(0)), false, `segment starts with a low surrogate: ${part.slice(0, 2)}`);
      assert.equal(
        isHigh(part.charCodeAt(part.length - 1)),
        false,
        `segment ends with a high surrogate: ${part.slice(-2)}`,
      );
    }
  }
});