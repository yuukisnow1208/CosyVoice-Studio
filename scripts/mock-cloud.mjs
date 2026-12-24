// Independent protocol mock for the cloud features (0.4.0).
//
// Built ONLY from the protocol research (pm/research/deepseek.md,
// volcengine-tts.md, aliyun-tts.md) and electron/cloud/contract.ts / core.ts.
// It is deliberately written without looking at the real client modules, so it
// can catch misreadings of the protocols.
//
// One HTTP server on `port`; the same port upgrades WebSocket requests on
// /api-ws/v1/inference (DashScope / Bailian Qwen-Audio-TTS).
//
//   import { startMockCloud } from './mock-cloud.mjs';
//   const mock = await startMockCloud();
//   // mock.base / mock.volcBase / mock.deepseekBase / mock.dashscopeWs
//   // mock.requests, mock.close()
//
// Direct run:  node scripts/mock-cloud.mjs --port 18080
//   prints {"ready":true,"port":18080} and serves until killed.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const VOLC_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
// DashScope allows 8000/16000/22050/24000/44100/48000 (no 32000), per aliyun-tts.md §3.8.
const ALI_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 44100, 48000]);
const MAGIC_KEYS = new Set([
  'mock-ok', 'mock-bad', 'mock-poor', 'mock-busy', 'mock-slow', 'mock-drop', 'mock-trunc', 'mock-silent',
  'mock-noalign', 'mock-deploying', 'mock-async-fail', 'mock-async-poll-error',
  'mock-async-download-fail', 'mock-async-pending'
]);
const ALI_WS_PATH = '/api-ws/v1/inference';
const ALI_CUSTOMIZATION_PATH = '/api/v1/services/audio/tts/customization';
const ASR_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
const ASR_TEXT = '这是模拟识别的文字。';
const QWEN3_TTS_MODEL = 'qwen3-tts-flash';
const ALI_CLONE_TARGETS = new Set([
  'qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus',
  'qwen-audio-3.0-tts-flash', 'qwen-audio-3.0-tts-plus', 'qwen3-tts-flash'
]);
const ALI_DESIGN_TARGETS = new Set([
  'qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'
]);
const ALI_DESIGN_SAMPLE_RATES = new Set([16000, 24000, 48000]);
const ALI_DESIGN_FORMATS = new Set(['wav', 'pcm', 'mp3']);
const MINIMAX_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100]);
const MINIMAX_SYNC_PATH = '/v1/t2a_v2';
const MINIMAX_ASYNC_PATH = '/v1/t2a_async_v2';
const MINIMAX_QUERY_PATH = '/v1/query/t2a_async_query_v2';
const MINIMAX_RETRIEVE_PATH = '/v1/files/retrieve';
const MINIMAX_DOWNLOAD_PREFIX = '/v1/files/download/';
const MINIMAX_DESIGN_PATH = '/v1/voice_design';
const CJK = /[㐀-䶿一-鿿豈-﫿]/;

// ---------------------------------------------------------------- helpers

/** Same algorithm as maskSecret() in electron/cloud/core.ts. */
function maskSecret(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (v.length <= 8) return '…' + v.slice(-2);
  return v.slice(0, 3) + '…' + v.slice(-4);
}

/** Copy headers, masking anything that carries a key. */
function maskHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const v = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    if (name.toLowerCase() === 'authorization') {
      const m = /^(\s*bearer\s+)(.+)$/i.exec(v);
      out[name] = m ? m[1] + maskSecret(m[2]) : maskSecret(v);
    } else if (name.toLowerCase() === 'x-api-key') {
      out[name] = maskSecret(v);
    } else {
      out[name] = v;
    }
  }
  return out;
}

function bearerKey(headers) {
  const raw = headers && headers.authorization;
  const value = Array.isArray(raw) ? raw.join(' ') : raw;
  if (!value) return '';
  const m = /^\s*bearer\s+(.+)$/i.exec(String(value));
  return m ? m[1].trim() : '';
}

/** Unknown keys behave like mock-ok; only the documented magic keys change behaviour. */
function keyKind(key) {
  return MAGIC_KEYS.has(key) ? key : 'mock-ok';
}

function sendJson(res, status, obj) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function deepseekError(message, type, code) {
  return { error: { message, type, param: null, code } };
}

function volcErrorBody(type, code, message) {
  return {
    event: 'error',
    error: { type, code, message, param: null, request_id: randomUUID() }
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return { raw, json: null };
  try {
    return { raw, json: JSON.parse(raw) };
  } catch {
    return { raw, json: undefined };
  }
}

/** 440 Hz, signed 16-bit little-endian mono sine. */
function sinePcm(seconds, rate) {
  const samples = Math.max(0, Math.round(seconds * rate));
  const buf = Buffer.alloc(samples * 2);
  const amp = Math.round(0.25 * 32767);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(amp * Math.sin((2 * Math.PI * 440 * i) / rate));
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return buf;
}

function splitPcm(pcm, wantedParts) {
  const samples = Math.floor(pcm.length / 2);
  if (samples <= 0) return [pcm];
  const count = Math.max(1, Math.min(wantedParts, samples));
  const out = [];
  let prev = 0;
  for (let i = 1; i <= count; i++) {
    const end = Math.floor((samples * i) / count) * 2;
    out.push(pcm.subarray(prev, end));
    prev = end;
  }
  return out;
}

function wavBytes(pcm, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function requestOrigin(req) {
  const host = req && req.headers && req.headers.host;
  return host ? `http://${host}` : 'http://127.0.0.1';
}

function sendBytes(res, status, contentType, bytes, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': bytes.length,
    ...headers
  });
  res.end(bytes);
}

function minimaxErrorBody(statusCode, statusMsg) {
  return { base_resp: { status_code: statusCode, status_msg: statusMsg } };
}

function minimaxSubtitles(text, seconds) {
  const chars = Array.from(String(text || ''));
  const sentences = [];
  let start = 0;
  for (let i = 0; i < chars.length; i++) {
    if (/[。！？!?；;\n]/.test(chars[i])) {
      sentences.push(chars.slice(start, i + 1).join(''));
      start = i + 1;
    }
  }
  if (start < chars.length) sentences.push(chars.slice(start).join(''));
  const list = sentences.filter((s) => s.length > 0);
  if (list.length === 0) return [];
  const total = Math.max(1, chars.length);
  const unit = (seconds * 1000) / total;
  let cursor = 0;
  return list.map((sentence) => {
    const len = Array.from(sentence).length;
    const begin = Math.round(cursor * unit);
    cursor += len;
    const end = Math.max(begin + 1, Math.round(cursor * unit));
    return { text: sentence, time_begin: begin, time_end: end };
  });
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && part.type === 'text' && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/** Task 1 pins the user message: `<<<原文` / original / `原文>>>` lines. */
function extractOriginal(userText) {
  const lines = String(userText ?? '').split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '<<<原文') {
      start = i;
      break;
    }
  }
  if (start >= 0) {
    for (let j = lines.length - 1; j > start; j--) {
      if (lines[j].trim() === '原文>>>') return lines.slice(start + 1, j).join('\n');
    }
  }
  return String(userText ?? '');
}

/** local target: wrap the first two CJK characters (at the start for CJK text). */
function wrapFirstCjk(text) {
  if (!text) return text;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    if (CJK.test(text[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) {
    const end = Math.min(2, text.length);
    return `<strong>${text.slice(0, end)}</strong>${text.slice(end)}`;
  }
  let end = start + 1;
  while (end < text.length && end < start + 2 && CJK.test(text[end])) end++;
  return text.slice(0, start) + `<strong>${text.slice(start, end)}</strong>` + text.slice(end);
}

function buildPolishContent(messages) {
  const systemText = messages
    .filter((m) => m && m.role === 'system')
    .map((m) => contentText(m.content))
    .join('\n');
  let userText = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === 'user') {
      userText = contentText(messages[i].content);
      break;
    }
  }
  const original = extractOriginal(userText);
  const text = systemText.includes('<strong>')
    ? wrapFirstCjk(original)
    : '[happy]' + original;
  return JSON.stringify({ text, instruction: '自然亲切', chips: [], notes: ['模拟润色'] });
}

// ---------------------------------------------------------------- mock server

/**
 * @param {{ port?: number }} [opts]
 * @returns {Promise<{
 *   port: number, base: string, volcBase: string, deepseekBase: string,
 *   dashscopeWs: string, requests: object[], close(): Promise<void>
 * }>}
 */
export async function startMockCloud({ port = 0 } = {}) {
  /** @type {{provider: string, path: string, headers: object, body: unknown}[]} */
  const requests = [];
  const timers = new Set();
  const sockets = new Set();
  const minimaxAsyncTasks = new Map();
  const minimaxAsyncFiles = new Map();
  let closed = false;

  const track = (timer) => {
    timers.add(timer);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  };
  const clearAllTimers = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };

  /** Cancellable delay that also resolves when the response closes. */
  const sleep = (ms, res) =>
    new Promise((resolve) => {
      if (closed || (res && res.destroyed)) return resolve();
      let timer;
      const done = () => {
        clearTimeout(timer);
        timers.delete(timer);
        if (res) res.removeListener('close', done);
        resolve();
      };
      timer = setTimeout(done, ms);
      track(timer);
      if (res) res.once('close', done);
    });

  const record = (provider, path, headers, body) => {
    requests.push({ provider, path, headers: maskHeaders(headers), body });
  };

  // -------------------------------------------------------------- DeepSeek

  async function handleDeepSeek(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('deepseek', pathname, req.headers, body);

    const key = bearerKey(req.headers);
    if (!key) {
      return sendJson(res, 401, deepseekError('Authentication Fails (missing key)', 'authentication_error', 'authentication_error'));
    }
    const kind = keyKind(key);
    if (kind === 'mock-bad') {
      return sendJson(res, 401, deepseekError('Authentication Fails (governor)', 'authentication_error', 'authentication_error'));
    }
    if (kind === 'mock-busy') {
      return sendJson(res, 429, deepseekError('Rate limit reached for requests', 'rate_limit_error', 'rate_limit_exceeded'));
    }

    if (pathname === '/user/balance') {
      if (kind === 'mock-poor') {
        return sendJson(res, 200, {
          is_available: false,
          balance_infos: [
            { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }
          ]
        });
      }
      return sendJson(res, 200, {
        is_available: true,
        balance_infos: [
          { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }
        ]
      });
    }

    if (pathname === '/models') {
      return sendJson(res, 200, {
        object: 'list',
        data: [
          { id: 'deepseek-flash', object: 'model', owned_by: 'deepseek' },
          { id: 'deepseek-v4-pro', object: 'model', owned_by: 'deepseek' }
        ]
      });
    }

    // POST /chat/completions
    if (req.method !== 'POST') {
      return sendJson(res, 405, deepseekError('Method not allowed', 'invalid_request_error', 'method_not_allowed'));
    }
    if (kind === 'mock-poor') {
      return sendJson(res, 402, deepseekError('Insufficient Balance', 'insufficient_quota', 'insufficient_quota'));
    }
    if (json === undefined) {
      return sendJson(res, 400, deepseekError('Request body is not valid JSON', 'invalid_request_error', 'invalid_json'));
    }
    if (!json || typeof json !== 'object') {
      return sendJson(res, 400, deepseekError('Request body must be a JSON object', 'invalid_request_error', 'invalid_request'));
    }
    if (!Array.isArray(json.messages) || json.messages.length === 0) {
      return sendJson(res, 400, deepseekError('messages must be a non-empty array', 'invalid_request_error', 'invalid_request'));
    }
    if (!json.thinking || json.thinking.type !== 'disabled') {
      return sendJson(res, 400, deepseekError('thinking.type must be "disabled"', 'invalid_request_error', 'invalid_request'));
    }
    if (!json.response_format || json.response_format.type !== 'json_object') {
      return sendJson(res, 400, deepseekError('response_format.type must be "json_object"', 'invalid_request_error', 'invalid_request'));
    }

    const truncated = kind === 'mock-trunc';
    const content = truncated ? '{"text":"' : buildPolishContent(json.messages);
    const completion = {
      id: 'chatcmpl-mock-' + randomUUID().slice(0, 8),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: typeof json.model === 'string' ? json.model : 'deepseek-flash',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          logprobs: null,
          finish_reason: truncated ? 'length' : 'stop'
        }
      ],
      usage: {
        prompt_tokens: 42,
        completion_tokens: content.length,
        total_tokens: 42 + content.length,
        prompt_tokens_details: { cached_tokens: 0 }
      },
      system_fingerprint: 'mock-cloud'
    };
    return sendJson(res, 200, completion);
  }

  // -------------------------------------------------------------- DashScope Qwen3 TTS

  async function handleQwen3Tts(req, res, json, kind) {
    if (json.model !== QWEN3_TTS_MODEL) {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'model is not supported' });
    }
    const input = json.input && typeof json.input === 'object' ? json.input : null;
    const text = input && typeof input.text === 'string' ? input.text : '';
    const voice = input && typeof input.voice === 'string' ? input.voice.trim() : '';
    if (!text.trim()) {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'input.text is required' });
    }
    if (!voice) {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'input.voice is required' });
    }
    if (kind === 'mock-slow') {
      await sleep(60000, res);
      if (closed || res.destroyed) return;
    }
    const rate = 24000;
    const chars = Array.from(text).length;
    const seconds = Math.min(0.05 * chars, 2);
    const pcm = sinePcm(seconds, rate);
    const wav = wavBytes(pcm, rate);
    return sendJson(res, 200, {
      request_id: 'qwen3-tts-mock-' + randomUUID().slice(0, 8),
      output: {
        audio: {
          data: wav.toString('base64'),
          sample_rate: rate,
          format: 'wav'
        },
        finish_reason: 'stop'
      },
      usage: { characters: chars, input_tokens: chars, output_tokens: chars, total_tokens: chars * 2 }
    });
  }

  // -------------------------------------------------------------- DashScope ASR

  async function handleAsr(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('asr', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, { code: 'InvalidParameter', message: 'Method not allowed' });
    }
    const key = bearerKey(req.headers);
    if (!key) {
      return sendJson(res, 401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.' });
    }
    const kind = keyKind(key);
    if (kind === 'mock-bad') {
      return sendJson(res, 401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.' });
    }
    if (kind === 'mock-poor') {
      return sendJson(res, 402, {
        code: 'Arrearage',
        message: 'Access denied, please make sure your account is in good standing.'
      });
    }
    if (kind === 'mock-busy') {
      return sendJson(res, 429, {
        code: 'Throttling.RateQuota',
        message: 'Requests rate limit exceeded, please try again later.'
      });
    }
    if (json === undefined || !json || typeof json !== 'object') {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'Request body is not valid JSON' });
    }
    if (json.model === QWEN3_TTS_MODEL) {
      return await handleQwen3Tts(req, res, json, kind);
    }
    if (json.model !== 'qwen3-asr-flash') {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'model is not supported' });
    }
    const content = json.input && json.input.messages && json.input.messages[0]
      ? json.input.messages[0].content
      : null;
    const audio = Array.isArray(content)
      ? content.map((p) => (p && typeof p.audio === 'string' ? p.audio : '')).find(Boolean)
      : '';
    const match = typeof audio === 'string'
      ? /^data:audio\/wav;base64,([A-Za-z0-9+/=]+)$/.exec(audio)
      : null;
    const audioBytes = match ? Buffer.from(match[1], 'base64').length : 0;
    if (!audioBytes) {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'audio is required' });
    }

    if (kind === 'mock-slow') {
      await sleep(60000, res);
      if (closed || res.destroyed) return;
    }

    const text = kind === 'mock-silent' ? '' : ASR_TEXT;
    return sendJson(res, 200, {
      request_id: 'asr-mock-' + randomUUID().slice(0, 8),
      output: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: [{ text }],
              annotations: [{ language: 'zh' }]
            }
          }
        ]
      },
      usage: { seconds: 1, input_tokens: 24, output_tokens: 12, total_tokens: 36 }
    });
  }

  // -------------------------------------------------------------- DashScope customization

  async function handleAliCustomization(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('ali', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, { code: 'InvalidParameter', message: 'Method not allowed' });
    }
    const key = bearerKey(req.headers);
    if (!key) {
      return sendJson(res, 401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.' });
    }
    const kind = keyKind(key);
    if (kind === 'mock-bad') {
      return sendJson(res, 401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.' });
    }
    if (kind === 'mock-poor') {
      return sendJson(res, 402, {
        code: 'Arrearage',
        message: 'Access denied, please make sure your account is in good standing.'
      });
    }
    if (kind === 'mock-busy') {
      return sendJson(res, 429, {
        code: 'Throttling.RateQuota',
        message: 'Requests rate limit exceeded, please try again later.'
      });
    }
    if (json === undefined || !json || typeof json !== 'object') {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'Request body is not valid JSON' });
    }
    if (json.model !== 'voice-enrollment') {
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'model is not supported' });
    }
    const input = json.input && typeof json.input === 'object' ? json.input : {};
    const action = input.action;
    if (action === 'list_voice') {
      return sendJson(res, 200, {
        request_id: 'ali-mock-' + randomUUID().slice(0, 8),
        output: { voice_list: [] },
        usage: {}
      });
    }
    if (action === 'create_voice') {
      // Voice design: target_model + voice_prompt + preview_text.
      if (typeof input.voice_prompt === 'string') {
        const target = typeof input.target_model === 'string' ? input.target_model : '';
        if (!ALI_DESIGN_TARGETS.has(target)) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'target_model is not supported'
          });
        }
        const prompt = input.voice_prompt.trim();
        if (!prompt || prompt.length > 500) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'voice_prompt must be 1-500 characters'
          });
        }
        const preview = typeof input.preview_text === 'string' ? input.preview_text.trim() : '';
        if (preview.length < 15 || preview.length > 200) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'preview_text must be 15-200 characters'
          });
        }
        if (input.prefix !== undefined && input.prefix !== '') {
          if (typeof input.prefix !== 'string' || !/^[A-Za-z0-9]{1,10}$/.test(input.prefix)) {
            return sendJson(res, 400, {
              code: 'InvalidParameter',
              message: 'prefix must be letters/digits, at most 10 characters'
            });
          }
        }
        const hints = input.language_hints;
        if (hints !== undefined) {
          if (
            !Array.isArray(hints) ||
            hints.some((h) => h !== 'zh' && h !== 'en') ||
            hints.length === 0
          ) {
            return sendJson(res, 400, {
              code: 'InvalidParameter',
              message: 'language_hints only supports zh and en'
            });
          }
        }
        const params = json.parameters && typeof json.parameters === 'object' ? json.parameters : {};
        const rate = params.sample_rate === undefined ? 24000 : Number(params.sample_rate);
        if (!ALI_DESIGN_SAMPLE_RATES.has(rate)) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'sample_rate must be 16000, 24000 or 48000'
          });
        }
        const format = params.response_format === undefined ? 'wav' : params.response_format;
        if (!ALI_DESIGN_FORMATS.has(format)) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'response_format must be wav, pcm or mp3'
          });
        }
        if (kind === 'mock-slow') {
          await sleep(60000, res);
          if (closed || res.destroyed) return;
        }
        const prefix =
          typeof input.prefix === 'string' && input.prefix
            ? input.prefix
            : randomUUID().replace(/-/g, '').slice(0, 8);
        const voiceId = `design_${prefix}_${randomUUID().slice(0, 8)}`;
        const pcm = sinePcm(0.2, rate);
        const previewBytes = format === 'wav' ? wavBytes(pcm, rate) : pcm;
        const status = kind === 'mock-deploying' ? 'DEPLOYING' : 'OK';
        return sendJson(res, 200, {
          request_id: 'ali-design-mock-' + randomUUID().slice(0, 8),
          output: {
            voice_id: voiceId,
            target_model: target,
            status,
            preview_audio: {
              data: previewBytes.toString('base64'),
              sample_rate: rate,
              response_format: format
            }
          },
          usage: {}
        });
      }
      // Voice clone: audio payload + target_model.
      if (typeof input.audio === 'string' && input.audio) {
        const target = typeof input.target_model === 'string' ? input.target_model : '';
        if (!ALI_CLONE_TARGETS.has(target)) {
          return sendJson(res, 400, {
            code: 'InvalidParameter',
            message: 'target_model is not supported'
          });
        }
        const prefix =
          typeof input.prefix === 'string' && input.prefix
            ? input.prefix
            : randomUUID().replace(/-/g, '').slice(0, 8);
        return sendJson(res, 200, {
          request_id: 'ali-clone-mock-' + randomUUID().slice(0, 8),
          output: { voice_id: `clone_${prefix}_${randomUUID().slice(0, 8)}`, status: 'OK' },
          usage: {}
        });
      }
      return sendJson(res, 400, { code: 'InvalidParameter', message: 'audio or voice_prompt is required' });
    }
    return sendJson(res, 400, { code: 'InvalidParameter', message: 'action is not supported' });
  }

  // -------------------------------------------------------------- MiniMax

  function checkMinimaxAuth(req, res) {
    const key = bearerKey(req.headers);
    if (!key) {
      sendJson(res, 401, minimaxErrorBody(1004, 'invalid api key'));
      return null;
    }
    const kind = keyKind(key);
    if (kind === 'mock-bad') {
      sendJson(res, 401, minimaxErrorBody(1004, 'invalid api key'));
      return null;
    }
    if (kind === 'mock-poor') {
      sendJson(res, 402, minimaxErrorBody(1008, 'insufficient balance'));
      return null;
    }
    if (kind === 'mock-busy') {
      sendJson(res, 429, minimaxErrorBody(1002, 'rate limit exceeded'));
      return null;
    }
    return { key, kind };
  }

  function validateMinimaxBody(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return { error: 'request body is not valid JSON object' };
    }
    const model = typeof json.model === 'string' ? json.model.trim() : '';
    const text = typeof json.text === 'string' ? json.text : '';
    if (!model) return { error: 'model is required' };
    if (!text) return { error: 'text is required' };
    const voice = json.voice_setting;
    const voiceId = voice && typeof voice === 'object' && typeof voice.voice_id === 'string'
      ? voice.voice_id.trim()
      : '';
    if (!voiceId) return { error: 'voice_setting.voice_id is required' };
    const audio = json.audio_setting;
    const rate = audio && typeof audio === 'object' ? Number(audio.sample_rate) : Number.NaN;
    if (!MINIMAX_SAMPLE_RATES.has(rate)) {
      return { error: 'audio_setting.sample_rate is not supported' };
    }
    return { model, text, rate };
  }

  async function handleMinimaxDesign(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('minimax', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, minimaxErrorBody(2011, 'Method not allowed'));
    }
    const auth = checkMinimaxAuth(req, res);
    if (!auth) return;
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return sendJson(res, 400, minimaxErrorBody(2011, 'request body must be a JSON object'));
    }
    const prompt = typeof json.prompt === 'string' ? json.prompt.trim() : '';
    if (!prompt || prompt.length > 500) {
      return sendJson(res, 400, minimaxErrorBody(2011, 'prompt must be 1-500 characters'));
    }
    const previewText = typeof json.preview_text === 'string' ? json.preview_text.trim() : '';
    if (!previewText || previewText.length > 500) {
      return sendJson(res, 400, minimaxErrorBody(2011, 'preview_text must be 1-500 characters'));
    }
    if (auth.kind === 'mock-slow') {
      await sleep(60000, res);
      if (closed || res.destroyed) return;
    }
    const traceId = 'mm-design-mock-' + randomUUID().slice(0, 8);
    const voiceId = 'mm_design_' + randomUUID().replace(/-/g, '').slice(0, 12);
    const pcm = sinePcm(0.2, 24000);
    const trialAudio = auth.kind === 'mock-silent'
      ? ''
      : wavBytes(pcm, 24000).toString('hex');
    return sendJson(res, 200, {
      voice_id: voiceId,
      trial_audio: trialAudio,
      trace_id: traceId,
      base_resp: { status_code: 0, status_msg: 'success' }
    });
  }

  async function handleMinimaxSync(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('minimax', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, minimaxErrorBody(2011, 'Method not allowed'));
    }
    const auth = checkMinimaxAuth(req, res);
    if (!auth) return;
    const parsed = validateMinimaxBody(json);
    if (parsed.error) return sendJson(res, 400, minimaxErrorBody(2011, parsed.error));

    if (auth.kind === 'mock-slow') {
      await sleep(60000, res);
      if (closed || res.destroyed) return;
    }

    const traceId = 'mm-sync-mock-' + randomUUID().slice(0, 8);
    const chars = Array.from(parsed.text).length;
    const seconds = Math.min(0.05 * chars, 3);
    const pcm = auth.kind === 'mock-silent' ? Buffer.alloc(0) : sinePcm(seconds, parsed.rate);
    const parts = splitPcm(pcm, 2);
    const subtitles =
      json.subtitle_enable === true && auth.kind !== 'mock-noalign'
        ? minimaxSubtitles(parsed.text, seconds)
        : null;

    if (!closed && !res.destroyed) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'trace-id': traceId
      });
    }
    for (let i = 0; i < parts.length; i++) {
      if (closed || res.destroyed) return;
      const last = i === parts.length - 1;
      if (auth.kind === 'mock-trunc' && last) {
        res.end();
        return;
      }
      const data = {
        audio: parts[i].toString('hex'),
        status: last ? 2 : 1
      };
      if (last && subtitles) data.subtitles = subtitles;
      res.write(`data: ${JSON.stringify({
        data,
        trace_id: traceId,
        extra_info: { sample_rate: parsed.rate }
      })}\n\n`);
      if (i === 0 && auth.kind === 'mock-drop') {
        await sleep(2, res);
        if (!closed && !res.destroyed) res.destroy();
        return;
      }
      await sleep(1, res);
    }
    if (!closed && !res.destroyed) res.end();
  }

  async function handleMinimaxAsyncCreate(req, res, pathname, url) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('minimax', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, minimaxErrorBody(2011, 'Method not allowed'));
    }
    const auth = checkMinimaxAuth(req, res);
    if (!auth) return;
    const parsed = validateMinimaxBody(json);
    if (parsed.error) return sendJson(res, 400, minimaxErrorBody(2011, parsed.error));

    if (auth.kind === 'mock-slow') {
      await sleep(60000, res);
      if (closed || res.destroyed) return;
    }

    const taskId = 'mm-async-mock-' + randomUUID().replace(/-/g, '').slice(0, 12);
    const fileId = 'f-' + randomUUID().replace(/-/g, '').slice(0, 12);
    const traceId = 'mm-async-mock-' + randomUUID().slice(0, 8);
    minimaxAsyncTasks.set(taskId, {
      text: parsed.text,
      rate: parsed.rate,
      subtitleEnable: json.subtitle_enable === true,
      kind: auth.kind,
      polls: 0,
      fileId,
      traceId,
      groupId: url.searchParams.get('GroupId') || ''
    });
    return sendJson(res, 200, {
      task_id: taskId,
      task_status: 'Processing',
      trace_id: traceId,
      base_resp: { status_code: 0, status_msg: 'success' }
    });
  }

  async function handleMinimaxQuery(req, res, pathname, url) {
    record('minimax', pathname, req.headers, null);
    if (req.method !== 'GET') {
      return sendJson(res, 405, minimaxErrorBody(2011, 'Method not allowed'));
    }
    const auth = checkMinimaxAuth(req, res);
    if (!auth) return;
    const taskId = url.searchParams.get('task_id') || '';
    if (!taskId) return sendJson(res, 400, minimaxErrorBody(2011, 'task_id is required'));
    const task = minimaxAsyncTasks.get(taskId);
    if (!task) return sendJson(res, 404, minimaxErrorBody(2015, 'task not found'));

    const processing = {
      task_id: taskId,
      status: 'Processing',
      task_status: 'Processing',
      trace_id: task.traceId,
      base_resp: { status_code: 0, status_msg: 'success' }
    };
    if (task.kind === 'mock-async-pending') return sendJson(res, 200, processing);
    if (task.kind === 'mock-async-poll-error') {
      return sendJson(res, 500, minimaxErrorBody(1010, 'mock query error'));
    }
    if (task.kind === 'mock-async-fail') {
      return sendJson(res, 200, {
        task_id: taskId,
        status: 'Failed',
        task_status: 'Failed',
        status_msg: 'mock async task failed',
        trace_id: task.traceId,
        base_resp: { status_code: 0, status_msg: 'success' }
      });
    }

    task.polls += 1;
    if (task.polls < 2) return sendJson(res, 200, processing);

    const chars = Array.from(task.text).length;
    const seconds = Math.min(0.05 * chars, 3);
    if (!minimaxAsyncFiles.has(task.fileId)) {
      const pcm = sinePcm(seconds, task.rate);
      minimaxAsyncFiles.set(task.fileId, { buf: wavBytes(pcm, task.rate), rate: task.rate });
    }
    const filePath = task.kind === 'mock-async-download-fail'
      ? `${MINIMAX_DOWNLOAD_PREFIX}fail-${task.fileId}.wav`
      : `${MINIMAX_DOWNLOAD_PREFIX}${task.fileId}.wav`;
    const response = {
      task_id: taskId,
      status: 'Success',
      task_status: 'Success',
      file_id: task.fileId,
      file_url: requestOrigin(req) + filePath,
      trace_id: task.traceId,
      base_resp: { status_code: 0, status_msg: 'success' }
    };
    if (task.subtitleEnable && task.kind !== 'mock-noalign') {
      const subtitles = minimaxSubtitles(task.text, seconds);
      if (subtitles.length) response.subtitles = subtitles;
    }
    return sendJson(res, 200, response);
  }

  async function handleMinimaxRetrieve(req, res, pathname, url) {
    record('minimax', pathname, req.headers, null);
    if (req.method !== 'GET') {
      return sendJson(res, 405, minimaxErrorBody(2011, 'Method not allowed'));
    }
    const auth = checkMinimaxAuth(req, res);
    if (!auth) return;
    const fileId = url.searchParams.get('file_id') || '';
    if (!fileId || !minimaxAsyncFiles.has(fileId)) {
      return sendJson(res, 404, minimaxErrorBody(2015, 'file not found'));
    }
    return sendJson(res, 200, {
      file: {
        file_id: fileId,
        file_url: `${requestOrigin(req)}${MINIMAX_DOWNLOAD_PREFIX}${fileId}.wav`
      },
      base_resp: { status_code: 0, status_msg: 'success' }
    });
  }

  async function handleMinimaxDownload(req, res, pathname) {
    record('minimax', pathname, req.headers, null);
    if (req.method !== 'GET') {
      return sendBytes(res, 405, 'text/plain; charset=utf-8', Buffer.from('Method not allowed'));
    }
    const rawId = decodeURIComponent(pathname.slice(MINIMAX_DOWNLOAD_PREFIX.length));
    const id = rawId.endsWith('.wav') ? rawId.slice(0, -4) : rawId;
    if (id.startsWith('fail-')) {
      return sendBytes(res, 500, 'text/plain; charset=utf-8', Buffer.from('mock download failed'));
    }
    const file = minimaxAsyncFiles.get(id);
    if (!file) {
      return sendBytes(res, 404, 'text/plain; charset=utf-8', Buffer.from('file not found'));
    }
    return sendBytes(res, 200, 'audio/wav', file.buf);
  }

  // -------------------------------------------------------------- Volcengine

  async function handleVolc(req, res, pathname) {
    const { raw, json } = await readJson(req);
    const body = json === undefined ? raw : json;
    record('volc', pathname, req.headers, body);

    if (req.method !== 'POST') {
      return sendJson(res, 405, volcErrorBody('invalid_request', 'bad_request', 'Method not allowed'));
    }

    const key = String(req.headers['x-api-key'] ?? '').trim();
    if (!key) {
      return sendJson(res, 401, volcErrorBody('authentication_error', 'missing_api_key', 'Missing API key'));
    }
    const kind = keyKind(key);
    if (kind === 'mock-bad') {
      return sendJson(res, 401, volcErrorBody('authentication_error', 'invalid_api_key', 'Invalid API key'));
    }
    if (kind === 'mock-poor') {
      return sendJson(res, 402, volcErrorBody('payment_required', 'insufficient_credits', 'Insufficient credits'));
    }
    if (kind === 'mock-busy') {
      return sendJson(res, 429, volcErrorBody('rate_limit_error', 'rate_limit_exceeded', 'Rate limit exceeded'));
    }

    if (json === undefined) {
      return sendJson(res, 400, volcErrorBody('invalid_request', 'malformed_json', 'Request body is not valid JSON'));
    }
    if (!json || typeof json !== 'object') {
      return sendJson(res, 400, volcErrorBody('invalid_request', 'bad_request', 'Request body must be a JSON object'));
    }

    const out = json.output_format;
    if (!out || out.format !== 'pcm') {
      return sendJson(res, 400, volcErrorBody('validation_error', 'invalid_output_format', 'output_format.format must be "pcm"'));
    }
    const rate = Number(out.sample_rate);
    if (!VOLC_SAMPLE_RATES.has(rate)) {
      return sendJson(res, 400, volcErrorBody('validation_error', 'invalid_output_format', 'output_format.sample_rate is not supported'));
    }
    const hasText = typeof json.text === 'string' && json.text.length > 0;
    const hasSsml = typeof json.ssml === 'string' && json.ssml.length > 0;
    if (hasText && hasSsml) {
      return sendJson(res, 400, volcErrorBody('validation_error', 'invalid_parameters', 'text and ssml are mutually exclusive'));
    }
    if (!hasText && !hasSsml) {
      return sendJson(res, 400, volcErrorBody('validation_error', 'empty_text', 'text or ssml is required'));
    }

    const source = hasText ? json.text : json.ssml;
    const chars = Array.from(source).length;
    const seconds = Math.min(0.05 * chars, 3);
    const pcm = sinePcm(seconds, rate);
    const partCount = Math.max(3, Math.min(5, Math.ceil(seconds / 0.6)));
    const parts = splitPcm(pcm, partCount);
    const sessionId =
      typeof json.session_id === 'string' && json.session_id ? json.session_id : randomUUID();

    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Request-Id': randomUUID()
    });

    const write = async (text) => {
      if (closed || res.destroyed) return;
      try {
        res.write(text);
      } catch {
        return;
      }
      await sleep(1, res);
    };

    // A JSONL line split across two TCP writes: exercises client buffering.
    const splitAudioAt = parts.length > 1 ? 1 : 0;
    const splitLine = (line) => {
      const mid = Math.floor(line.length / 2);
      res.write(line.slice(0, mid));
      return sleep(2, res).then(() => {
        if (!closed && !res.destroyed) res.write(line.slice(mid));
        return sleep(1, res);
      });
    };

    await write(JSON.stringify({ event: 'ready', session_id: sessionId }) + '\n');

    for (let i = 0; i < parts.length; i++) {
      const line = JSON.stringify({ event: 'audio', audio: parts[i].toString('base64') }) + '\n';
      if (i === splitAudioAt) {
        await splitLine(line);
      } else {
        await write(line);
      }

      if (i === 0 && kind === 'mock-drop') {
        await sleep(2, res);
        if (!closed && !res.destroyed) res.destroy();
        return;
      }
      if (i === 0 && kind === 'mock-slow') {
        await sleep(60000, res);
        if (closed || res.destroyed) return;
      }
    }

    if (json.enable_subtitle === true && kind !== 'mock-noalign') {
      const charsArr = Array.from(source);
      const unit = charsArr.length > 0 ? seconds / charsArr.length : 0;
      const words = charsArr.map((ch, i) => ({
        word: ch,
        startTime: i * unit,
        endTime: (i + 1) * unit
      }));
      await write(JSON.stringify({ event: 'alignment', text: source, words, phonemes: [] }) + '\n');
    }

    await write(JSON.stringify({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' }) + '\n');
    if (!closed && !res.destroyed) res.end();
  }

  // -------------------------------------------------------------- HTTP server

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/__requests') {
        return sendJson(res, 200, requests);
      }

      if (pathname === '/chat/completions' || pathname === '/user/balance' || pathname === '/models') {
        return await handleDeepSeek(req, res, pathname);
      }

      if (pathname === ASR_PATH) {
        return await handleAsr(req, res, pathname);
      }

      if (pathname === MINIMAX_DESIGN_PATH) {
        return await handleMinimaxDesign(req, res, pathname);
      }
      if (pathname === MINIMAX_SYNC_PATH) {
        return await handleMinimaxSync(req, res, pathname);
      }
      if (pathname === MINIMAX_ASYNC_PATH) {
        return await handleMinimaxAsyncCreate(req, res, pathname, url);
      }
      if (pathname === MINIMAX_QUERY_PATH) {
        return await handleMinimaxQuery(req, res, pathname, url);
      }
      if (pathname === MINIMAX_RETRIEVE_PATH) {
        return await handleMinimaxRetrieve(req, res, pathname, url);
      }
      if (pathname.startsWith(MINIMAX_DOWNLOAD_PREFIX)) {
        return await handleMinimaxDownload(req, res, pathname);
      }

      if (pathname === ALI_CUSTOMIZATION_PATH) {
        return await handleAliCustomization(req, res, pathname);
      }

      const volc = /^\/api\/v3\/text-to-speech\/([^/]+)\/streaming$/.exec(pathname);
      if (volc) {
        return await handleVolc(req, res, pathname);
      }

      return sendJson(res, 404, { error: { message: 'Not found', type: 'not_found', code: 'not_found' } });
    } catch (err) {
      try {
        sendJson(res, 500, { error: { message: String(err && err.message ? err.message : err), type: 'internal_error', code: 'internal_error' } });
      } catch {
        /* response already gone */
      }
    }
  });

  // -------------------------------------------------------------- DashScope WS

  const wss = new WebSocketServer({ noServer: true });

  function attachAliSession(ws, req, key) {
    const headers = maskHeaders(req.headers);
    const kind = keyKind(key);
    let taskId = null;
    let runParams = null;
    let started = false;
    let enableSsml = false;
    let continueCount = 0;
    let sentenceIndex = 0;
    let totalChars = 0;
    let cumulativeMs = 0;
    let failed = false;
    let finished = false;
    let slowPending = false;
    let pendingFinish = false;
    let startTimer = null;
    let stallTimer = null;
    let closeTimer = null;
    let dead = false;

    const clearTimers = () => {
      for (const t of [startTimer, stallTimer, closeTimer]) if (t) clearTimeout(t);
      startTimer = stallTimer = closeTimer = null;
    };

    const send = (obj) => {
      if (dead || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify(obj));
      } catch {
        /* socket closed under us */
      }
    };

    const sendBinary = (buf) => {
      if (dead || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(buf, { binary: true });
      } catch {
        /* socket closed under us */
      }
    };

    const taskFailed = (errorCode, errorMessage) => {
      if (failed || finished || dead) return;
      failed = true;
      started = false;
      clearTimers();
      send({
        header: { task_id: taskId || randomUUID(), event: 'task-failed', error_code: errorCode, error_message: errorMessage },
        payload: {}
      });
      closeTimer = track(setTimeout(() => {
        closeTimer = null;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }, 20));
    };

    const sendTaskFinished = () => {
      if (failed || finished || dead) return;
      finished = true;
      pendingFinish = false;
      send({
        header: { task_id: taskId, event: 'task-finished', attributes: { 'x-dashscope-inner-response-type': 'ws' } },
        payload: {
          output: {},
          usage: {
            input_tokens: totalChars,
            output_tokens: totalChars * 2,
            total_tokens: totalChars * 3,
            characters: totalChars
          }
        }
      });
    };

    ws.on('close', () => {
      dead = true;
      clearTimers();
      sockets.delete(ws);
    });
    ws.on('error', () => {
      dead = true;
      clearTimers();
      sockets.delete(ws);
    });

    ws.on('message', (data, isBinary) => {
      if (dead) return;
      if (isBinary) return;

      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return taskFailed('InvalidParameter', 'Request format is invalid!');
      }
      const action = msg && msg.header && msg.header.action;
      const taskIdIn = msg && msg.header && msg.header.task_id;
      requests.push({ provider: 'ali', path: ALI_WS_PATH, headers, body: msg });

      if (action === 'run-task') {
        if (taskId) return taskFailed('InvalidParameter', "Invalid action('run-task')! Please follow the protocol!");
        taskId = typeof taskIdIn === 'string' && taskIdIn ? taskIdIn : randomUUID();
        runParams = (msg.payload && msg.payload.parameters) || {};
        enableSsml = runParams.enable_ssml === true;

        // The real service validates the run-task format before starting a task
        // (aliyun-tts.md §3.8). Only pcm at the documented rates is accepted.
        if (
          (msg.header && msg.header.streaming) !== 'duplex' ||
          runParams.text_type !== 'PlainText' ||
          typeof runParams.voice !== 'string' ||
          runParams.voice.trim() === '' ||
          runParams.format !== 'pcm' ||
          !Number.isInteger(runParams.sample_rate) ||
          !ALI_SAMPLE_RATES.has(runParams.sample_rate)
        ) {
          return taskFailed('InvalidParameter', 'Request format is invalid!');
        }

        if (kind === 'mock-poor') return taskFailed('Arrearage', 'Arrearage');
        if (kind === 'mock-busy') {
          return taskFailed('Throttling.RateQuota', 'Requests rate limit exceeded, please try again later.');
        }

        // The event is asynchronous: a client that sends continue-task without
        // waiting for task-started is detected as a protocol violation.
        startTimer = track(setTimeout(() => {
          startTimer = null;
          if (dead || failed || finished) return;
          started = true;
          send({
            header: { task_id: taskId, task_uuid: randomUUID(), event: 'task-started', attributes: {} },
            payload: {}
          });
        }, 20));
        return;
      }

      if (action === 'continue-task') {
        if (failed || finished) return;
        if (!started) return taskFailed('InvalidParameter', 'continue-task before task-started');
        if (typeof taskIdIn === 'string' && taskId && taskIdIn !== taskId) {
          return taskFailed('InvalidParameter', 'task_id mismatch');
        }
        continueCount++;
        if (enableSsml && continueCount > 1) {
          return taskFailed('InvalidParameter', 'Text request limit violated, expected 1.');
        }

        const input = (msg.payload && msg.payload.input) || {};
        const text = typeof input.text === 'string' ? input.text : '';
        const chars = Array.from(text).length;
        totalChars += chars;
        const index = sentenceIndex++;

        // aliyun-tts.md §3.3: sentence-begin, then sentence-synthesis
        // immediately followed by exactly one binary frame, then sentence-end
        // carrying the cumulative usage of the whole task.
        const cumulative = {
          input_tokens: totalChars,
          output_tokens: totalChars * 2,
          total_tokens: totalChars * 3,
          characters: totalChars
        };
        const resultHeader = () => ({
          task_id: taskId,
          event: 'result-generated',
          attributes: { 'x-dashscope-inner-response-type': 'ws' }
        });
        const rate = Number(runParams && runParams.sample_rate) || 24000;
        const seconds = Math.min(0.05 * chars, 3);
        const durationMs = Math.round(seconds * 1000);
        const charsArr = Array.from(text);
        const words = runParams.word_timestamp_enabled === true && kind !== 'mock-noalign'
          ? charsArr.map((ch, i) => ({
              text: ch,
              begin_index: i,
              end_index: i + 1,
              begin_time: cumulativeMs + Math.round((i * durationMs) / Math.max(1, charsArr.length)),
              end_time: cumulativeMs + Math.round(((i + 1) * durationMs) / Math.max(1, charsArr.length))
            }))
          : [];
        cumulativeMs += durationMs;
        const sentence = () => ({ index, words });

        send({
          header: resultHeader(),
          payload: {
            output: {
              sentence: sentence(),
              type: 'sentence-begin',
              original_text: text,
              normalized_text: text
            }
          }
        });

        send({
          header: resultHeader(),
          payload: { output: { sentence: sentence(), type: 'sentence-synthesis' } }
        });

        const pcm = sinePcm(seconds, rate);
        sendBinary(pcm);

        send({
          header: resultHeader(),
          payload: {
            output: {
              sentence: sentence(),
              type: 'sentence-end',
              original_text: text,
              normalized_text: text
            },
            usage: cumulative
          }
        });

        if (kind === 'mock-drop') {
          closeTimer = track(setTimeout(() => {
            closeTimer = null;
            try {
              ws.terminate();
            } catch {
              /* ignore */
            }
          }, 5));
          return;
        }
        if (kind === 'mock-slow' && !slowPending && !stallTimer) {
          slowPending = true;
          stallTimer = track(setTimeout(() => {
            stallTimer = null;
            slowPending = false;
            if (pendingFinish) sendTaskFinished();
          }, 60000));
        }
        return;
      }

      if (action === 'finish-task') {
        if (failed || finished) return;
        if (!started) return taskFailed('InvalidParameter', 'finish-task before task-started');
        if (typeof taskIdIn === 'string' && taskId && taskIdIn !== taskId) {
          return taskFailed('InvalidParameter', 'task_id mismatch');
        }
        const input = (msg.payload && msg.payload.input) || {};
        if (input.directive === 'cancel') {
          // Cancelled task-finished has no usage (research §3.4).
          finished = true;
          pendingFinish = false;
          clearTimers();
          send({
            header: { task_id: taskId, event: 'task-finished', attributes: { 'x-dashscope-inner-response-type': 'ws' } },
            payload: { output: {} }
          });
          return;
        }
        // mock-drop never acknowledges the task: the terminate timer scheduled
        // by continue-task closes the socket mid-stream, and a close before
        // task-finished must be reported as a network failure by the client.
        if (kind === 'mock-drop') return;
        pendingFinish = true;
        if (!slowPending) sendTaskFinished();
        return;
      }

      return taskFailed('InvalidParameter', `Invalid action('${String(action)}')! Please follow the protocol!`);
    });
  }

  wss.on('connection', (ws, req, key) => {
    sockets.add(ws);
    attachAliSession(ws, req, key);
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== ALI_WS_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = bearerKey(req.headers);
    // Handshake auth: invalid/missing key -> HTTP 401 before the upgrade.
    if (!key || keyKind(key) === 'mock-bad') {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, key);
    });
  });

  // -------------------------------------------------------------- lifecycle

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const origin = `http://127.0.0.1:${actualPort}`;

  async function close() {
    if (closed) return;
    closed = true;
    clearAllTimers();
    for (const ws of sockets) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    sockets.clear();
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        /* ignore */
      }
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        wss.close(() => {});
      } catch {
        /* ignore */
      }
      server.close(finish);
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      const guard = setTimeout(finish, 1000);
      if (typeof guard.unref === 'function') guard.unref();
    });
  }

  return {
    port: actualPort,
    base: origin,
    volcBase: origin,
    deepseekBase: origin,
    minimaxBase: origin,
    minimaxSyncUrl: `${origin}${MINIMAX_SYNC_PATH}`,
    minimaxAsyncUrl: `${origin}${MINIMAX_ASYNC_PATH}`,
    dashscopeWs: `ws://127.0.0.1:${actualPort}${ALI_WS_PATH}`,
    dashscopeHttp: `${origin}${ALI_CUSTOMIZATION_PATH}`,
    asrUrl: `${origin}${ASR_PATH}`,
    qwen3Url: `${origin}${ASR_PATH}`,
    requests,
    close
  };
}

// ---------------------------------------------------------------- direct run

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const idx = process.argv.indexOf('--port');
  const parsed = idx >= 0 ? Number(process.argv[idx + 1]) : 0;
  const requested = Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  const mock = await startMockCloud({ port: requested });
  process.stdout.write(JSON.stringify({ ready: true, port: mock.port }) + '\n');
  const shutdown = async () => {
    await mock.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}