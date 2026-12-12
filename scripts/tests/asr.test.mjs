// ASR endpoint resolution and request body — no network, no Electron.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { asrUrl, buildAsrBody } = load('electron/cloud/asr.ts');

const ENV = 'COSYVOICE_DASHSCOPE_ASR';
const envBefore = process.env[ENV];

before(() => { delete process.env[ENV]; });
after(() => {
  if (envBefore === undefined) delete process.env[ENV];
  else process.env[ENV] = envBefore;
});

test('asr URL follows region and workspace', () => {
  assert.equal(
    asrUrl({ aliRegion: 'cn-beijing', aliWorkspace: '' }),
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  );
  assert.equal(
    asrUrl({ aliRegion: 'ap-southeast-1', aliWorkspace: '' }),
    'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  );
  assert.equal(
    asrUrl({ aliRegion: 'cn-beijing', aliWorkspace: 'team-01' }),
    'https://team-01.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  );
});

test('asr rejects Frankfurt and bad workspaces', () => {
  assert.throws(
    () => asrUrl({ aliRegion: 'eu-central-1', aliWorkspace: '' }),
    (err) => err.name === 'CloudError' && err.code === 'bad_request' && /法兰克福/.test(err.message),
  );
  assert.throws(
    () => asrUrl({ aliRegion: 'cn-beijing', aliWorkspace: '../evil' }),
    (err) => err.name === 'CloudError' && err.code === 'bad_request',
  );
});

test('environment override wins', () => {
  process.env[ENV] = 'http://127.0.0.1:9/asr';
  try {
    assert.equal(asrUrl({ aliRegion: 'cn-beijing', aliWorkspace: '' }), 'http://127.0.0.1:9/asr');
  } finally {
    delete process.env[ENV];
  }
});

test('asr body carries a wav data URI and optional language', () => {
  const audio = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
  const base = buildAsrBody(audio, '');
  assert.equal(base.model, 'qwen3-asr-flash');
  assert.deepEqual(base.parameters, { asr_options: { enable_itn: false } });
  const data = base.input.messages[0].content[0].audio;
  assert.equal(data, `data:audio/wav;base64,${Buffer.from(audio).toString('base64')}`);

  const zh = buildAsrBody(audio, 'zh');
  assert.deepEqual(zh.parameters, { asr_options: { enable_itn: false, language: 'zh' } });
});
