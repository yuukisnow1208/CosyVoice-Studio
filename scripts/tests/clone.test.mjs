// Cloud voice cloning (electron/cloud/clone.ts).
// Each provider gets a local node:http stub; nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { load } from './_load.mjs';

const clone = load('electron/cloud/clone.ts');
const {
  generatedVoiceId,
  aliPrefix,
  aliCustomizationUrl,
  minimaxClone,
  aliClone,
  volcClone,
  cloudClone,
} = clone;

const KEY = 'sk-SECRET-clone-KEY-DO-NOT-LEAK-0001';
const AUDIO = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 5, 6, 7, 8]);

async function startStub(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(parts);
      let json = null;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        json = null;
      }
      requests.push({ url: req.url, headers: req.headers, raw, text: raw.toString('utf8'), json });
      res.setHeader('Connection', 'close');
      handler(req, res, json, raw);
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

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function rejects(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.equal(String(error.message).includes(KEY), false);
    if (error.detail) assert.equal(String(error.detail).includes(KEY), false);
    return true;
  });
}

// ---------------------------------------------------------------- ids

test('generated voice ids are letter-first and safe for every provider', () => {
  for (const prefix of ['cvoice', 'Cv', 'cs']) {
    for (let i = 0; i < 20; i += 1) {
      const id = generatedVoiceId(prefix);
      assert.ok(id.startsWith(prefix));
      assert.ok(id.length >= 8 && id.length <= 256);
      assert.match(id, /^[A-Za-z][A-Za-z0-9_-]*$/);
      assert.doesNotMatch(id, /[-_]$/);
    }
  }
  const prefix = aliPrefix();
  assert.ok(prefix.length <= 10);
  assert.match(prefix, /^[A-Za-z0-9]+$/);
});

// ---------------------------------------------------------------- Ali URL

test('Ali customization URL follows region / workspace / env override', () => {
  const saved = process.env.COSYVOICE_DASHSCOPE_HTTP;
  try {
    delete process.env.COSYVOICE_DASHSCOPE_HTTP;
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'cn-beijing' }),
      'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'ap-southeast-1' }),
      'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    assert.equal(
      aliCustomizationUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'ws-123' }),
      'https://ws-123.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    assert.throws(() => aliCustomizationUrl({ aliRegion: 'eu-central-1' }), /业务空间/);
    assert.throws(
      () => aliCustomizationUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'bad/ws' }),
      /格式不对/,
    );
    process.env.COSYVOICE_DASHSCOPE_HTTP = 'http://127.0.0.1:1/customisation/';
    assert.equal(aliCustomizationUrl({ aliRegion: 'cn-beijing' }), 'http://127.0.0.1:1/customisation');
  } finally {
    if (saved == null) delete process.env.COSYVOICE_DASHSCOPE_HTTP;
    else process.env.COSYVOICE_DASHSCOPE_HTTP = saved;
  }
});

// ---------------------------------------------------------------- MiniMax

test('MiniMax uploads multipart then clones the returned file id', async (t) => {
  const stub = await startStub((req, res) => {
    if (req.url.startsWith('/v1/files/upload')) {
      send(res, 200, { file: { file_id: 987654 }, base_resp: { status_code: 0 } });
      return;
    }
    send(res, 200, { voice_id: 'server_voice_1', base_resp: { status_code: 0 } });
  });
  t.after(() => stub.close());

  const out = await minimaxClone({
    apiKey: KEY,
    groupId: '123456',
    region: 'cn',
    audio: AUDIO,
    base: stub.base,
    signal: new AbortController().signal,
  });

  assert.equal(out.ok, true);
  assert.equal(out.provider, 'minimax');
  assert.equal(out.voiceId, 'server_voice_1');

  const upload = stub.requests[0];
  assert.match(upload.url, /^\/v1\/files\/upload\?GroupId=123456$/);
  assert.equal(upload.headers.authorization, `Bearer ${KEY}`);
  assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(upload.text, /name="purpose"\r\n\r\nvoice_clone/);
  assert.match(upload.text, /filename="clone\.wav"/);
  assert.match(upload.text, /Content-Type: audio\/wav/);

  const body = stub.requests[1].json;
  assert.equal(stub.requests[1].url, '/v1/voice_clone?GroupId=123456');
  assert.equal(body.file_id, 987654);
  assert.match(body.voice_id, /^cvoice[A-Za-z0-9]+$/);
});

test('MiniMax base_resp errors map without leaking the key', async (t) => {
  const stub = await startStub((_req, res) =>
    send(res, 200, { base_resp: { status_code: 1004, status_msg: 'login fail' } }),
  );
  t.after(() => stub.close());

  await rejects(
    minimaxClone({
      apiKey: KEY,
      groupId: '',
      audio: AUDIO,
      base: stub.base,
      signal: new AbortController().signal,
    }),
    'auth',
  );
  // no GroupId -> no query string
  assert.equal(stub.requests[0].url, '/v1/files/upload');
});

// ---------------------------------------------------------------- Ali

test('Ali sends the enrollment data URI and keeps the target model', async (t) => {
  const stub = await startStub((_req, res) =>
    send(res, 200, { output: { voice_id: 'cosyvoice-ali-1' } }),
  );
  t.after(() => stub.close());

  const out = await aliClone({
    apiKey: KEY,
    url: stub.base,
    audio: AUDIO,
    targetModel: 'qwen-audio-3.0-tts-plus',
    signal: new AbortController().signal,
  });

  assert.equal(out.ok, true);
  assert.equal(out.provider, 'ali');
  assert.equal(out.voiceId, 'cosyvoice-ali-1');
  assert.equal(out.model, 'qwen-audio-3.0-tts-plus');

  const req = stub.requests[0];
  assert.equal(req.headers.authorization, `Bearer ${KEY}`);
  assert.equal(req.json.model, 'voice-enrollment');
  assert.equal(req.json.input.action, 'create_voice');
  assert.equal(req.json.input.target_model, 'qwen-audio-3.0-tts-plus');
  assert.match(req.json.input.prefix, /^[A-Za-z0-9]{1,10}$/);
  assert.deepEqual(req.json.input.language_hints, ['zh']);
  assert.equal(req.json.input.enable_volume_normalization, 'false');
  assert.ok(req.json.input.audio.startsWith('data:audio/wav;base64,'));
  assert.equal(
    Buffer.from(req.json.input.audio.split(',')[1], 'base64').equals(Buffer.from(AUDIO)),
    true,
  );
});

test('Ali error codes map to stable categories', async (t) => {
  const stub = await startStub((_req, res) =>
    send(res, 400, { code: 'InvalidApiKey', message: 'bad key' }),
  );
  t.after(() => stub.close());

  await rejects(
    aliClone({
      apiKey: KEY,
      url: stub.base,
      audio: AUDIO,
      targetModel: 'qwen-audio-3.0-tts-plus',
      signal: new AbortController().signal,
    }),
    'auth',
  );
});

// ---------------------------------------------------------------- Volc

test('Volc posts the custom speaker clone body and accepts status 2', async (t) => {
  const saved = process.env.COSYVOICE_VOLC_BASE;
  const stub = await startStub((_req, res) => {
    res.setHeader('x-tt-logid', 'log-1');
    send(res, 200, { code: 0, speaker_id: 'S_abc123', status: 2 });
  });
  process.env.COSYVOICE_VOLC_BASE = stub.base;
  t.after(async () => {
    if (saved == null) delete process.env.COSYVOICE_VOLC_BASE;
    else process.env.COSYVOICE_VOLC_BASE = saved;
    await stub.close();
  });

  const out = await volcClone({
    apiKey: KEY,
    audio: AUDIO,
    language: 0,
    signal: new AbortController().signal,
  });

  assert.equal(out.ok, true);
  assert.equal(out.provider, 'volc');
  assert.equal(out.voiceId, 'S_abc123');

  const req = stub.requests[0];
  assert.equal(req.url, '/api/v3/tts/voice_clone');
  assert.equal(req.headers['x-api-key'], KEY);
  assert.match(req.headers['x-api-request-id'], /^[0-9a-f-]{36}$/);
  assert.equal(req.json.speaker_id, 'custom_speaker_id');
  assert.match(req.json.custom_speaker_id, /^Cv[A-Za-z0-9]+$/);
  assert.equal(req.json.audio.format, 'wav');
  assert.equal(
    Buffer.from(req.json.audio.data, 'base64').equals(Buffer.from(AUDIO)),
    true,
  );
  assert.equal(req.json.language, 0);
});

test('Volc rejects an unfinished speaker and reports the log id', async (t) => {
  const saved = process.env.COSYVOICE_VOLC_BASE;
  const stub = await startStub((_req, res) => {
    res.setHeader('x-tt-logid', 'log-2');
    send(res, 200, { code: 0, speaker_id: 'S_pending', status: 1 });
  });
  process.env.COSYVOICE_VOLC_BASE = stub.base;
  t.after(async () => {
    if (saved == null) delete process.env.COSYVOICE_VOLC_BASE;
    else process.env.COSYVOICE_VOLC_BASE = saved;
    await stub.close();
  });

  await assert.rejects(
    volcClone({
      apiKey: KEY,
      audio: AUDIO,
      language: 0,
      signal: new AbortController().signal,
    }),
    (error) => {
      assert.equal(error.code, 'server');
      assert.equal(error.detail, 'log-2');
      assert.equal(String(error.message).includes(KEY), false);
      return true;
    },
  );
});

// ---------------------------------------------------------------- dispatch

test('cloudClone requires an Ali target model and clamps Volc language', async (t) => {
  await assert.rejects(
    cloudClone({
      req: { provider: 'ali', name: 'x', audio: AUDIO },
      apiKey: KEY,
      prefs: { aliRegion: 'cn-beijing', minimaxRegion: 'cn' },
      signal: new AbortController().signal,
    }),
    /绑定/,
  );

  const saved = process.env.COSYVOICE_VOLC_BASE;
  const stub = await startStub((_req, res) =>
    send(res, 200, { code: 0, speaker_id: 'S_ok', status: 4 }),
  );
  process.env.COSYVOICE_VOLC_BASE = stub.base;
  t.after(async () => {
    if (saved == null) delete process.env.COSYVOICE_VOLC_BASE;
    else process.env.COSYVOICE_VOLC_BASE = saved;
    await stub.close();
  });

  const out = await cloudClone({
    req: { provider: 'volc', name: 'x', audio: AUDIO, language: -3.7 },
    apiKey: KEY,
    prefs: { aliRegion: 'cn-beijing', minimaxRegion: 'cn' },
    signal: new AbortController().signal,
  });
  assert.equal(out.ok, true);
  assert.equal(stub.requests[0].json.language, 0);
});
