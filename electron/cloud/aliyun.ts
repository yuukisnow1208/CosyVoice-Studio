/**
 * Alibaba Bailian (DashScope) Qwen-Audio-TTS client.
 *
 * One duplex WebSocket task per synthesis:
 *   run-task -> task-started -> continue-task x N -> finish-task -> task-finished
 * JSON events carry sentence metadata; PCM arrives on the binary channel.
 * Protocol reference: pm/research/aliyun-tts.md §2–§4, §11.
 */
import { randomUUID } from 'node:crypto';
import WebSocket = require('ws');
import type {
  AliDesignFormat,
  AliDesignLanguageHint,
  AliDesignSampleRate,
  AliModel,
  AliParams,
  AliVoiceDesignFail,
  AliVoiceDesignOk,
  AliVoiceDesignRequest,
  AliVoiceDesignResult,
  CloudPrefs,
  CloudTestResult,
  SentenceStamp,
} from './contract';
import {
  ALI_DESIGN_FORMATS,
  ALI_DESIGN_PREVIEW_MAX,
  ALI_DESIGN_PREVIEW_MIN,
  ALI_DESIGN_PROMPT_MAX,
  ALI_DESIGN_SAMPLE_RATES,
  isAliDesignModel,
  isAliModel,
  isQwen3Model,
} from './contract';
import { aliCustomizationUrl, aliPrefix } from './clone';
import { CloudError } from './core';
import type { SynthOutcome, TtsSink } from './core';
import { makeSentenceStamp } from './timeline';

const AUTH_MESSAGE = '百炼 API Key 无效，或与所选地域不匹配';
const IDLE_MESSAGE = '百炼长时间没有返回数据，请稍后再试';
const NETWORK_MESSAGE = '与百炼的连接意外断开';
const SSML_MAX = 20000;
const OPEN_TIMEOUT_MS = 15000;
const START_TIMEOUT_MS = 15000;
const IDLE_TIMEOUT_MS = 30000;
const CANCEL_CLOSE_MS = 1000;

const SENTENCE_ENDS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n']);
const COMMA_ENDS = new Set(['，', ',']);

// ---------------------------------------------------------------- endpoint

export function aliWsUrl(prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>): string {
  const override = process.env.COSYVOICE_DASHSCOPE_WS;
  if (override && override.trim()) return override.trim();

  const workspace = (prefs.aliWorkspace ?? '').trim();
  if (workspace) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(workspace)) {
      throw new CloudError('bad_request', '业务空间 ID 格式不对');
    }
    return `wss://${workspace}.${prefs.aliRegion}.maas.aliyuncs.com/api-ws/v1/inference`;
  }

  if (prefs.aliRegion === 'cn-beijing') {
    return 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
  }
  if (prefs.aliRegion === 'ap-southeast-1') {
    return 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference';
  }
  // eu-central-1 has no legacy host: a business workspace is mandatory.
  throw new CloudError('bad_request', '法兰克福地域需要填写业务空间 ID');
}

/**
 * HTTP endpoint for Qwen3-TTS models (not the duplex WebSocket task API).
 * Uses the same region / business-space host convention as aliWsUrl; the full
 * endpoint can be overridden with COSYVOICE_DASHSCOPE_QWEN3 for tests.
 */
export function aliQwenUrl(prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>): string {
  const override = process.env.COSYVOICE_DASHSCOPE_QWEN3;
  if (override && override.trim()) return override.trim();

  const suffix = '/api/v1/services/aigc/multimodal-generation/generation';
  const workspace = (prefs.aliWorkspace ?? '').trim();
  if (workspace) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(workspace)) {
      throw new CloudError('bad_request', '业务空间 ID 格式不对');
    }
    return `https://${workspace}.${prefs.aliRegion}.maas.aliyuncs.com${suffix}`;
  }
  if (prefs.aliRegion === 'cn-beijing') return `https://dashscope.aliyuncs.com${suffix}`;
  if (prefs.aliRegion === 'ap-southeast-1') return `https://dashscope-intl.aliyuncs.com${suffix}`;
  throw new CloudError('bad_request', '法兰克福地域需要填写业务空间 ID');
}

/** Reject unknown model ids before any network work. */
export function assertAliModel(model: unknown): asserts model is AliModel {
  if (!isAliModel(model)) {
    throw new CloudError('bad_request', `不支持的百炼模型：${String(model ?? '') || '（空）'}`);
  }
}

// ---------------------------------------------------------------- run-task body

function replaceRules(rules: { from: string; to: string }[]): Record<string, string>[] {
  return rules.map((rule) => ({ [rule.from]: rule.to }));
}

export function buildRunTask(taskId: string, p: AliParams): Record<string, unknown> {
  assertAliModel(p.model);
  if (isQwen3Model(p.model)) {
    // Qwen3-TTS is served by the HTTP endpoint (aliQwenUrl), not the duplex
    // WebSocket task protocol. Refuse before opening a socket.
    throw new CloudError(
      'bad_request',
      `模型 ${p.model} 不支持 WebSocket 任务协议，请使用 Qwen3 HTTP 合成接口`,
    );
  }
  const parameters: Record<string, unknown> = {
    text_type: 'PlainText',
    voice: p.voice,
    format: 'pcm',
    sample_rate: p.sampleRate,
    volume: p.volume,
    rate: p.rate,
    pitch: p.pitch,
    word_timestamp_enabled: true,
  };

  if (p.seed !== null && p.seed !== undefined) parameters.seed = p.seed;
  if (p.languageHint && p.languageHint.trim()) parameters.language_hints = [p.languageHint];
  if (p.instruction && p.instruction.trim()) parameters.instruction = p.instruction;
  parameters.enable_ssml = p.ssml;
  parameters.enable_markdown_filter = p.markdownFilter;

  const pronunciation = replaceRules(p.pronunciation);
  const replace = replaceRules(p.replace);
  if (pronunciation.length || replace.length) {
    const hotFix: Record<string, unknown> = {};
    if (pronunciation.length) hotFix.pronunciation = pronunciation;
    if (replace.length) hotFix.replace = replace;
    parameters.hot_fix = hotFix;
  }

  return {
    header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
    payload: {
      task_group: 'audio',
      task: 'tts',
      function: 'SpeechSynthesizer',
      model: p.model,
      parameters,
      input: {},
    },
  };
}

// ---------------------------------------------------------------- text splitting

/** Index of an unmatched '[' before `cut` (the bracket is split by cutting here), or -1. */
function openBracketBefore(text: string, cut: number): number {
  let open = -1;
  for (let i = 0; i < cut; i++) {
    const ch = text[i];
    if (ch === '[') {
      if (open < 0) open = i;
    } else if (ch === ']') {
      open = -1;
    }
  }
  return open;
}

function breakAfter(text: string, max: number, delimiters: Set<string>): number {
  for (let i = Math.min(max, text.length) - 1; i >= 0; i--) {
    if (delimiters.has(text[i]) && openBracketBefore(text, i + 1) < 0) return i + 1;
  }
  return -1;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Keep a cut on a code-point boundary. With max === 1 the pair overflows by one unit. */
function avoidSurrogateSplit(text: string, cut: number): number {
  if (cut <= 0 || cut >= text.length) return cut;
  if (isHighSurrogate(text.charCodeAt(cut - 1)) && isLowSurrogate(text.charCodeAt(cut))) {
    return cut > 1 ? cut - 1 : cut + 1;
  }
  return cut;
}

/** Split plain text into ≤ max-character chunks, preferring sentence ends, then commas. */
export function splitAliChunks(text: string, max = 2000): string[] {
  const limit = Math.max(1, Math.floor(max));
  const chunks: string[] = [];
  let rest = text;

  while (rest.length > limit) {
    let cut = breakAfter(rest, limit, SENTENCE_ENDS);
    if (cut <= 0) cut = breakAfter(rest, limit, COMMA_ENDS);
    if (cut <= 0) cut = limit;

    const open = openBracketBefore(rest, cut);
    if (open > 0) cut = open;
    if (cut <= 0) cut = limit;
    cut = avoidSurrogateSplit(rest, cut);

    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }

  if (rest) chunks.push(rest);
  return chunks;
}

// ---------------------------------------------------------------- Qwen3-TTS HTTP

/**
 * Build the Qwen3-TTS request body (POST to aliQwenUrl).
 * Protocol kept deliberately small and locked by offline contract tests:
 *   { model, input: { text, voice, language_type? } }
 */
export function buildQwen3Body(text: string, p: AliParams): Record<string, unknown> {
  assertAliModel(p.model);
  if (!isQwen3Model(p.model)) {
    throw new CloudError('bad_request', `模型 ${p.model} 不是 Qwen3-TTS 模型`);
  }
  const input: Record<string, unknown> = { text, voice: p.voice };
  const language = qwenLanguageType(p.languageHint);
  if (language) input.language_type = language;
  return { model: p.model, input };
}

const QWEN_LANGUAGES: Record<string, string> = {
  zh: 'Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
  ru: 'Russian',
  pt: 'Portuguese',
  es: 'Spanish',
  it: 'Italian',
  th: 'Thai',
  vi: 'Vietnamese',
  id: 'Indonesian',
  ms: 'Malay',
  ar: 'Arabic',
  fil: 'Filipino',
};

function qwenLanguageType(code: string): string | undefined {
  const key = String(code || '').trim().toLowerCase();
  if (!key || key === 'auto' || key === 'other') return undefined;
  if (QWEN_LANGUAGES[key]) return QWEN_LANGUAGES[key];
  // Dialect / unknown codes are not part of language_type: omit rather than guess.
  return undefined;
}

/** Parse WAV header; returns PCM payload + sample rate when canonical PCM16. */
function parseWav(bytes: Uint8Array): { pcm: Uint8Array; sampleRate: number } | null {
  if (bytes.length < 44) return null;
  if (!(bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)) return null;
  if (!(bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let sampleRate = 0;
  let format = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      const end = Math.min(bytes.length, body + size);
      const pcm = bytes.subarray(body, end);
      if (format === 1 && channels === 1 && bits === 16 && sampleRate > 0 && pcm.length > 0) {
        return { pcm, sampleRate };
      }
      return null;
    }
    offset = body + size + (size % 2);
  }
  return null;
}

function decodeBase64Audio(data: string): Uint8Array {
  const clean = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data;
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

function mapQwenHttpError(status: number, body: Record<string, unknown>): CloudError {
  const code = typeof body.code === 'string' ? body.code : '';
  const message = typeof body.message === 'string' ? body.message : '';
  if (/^InvalidApiKey/i.test(code) || status === 401) {
    return new CloudError('auth', AUTH_MESSAGE, message || undefined);
  }
  if (/^Arrearage/i.test(code) || status === 402) {
    return new CloudError('balance', '百炼账户欠费或余额不足', message || undefined);
  }
  if (/^Throttling/i.test(code) || /rate/i.test(code) || status === 429) {
    return new CloudError('rate_limit', '请求太频繁，请稍后再试', message || undefined);
  }
  if (/^AccessDenied/i.test(code) || status === 403) {
    return new CloudError(
      'forbidden',
      '百炼拒绝访问：请确认 Key 与所选地域一致，并已在百炼控制台开通该模型',
      message || undefined,
    );
  }
  if (/DataInspection/i.test(code)) {
    return new CloudError('bad_request', '文本没有通过内容安全审核', message || undefined);
  }
  if (/^InvalidParameter/i.test(code) || status === 400) {
    return new CloudError('bad_request', `百炼参数有误：${message || code || status}`, message || undefined);
  }
  if (/^ModelNotFound/i.test(code) || /NotFound/i.test(code) || status === 404) {
    return new CloudError('not_found', '模型或音色不存在', message || undefined);
  }
  if (code) return new CloudError('server', `百炼合成失败：${code}`, message || undefined);
  return new CloudError('server', `百炼合成失败（HTTP ${status}）`, message || undefined);
}

async function aliSynthesizeQwen3(o: {
  apiKey: string;
  text: string;
  params: AliParams;
  sink: TtsSink;
  signal: AbortSignal;
  qwenUrl: string;
}): Promise<SynthOutcome> {
  const { apiKey, text, params, sink, signal, qwenUrl } = o;
  if (signal.aborted) throw new CloudError('cancelled', '已停止合成');
  if (!text.trim()) throw new CloudError('bad_request', '没有可合成的文字');

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, IDLE_TIMEOUT_MS * 2);

  try {
    let resp: Response;
    try {
      resp = await fetch(qwenUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buildQwen3Body(text, params)),
        signal: controller.signal,
      });
    } catch {
      if (signal.aborted) throw new CloudError('cancelled', '已停止合成');
      if (timedOut) throw new CloudError('timeout', IDLE_MESSAGE);
      throw new CloudError('network', NETWORK_MESSAGE);
    }

    let body: Record<string, unknown>;
    let rawText = '';
    try {
      rawText = await resp.text();
      const parsed = rawText.trim() ? JSON.parse(rawText) : {};
      body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      if (signal.aborted) throw new CloudError('cancelled', '已停止合成');
      if (timedOut) throw new CloudError('timeout', IDLE_MESSAGE);
      if (!resp.ok) throw new CloudError('server', `百炼合成失败（HTTP ${resp.status}）`, rawText.slice(0, 160));
      throw new CloudError('protocol', '百炼返回了无法解析的数据');
    }
    if (!resp.ok) throw mapQwenHttpError(resp.status, body);
    if (typeof body.code === 'string' && body.code && body.code !== '200') {
      throw mapQwenHttpError(resp.status, body);
    }

    const output = (body.output && typeof body.output === 'object' ? body.output : {}) as Record<string, unknown>;
    const audioRaw = output.audio;
    let data = '';
    let url = '';
    let responseRate = 0;
    let responseFormat = '';
    if (typeof audioRaw === 'string') data = audioRaw;
    else if (audioRaw && typeof audioRaw === 'object') {
      const a = audioRaw as Record<string, unknown>;
      if (typeof a.data === 'string') data = a.data;
      if (typeof a.url === 'string') url = a.url;
      if (typeof a.sample_rate === 'number' && Number.isFinite(a.sample_rate)) responseRate = a.sample_rate;
      if (typeof a.format === 'string') responseFormat = a.format;
      else if (typeof a.response_format === 'string') responseFormat = a.response_format;
    }

    let bytes: Uint8Array;
    if (data) {
      bytes = decodeBase64Audio(data);
    } else if (url) {
      let audioResp: Response;
      try {
        audioResp = await fetch(url, { signal: controller.signal });
      } catch {
        if (signal.aborted) throw new CloudError('cancelled', '已停止合成');
        if (timedOut) throw new CloudError('timeout', IDLE_MESSAGE);
        throw new CloudError('network', NETWORK_MESSAGE);
      }
      if (!audioResp.ok) {
        throw new CloudError('server', `下载百炼音频失败（HTTP ${audioResp.status}）`);
      }
      bytes = new Uint8Array(await audioResp.arrayBuffer());
    } else {
      throw new CloudError('protocol', '百炼没有返回音频数据');
    }
    if (!bytes.length) throw new CloudError('protocol', '百炼没有返回音频数据');

    const wav = parseWav(bytes);
    const pcm = wav ? wav.pcm : bytes;
    const sampleRate = wav?.sampleRate || responseRate || params.sampleRate || 24000;

    sink.start({ sampleRate, segments: 0 });
    sink.chunk(pcm);
    sink.progress(1, 1);

    const requestId = typeof body.request_id === 'string' ? body.request_id : undefined;
    return requestId ? { requestId } : {};
  } catch (error) {
    if (signal.aborted) throw new CloudError('cancelled', '已停止合成');
    if (timedOut) throw new CloudError('timeout', IDLE_MESSAGE);
    if (error instanceof CloudError) throw error;
    throw new CloudError('network', NETWORK_MESSAGE);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------- protocol messages

function actionMessage(
  action: 'continue-task' | 'finish-task',
  taskId: string,
  input: Record<string, unknown>,
): string {
  return JSON.stringify({
    header: { action, task_id: taskId, streaming: 'duplex' },
    payload: { input },
  });
}

/** SSML must be one document surrounded by <speak>; leave an existing document untouched. */
function ssmlDocument(text: string): string {
  return /^\s*<speak[\s>]/i.test(text) ? text : `<speak>${text}</speak>`;
}

function mapTaskFailed(code: unknown, message: unknown): CloudError {
  const errorCode = typeof code === 'string' ? code : '';
  const errorMessage = typeof message === 'string' ? message : '';

  if (/^InvalidApiKey/i.test(errorCode)) {
    return new CloudError('auth', AUTH_MESSAGE, errorMessage);
  }
  if (/^Arrearage/i.test(errorCode)) {
    return new CloudError('balance', '百炼账户欠费或余额不足', errorMessage);
  }
  if (/^Throttling/i.test(errorCode) || /rate/i.test(errorCode)) {
    return new CloudError('rate_limit', '请求太频繁，请稍后再试', errorMessage);
  }
  if (/^AccessDenied/i.test(errorCode) || /^Model\.AccessDenied/i.test(errorCode)) {
    return new CloudError('forbidden', '当前账号没有开通这个模型或音色', errorMessage);
  }
  if (/DataInspection/i.test(errorCode)) {
    return new CloudError('bad_request', '文本没有通过内容安全审核', errorMessage);
  }
  if (/^InvalidParameter/i.test(errorCode)) {
    return new CloudError(
      'bad_request',
      `参数有误：${errorMessage}（请确认音色属于所选模型）`,
      errorMessage,
    );
  }
  if (/^ModelNotFound/i.test(errorCode) || /NotFound/i.test(errorCode)) {
    return new CloudError('not_found', '模型或音色不存在', errorMessage);
  }
  return new CloudError('server', `百炼合成失败：${errorCode}`, errorMessage);
}

function toBuffer(data: WebSocket.RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** Pull a machine-readable error code out of a rejected handshake body. */
function handshakeErrorCode(body: string): string | undefined {
  const trimmed = body.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as {
      code?: unknown;
      error?: { code?: unknown };
      header?: { error_code?: unknown };
    } | null;
    const code = parsed?.code ?? parsed?.error?.code ?? parsed?.header?.error_code;
    if (typeof code === 'string' && code) return code;
  } catch {
    // Plain-text bodies carry no code; the status still gives the user a path.
  }
  return undefined;
}

// ---------------------------------------------------------------- synthesize

interface AliWordStamp {
  text: string;
  start: number;
  end: number;
}

interface AliOutput {
  type?: unknown;
  original_text?: unknown;
  sentence?: { words?: unknown } | null;
}

function parseAliWords(raw: unknown): AliWordStamp[] {
  if (!Array.isArray(raw)) return [];
  const out: AliWordStamp[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const text = typeof r.text === 'string' ? r.text : '';
    const begin = typeof r.begin_time === 'number' ? r.begin_time : Number.NaN;
    const end = typeof r.end_time === 'number' ? r.end_time : Number.NaN;
    if (!text || !Number.isFinite(begin) || !Number.isFinite(end)) continue;
    if (begin < 0 || end < begin) continue;
    out.push({ text, start: begin / 1000, end: end / 1000 });
  }
  return out;
}

export async function aliSynthesize(o: {
  apiKey: string;
  text: string;
  params: AliParams;
  sink: TtsSink;
  signal: AbortSignal;
  /** WebSocket endpoint (Qwen-Audio models). */
  url: string;
  /** Qwen3-TTS HTTP endpoint; required when params.model is a qwen3 model. */
  qwenUrl?: string;
  /** Region/workspace prefs used to derive the Qwen3 endpoint when omitted. */
  prefs?: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>;
}): Promise<SynthOutcome> {
  const { apiKey, text, params, sink, signal, url } = o;
  assertAliModel(params.model);
  if (isQwen3Model(params.model)) {
    const qwenUrl = o.qwenUrl
      || (process.env.COSYVOICE_DASHSCOPE_QWEN3 || '').trim()
      || (o.prefs ? aliQwenUrl(o.prefs) : '');
    if (!qwenUrl) {
      throw new CloudError('bad_request', '缺少 Qwen3-TTS 合成地址');
    }
    return aliSynthesizeQwen3({ apiKey, text, params, sink, signal, qwenUrl });
  }

  let sends: string[];
  if (params.ssml) {
    const document = ssmlDocument(text);
    if (document.length > SSML_MAX) {
      throw new CloudError('too_long', `文本超过百炼单次上限（${SSML_MAX} 字符）`);
    }
    sends = [document];
  } else {
    sends = splitAliChunks(text);
  }

  return new Promise<SynthOutcome>((resolve, reject) => {
    const taskId = randomUUID();
    let ws: WebSocket | null = null;
    let settled = false;
    let started = false;
    let taskUuid: string | undefined;
    let sentenceCount = 0;
    const timeline: SentenceStamp[] = [];
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const stopTimers = (): void => {
      if (openTimer) clearTimeout(openTimer);
      if (startTimer) clearTimeout(startTimer);
      if (idleTimer) clearTimeout(idleTimer);
      openTimer = startTimer = idleTimer = undefined;
    };

    function onAbort(): void {
      if (settled) return;
      settled = true;
      stopTimers();
      signal.removeEventListener('abort', onAbort);
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(actionMessage('finish-task', taskId, { directive: 'cancel' }));
        } catch {
          /* socket already gone */
        }
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        closeTimer = setTimeout(() => {
          try {
            ws?.terminate();
          } catch {
            /* ignore */
          }
        }, CANCEL_CLOSE_MS);
      } else {
        try {
          ws?.terminate();
        } catch {
          /* ignore */
        }
      }
      reject(new CloudError('cancelled', '已停止合成'));
    }

    const settleError = (error: CloudError): void => {
      if (settled) return;
      settled = true;
      stopTimers();
      signal.removeEventListener('abort', onAbort);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
        else ws?.terminate();
      } catch {
        /* ignore */
      }
      reject(error);
    };

    const settleOk = (requestId: string): void => {
      if (settled) return;
      settled = true;
      stopTimers();
      signal.removeEventListener('abort', onAbort);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      resolve({ requestId });
    };

    const bumpIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => settleError(new CloudError('timeout', IDLE_MESSAGE)), IDLE_TIMEOUT_MS);
    };

    const handleMessage = (msg: unknown): void => {
      const header = (msg as { header?: Record<string, unknown> } | null)?.header ?? {};
      const event = header.event;
      if (typeof header.task_uuid === 'string') taskUuid = header.task_uuid;

      if (event === 'task-started') {
        if (startTimer) {
          clearTimeout(startTimer);
          startTimer = undefined;
        }
        started = true;
        try {
          sink.start({ sampleRate: params.sampleRate, segments: 0 });
        } catch {
          /* sink errors belong to the caller */
        }
        bumpIdle();
        try {
          for (const part of sends) {
            ws!.send(actionMessage('continue-task', taskId, { text: part }));
          }
          ws!.send(actionMessage('finish-task', taskId, {}));
        } catch {
          settleError(new CloudError('network', NETWORK_MESSAGE));
        }
        return;
      }

      if (event === 'result-generated') {
        const output = (msg as { payload?: { output?: AliOutput } } | null)?.payload?.output;
        if (output?.type === 'sentence-end') {
          sentenceCount += 1;
          try {
            sink.progress(sentenceCount, 0);
          } catch {
            /* ignore */
          }
          const words = parseAliWords(output.sentence?.words);
          if (words.length) {
            const original = typeof output.original_text === 'string' ? output.original_text.trim() : '';
            const text = original || words.map((w) => w.text).join('').trim();
            const start = Math.min(...words.map((w) => w.start));
            const end = Math.max(...words.map((w) => w.end));
            const stamp = makeSentenceStamp(timeline.length, text, start, end);
            if (stamp) {
              timeline.push(stamp);
              try {
                sink.timeline?.([...timeline]);
              } catch {
                /* ignore */
              }
            }
          }
        }
        return;
      }

      if (event === 'task-finished') {
        const requestId = taskUuid ?? (typeof header.task_id === 'string' ? header.task_id : taskId);
        settleOk(requestId);
        return;
      }

      if (event === 'task-failed') {
        settleError(mapTaskFailed(header.error_code, header.error_message));
        return;
      }

      if (event === 'error') {
        const message = (msg as { payload?: { message?: unknown } } | null)?.payload?.message;
        settleError(
          typeof message === 'string' && message
            ? new CloudError('server', `百炼合成失败：${message}`)
            : new CloudError('server', '百炼合成失败'),
        );
      }
    };

    if (signal.aborted) {
      reject(new CloudError('cancelled', '已停止合成'));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    openTimer = setTimeout(
      () => settleError(new CloudError('timeout', IDLE_MESSAGE)),
      OPEN_TIMEOUT_MS,
    );

    try {
      ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    } catch {
      settleError(new CloudError('network', NETWORK_MESSAGE));
      return;
    }

    ws.on('open', () => {
      if (settled) return;
      if (openTimer) {
        clearTimeout(openTimer);
        openTimer = undefined;
      }
      try {
        ws!.send(JSON.stringify(buildRunTask(taskId, params)));
      } catch {
        settleError(new CloudError('network', NETWORK_MESSAGE));
        return;
      }
      startTimer = setTimeout(
        () => settleError(new CloudError('timeout', IDLE_MESSAGE)),
        START_TIMEOUT_MS,
      );
    });

    ws.on('message', (data, isBinary) => {
      if (settled) return;
      if (isBinary) {
        if (!started) return;
        bumpIdle();
        try {
          sink.chunk(toBuffer(data));
        } catch {
          /* ignore */
        }
        return;
      }
      bumpIdle();
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      handleMessage(msg);
    });

    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode ?? 0;

      // Read at most 4 KB of the rejection body for the server code. A slow or
      // absent body must not hang the handshake, so settle on a short guard too.
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      let guard: ReturnType<typeof setTimeout> | undefined;

      const settle = (): void => {
        if (done) return;
        done = true;
        if (guard) clearTimeout(guard);
        try {
          res.resume();
        } catch {
          /* ignore */
        }

        const detail = handshakeErrorCode(Buffer.concat(chunks).toString('utf8'));
        if (status === 401) {
          settleError(new CloudError('auth', AUTH_MESSAGE, detail));
        } else if (status === 403) {
          settleError(
            new CloudError(
              'forbidden',
              '百炼拒绝访问：请确认 Key 与所选地域一致，并已在百炼控制台开通该模型',
              detail,
            ),
          );
        } else if (status === 404) {
          settleError(
            new CloudError('not_found', '找不到百炼服务：请检查地域和业务空间 ID', detail),
          );
        } else {
          settleError(new CloudError('server', `百炼连接失败（HTTP ${status}）`, detail));
        }
      };

      res.on('data', (chunk: Buffer) => {
        if (size >= 4096) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const room = 4096 - size;
        if (room <= 0) return;
        const part = buf.length > room ? buf.subarray(0, room) : buf;
        chunks.push(part);
        size += part.length;
      });
      res.once('end', settle);
      res.once('close', settle);
      res.once('error', settle);
      guard = setTimeout(settle, 2000);
      if (typeof guard.unref === 'function') guard.unref();
    });

    ws.on('error', () => settleError(new CloudError('network', NETWORK_MESSAGE)));

    ws.on('close', () => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
      }
      if (!settled) settleError(new CloudError('network', NETWORK_MESSAGE));
    });
  });
}

// ---------------------------------------------------------------- voice design

const DESIGN_TIMEOUT_MS = 120000;

function designFail(code: CloudError['code'], message: string, detail?: string): CloudError {
  return new CloudError(code, message, detail);
}

function mapDesignHttpError(status: number, body: Record<string, unknown>): CloudError {
  const code = typeof body.code === 'string' ? body.code : '';
  const message = typeof body.message === 'string' ? body.message : '';
  if (/^InvalidApiKey/i.test(code) || status === 401) {
    return designFail('auth', AUTH_MESSAGE, message || undefined);
  }
  if (/^Arrearage/i.test(code) || status === 402) {
    return designFail('balance', '百炼账户欠费或余额不足', message || undefined);
  }
  if (/^Throttling/i.test(code) || /rate/i.test(code) || status === 429) {
    return designFail('rate_limit', '请求太频繁，请稍后再试', message || undefined);
  }
  if (/^AccessDenied/i.test(code) || status === 403) {
    return designFail(
      'forbidden',
      '当前账号没有开通声音设计或所选模型，请在百炼控制台确认',
      message || undefined,
    );
  }
  if (/DataInspection/i.test(code)) {
    return designFail('bad_request', '声音描述没有通过内容安全审核', message || undefined);
  }
  if (/^InvalidParameter/i.test(code) || status === 400) {
    return designFail('bad_request', `声音设计参数有误：${message || code || status}`, message || undefined);
  }
  if (/^ModelNotFound/i.test(code) || /NotFound/i.test(code) || status === 404) {
    return designFail('not_found', '声音设计模型或接口不存在', message || undefined);
  }
  if (code) return designFail('server', `声音设计失败：${code}`, message || undefined);
  return designFail('server', `声音设计失败（HTTP ${status}）`, message || undefined);
}

/** Validate and normalize an untrusted voice-design request. Throws CloudError on bad input. */
export function normalizeAliDesignRequest(raw: unknown): AliVoiceDesignRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CloudError('bad_request', '声音设计请求格式不对');
  }
  const r = raw as Record<string, unknown>;
  const reqId = typeof r.reqId === 'string' ? r.reqId : '';
  if (reqId.length > 64) throw new CloudError('bad_request', '声音设计任务 ID 格式不对');

  const targetModel = r.targetModel;
  if (!isAliDesignModel(targetModel)) {
    throw new CloudError(
      'bad_request',
      `不支持的声音设计目标模型：${typeof targetModel === 'string' && targetModel ? targetModel : '（空）'}`,
    );
  }

  const voicePrompt = typeof r.voicePrompt === 'string' ? r.voicePrompt.trim() : '';
  if (!voicePrompt) throw new CloudError('bad_request', '请填写声音描述');
  if (voicePrompt.length > ALI_DESIGN_PROMPT_MAX) {
    throw new CloudError('bad_request', `声音描述最多 ${ALI_DESIGN_PROMPT_MAX} 字`);
  }

  const previewText = typeof r.previewText === 'string' ? r.previewText.trim() : '';
  if (previewText.length < ALI_DESIGN_PREVIEW_MIN || previewText.length > ALI_DESIGN_PREVIEW_MAX) {
    throw new CloudError(
      'bad_request',
      `试听文本需要 ${ALI_DESIGN_PREVIEW_MIN}–${ALI_DESIGN_PREVIEW_MAX} 字`,
    );
  }

  let prefix: string | undefined;
  if (r.prefix !== undefined && r.prefix !== null && r.prefix !== '') {
    if (typeof r.prefix !== 'string' || !/^[A-Za-z0-9]{1,10}$/.test(r.prefix)) {
      throw new CloudError('bad_request', '音色前缀只能包含字母和数字，最多 10 位');
    }
    prefix = r.prefix;
  }

  let languageHints: AliDesignLanguageHint[] = ['zh'];
  if (r.languageHints !== undefined && r.languageHints !== null) {
    if (!Array.isArray(r.languageHints)) {
      throw new CloudError('bad_request', '语言提示只支持 zh 或 en');
    }
    const seen = new Set<AliDesignLanguageHint>();
    for (const item of r.languageHints) {
      if (item !== 'zh' && item !== 'en') {
        throw new CloudError('bad_request', '语言提示只支持 zh 或 en');
      }
      seen.add(item);
    }
    if (seen.size > 0) languageHints = [...seen];
  }

  let sampleRate: AliDesignSampleRate = 24000;
  if (r.sampleRate !== undefined && r.sampleRate !== null) {
    if (
      typeof r.sampleRate !== 'number'
      || !(ALI_DESIGN_SAMPLE_RATES as readonly number[]).includes(r.sampleRate)
    ) {
      throw new CloudError('bad_request', '声音设计采样率只支持 16000、24000 或 48000');
    }
    sampleRate = r.sampleRate as AliDesignSampleRate;
  }

  let responseFormat: AliDesignFormat = 'wav';
  if (r.responseFormat !== undefined && r.responseFormat !== null) {
    if (
      typeof r.responseFormat !== 'string'
      || !(ALI_DESIGN_FORMATS as readonly string[]).includes(r.responseFormat)
    ) {
      throw new CloudError('bad_request', '声音设计预览格式只支持 wav、pcm 或 mp3');
    }
    responseFormat = r.responseFormat as AliDesignFormat;
  }

  const request: AliVoiceDesignRequest = {
    reqId,
    targetModel,
    voicePrompt,
    previewText,
    languageHints,
    sampleRate,
    responseFormat,
  };
  if (prefix) request.prefix = prefix;
  return request;
}

function decodeDesignPreview(data: string): Uint8Array {
  const clean = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data;
  try {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  } catch {
    return new Uint8Array(0);
  }
}

/**
 * Create a designed voice on Bailian (voice-enrollment create_voice).
 * Offline-tested against scripts/mock-cloud.mjs; not verified online.
 */
export async function aliVoiceDesign(o: {
  apiKey: string;
  prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>;
  request: unknown;
  signal: AbortSignal;
  /** override customization URL (tests) */
  url?: string;
}): Promise<AliVoiceDesignResult> {
  let request: AliVoiceDesignRequest;
  try {
    request = normalizeAliDesignRequest(o.request);
    const url = (o.url || aliCustomizationUrl(o.prefs)).replace(/\/+$/, '');
    if (o.signal.aborted) throw new CloudError('cancelled', '已取消声音设计');

    const controller = new AbortController();
    let timedOut = false;
    const onAbort = (): void => controller.abort();
    o.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DESIGN_TIMEOUT_MS);

    try {
      let resp: Response;
      try {
        resp = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${o.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'voice-enrollment',
            input: {
              action: 'create_voice',
              target_model: request.targetModel,
              voice_prompt: request.voicePrompt,
              preview_text: request.previewText,
              prefix: request.prefix || aliPrefix(),
              language_hints: request.languageHints || ['zh'],
            },
            parameters: {
              sample_rate: request.sampleRate || 24000,
              response_format: request.responseFormat || 'wav',
            },
          }),
          signal: controller.signal,
        });
      } catch {
        if (o.signal.aborted) throw new CloudError('cancelled', '已取消声音设计');
        if (timedOut) throw new CloudError('timeout', '声音设计超时，请稍后再试');
        throw new CloudError('network', '无法连接百炼，请检查网络');
      }

      let raw = '';
      let body: Record<string, unknown> = {};
      try {
        raw = await resp.text();
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        }
      } catch {
        if (o.signal.aborted) throw new CloudError('cancelled', '已取消声音设计');
        if (timedOut) throw new CloudError('timeout', '声音设计超时，请稍后再试');
        if (!resp.ok) {
          throw new CloudError('server', `声音设计失败（HTTP ${resp.status}）`, raw.slice(0, 160));
        }
        throw new CloudError('protocol', '百炼返回了无法解析的数据');
      }

      if (!resp.ok) throw mapDesignHttpError(resp.status, body);
      const code = typeof body.code === 'string' ? body.code : '';
      if (code && code !== '200') throw mapDesignHttpError(resp.status, body);

      const output = (body.output && typeof body.output === 'object' ? body.output : {}) as Record<string, unknown>;
      const voiceId = typeof output.voice_id === 'string' ? output.voice_id.trim() : '';
      if (!voiceId) throw new CloudError('protocol', '百炼没有返回音色 ID');

      const previewRaw = output.preview_audio;
      let previewBase64 = '';
      let previewSampleRate: number = request.sampleRate || 24000;
      let previewFormat: string = request.responseFormat || 'wav';
      if (typeof previewRaw === 'string') {
        previewBase64 = previewRaw;
      } else if (previewRaw && typeof previewRaw === 'object') {
        const pa = previewRaw as Record<string, unknown>;
        if (typeof pa.data === 'string') previewBase64 = pa.data;
        if (typeof pa.sample_rate === 'number' && Number.isFinite(pa.sample_rate)) {
          previewSampleRate = pa.sample_rate;
        }
        if (typeof pa.response_format === 'string' && pa.response_format) {
          previewFormat = pa.response_format;
        } else if (typeof pa.format === 'string' && pa.format) {
          previewFormat = pa.format;
        }
      }
      const cleanBase64 = previewBase64.includes(',')
        ? previewBase64.slice(previewBase64.indexOf(',') + 1)
        : previewBase64;
      const previewAudio = decodeDesignPreview(cleanBase64);

      const rawModel = typeof output.target_model === 'string' && isAliModel(output.target_model)
        ? output.target_model
        : request.targetModel;
      const rawStatus =
        typeof output.status === 'string' && output.status
          ? output.status
          : typeof body.status === 'string' && body.status
            ? body.status
            : 'OK';
      const requestId = typeof body.request_id === 'string' ? body.request_id : undefined;
      const message = rawStatus === 'DEPLOYING'
        ? '声音设计已提交，音色部署中'
        : rawStatus === 'UNDEPLOYED'
          ? '声音设计完成，但音色尚未部署'
          : '声音设计成功';

      const ok: AliVoiceDesignOk = {
        ok: true,
        voiceId,
        model: rawModel,
        targetModel: rawModel,
        previewAudio,
        previewBase64: cleanBase64,
        previewSampleRate,
        previewFormat,
        status: rawStatus,
        message,
      };
      if (requestId) ok.requestId = requestId;
      return ok;
    } catch (error) {
      if (o.signal.aborted) return { ok: false, code: 'cancelled', message: '已取消声音设计' };
      if (timedOut) return { ok: false, code: 'timeout', message: '声音设计超时，请稍后再试' };
      if (error instanceof CloudError) {
        const fail: AliVoiceDesignFail = { ok: false, code: error.code, message: error.message };
        if (error.detail !== undefined) fail.detail = error.detail;
        return fail;
      }
      return { ok: false, code: 'network', message: '无法连接百炼，请检查网络' };
    } finally {
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
    }
  } catch (error) {
    if (error instanceof CloudError) {
      const fail: AliVoiceDesignFail = { ok: false, code: error.code, message: error.message };
      if (error.detail !== undefined) fail.detail = error.detail;
      return fail;
    }
    return { ok: false, code: 'bad_request', message: '声音设计请求格式不对' };
  }
}

/** Alias used by callers/tests that prefer the shorter name. */
export const aliDesign = aliVoiceDesign;

// ---------------------------------------------------------------- connection test

export async function aliTest(o: {
  apiKey: string;
  url: string;
  qwenUrl?: string;
  prefs?: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>;
  model: AliModel;
  voice: string;
  signal?: AbortSignal;
}): Promise<CloudTestResult> {
  assertAliModel(o.model);
  const params: AliParams = {
    model: o.model,
    voice: o.voice,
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
  };

  let bytes = 0;
  const sink: TtsSink = {
    start() {},
    chunk(pcm) {
      bytes += pcm.byteLength;
    },
    progress() {},
  };

  try {
    let sampleRate = params.sampleRate;
    const rateSink: TtsSink = {
      start(info) {
        if (info.sampleRate > 0) sampleRate = info.sampleRate;
      },
      chunk(pcm) {
        sink.chunk(pcm);
      },
      progress() {},
    };
    let qwenUrl = o.qwenUrl;
    if (!qwenUrl && isQwen3Model(o.model)) {
      const env = (process.env.COSYVOICE_DASHSCOPE_QWEN3 || '').trim();
      qwenUrl = env || (o.prefs ? aliQwenUrl(o.prefs) : undefined);
    }
    await aliSynthesize({
      apiKey: o.apiKey,
      text: '你好，这是一次连接测试。',
      params,
      sink: rateSink,
      signal: o.signal ?? new AbortController().signal,
      url: o.url,
      qwenUrl,
      prefs: o.prefs,
    });
    const seconds = bytes / 2 / sampleRate;
    return { ok: true, message: `连接成功，已合成 ${seconds.toFixed(1)} 秒测试音频` };
  } catch (error) {
    if (error instanceof CloudError) {
      const result: CloudTestResult = { ok: false, code: error.code, message: error.message };
      if (error.detail !== undefined) result.detail = error.detail;
      return result;
    }
    return { ok: false, code: 'server', message: '云端合成失败' };
  }
}