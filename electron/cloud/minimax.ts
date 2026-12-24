/**
 * MiniMax speech client (T2A v2).
 *
 *   POST {base}/v1/t2a_v2?GroupId=...
 *   Authorization: Bearer <api key>
 *   body: { model, text, stream: true, voice_setting, audio_setting, output_format: 'hex' }
 *   response: text/event-stream, `data: {...}` lines; `data.audio` is hex PCM and
 *   `data.status === 2` marks the final event.
 *
 * Short plain text (<=2000 characters) uses the synchronous SSE endpoint.
 * Longer text uses the async long-text API when enabled (the cap manifest
 * advertises long_text for MiniMax):
 *
 *   POST {base}/v1/t2a_async_v2?GroupId=...
 *   GET  {base}/v1/query/t2a_async_query_v2?task_id=...
 *   GET  {base}/v1/files/retrieve?file_id=...   (only when the query returns a file id)
 *   GET  <audio file url(s)>                    (downloaded as binary)
 *
 * Any async failure (create, poll, task failure, download, timeout) is surfaced
 * with an explicit `MiniMax 异步长文本失败：...` message. It never silently
 * falls back to synchronous synthesis and never truncates the text.
 *
 * MiniMax has no inline tag vocabulary the other engines share, so the IPC
 * layer strips the known tags before the text reaches this module.
 */
import type {
  CloudErrorCode,
  CloudTestResult,
  MinimaxParams,
  MinimaxVoiceDesignFail,
  MinimaxVoiceDesignOk,
  MinimaxVoiceDesignRequest,
  MinimaxVoiceDesignResult,
  SentenceStamp,
} from './contract';
import { MINIMAX_DESIGN_PREVIEW_MAX, MINIMAX_DESIGN_PROMPT_MAX } from './contract';
import { CloudError } from './core';
import type { SynthOutcome, TtsSink } from './core';
import { makeSentenceStamp } from './timeline';

export const MINIMAX_DEFAULT_BASE_CN = 'https://api.minimax.chat';
export const MINIMAX_DEFAULT_BASE_INTL = 'https://api.minimaxi.chat';

export const MINIMAX_SEGMENT_MAX = 2000;
export const MINIMAX_MAX_TEXT = 10000;
/** Documented safe ceiling for one async long-text task (matches CLOUD_MAX_CHARS). */
export const MINIMAX_ASYNC_MAX_TEXT = 100000;
export const MINIMAX_ASYNC_PREFIX = 'MiniMax 异步长文本失败：';
const MINIMAX_STALL_MS = 30000;
const MINIMAX_ASYNC_POLL_MS = 1000;
const MINIMAX_ASYNC_TIMEOUT_MS = 10 * 60_000;
const MINIMAX_ASYNC_STALL_MS = 60000;

const MSG_AUTH = 'MiniMax API Key 无效，请在「设置 → 云端服务」重新填写';
const MSG_BALANCE = 'MiniMax 账户余额不足';
const MSG_VERIFY = 'MiniMax 账户尚未完成实名认证，无法调用语音服务';
const MSG_TOO_LONG = '文本超过 MiniMax 单次上限';
const MSG_RATE_LIMIT = '请求太频繁或并发已满，请稍后再试';
const MSG_NETWORK = '无法连接 MiniMax，请检查网络';
const MSG_TIMEOUT = 'MiniMax 长时间没有返回数据，请稍后再试';
const MSG_CANCELLED = '已停止合成';
const MSG_PROTOCOL = 'MiniMax 返回了无法解析的数据';
const MSG_NO_AUDIO = 'MiniMax 没有返回音频数据';

/** base_resp.status_code values from the T2A v2 error table. */
const AUTH_CODES = new Set([1004]);
const BALANCE_CODES = new Set([1008]);
const VERIFY_CODES = new Set([1006]);
const RATE_CODES = new Set([1002, 1033, 1034, 1035]);

export function minimaxBase(region: 'cn' | 'intl' | undefined): string {
  const raw = (process.env.COSYVOICE_MINIMAX_BASE || '').trim();
  if (raw) return raw.replace(/\/+$/, '');
  return region === 'intl' ? MINIMAX_DEFAULT_BASE_INTL : MINIMAX_DEFAULT_BASE_CN;
}

// ---------------------------------------------------------------- request body

/** Build the JSON body for one request. Exported for tests. */
export function buildMinimaxBody(text: string, p: MinimaxParams): Record<string, unknown> {
  const voice: Record<string, unknown> = {
    voice_id: p.voiceId,
    speed: p.speed,
    vol: p.volume,
    pitch: p.pitch,
  };
  if (p.emotion) voice.emotion = p.emotion;

  const body: Record<string, unknown> = {
    model: p.model,
    text,
    stream: true,
    voice_setting: voice,
    audio_setting: {
      sample_rate: p.sampleRate,
      bitrate: 128000,
      format: 'pcm',
      channel: 1,
    },
    output_format: 'hex',
    subtitle_enable: true,
    subtitle_type: 'sentence',
  };
  if (p.languageBoost && p.languageBoost !== 'auto') body.language_boost = p.languageBoost;
  return body;
}

/** Build the JSON body for the async long-text task endpoint. Exported for tests. */
export function buildMinimaxAsyncBody(text: string, p: MinimaxParams): Record<string, unknown> {
  const body = buildMinimaxBody(text, p);
  // The async task endpoint returns a task id, not a hex SSE stream.
  delete body.stream;
  delete body.output_format;
  return body;
}

// ---------------------------------------------------------------- segmentation

const STRONG_BREAKS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n']);
const WEAK_BREAKS = new Set(['，', ',', '、', ':']);

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function avoidSurrogateSplit(text: string, cut: number, start: number): number {
  if (cut <= start || cut >= text.length) return cut;
  if (isHighSurrogate(text.charCodeAt(cut - 1)) && isLowSurrogate(text.charCodeAt(cut))) {
    return cut - 1 > start ? cut - 1 : cut + 1;
  }
  return cut;
}

function findCut(text: string, start: number, end: number): number {
  for (let i = end - 1; i >= start; i--) {
    if (STRONG_BREAKS.has(text[i])) return i + 1;
  }
  for (let i = end - 1; i >= start; i--) {
    if (WEAK_BREAKS.has(text[i])) return i + 1;
  }
  return end;
}

/** Split plain text into <=max-character segments on sentence boundaries. */
export function splitMinimaxSegments(text: string, max: number = MINIMAX_SEGMENT_MAX): string[] {
  const limit = max > 0 ? max : MINIMAX_SEGMENT_MAX;
  if (!text) return [''];
  const out: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    const rest = text.slice(pos);
    let cut = rest.length <= limit ? text.length : findCut(text, pos, pos + limit);
    if (cut <= pos) cut = Math.min(text.length, pos + limit);
    cut = avoidSurrogateSplit(text, cut, pos);
    out.push(text.slice(pos, cut));
    pos = cut;
  }
  return out.length ? out : [''];
}

// ---------------------------------------------------------------- errors

interface MinimaxBaseResp {
  status_code?: number;
  status_msg?: string;
}

/** Map a T2A/voice-clone `base_resp.status_code` onto a CloudError. */
export function mapMinimaxStatus(code: number, message: string, traceId?: string): CloudError {
  const detail = traceId || (message ? `MiniMax: ${message}` : undefined);
  if (AUTH_CODES.has(code)) return new CloudError('auth', MSG_AUTH, detail);
  if (VERIFY_CODES.has(code)) return new CloudError('forbidden', MSG_VERIFY, detail);
  if (BALANCE_CODES.has(code)) return new CloudError('balance', MSG_BALANCE, detail);
  if (RATE_CODES.has(code)) return new CloudError('rate_limit', MSG_RATE_LIMIT, detail);
  if (code === 2013 || code === 2014) return new CloudError('bad_request', MSG_TOO_LONG, detail);
  if (code === 1001) return new CloudError('timeout', MSG_TIMEOUT, detail);
  return new CloudError(
    'server',
    `MiniMax 服务异常（${code}${message ? `：${message}` : ''}），请稍后再试`,
    detail,
  );
}

function mapHttp(status: number, raw: string, traceId?: string): CloudError {
  let base: MinimaxBaseResp | null = null;
  try {
    const parsed = JSON.parse(raw) as { base_resp?: MinimaxBaseResp };
    base = parsed?.base_resp ?? null;
  } catch {
    base = null;
  }
  if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
    return mapMinimaxStatus(base.status_code, base.status_msg || '', traceId);
  }
  if (status === 401 || status === 403) return new CloudError('auth', MSG_AUTH, traceId);
  if (status === 402) return new CloudError('balance', MSG_BALANCE, traceId);
  if (status === 429) return new CloudError('rate_limit', MSG_RATE_LIMIT, traceId);
  if (status === 400) return new CloudError('bad_request', `MiniMax 参数有误${raw ? `：${raw.slice(0, 120)}` : ''}`, traceId);
  return new CloudError('server', `MiniMax 服务异常（HTTP ${status}）`, traceId);
}

// ---------------------------------------------------------------- one request

interface SegmentRequest {
  apiKey: string;
  groupId: string;
  base: string;
  body: Record<string, unknown>;
  stallMs: number;
  signal: AbortSignal;
  onAudio: (pcm: Uint8Array) => void;
}

interface MinimaxSubtitle {
  text?: unknown;
  time_begin?: unknown;
  time_end?: unknown;
  timestamped_words?: unknown;
}

interface MinimaxEvent {
  data?: {
    audio?: string;
    status?: number;
    subtitle?: MinimaxSubtitle | null;
    subtitles?: MinimaxSubtitle[] | null;
  } | null;
  extra_info?: {
    audio_length?: number;
    sample_rate?: number;
    audio_size?: number;
  };
  base_resp?: MinimaxBaseResp;
  trace_id?: string;
}

function parseHex(hex: string): Uint8Array {
  const clean = hex.trim();
  if (!clean) return new Uint8Array(0);
  if (clean.length % 2 === 1) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(byte)) return new Uint8Array(0);
    out[i] = byte;
  }
  return out;
}

interface SegmentResult {
  traceId?: string;
  subtitles: MinimaxSubtitle[];
}

async function requestSegment(o: SegmentRequest): Promise<SegmentResult> {
  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);

  const ctrl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, o.stallMs);
  };
  const disarm = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const onAbort = (): void => ctrl.abort();
  o.signal.addEventListener('abort', onAbort, { once: true });

  const query = o.groupId ? `?GroupId=${encodeURIComponent(o.groupId)}` : '';
  let traceId: string | undefined;
  let bytes = 0;
  const collectedSubtitles: MinimaxSubtitle[] = [];
  let aggregateSubtitles: MinimaxSubtitle[] | null = null;
  arm();

  try {
    const resp = await fetch(`${o.base}/v1/t2a_v2${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(o.body),
      signal: ctrl.signal,
    });

    traceId = resp.headers.get('trace-id') || resp.headers.get('x-trace-id') || undefined;

    if (!resp.ok) {
      arm();
      const raw = await resp.text();
      disarm();
      throw mapHttp(resp.status, raw, traceId);
    }
    if (!resp.body) throw new CloudError('protocol', MSG_PROTOCOL);

    const contentType = resp.headers.get('content-type') || '';
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');

    const handleEvent = (payload: MinimaxEvent): void => {
      if (payload.trace_id) traceId = payload.trace_id;
      const base = payload.base_resp;
      if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
        throw mapMinimaxStatus(base.status_code, base.status_msg || '', traceId);
      }
      const audio = payload.data?.audio;
      if (typeof audio === 'string' && audio) {
        const pcm = parseHex(audio);
        if (pcm.length > 0) {
          bytes += pcm.length;
          o.onAudio(pcm);
        }
      }
      const subtitles = payload.data?.subtitles;
      if (Array.isArray(subtitles) && subtitles.length > 0) {
        aggregateSubtitles = subtitles;
      } else if (payload.data?.subtitle && typeof payload.data.subtitle === 'object' && !aggregateSubtitles) {
        collectedSubtitles.push(payload.data.subtitle);
      }
    };

    if (contentType.includes('application/json')) {
      // No streaming (a proxy stripped SSE): one JSON document with the whole clip.
      let text = '';
      for (;;) {
        const read = await reader.read();
        if (read.done) break;
        text += decoder.decode(read.value, { stream: true });
      }
      text += decoder.decode();
      let parsed: MinimaxEvent;
      try {
        parsed = JSON.parse(text) as MinimaxEvent;
      } catch {
        throw new CloudError('protocol', MSG_PROTOCOL);
      }
      handleEvent(parsed);
    } else {
      let buffer = '';
      const final = { done: false };

      const flushLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'data:' || trimmed === 'data: [DONE]') return;
        const json = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
        if (!json || json === '[DONE]') return;
        let parsed: MinimaxEvent;
        try {
          parsed = JSON.parse(json) as MinimaxEvent;
        } catch {
          throw new CloudError('protocol', MSG_PROTOCOL);
        }
        handleEvent(parsed);
        if (parsed.data?.status === 2) final.done = true;
      };

      try {
        while (!final.done) {
          arm();
          const read = await reader.read();
          disarm();
          if (read.done) break;
          buffer += decoder.decode(read.value, { stream: true });
          let nl: number;
          while (!final.done && (nl = buffer.indexOf('\n')) >= 0) {
            flushLine(buffer.slice(0, nl));
            buffer = buffer.slice(nl + 1);
          }
        }
        if (!final.done) {
          buffer += decoder.decode();
          for (const line of buffer.split('\n')) flushLine(line);
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          // stream already finished or aborted
        }
      }
    }

    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    if (bytes === 0) throw new CloudError('protocol', MSG_NO_AUDIO);
    return { traceId, subtitles: aggregateSubtitles ?? collectedSubtitles };
  } catch (e) {
    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    if (timedOut) throw new CloudError('timeout', MSG_TIMEOUT);
    if (e instanceof CloudError) throw e;
    throw new CloudError('network', MSG_NETWORK);
  } finally {
    disarm();
    o.signal.removeEventListener('abort', onAbort);
  }
}


// ---------------------------------------------------------------- async long text

export interface MinimaxAsyncOptions {
  /** test hook: poll interval (default 1000 ms, or COSYVOICE_MINIMAX_POLL_MS) */
  pollMs?: number;
  /** test hook: whole async task timeout (default 10 min) */
  timeoutMs?: number;
  /** test hook: per-request stall watchdog */
  stallMs?: number;
  /** aliases accepted for convenience */
  asyncPollMs?: number;
  asyncTimeoutMs?: number;
  pollIntervalMs?: number;
  asyncStallMs?: number;
}

function pickPositive(...values: (number | undefined)[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

interface AsyncCtx {
  signal: AbortSignal;
  deadline: number;
  stallMs: number;
  apiKey: string;
  groupId: string;
  base: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function wrapAsyncError(e: unknown): CloudError {
  if (e instanceof CloudError) {
    if (e.code === 'cancelled') return new CloudError('cancelled', MSG_CANCELLED);
    if (e.message.startsWith(MINIMAX_ASYNC_PREFIX)) return e;
    return new CloudError(e.code, `${MINIMAX_ASYNC_PREFIX}${e.message}`, e.detail);
  }
  return new CloudError('network', `${MINIMAX_ASYNC_PREFIX}${MSG_NETWORK}`);
}

async function runAsync<T>(
  ctx: AsyncCtx,
  stage: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (ctx.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
  const remaining = ctx.deadline - Date.now();
  if (remaining <= 0) throw new CloudError('timeout', `${stage}超时`);
  const ctrl = new AbortController();
  let abortedBy: 'parent' | 'timeout' | null = null;
  const onAbort = (): void => {
    abortedBy = 'parent';
    ctrl.abort();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    abortedBy = 'timeout';
    ctrl.abort();
  }, Math.max(1, Math.min(remaining, ctx.stallMs)));
  try {
    return await work(ctrl.signal);
  } catch (e) {
    if (ctx.signal.aborted || abortedBy === 'parent') throw new CloudError('cancelled', MSG_CANCELLED);
    if (abortedBy === 'timeout') throw new CloudError('timeout', `${stage}超时`);
    if (e instanceof CloudError) throw e;
    throw new CloudError('network', `${stage}失败：${MSG_NETWORK}`);
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener('abort', onAbort);
  }
}

async function fetchTextAsync(
  ctx: AsyncCtx,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  stage: string,
): Promise<{ resp: Response; text: string }> {
  return runAsync(ctx, stage, async (signal) => {
    const resp = await fetch(url, { ...init, signal });
    const text = await resp.text();
    return { resp, text };
  });
}

async function fetchBytesAsync(
  ctx: AsyncCtx,
  url: string,
  init: { method: string; headers: Record<string, string> },
  stage: string,
): Promise<{ resp: Response; bytes: Uint8Array }> {
  return runAsync(ctx, stage, async (signal) => {
    const resp = await fetch(url, { ...init, signal });
    const bytes = new Uint8Array(await resp.arrayBuffer());
    return { resp, bytes };
  });
}

function parseMaybeJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed = parseMaybeJsonObject(text);
  if (!parsed) throw new CloudError('protocol', MSG_PROTOCOL);
  return parsed;
}

function authHeaders(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

function traceFrom(resp: Response, body?: Record<string, unknown>): string | undefined {
  const header = resp.headers.get('trace-id') || resp.headers.get('x-trace-id') || '';
  if (header) return header;
  if (body && typeof body.trace_id === 'string' && body.trace_id) return body.trace_id;
  return undefined;
}

function checkAsyncBaseResp(body: Record<string, unknown>, traceId?: string): void {
  const base = body.base_resp;
  if (!isRecord(base)) return;
  if (typeof base.status_code === 'number' && base.status_code !== 0) {
    throw mapMinimaxStatus(base.status_code, typeof base.status_msg === 'string' ? base.status_msg : '', traceId);
  }
}

function nestedContainers(body: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [body];
  const keys = ['data', 'task', 'result', 'file', 'output', 'response'];
  for (const key of keys) {
    if (isRecord(body[key])) out.push(body[key] as Record<string, unknown>);
  }
  return out;
}

function collectAsyncUrls(body: Record<string, unknown>): string[] {
  const urls: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const clean = value.trim();
    if (!clean || urls.includes(clean)) return;
    urls.push(clean);
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    for (const key of [
      'file_url',
      'file_urls',
      'audio_url',
      'audio_urls',
      'download_url',
      'download_urls',
      'url',
      'urls',
    ]) {
      const value = node[key];
      if (typeof value === 'string') add(value);
      else if (Array.isArray(value)) value.forEach(add);
      else if (isRecord(value)) visit(value, depth + 1);
    }
    for (const key of ['file', 'files', 'file_list', 'result', 'data', 'task', 'audio', 'output', 'results']) {
      if (node[key] !== undefined) visit(node[key], depth + 1);
    }
  };
  visit(body, 0);
  return urls;
}

function collectAsyncFileIds(body: Record<string, unknown>): string[] {
  const ids: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      const text = String(value);
      if (text && !ids.includes(text)) ids.push(text);
    } else if (typeof value === 'string' && value.trim() && !ids.includes(value.trim())) {
      ids.push(value.trim());
    }
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    for (const key of ['file_id', 'file_ids']) {
      const value = node[key];
      if (Array.isArray(value)) value.forEach(add);
      else add(value);
    }
    for (const key of ['file', 'files', 'file_list', 'result', 'data', 'task', 'audio', 'output', 'response', 'results']) {
      if (node[key] !== undefined) visit(node[key], depth + 1);
    }
  };
  visit(body, 0);
  return ids;
}

function collectAsyncSubtitles(body: Record<string, unknown>): MinimaxSubtitle[] {
  const collected: MinimaxSubtitle[] = [];
  const seen = new Set<string>();
  const addItem = (item: unknown): void => {
    if (!isRecord(item)) return;
    const subtitle = item as MinimaxSubtitle;
    const key = `${String(subtitle.text ?? '')}|${String(subtitle.time_begin ?? '')}|${String(subtitle.time_end ?? '')}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(subtitle);
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    for (const key of ['subtitles', 'subtitle', 'sentences', 'sentence_list']) {
      const value = node[key];
      if (Array.isArray(value)) value.forEach(addItem);
      else if (isRecord(value)) {
        const inner = value.subtitles;
        if (Array.isArray(inner)) inner.forEach(addItem);
        else addItem(value);
      }
    }
    for (const key of ['file', 'files', 'file_list', 'result', 'data', 'task', 'results', 'output', 'response']) {
      if (node[key] !== undefined) visit(node[key], depth + 1);
    }
  };
  visit(body, 0);
  return collected;
}

interface InlineAudio {
  value: string;
  sampleRate?: number;
}

function collectInlineAudios(body: Record<string, unknown>): InlineAudio[] {
  const out: InlineAudio[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, sampleRate?: unknown): void => {
    if (typeof value !== 'string') return;
    const clean = value.trim();
    if (!clean || /^https?:\/\//i.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    const rate = typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : undefined;
    out.push(rate ? { value: clean, sampleRate: rate } : { value: clean });
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const extra = isRecord(node.extra_info) ? node.extra_info : undefined;
    const rate =
      node.sample_rate ?? node.audio_sample_rate ?? (extra ? extra.sample_rate : undefined);
    for (const key of ['audio', 'audio_data', 'audio_base64', 'pcm']) add(node[key], rate);
    for (const key of ['file', 'files', 'file_list', 'result', 'data', 'task', 'results', 'output', 'response', 'audio']) {
      if (node[key] !== undefined) visit(node[key], depth + 1);
    }
  };
  visit(body, 0);
  return out;
}

function parseHexBytes(hex: string): Uint8Array | null {
  const clean = hex.trim();
  if (!clean || clean.length % 2 === 1 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeInlineAudio(item: InlineAudio): { bytes: Uint8Array; sampleRate?: number; contentType: string } {
  const bytes = parseHexBytes(item.value) ?? new Uint8Array(Buffer.from(item.value, 'base64'));
  if (bytes.length === 0) throw new CloudError('protocol', MSG_NO_AUDIO);
  const sampleRate = item.sampleRate;
  return sampleRate ? { bytes, sampleRate, contentType: '' } : { bytes, contentType: '' };
}

interface AsyncQueryInfo {
  status: 'pending' | 'success' | 'failed';
  message: string;
  code?: CloudErrorCode;
  urls: string[];
  fileIds: string[];
  subtitles: MinimaxSubtitle[];
  inlineAudios: InlineAudio[];
}

function parseAsyncQuery(body: Record<string, unknown>, traceId?: string): AsyncQueryInfo {
  checkAsyncBaseResp(body, traceId);
  const containers = nestedContainers(body);
  const urls = collectAsyncUrls(body);
  const fileIds = collectAsyncFileIds(body);
  const subtitles = collectAsyncSubtitles(body);
  const inlineAudios = collectInlineAudios(body);

  let rawStatus: unknown;
  let statusMsg = '';
  for (const node of containers) {
    if (rawStatus === undefined) {
      if (node.status !== undefined && node.status !== null && node.status !== '') rawStatus = node.status;
      else if (node.task_status !== undefined && node.task_status !== null && node.task_status !== '') {
        rawStatus = node.task_status;
      }
    }
    if (!statusMsg) {
      for (const key of ['status_msg', 'task_status_msg', 'message', 'msg', 'error']) {
        const value = node[key];
        if (typeof value === 'string' && value.trim()) {
          statusMsg = value.trim();
          break;
        }
      }
    }
  }

  const statusText = rawStatus === undefined ? '' : String(rawStatus).trim();
  const lower = statusText.toLowerCase();
  const hasPayload = urls.length > 0 || fileIds.length > 0 || inlineAudios.length > 0;
  const failed = /fail|error|cancel|reject|expire|abort|异常|失败/.test(lower) || statusText === '3';
  const succeeded =
    !failed && (/success|succeed|complet|done|finish/.test(lower) || lower === 'ok' || statusText === '2');
  const pending =
    !failed &&
    !succeeded &&
    (/process|pending|running|queue|wait|submit|creat|start/.test(lower) ||
      statusText === '0' ||
      statusText === '1');

  if (failed) {
    return {
      status: 'failed',
      code: 'server',
      message: `任务失败（${statusText}${statusMsg ? `：${statusMsg}` : ''}）`,
      urls,
      fileIds,
      subtitles,
      inlineAudios,
    };
  }
  if (succeeded) {
    return { status: 'success', message: statusMsg, urls, fileIds, subtitles, inlineAudios };
  }
  if (!statusText) {
    return {
      status: hasPayload ? 'success' : 'pending',
      message: statusMsg,
      urls,
      fileIds,
      subtitles,
      inlineAudios,
    };
  }
  if (pending) {
    return { status: 'pending', message: statusMsg, urls, fileIds, subtitles, inlineAudios };
  }
  return {
    status: 'failed',
    code: 'protocol',
    message: `任务状态无法识别（${statusText}）`,
    urls,
    fileIds,
    subtitles,
    inlineAudios,
  };
}

function extractTaskId(body: Record<string, unknown>): string {
  for (const node of nestedContainers(body)) {
    for (const key of ['task_id', 'taskId', 'id']) {
      const value = node[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  return '';
}

function sleepAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new CloudError('cancelled', MSG_CANCELLED));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(new CloudError('cancelled', MSG_CANCELLED));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function resolveAsyncUrl(base: string, raw: string): string {
  if (/^https?:\/\//i.test(raw)) return raw;
  try {
    return new URL(raw, `${base}/`).toString();
  } catch {
    return raw;
  }
}

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < bytes.length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

interface DecodedAudio {
  pcm: Uint8Array;
  sampleRate?: number;
}

function parseMiniWav(bytes: Uint8Array): DecodedAudio {
  let offset = 12;
  let sampleRate: number | undefined;
  let pcm: Uint8Array | null = null;
  while (offset + 8 <= bytes.length) {
    const id = asciiAt(bytes, offset, 4);
    const size = readU32(bytes, offset + 4);
    const start = offset + 8;
    const end = Math.min(bytes.length, start + size);
    if (id === 'fmt ' && size >= 16) {
      const format = readU16(bytes, start);
      const channels = readU16(bytes, start + 2);
      const rate = readU32(bytes, start + 4);
      const bits = readU16(bytes, start + 14);
      if (format !== 1 || channels !== 1 || bits !== 16) {
        throw new CloudError('protocol', '下载的 WAV 音频不是 16 位单声道 PCM');
      }
      sampleRate = rate;
    } else if (id === 'data') {
      pcm = bytes.slice(start, end);
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!pcm || !sampleRate) throw new CloudError('protocol', '下载的 WAV 音频缺少必要字段');
  return { pcm, sampleRate };
}

function decodeAudioBytes(
  bytes: Uint8Array,
  contentType: string,
  fallbackRate?: number,
): DecodedAudio {
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WAVE') {
    return parseMiniWav(bytes);
  }
  const lowerType = contentType.toLowerCase();
  if (lowerType.includes('mpeg') || lowerType.includes('mp3') || lowerType.includes('aac') || lowerType.includes('ogg')) {
    throw new CloudError('protocol', '下载的音频格式不受支持');
  }
  if (bytes.length >= 3 && asciiAt(bytes, 0, 3) === 'ID3') {
    throw new CloudError('protocol', '下载的音频格式不受支持');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    throw new CloudError('protocol', '下载的音频格式不受支持');
  }
  if (bytes.length === 0) throw new CloudError('protocol', MSG_NO_AUDIO);
  return fallbackRate ? { pcm: bytes, sampleRate: fallbackRate } : { pcm: bytes };
}

function looksLikeJson(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
  return i < bytes.length && bytes[i] === 0x7b;
}

interface AudioSource {
  pcm: Uint8Array;
  sampleRate?: number;
}

async function retrieveFile(ctx: AsyncCtx, fileId: string, traceId?: string): Promise<{
  urls: string[];
  inline: AudioSource[];
}> {
  const group = ctx.groupId ? `&GroupId=${encodeURIComponent(ctx.groupId)}` : '';
  const url = `${ctx.base}/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}${group}`;
  const { resp, bytes } = await fetchBytesAsync(
    ctx,
    url,
    { method: 'GET', headers: authHeaders(ctx.apiKey) },
    '获取音频文件地址',
  );
  if (!resp.ok) {
    const raw = new TextDecoder().decode(bytes);
    let base: MinimaxBaseResp | null = null;
    try {
      const parsed = JSON.parse(raw) as { base_resp?: MinimaxBaseResp };
      base = parsed?.base_resp ?? null;
    } catch {
      base = null;
    }
    if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
      const mapped = mapMinimaxStatus(base.status_code, base.status_msg || '', traceId);
      throw new CloudError(mapped.code, `获取音频文件地址失败：${mapped.message}`, mapped.detail);
    }
    throw new CloudError('server', `获取音频文件地址失败（HTTP ${resp.status}）`);
  }
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('json') || looksLikeJson(bytes)) {
    const body = parseJsonObject(new TextDecoder().decode(bytes));
    checkAsyncBaseResp(body, traceFrom(resp, body) ?? traceId);
    const urls = collectAsyncUrls(body);
    const inline: AudioSource[] = [];
    for (const item of collectInlineAudios(body)) {
      const decoded = decodeInlineAudio(item);
      const audio = decodeAudioBytes(decoded.bytes, decoded.contentType, decoded.sampleRate);
      inline.push({ pcm: audio.pcm, ...(audio.sampleRate ? { sampleRate: audio.sampleRate } : {}) });
    }
    return { urls, inline };
  }
  const audio = decodeAudioBytes(bytes, contentType, undefined);
  return { urls: [], inline: [{ pcm: audio.pcm, ...(audio.sampleRate ? { sampleRate: audio.sampleRate } : {}) }] };
}

async function downloadAudioUrl(
  ctx: AsyncCtx,
  rawUrl: string,
  fallbackRate: number,
  traceId: string | undefined,
  depth = 0,
): Promise<{ pcm: Uint8Array; sampleRate?: number; nestedUrls: string[] }> {
  const url = resolveAsyncUrl(ctx.base, rawUrl);
  const headers: Record<string, string> = {};
  if (sameOrigin(url, ctx.base)) headers.Authorization = `Bearer ${ctx.apiKey}`;
  const { resp, bytes } = await fetchBytesAsync(ctx, url, { method: 'GET', headers }, '下载音频');
  if (!resp.ok) {
    const raw = new TextDecoder().decode(bytes);
    let base: MinimaxBaseResp | null = null;
    try {
      const parsed = JSON.parse(raw) as { base_resp?: MinimaxBaseResp };
      base = parsed?.base_resp ?? null;
    } catch {
      base = null;
    }
    if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
      const mapped = mapMinimaxStatus(base.status_code, base.status_msg || '', traceId);
      throw new CloudError(mapped.code, `下载音频失败：${mapped.message}`, mapped.detail);
    }
    throw new CloudError('server', `下载音频失败（HTTP ${resp.status}）`);
  }
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('json') || looksLikeJson(bytes)) {
    if (depth >= 2) throw new CloudError('protocol', MSG_PROTOCOL);
    const body = parseJsonObject(new TextDecoder().decode(bytes));
    checkAsyncBaseResp(body, traceFrom(resp, body) ?? traceId);
    const nested = collectAsyncUrls(body);
    if (nested.length > 0) {
      return { pcm: new Uint8Array(0), nestedUrls: nested };
    }
    for (const item of collectInlineAudios(body)) {
      const decoded = decodeInlineAudio(item);
      const audio = decodeAudioBytes(decoded.bytes, decoded.contentType, decoded.sampleRate ?? fallbackRate);
      if (!audio.sampleRate) audio.sampleRate = fallbackRate;
      return { pcm: audio.pcm, sampleRate: audio.sampleRate, nestedUrls: [] };
    }
    throw new CloudError('protocol', MSG_PROTOCOL);
  }
  const audio = decodeAudioBytes(bytes, contentType, fallbackRate);
  return {
    pcm: audio.pcm,
    ...(audio.sampleRate ? { sampleRate: audio.sampleRate } : {}),
    nestedUrls: [],
  };
}

async function resolveAsyncAudio(
  ctx: AsyncCtx,
  info: AsyncQueryInfo,
  params: MinimaxParams,
  traceId: string | undefined,
): Promise<AudioSource[]> {
  const urls: string[] = [...info.urls];
  const direct: AudioSource[] = [];

  if (urls.length === 0 && info.fileIds.length > 0) {
    for (const fileId of info.fileIds) {
      const retrieved = await retrieveFile(ctx, fileId, traceId);
      urls.push(...retrieved.urls);
      direct.push(...retrieved.inline);
    }
  }

  if (urls.length === 0 && direct.length > 0) return direct;

  if (urls.length === 0 && info.inlineAudios.length > 0) {
    for (const item of info.inlineAudios) {
      const decoded = decodeInlineAudio(item);
      const audio = decodeAudioBytes(decoded.bytes, decoded.contentType, decoded.sampleRate ?? params.sampleRate);
      direct.push({
        pcm: audio.pcm,
        sampleRate: audio.sampleRate ?? params.sampleRate,
      });
    }
    return direct;
  }

  if (urls.length === 0) {
    throw new CloudError('protocol', '任务已完成但没有返回音频文件');
  }

  const out: AudioSource[] = [];
  for (const rawUrl of urls) {
    const downloaded = await downloadAudioUrl(ctx, rawUrl, params.sampleRate, traceId);
    if (downloaded.nestedUrls.length > 0) {
      for (const nested of downloaded.nestedUrls) {
        const resolved = await downloadAudioUrl(ctx, nested, params.sampleRate, traceId, 2);
        if (resolved.pcm.length > 0) {
          out.push({ pcm: resolved.pcm, sampleRate: resolved.sampleRate ?? params.sampleRate });
        }
      }
    }
    if (downloaded.pcm.length > 0) {
      out.push({ pcm: downloaded.pcm, sampleRate: downloaded.sampleRate ?? params.sampleRate });
    }
  }
  if (out.length === 0) throw new CloudError('protocol', MSG_NO_AUDIO);
  return out;
}

function buildAsyncStamps(subtitles: MinimaxSubtitle[], offsetSec: number): SentenceStamp[] {
  const stamps: SentenceStamp[] = [];
  for (const item of subtitles) {
    if (!item || typeof item !== 'object') continue;
    const text = typeof item.text === 'string' ? item.text : '';
    const begin = typeof item.time_begin === 'number' ? item.time_begin : Number.NaN;
    const end = typeof item.time_end === 'number' ? item.time_end : Number.NaN;
    if (!Number.isFinite(begin) || !Number.isFinite(end) || begin < 0 || end < begin) continue;
    const stamp = makeSentenceStamp(stamps.length, text, offsetSec + begin / 1000, offsetSec + end / 1000);
    if (stamp) stamps.push(stamp);
  }
  return stamps;
}

function defaultAsyncPollMs(): number {
  const raw = Number(process.env.COSYVOICE_MINIMAX_POLL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : MINIMAX_ASYNC_POLL_MS;
}

function defaultAsyncTimeoutMs(): number {
  const raw = Number(process.env.COSYVOICE_MINIMAX_ASYNC_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : MINIMAX_ASYNC_TIMEOUT_MS;
}

async function minimaxSynthesizeAsync(o: {
  apiKey: string;
  groupId: string;
  base: string;
  text: string;
  params: MinimaxParams;
  sink: TtsSink;
  signal: AbortSignal;
  asyncOptions?: MinimaxAsyncOptions;
}): Promise<SynthOutcome> {
  const p = o.params;
  const opts = o.asyncOptions ?? {};
  const pollMs = pickPositive(opts.pollMs, opts.pollIntervalMs, opts.asyncPollMs) ?? defaultAsyncPollMs();
  const timeoutMs = pickPositive(opts.timeoutMs, opts.asyncTimeoutMs) ?? defaultAsyncTimeoutMs();
  const stallMs = pickPositive(opts.stallMs, opts.asyncStallMs) ?? MINIMAX_ASYNC_STALL_MS;

  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
  if (o.text.length > MINIMAX_ASYNC_MAX_TEXT) {
    throw new CloudError(
      'too_long',
      `${MINIMAX_ASYNC_PREFIX}文本超过异步长文本上限（${MINIMAX_ASYNC_MAX_TEXT} 字符）`,
    );
  }

  const ctx: AsyncCtx = {
    signal: o.signal,
    deadline: Date.now() + timeoutMs,
    stallMs,
    apiKey: o.apiKey,
    groupId: o.groupId,
    base: o.base,
  };

  let traceId: string | undefined;
  try {
    const group = o.groupId ? `?GroupId=${encodeURIComponent(o.groupId)}` : '';
    const created = await fetchTextAsync(
      ctx,
      `${o.base}/v1/t2a_async_v2${group}`,
      {
        method: 'POST',
        headers: authHeaders(o.apiKey, true),
        body: JSON.stringify(buildMinimaxAsyncBody(o.text, p)),
      },
      '创建异步任务',
    );
    const createBody = parseMaybeJsonObject(created.text);
    traceId = traceFrom(created.resp, createBody ?? undefined);
    if (!created.resp.ok) throw mapHttp(created.resp.status, created.text, traceId);
    if (!createBody) throw new CloudError('protocol', MSG_PROTOCOL);
    checkAsyncBaseResp(createBody, traceId);
    const taskId = extractTaskId(createBody);
    if (!taskId) throw new CloudError('protocol', '创建异步任务未返回任务 ID');

    const queryUrl = `${o.base}/v1/query/t2a_async_query_v2?task_id=${encodeURIComponent(taskId)}`;
    let info: AsyncQueryInfo | null = null;
    for (;;) {
      if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
      if (Date.now() >= ctx.deadline) {
        throw new CloudError('timeout', `轮询超时（任务 ${taskId}）`);
      }
      const queried = await fetchTextAsync(
        ctx,
        queryUrl,
        { method: 'GET', headers: authHeaders(o.apiKey) },
        '查询异步任务',
      );
      const queryBody = parseMaybeJsonObject(queried.text);
      const queryTrace = traceFrom(queried.resp, queryBody ?? undefined);
      if (queryTrace && !traceId) traceId = queryTrace;
      if (!queried.resp.ok) throw mapHttp(queried.resp.status, queried.text, traceId ?? queryTrace);
      if (!queryBody) throw new CloudError('protocol', MSG_PROTOCOL);
      const parsed = parseAsyncQuery(queryBody, traceId);
      if (parsed.status === 'failed') {
        throw new CloudError(parsed.code ?? 'server', parsed.message);
      }
      if (parsed.status === 'success') {
        info = parsed;
        break;
      }
      const remaining = ctx.deadline - Date.now();
      if (remaining <= 0) throw new CloudError('timeout', `轮询超时（任务 ${taskId}）`);
      await sleepAbort(Math.min(pollMs, remaining), o.signal);
    }

    const pieces = await resolveAsyncAudio(ctx, info, p, traceId);
    if (pieces.length === 0) throw new CloudError('protocol', MSG_NO_AUDIO);

    const sampleRate = pieces[0].sampleRate ?? p.sampleRate;
    for (const piece of pieces) {
      if ((piece.sampleRate ?? p.sampleRate) !== sampleRate) {
        throw new CloudError('protocol', '异步长文本返回的多个音频采样率不一致');
      }
    }

    o.sink.start({ sampleRate, segments: pieces.length });
    let emittedBytes = 0;
    for (let i = 0; i < pieces.length; i++) {
      if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
      const pcm = pieces[i].pcm;
      const chunkSize = 16384;
      for (let offset = 0; offset < pcm.length; offset += chunkSize) {
        const part = pcm.subarray(offset, Math.min(pcm.length, offset + chunkSize));
        emittedBytes += part.byteLength;
        o.sink.chunk(part);
      }
      o.sink.progress(i + 1, pieces.length);
    }
    void emittedBytes;

    const stamps = buildAsyncStamps(info.subtitles, 0);
    if (stamps.length > 0) o.sink.timeline?.(stamps);

    return traceId ? { requestId: traceId } : {};
  } catch (e) {
    throw wrapAsyncError(e);
  }
}

// ---------------------------------------------------------------- public API

export async function minimaxSynthesize(o: {
  apiKey: string;
  groupId: string;
  region?: 'cn' | 'intl';
  text: string;
  params: MinimaxParams;
  sink: TtsSink;
  signal: AbortSignal;
  base?: string;
  /** test hook: override the 30 s no-data watchdog */
  stallMs?: number;
  /**
   * Whether the manifest advertises long_text for MiniMax. Defaults to true
   * (shared/providers.json has long_text: true). When false, long text keeps
   * the legacy synchronous segmentation path.
   */
  longTextAsync?: boolean;
  /** test hooks for async polling/timeout */
  asyncOptions?: MinimaxAsyncOptions;
  pollMs?: number;
  timeoutMs?: number;
  asyncPollMs?: number;
  asyncTimeoutMs?: number;
  pollIntervalMs?: number;
  asyncStallMs?: number;
}): Promise<SynthOutcome> {
  const p = o.params;
  const base = (o.base || minimaxBase(o.region)).replace(/\/+$/, '');
  const stallMs = o.stallMs ?? MINIMAX_STALL_MS;

  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);

  const longTextAsync = o.longTextAsync !== false;
  if (longTextAsync && o.text.length > MINIMAX_SEGMENT_MAX) {
    const asyncOptions: MinimaxAsyncOptions = {
      ...(o.asyncOptions ?? {}),
      ...(o.pollMs !== undefined ? { pollMs: o.pollMs } : {}),
      ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
      ...(o.stallMs !== undefined ? { stallMs: o.stallMs } : {}),
      ...(o.asyncPollMs !== undefined ? { asyncPollMs: o.asyncPollMs } : {}),
      ...(o.asyncTimeoutMs !== undefined ? { asyncTimeoutMs: o.asyncTimeoutMs } : {}),
      ...(o.pollIntervalMs !== undefined ? { pollIntervalMs: o.pollIntervalMs } : {}),
      ...(o.asyncStallMs !== undefined ? { asyncStallMs: o.asyncStallMs } : {}),
    };
    return minimaxSynthesizeAsync({
      apiKey: o.apiKey,
      groupId: o.groupId,
      base,
      text: o.text,
      params: p,
      sink: o.sink,
      signal: o.signal,
      asyncOptions,
    });
  }

  if (o.text.length > MINIMAX_MAX_TEXT * 5) throw new CloudError('too_long', MSG_TOO_LONG);

  const segments = splitMinimaxSegments(o.text, MINIMAX_SEGMENT_MAX);
  o.sink.start({ sampleRate: p.sampleRate, segments: segments.length });

  let traceId: string | undefined;
  let emittedBytes = 0;
  const timeline: SentenceStamp[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    const offsetSec = emittedBytes / 2 / p.sampleRate;
    const result = await requestSegment({
      apiKey: o.apiKey,
      groupId: o.groupId,
      base,
      body: buildMinimaxBody(segments[i], p),
      stallMs,
      signal: o.signal,
      onAudio: (pcm) => {
        emittedBytes += pcm.byteLength;
        o.sink.chunk(pcm);
      },
    });
    if (result.traceId && !traceId) traceId = result.traceId;
    const stamps: SentenceStamp[] = [];
    for (const item of result.subtitles) {
      if (!item || typeof item !== 'object') continue;
      const text = typeof item.text === 'string' ? item.text : '';
      const begin = typeof item.time_begin === 'number' ? item.time_begin : Number.NaN;
      const end = typeof item.time_end === 'number' ? item.time_end : Number.NaN;
      if (!Number.isFinite(begin) || !Number.isFinite(end) || begin < 0 || end < begin) continue;
      const stamp = makeSentenceStamp(
        timeline.length + stamps.length,
        text,
        offsetSec + begin / 1000,
        offsetSec + end / 1000,
      );
      if (stamp) stamps.push(stamp);
    }
    if (stamps.length) {
      timeline.push(...stamps);
      o.sink.timeline?.([...timeline]);
    }
    o.sink.progress(i + 1, segments.length);
  }

  return traceId ? { requestId: traceId } : {};
}

/** Settings-page connectivity test: synthesize one short sentence. */
export async function minimaxTest(o: {
  apiKey: string;
  groupId: string;
  region?: 'cn' | 'intl';
  voiceId: string;
  model?: MinimaxParams['model'];
  base?: string;
  signal?: AbortSignal;
}): Promise<CloudTestResult> {
  const params: MinimaxParams = {
    model: o.model ?? 'speech-02-hd',
    voiceId: o.voiceId,
    sampleRate: 24000,
    speed: 1,
    volume: 10,
    pitch: 0,
    emotion: '',
    languageBoost: 'auto',
  };

  let bytes = 0;
  const sink: TtsSink = {
    start: () => undefined,
    chunk: (pcm) => {
      bytes += pcm.byteLength;
    },
    progress: () => undefined,
  };

  try {
    await minimaxSynthesize({
      apiKey: o.apiKey,
      groupId: o.groupId,
      region: o.region,
      text: '你好，这是一次连接测试。',
      params,
      sink,
      signal: o.signal ?? new AbortController().signal,
      base: o.base,
    });
    const seconds = bytes / 2 / params.sampleRate;
    return { ok: true, message: `连接成功，已合成 ${seconds.toFixed(1)} 秒测试音频` };
  } catch (e) {
    if (e instanceof CloudError) {
      const result: CloudTestResult = { ok: false, message: e.message, code: e.code };
      if (e.detail) result.detail = e.detail;
      return result;
    }
    return { ok: false, code: 'network', message: MSG_NETWORK };
  }
}

// ---------------------------------------------------------------- voice design

const DESIGN_TIMEOUT_MS = 60_000;

/** Validate and normalize an untrusted MiniMax voice-design request. */
export function normalizeMinimaxDesignRequest(raw: unknown): MinimaxVoiceDesignRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CloudError('bad_request', '声音设计请求格式不对');
  }
  const r = raw as Record<string, unknown>;
  const reqId = typeof r.reqId === 'string' ? r.reqId : '';
  if (reqId.length > 64) throw new CloudError('bad_request', '声音设计任务 ID 格式不对');

  const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : '';
  if (!prompt) throw new CloudError('bad_request', '请填写声音描述');
  if (prompt.length > MINIMAX_DESIGN_PROMPT_MAX) {
    throw new CloudError('bad_request', `声音描述最多 ${MINIMAX_DESIGN_PROMPT_MAX} 字`);
  }

  const previewText = typeof r.previewText === 'string' ? r.previewText.trim() : '';
  if (!previewText) throw new CloudError('bad_request', '请填写试听文本');
  if (previewText.length > MINIMAX_DESIGN_PREVIEW_MAX) {
    throw new CloudError('bad_request', `试听文本最多 ${MINIMAX_DESIGN_PREVIEW_MAX} 字`);
  }
  return { reqId, prompt, previewText };
}

function decodeDesignAudio(raw: string): Uint8Array {
  const clean = raw.trim();
  if (!clean) return new Uint8Array(0);
  const payload = clean.includes(',') && /^data:/i.test(clean)
    ? clean.slice(clean.indexOf(',') + 1)
    : clean;
  if (payload.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(payload)) {
    const out = new Uint8Array(payload.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = Number.parseInt(payload.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  try {
    return new Uint8Array(Buffer.from(payload, 'base64'));
  } catch {
    return new Uint8Array(0);
  }
}

function designAudioFormat(bytes: Uint8Array): 'wav' | 'mp3' | null {
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WAVE') {
    return 'wav';
  }
  if (bytes.length >= 3 && asciiAt(bytes, 0, 3) === 'ID3') return 'mp3';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

function designFail(error: CloudError): MinimaxVoiceDesignFail {
  const fail: MinimaxVoiceDesignFail = { ok: false, code: error.code, message: error.message };
  if (error.detail !== undefined) fail.detail = error.detail;
  return fail;
}

/**
 * Create a designed voice (POST /v1/voice_design).
 * Offline-tested against scripts/mock-cloud.mjs; not verified online.
 */
export async function minimaxVoiceDesign(o: {
  apiKey: string;
  groupId?: string;
  region?: 'cn' | 'intl';
  request: unknown;
  signal: AbortSignal;
  base?: string;
  /** override endpoint (tests) */
  url?: string;
  /** test hook: override the 60 s timeout */
  timeoutMs?: number;
}): Promise<MinimaxVoiceDesignResult> {
  let request: MinimaxVoiceDesignRequest;
  try {
    request = normalizeMinimaxDesignRequest(o.request);
  } catch (error) {
    if (error instanceof CloudError) return designFail(error);
    return { ok: false, code: 'bad_request', message: '声音设计请求格式不对' };
  }
  if (!request.reqId) return { ok: false, code: 'bad_request', message: '声音设计任务 ID 格式不对' };
  if (o.signal.aborted) return { ok: false, code: 'cancelled', message: '已取消声音设计' };

  const base = (o.base || minimaxBase(o.region)).replace(/\/+$/, '');
  const groupId = (o.groupId || '').trim();
  const url = o.url || `${base}/v1/voice_design${groupId ? `?GroupId=${encodeURIComponent(groupId)}` : ''}`;

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => controller.abort();
  o.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, o.timeoutMs ?? DESIGN_TIMEOUT_MS);

  try {
    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: authHeaders(o.apiKey, true),
        body: JSON.stringify({ prompt: request.prompt, preview_text: request.previewText }),
        signal: controller.signal,
      });
    } catch {
      if (o.signal.aborted) throw new CloudError('cancelled', '已取消声音设计');
      if (timedOut) throw new CloudError('timeout', '声音设计超时，请稍后再试');
      throw new CloudError('network', MSG_NETWORK);
    }

    const headerTrace = resp.headers.get('trace-id') || resp.headers.get('x-trace-id') || undefined;
    let raw = '';
    try {
      raw = await resp.text();
    } catch {
      if (o.signal.aborted) throw new CloudError('cancelled', '已取消声音设计');
      if (timedOut) throw new CloudError('timeout', '声音设计超时，请稍后再试');
      throw new CloudError('protocol', MSG_PROTOCOL);
    }

    let body: Record<string, unknown> = {};
    if (raw.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        if (!resp.ok) throw mapHttp(resp.status, raw, headerTrace);
        throw new CloudError('protocol', MSG_PROTOCOL);
      }
      if (isRecord(parsed)) body = parsed;
      else if (!resp.ok) throw mapHttp(resp.status, raw, headerTrace);
    }
    const traceId = traceFrom(resp, body) ?? headerTrace;
    if (!resp.ok) throw mapHttp(resp.status, raw, traceId);
    checkAsyncBaseResp(body, traceId);

    const nested = isRecord(body.data) ? body.data : null;
    const voiceId = [body.voice_id, nested?.voice_id]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() || '';
    if (!voiceId) throw new CloudError('protocol', 'MiniMax 没有返回音色 ID');

    const rawAudio = [body.trial_audio, nested?.trial_audio]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() || '';
    const previewAudio = decodeDesignAudio(rawAudio);
    if (previewAudio.length === 0) throw new CloudError('protocol', 'MiniMax 没有返回试听音频');
    const previewFormat = designAudioFormat(previewAudio);
    if (!previewFormat) throw new CloudError('protocol', 'MiniMax 返回的试听音频格式不受支持');

    const ok: MinimaxVoiceDesignOk = {
      ok: true,
      voiceId,
      prompt: request.prompt,
      previewText: request.previewText,
      previewAudio,
      previewBase64: Buffer.from(previewAudio).toString('base64'),
      previewFormat,
    };
    const requestId = traceId || (typeof body.request_id === 'string' ? body.request_id : undefined);
    if (requestId) ok.requestId = requestId;
    if (traceId) ok.traceId = traceId;
    return ok;
  } catch (error) {
    if (o.signal.aborted) return { ok: false, code: 'cancelled', message: '已取消声音设计' };
    if (timedOut) return { ok: false, code: 'timeout', message: '声音设计超时，请稍后再试' };
    if (error instanceof CloudError) return designFail(error);
    return { ok: false, code: 'network', message: MSG_NETWORK };
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener('abort', onAbort);
  }
}

export const minimaxDesign = minimaxVoiceDesign;
