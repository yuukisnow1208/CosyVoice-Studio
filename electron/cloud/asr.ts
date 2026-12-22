/**
 * Alibaba Bailian Qwen3-ASR-Flash client (DashScope synchronous HTTP).
 *
 *   POST {base}/api/v1/services/aigc/multimodal-generation/generation
 *   Authorization: Bearer <key>
 *   input.messages[0].content[0].audio = data:audio/wav;base64,...
 *   output.choices[0].message.content[0].text = transcript
 *
 * Audio is always a 16 kHz mono PCM16 WAV produced in the renderer. The clone
 * workbench trims it to the same 30-second window the clone endpoint uses, so
 * the transcript matches the sample exactly.
 */
import type { CloudPrefs, CloudTestResult } from './contract';
import { CloudError } from './core';
import { ASR_TEST_SAMPLE_B64 } from './asr-sample';

const ASR_MODEL = 'qwen3-asr-flash';
const ASR_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
const MSG_AUTH = '百炼 API Key 无效，或与所选地域不匹配';
const MSG_FORBIDDEN = '当前账号没有开通 Qwen3-ASR-Flash，或 Key 与地域不匹配';
const MSG_BALANCE = '百炼账户欠费或余额不足';
const MSG_RATE = '请求太频繁，请稍后再试';
const MSG_NOT_FOUND = '找不到语音识别模型：请检查地域和业务空间 ID';
const MSG_NETWORK = '无法连接百炼语音识别，请检查网络';
const MSG_TIMEOUT = '语音识别超时，请稍后再试';
const MSG_NO_SPEECH = '没有识别到语音，请换一段清晰人声';
const MSG_CANCELLED = '已取消识别';

interface AsrCallResult {
  text: string;
  language: string;
  durationSec: number;
  requestId?: string;
  confidence?: number;
  emotion?: string;
}

// ---------------------------------------------------------------- endpoint

export function asrUrl(prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>): string {
  const override = (process.env.COSYVOICE_DASHSCOPE_ASR || '').trim();
  if (override) return override;

  const workspace = (prefs.aliWorkspace ?? '').trim();
  if (workspace) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(workspace)) {
      throw new CloudError('bad_request', '业务空间 ID 格式不对');
    }
    return `https://${workspace}.${prefs.aliRegion}.maas.aliyuncs.com${ASR_PATH}`;
  }

  if (prefs.aliRegion === 'cn-beijing') {
    return `https://dashscope.aliyuncs.com${ASR_PATH}`;
  }
  if (prefs.aliRegion === 'ap-southeast-1') {
    return `https://dashscope-intl.aliyuncs.com${ASR_PATH}`;
  }
  // Qwen3-ASR-Flash is documented for Beijing and Singapore only.
  throw new CloudError(
    'bad_request',
    '法兰克福地域暂不支持语音识别，请在「设置 → 云端服务」把百炼地域切换到北京或新加坡',
  );
}

// ---------------------------------------------------------------- request body

/** DashScope multimodal body; `language` is '' for auto-detection. */
export function buildAsrBody(audio: Uint8Array, language: string): Record<string, unknown> {
  const data = `data:audio/wav;base64,${Buffer.from(audio).toString('base64')}`;
  const asrOptions: Record<string, unknown> = { enable_itn: false };
  if (language) asrOptions.language = language;

  return {
    model: ASR_MODEL,
    input: {
      messages: [
        {
          role: 'user',
          content: [{ audio: data }],
        },
      ],
    },
    parameters: { asr_options: asrOptions },
  };
}

// ---------------------------------------------------------------- response

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('');
}

function parseAsrJson(body: unknown, audioBytes: number): AsrCallResult {
  const root = body as {
    request_id?: unknown;
    output?: { choices?: unknown };
    usage?: { seconds?: unknown };
  } | null;
  const choices = root?.output?.choices;
  const choice = Array.isArray(choices) ? (choices[0] as Record<string, unknown> | undefined) : undefined;
  const message = (choice?.message ?? {}) as {
    content?: unknown;
    annotations?: unknown;
  };
  const text = textFromContent(message.content).trim();
  const annotations = Array.isArray(message.annotations) ? message.annotations : [];
  const first = (annotations[0] ?? {}) as {
    language?: unknown; confidence?: unknown; score?: unknown; probability?: unknown; emotion?: unknown;
  };
  const language = typeof first.language === 'string' ? first.language : '';
  const rawConf = first.confidence ?? first.score ?? first.probability;
  let confidence: number | undefined;
  if (typeof rawConf === 'number' && Number.isFinite(rawConf)) {
    const n = rawConf > 1 ? rawConf / 100 : rawConf;
    confidence = Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  }
  const emotion = typeof first.emotion === 'string' && first.emotion.trim()
    ? first.emotion.trim()
    : undefined;
  const seconds = root?.usage?.seconds;
  const durationSec =
    typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
      ? seconds
      : audioBytes / (16000 * 2);
  const requestId = typeof root?.request_id === 'string' ? root.request_id : undefined;

  return {
    text, language, durationSec,
    ...(requestId ? { requestId } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(emotion ? { emotion } : {}),
  };
}

// ---------------------------------------------------------------- errors

function safeServerText(body: unknown, apiKey: string): string | undefined {
  const root = body as {
    message?: unknown;
    msg?: unknown;
    error?: { message?: unknown };
  } | null;
  const raw = root?.message ?? root?.error?.message ?? root?.msg;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  let text = raw.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (apiKey && text.includes(apiKey)) text = text.split(apiKey).join('***');
  return text;
}

function serverCode(body: unknown): string {
  const root = body as {
    code?: unknown;
    error?: { code?: unknown; type?: unknown };
  } | null;
  const code = root?.code ?? root?.error?.code ?? root?.error?.type;
  return typeof code === 'string' ? code : '';
}

function mapHttpError(status: number, body: unknown, apiKey: string): CloudError {
  const code = serverCode(body);
  const detail = safeServerText(body, apiKey);
  const probe = `${code} ${detail ?? ''}`;

  if (status === 401 || /InvalidApiKey|invalid_api_key|Authentication/i.test(probe)) {
    return new CloudError('auth', MSG_AUTH, detail);
  }
  if (status === 403) return new CloudError('forbidden', MSG_FORBIDDEN, detail);
  if (status === 402 || /Arrearage|Insufficient/i.test(probe)) {
    return new CloudError('balance', MSG_BALANCE, detail);
  }
  if (status === 429 || /Throttling|RateLimit/i.test(probe)) {
    return new CloudError('rate_limit', MSG_RATE, detail);
  }
  if (status === 404 || /ModelNotFound|NotFound/i.test(probe)) {
    return new CloudError('not_found', MSG_NOT_FOUND, detail);
  }
  if (status === 413) {
    return new CloudError('too_long', '音频太大，请使用 30 秒以内的样本', detail);
  }
  if (/no speech|speech not detected|未检测到语音|没有语音/i.test(probe)) {
    return new CloudError('no_speech', MSG_NO_SPEECH, detail);
  }
  if (status === 400 || /InvalidParameter/i.test(probe)) {
    return new CloudError(
      'bad_request',
      detail ? `语音识别请求有误：${detail}` : '语音识别请求有误，请稍后再试',
      detail,
    );
  }
  if (status >= 500) return new CloudError('server', '百炼语音识别服务暂时不可用', detail);
  return new CloudError('server', `百炼语音识别失败（HTTP ${status}）`, detail);
}

// ---------------------------------------------------------------- call

async function callAsr(o: {
  apiKey: string;
  audio: Uint8Array;
  language: string;
  signal: AbortSignal;
  url: string;
}): Promise<AsrCallResult> {
  let res: Response;
  try {
    res = await fetch(o.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildAsrBody(o.audio, o.language)),
      signal: o.signal,
    });
  } catch {
    if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
    throw new CloudError('network', MSG_NETWORK);
  }

  const raw = await res.text();
  let body: unknown = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }

  if (!res.ok) throw mapHttpError(res.status, body, o.apiKey);

  const parsed = parseAsrJson(body, o.audio.byteLength);
  return parsed;
}

/** One-shot transcription. Throws CloudError; callers map it to AsrResult. */
export async function asrTranscribe(o: {
  apiKey: string;
  audio: Uint8Array;
  language?: string;
  signal: AbortSignal;
  url: string;
}): Promise<{ text: string; language: string; durationSec: number; requestId?: string; confidence?: number; emotion?: string }> {
  if (o.signal.aborted) throw new CloudError('cancelled', MSG_CANCELLED);
  const result = await callAsr({
    apiKey: o.apiKey,
    audio: o.audio,
    language: (o.language ?? '').trim(),
    signal: o.signal,
    url: o.url,
  });
  if (!result.text) throw new CloudError('no_speech', MSG_NO_SPEECH);
  return result;
}

/** Connectivity probe with a bundled one-second speech sample. */
export async function asrTest(o: {
  apiKey: string;
  signal: AbortSignal;
  url: string;
}): Promise<CloudTestResult> {
  const audio = new Uint8Array(Buffer.from(ASR_TEST_SAMPLE_B64, 'base64'));
  try {
    const result = await callAsr({
      apiKey: o.apiKey,
      audio,
      language: '',
      signal: o.signal,
      url: o.url,
    });
    // An empty transcript still proves auth, region and model access.
    return {
      ok: true,
      message: result.text
        ? `连接成功，识别结果：${result.text.slice(0, 40)}`
        : '连接成功，语音识别可用',
      ...(result.requestId ? { detail: `请求 ID：${result.requestId}` } : {}),
    };
  } catch (error) {
    if (error instanceof CloudError) {
      if (error.code === 'cancelled' && o.signal.aborted) {
        return { ok: false, code: 'timeout', message: MSG_TIMEOUT };
      }
      const result: CloudTestResult = { ok: false, code: error.code, message: error.message };
      if (error.detail !== undefined) result.detail = error.detail;
      return result;
    }
    return { ok: false, code: 'server', message: '语音识别连接测试失败' };
  }
}
