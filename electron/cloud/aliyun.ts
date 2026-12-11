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
import type { AliModel, AliParams, CloudPrefs, CloudTestResult } from './contract';
import { CloudError } from './core';
import type { SynthOutcome, TtsSink } from './core';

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

// ---------------------------------------------------------------- run-task body

function replaceRules(rules: { from: string; to: string }[]): Record<string, string>[] {
  return rules.map((rule) => ({ [rule.from]: rule.to }));
}

export function buildRunTask(taskId: string, p: AliParams): Record<string, unknown> {
  const parameters: Record<string, unknown> = {
    text_type: 'PlainText',
    voice: p.voice,
    format: 'pcm',
    sample_rate: p.sampleRate,
    volume: p.volume,
    rate: p.rate,
    pitch: p.pitch,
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

export async function aliSynthesize(o: {
  apiKey: string;
  text: string;
  params: AliParams;
  sink: TtsSink;
  signal: AbortSignal;
  url: string;
}): Promise<SynthOutcome> {
  const { apiKey, text, params, sink, signal, url } = o;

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
        const output = (msg as { payload?: { output?: { type?: unknown } } } | null)?.payload?.output;
        if (output?.type === 'sentence-end') {
          sentenceCount += 1;
          try {
            sink.progress(sentenceCount, 0);
          } catch {
            /* ignore */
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

// ---------------------------------------------------------------- connection test

export async function aliTest(o: {
  apiKey: string;
  url: string;
  model: AliModel;
  voice: string;
  signal?: AbortSignal;
}): Promise<CloudTestResult> {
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
    await aliSynthesize({
      apiKey: o.apiKey,
      text: '你好，这是一次连接测试。',
      params,
      sink,
      signal: o.signal ?? new AbortController().signal,
      url: o.url,
    });
    const seconds = bytes / 2 / params.sampleRate;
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