/**
 * Volcengine Doubao Seed-TTS 3.0 client (native HTTP JSONL endpoint).
 *
 *   POST {base}/api/v3/text-to-speech/{voice_id}/streaming
 *   X-Api-Key: <speech API key>
 *   response: text/plain JSONL, one event per line (ready / audio / alignment /
 *   final / error), `audio.audio` is base64 PCM.
 *
 * Long plain text is split into <=3000-character sentence-aligned segments that
 * share one session_id. SSML is sent whole in the `ssml` field.
 */
import { randomUUID } from 'node:crypto';
import type { CloudTestResult, SentenceStamp, VolcParams } from './contract';
import { CloudError } from './core';
import type { SynthOutcome, TtsSink } from './core';
import { tagsFor } from './markup';
import { groupTimedWords } from './timeline';
import type { TimedWord } from './timeline';

export const VOLC_DEFAULT_BASE = 'https://voice.cn-beijing.volces.com';

/** Per-request plain-text limit; segmentation stays well below it. */
const VOLC_SEGMENT_MAX = 3000;
/** Native 3.0 maximum for a single `text`/`ssml` document. */
const VOLC_MAX_TEXT = 10000;
/** No bytes at all for this long -> timeout. */
const VOLC_STALL_MS = 30000;

/**
 * The 54 control / emotion / voice-quality tags from volcengine-tts.md §7.3.
 * The vocabulary lives in markup.ts (single source of truth); tokens are stored
 * with their brackets. Control tags persist until the next control tag, so a
 * segment split from mid-paragraph needs the last one carried over.
 */
const VOLC_CONTROL_TAGS = new Set(
  tagsFor('volc')
    .filter((t) => t.kind === 'control')
    .map((t) => t.tag),
);

/** Lookup form: markup.ts stores "[happy]", the scanner captures "happy". */
const controlToken = (name: string): string => `[${name.trim().toLowerCase()}]`;

const MSG_AUTH = '火山引擎 API Key 无效，请在「设置 → 云端服务」重新填写';
const MSG_BALANCE = '火山引擎账户余额不足';
const MSG_VOICE_DENIED = '当前账号没有开通这个音色';
const MSG_MODEL_DENIED = '当前账号还没有开通 Seed-TTS 3.0';
const MSG_TOO_LONG = '文本超过火山引擎单次上限';
const MSG_RATE_LIMIT = '请求太频繁或并发已满，请稍后再试';
const MSG_NETWORK = '无法连接火山引擎，请检查网络';
const MSG_TIMEOUT = '火山引擎长时间没有返回数据，请稍后再试';
const MSG_CANCELLED = '已停止合成';
const MSG_PROTOCOL = '火山引擎返回了无法解析的数据';

const AUTH_CODES = new Set([
  'invalid_api_key',
  'missing_api_key',
  'invalid_authorization_header',
  'unauthorized',
]);

export function volcBase(): string {
  const raw = (process.env.COSYVOICE_VOLC_BASE || '').trim();
  return (raw || VOLC_DEFAULT_BASE).replace(/\/+$/, '');
}

// ---------------------------------------------------------------- request body

function voiceSettings(p: VolcParams): Record<string, unknown> {
  const settings: Record<string, unknown> = {
    speed: p.speed,
    volume: p.volume,
    pitch: p.pitch,
    fidelity_boost: p.fidelityBoost,
    dialect_boost: p.dialectBoost,
    similarity_boost: p.similarityBoost,
  };
  if (p.instructions.trim()) settings.instructions = [p.instructions];
  return settings;
}

/** Build the JSON body for one request. Exported for tests. */
export function buildVolcBody(
  text: string,
  p: VolcParams,
  o: { sessionId: string; last: boolean },
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model_id: 'doubao-seed-tts-3.0',
    language_code: p.languageCode,
    output_format: { format: 'pcm', sample_rate: p.sampleRate },
    voice_settings: voiceSettings(p),
    text_normalization: p.textNormalization,
    enable_markdown_filter: p.markdownFilter,
    enable_subtitle: true,
    // SSML and the audio inline-tag mode are mutually exclusive.
    enable_inline_tag: p.ssml ? false : p.inlineTags,
    session_id: o.sessionId,
  };

  if (p.ssml) {
    if (text.length > VOLC_MAX_TEXT) throw new CloudError('too_long', MSG_TOO_LONG);
    const src = text.trim();
    body.ssml = /^<speak[\s>]/i.test(src) ? src : `<speak>${src}</speak>`;
  } else {
    body.text = text;
  }

  if (o.last) body.silence_duration = p.silenceMs;

  const rules = p.pronunciation
    .filter((r) => r.from !== '' && r.to !== '')
    .map((r) => `${r.from}/${r.to}`);
  if (rules.length) body.pronunciation_dictionary = { tone: rules };

  if (p.watermark) body.watermark = { aigc_watermark: true };

  return body;
}

// ---------------------------------------------------------------- segmentation

const STRONG_BREAKS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n']);
const WEAK_BREAKS = new Set(['，', ',']);
const TAG_RE = /\[([^\[\]]{1,100})\]/g;

function startsWithControlTag(s: string): boolean {
  const m = /^\s*\[([^\[\]]{1,100})\]/.exec(s);
  return m !== null && VOLC_CONTROL_TAGS.has(controlToken(m[1]));
}

/** Scan a slice for control tags and return the last one seen. */
function scanControlTags(s: string, current: string): string {
  let last = current;
  for (const m of s.matchAll(TAG_RE)) {
    if (VOLC_CONTROL_TAGS.has(controlToken(m[1]))) last = `[${m[1]}]`;
  }
  return last;
}

/**
 * Move `cut` backwards when it would fall inside an open `[...]`; if the
 * bracket opens exactly at `start`, move past its closing `]` instead (a
 * bracket larger than the segment budget cannot satisfy both rules).
 */
function bracketSafeCut(text: string, start: number, cut: number): number {
  let depth = 0;
  let open = -1;
  for (let i = start; i < cut; i++) {
    const c = text[i];
    if (c === '[') {
      if (depth === 0) open = i;
      depth++;
    } else if (c === ']' && depth > 0) {
      depth--;
    }
  }
  if (depth === 0) return cut;
  if (open > start) return open;
  const close = text.indexOf(']', cut);
  return close >= 0 ? close + 1 : cut;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Keep a cut on a code-point boundary (same rule as aliyun.ts's avoidSurrogateSplit). */
function avoidSurrogateSplit(text: string, cut: number, start: number): number {
  if (cut <= start || cut >= text.length) return cut;
  if (isHighSurrogate(text.charCodeAt(cut - 1)) && isLowSurrogate(text.charCodeAt(cut))) {
    return cut - 1 > start ? cut - 1 : cut + 1;
  }
  return cut;
}

function findCut(text: string, start: number, end: number): number {
  // Prefer a sentence end inside the budget, then a clause comma, then hard-cut.
  for (let i = end - 1; i >= start; i--) {
    if (STRONG_BREAKS.has(text[i])) {
      const cut = bracketSafeCut(text, start, i + 1);
      if (cut > start) return cut;
    }
  }
  for (let i = end - 1; i >= start; i--) {
    if (WEAK_BREAKS.has(text[i])) {
      const cut = bracketSafeCut(text, start, i + 1);
      if (cut > start) return cut;
    }
  }
  const hard = bracketSafeCut(text, start, end);
  return hard > start ? hard : end;
}

/**
 * Split plain text into segments of at most `max` characters, cutting after
 * sentence punctuation, then after commas, then anywhere outside `[...]`.
 * A segment that does not begin with a control tag inherits the last control
 * tag used before it (control tags persist until the next one).
 */
export function splitVolcSegments(text: string, max: number = VOLC_SEGMENT_MAX): string[] {
  const limit = max > 0 ? max : VOLC_SEGMENT_MAX;
  if (!text) return [''];

  const out: string[] = [];
  let pos = 0;
  let lastControl = '';

  while (pos < text.length) {
    const rest = text.slice(pos);
    let prefix = '';
    if (out.length > 0 && lastControl && !startsWithControlTag(rest)) prefix = lastControl;

    const budget = Math.max(1, limit - prefix.length);
    let cut =
      rest.length <= budget ? text.length : findCut(text, pos, pos + budget);
    if (cut <= pos) cut = Math.min(text.length, pos + budget);
    cut = avoidSurrogateSplit(text, cut, pos);

    const body = text.slice(pos, cut);
    lastControl = scanControlTags(body, lastControl);
    out.push(prefix + body);
    pos = cut;
  }

  return out.length ? out : [''];
}

// ---------------------------------------------------------------- errors

interface VolcErrorPayload {
  type?: string;
  code?: string;
  message?: string;
  param?: string | null;
  request_id?: string;
}

interface VolcAlignmentWord {
  word?: unknown;
  startTime?: unknown;
  endTime?: unknown;
}

interface VolcEvent {
  event?: string;
  session_id?: string;
  audio?: string;
  text?: unknown;
  words?: unknown;
  is_final?: boolean;
  reason?: string;
  error?: VolcErrorPayload;
}

function serverMessage(code: string, type: string, status: number): string {
  const label = code || type || String(status);
  return `火山引擎服务异常（${label}），请稍后再试`;
}

function mapVolcError(
  status: number,
  err: VolcErrorPayload | null,
  voiceId: string,
): CloudError {
  const type = err?.type ?? '';
  const code = err?.code ?? '';
  const message = err?.message ?? '';
  const detail = err?.request_id || undefined;

  if (status === 401 || type === 'authentication_error' || AUTH_CODES.has(code)) {
    return new CloudError('auth', MSG_AUTH, detail);
  }
  if (status === 402 || type === 'payment_required' || code === 'insufficient_credits') {
    return new CloudError('balance', MSG_BALANCE, detail);
  }
  if (status === 403 || type === 'authorization_error') {
    if (code === 'voice_access_denied') return new CloudError('forbidden', MSG_VOICE_DENIED, detail);
    if (code === 'model_access_denied') return new CloudError('forbidden', MSG_MODEL_DENIED, detail);
    return new CloudError('forbidden', `没有权限：${message}`, detail);
  }
  if (
    status === 404 ||
    type === 'not_found' ||
    code === 'voice_not_found' ||
    code === 'model_not_found' ||
    code === 'pronunciation_dictionary_not_found'
  ) {
    if (code === 'model_not_found') {
      return new CloudError('not_found', '模型不可用：请确认账号已开通豆包语音合成 3.0', detail);
    }
    if (code === 'pronunciation_dictionary_not_found') {
      return new CloudError('not_found', '发音词典不存在，请检查发音规则', detail);
    }
    // voice/speaker misses keep naming the id the user selected.
    if (code === 'voice_not_found' || /speaker.*not.?found/i.test(code) || code === '45001107') {
      return new CloudError('not_found', `音色不存在：${voiceId}`, detail);
    }
    return new CloudError(
      'not_found',
      `火山引擎找不到请求的资源（${code || type || status}）`,
      detail,
    );
  }
  if (code === 'text_too_long') return new CloudError('too_long', MSG_TOO_LONG, detail);
  if (status === 400 || type === 'validation_error' || type === 'invalid_request') {
    return new CloudError('bad_request', `参数有误：${message}`, detail);
  }
  if (
    status === 429 ||
    type === 'rate_limit_error' ||
    code === 'rate_limit_exceeded' ||
    code === 'concurrent_limit_exceeded'
  ) {
    return new CloudError('rate_limit', MSG_RATE_LIMIT, detail);
  }
  if (status >= 500 || type === 'internal_error') {
    return new CloudError('server', serverMessage(code, type, status), detail);
  }
  return new CloudError('server', serverMessage(code, type, status), detail);
}

function parseErrorBody(raw: string): VolcErrorPayload | null {
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as VolcEvent & VolcErrorPayload;
      if (parsed.error) return parsed.error;
      if (parsed.code || parsed.type) return parsed as VolcErrorPayload;
    } catch {
      // try the next line
    }
  }
  return null;
}

function parseEvent(line: string): VolcEvent {
  try {
    return JSON.parse(line) as VolcEvent;
  } catch {
    throw new CloudError('protocol', MSG_PROTOCOL);
  }
}

// ---------------------------------------------------------------- one request

interface SegmentRequest {
  apiKey: string;
  voiceId: string;
  body: Record<string, unknown>;
  base: string;
  stallMs: number;
  signal: AbortSignal;
  onAudio: (pcm: Uint8Array) => void;
  onAlignment: (text: string, words: TimedWord[]) => void;
  onFinal: () => void;
}

function parseVolcWords(raw: unknown): TimedWord[] {
  if (!Array.isArray(raw)) return [];
  const out: TimedWord[] = [];
  for (const row of raw as VolcAlignmentWord[]) {
    if (!row || typeof row !== 'object') continue;
    const word = typeof row.word === 'string' ? row.word : '';
    const start = typeof row.startTime === 'number' ? row.startTime : Number.NaN;
    const end = typeof row.endTime === 'number' ? row.endTime : Number.NaN;
    if (!word || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    out.push({ word, start, end });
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
  let requestId: string | undefined;
  arm();

  try {
    const url = `${o.base}/api/v3/text-to-speech/${encodeURIComponent(o.voiceId)}/streaming`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'X-Api-Key': o.apiKey,
        'Content-Type': 'application/json',
        'X-Request-Id': randomUUID(),
      },
      body: JSON.stringify(o.body),
      signal: ctrl.signal,
    });

    requestId =
      resp.headers.get('x-request-id') || resp.headers.get('x-tt-logid') || undefined;

    if (!resp.ok) {
      arm();
      const raw = await resp.text();
      disarm();
      throw mapVolcError(resp.status, parseErrorBody(raw), o.voiceId);
    }
    if (!resp.body) throw new CloudError('protocol', MSG_PROTOCOL);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let final = false;

    const handle = (line: string): void => {
      const ev = parseEvent(line);
      if (ev.event === 'audio') {
        if (typeof ev.audio === 'string' && ev.audio) {
          o.onAudio(new Uint8Array(Buffer.from(ev.audio, 'base64')));
        }
      } else if (ev.event === 'error') {
        if (ev.error?.request_id) requestId = ev.error.request_id;
        throw mapVolcError(0, ev.error ?? null, o.voiceId);
      } else if (ev.event === 'alignment') {
        const words = parseVolcWords(ev.words);
        if (words.length) o.onAlignment(typeof ev.text === 'string' ? ev.text : '', words);
      } else if (ev.event === 'final') {
        final = true;
      }
      // ready: nothing to forward
    };

    try {
      while (!final) {
        arm();
        const read = await reader.read();
        disarm();
        if (read.done) break;

        buffer += decoder.decode(read.value, { stream: true });
        let nl: number;
        while (!final && (nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) handle(line);
        }
      }

      if (!final) {
        buffer += decoder.decode();
        const line = buffer.trim();
        if (line) handle(line);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // stream already finished or aborted
      }
    }

    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    if (!final) throw new CloudError('protocol', MSG_PROTOCOL);

    o.onFinal();
    return requestId;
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

/**
 * Synthesize plain text or SSML, streaming PCM chunks into `sink`.
 * Long plain text is segmented; all segments share one session_id and run
 * sequentially so the server keeps the paragraph context.
 */
export async function volcSynthesize(o: {
  apiKey: string;
  text: string;
  params: VolcParams;
  sink: TtsSink;
  signal: AbortSignal;
  base?: string;
  /** test hook: override the 30 s no-data watchdog */
  stallMs?: number;
}): Promise<SynthOutcome> {
  const p = o.params;
  const base = (o.base || volcBase()).replace(/\/+$/, '');
  const sessionId = p.sessionId || randomUUID();
  const stallMs = o.stallMs ?? VOLC_STALL_MS;

  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
  if (p.ssml && o.text.length > VOLC_MAX_TEXT) throw new CloudError('too_long', MSG_TOO_LONG);

  const segments = p.ssml ? [o.text] : splitVolcSegments(o.text, VOLC_SEGMENT_MAX);
  o.sink.start({ sampleRate: p.sampleRate, segments: segments.length });

  let requestId: string | undefined;
  let emittedBytes = 0;
  const timeline: SentenceStamp[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    const body = buildVolcBody(segments[i], p, {
      sessionId,
      last: i === segments.length - 1,
    });
    const offsetSec = emittedBytes / 2 / p.sampleRate;
    const id = await requestSegment({
      apiKey: o.apiKey,
      voiceId: p.voiceId,
      body,
      base,
      stallMs,
      signal: o.signal,
      onAudio: (pcm) => {
        emittedBytes += pcm.byteLength;
        o.sink.chunk(pcm);
      },
      onAlignment: (text, words) => {
        const stamps = groupTimedWords(text, words, offsetSec, timeline.length);
        if (!stamps.length) return;
        timeline.push(...stamps);
        o.sink.timeline?.([...timeline]);
      },
      onFinal: () => o.sink.progress(i + 1, segments.length),
    });
    if (id && !requestId) requestId = id;
  }

  return requestId ? { requestId } : {};
}

/** Settings-page connectivity test: synthesize one short sentence. */
export async function volcTest(o: {
  apiKey: string;
  voiceId: string;
  base?: string;
  signal?: AbortSignal;
}): Promise<CloudTestResult> {
  const params: VolcParams = {
    voiceId: o.voiceId,
    languageCode: 'zh',
    sampleRate: 24000,
    speed: 1,
    volume: 1,
    pitch: 0,
    instructions: '',
    fidelityBoost: true,
    dialectBoost: false,
    similarityBoost: false,
    textNormalization: true,
    markdownFilter: false,
    inlineTags: true,
    silenceMs: 0,
    pronunciation: [],
    ssml: false,
    sessionId: '',
    watermark: false,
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
    await volcSynthesize({
      apiKey: o.apiKey,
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