/**
 * MiniMax speech client (T2A v2).
 *
 *   POST {base}/v1/t2a_v2?GroupId=...
 *   Authorization: Bearer <api key>
 *   body: { model, text, stream: true, voice_setting, audio_setting, output_format: 'hex' }
 *   response: text/event-stream, `data: {...}` lines; `data.audio` is hex PCM and
 *   `data.status === 2` marks the final event.
 *
 * Long plain text is split into <=2000-character sentence-aligned segments.
 * MiniMax has no inline tag vocabulary the other engines share, so the IPC
 * layer strips the known tags before the text reaches this module.
 */
import type { CloudTestResult, MinimaxParams } from './contract';
import { CloudError } from './core';
import type { SynthOutcome, TtsSink } from './core';

export const MINIMAX_DEFAULT_BASE_CN = 'https://api.minimax.chat';
export const MINIMAX_DEFAULT_BASE_INTL = 'https://api.minimaxi.chat';

const MINIMAX_SEGMENT_MAX = 2000;
const MINIMAX_MAX_TEXT = 10000;
const MINIMAX_STALL_MS = 30000;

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
  };
  if (p.languageBoost && p.languageBoost !== 'auto') body.language_boost = p.languageBoost;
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

interface MinimaxEvent {
  data?: {
    audio?: string;
    status?: number;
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

async function requestSegment(o: SegmentRequest): Promise<string | undefined> {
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
    return traceId;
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
}): Promise<SynthOutcome> {
  const p = o.params;
  const base = (o.base || minimaxBase(o.region)).replace(/\/+$/, '');
  const stallMs = o.stallMs ?? MINIMAX_STALL_MS;

  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
  if (o.text.length > MINIMAX_MAX_TEXT * 5) throw new CloudError('too_long', MSG_TOO_LONG);

  const segments = splitMinimaxSegments(o.text, MINIMAX_SEGMENT_MAX);
  o.sink.start({ sampleRate: p.sampleRate, segments: segments.length });

  let traceId: string | undefined;
  for (let i = 0; i < segments.length; i++) {
    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    const id = await requestSegment({
      apiKey: o.apiKey,
      groupId: o.groupId,
      base,
      body: buildMinimaxBody(segments[i], p),
      stallMs,
      signal: o.signal,
      onAudio: (pcm) => o.sink.chunk(pcm),
    });
    if (id && !traceId) traceId = id;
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
