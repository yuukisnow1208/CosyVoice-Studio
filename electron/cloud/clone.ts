/**
 * Cloud voice cloning for the three TTS providers.
 *
 *   MiniMax   POST /v1/files/upload (multipart, purpose=voice_clone) -> file_id
 *             POST /v1/voice_clone { file_id, voice_id }
 *   Ali       POST /api/v1/services/audio/tts/customization
 *             { model: 'voice-enrollment', input: { action: 'create_voice', … } }
 *   Volc      POST /api/v3/tts/voice_clone
 *             { speaker_id: 'custom_speaker_id', custom_speaker_id, audio: { data, format } }
 *
 * Every provider receives the same renderer-normalised 24 kHz mono PCM16 WAV
 * (10–60 s). Voice ids are generated here because the user picks only a label;
 * the label itself lives in the renderer's 我的云端音色 list.
 */
import { randomUUID } from 'node:crypto';
import type {
  AliModel,
  CloudCloneOk,
  CloudCloneRequest,
  CloudPrefs,
} from './contract';
import { isAliModel } from './contract';
import { CloudError } from './core';
import { mapMinimaxStatus, minimaxBase } from './minimax';
import { volcBase } from './volc';

const MSG_NETWORK = '无法连接云端服务，请检查网络';
const MSG_TIMEOUT = '云端克隆超时，请稍后再试';
const MSG_PROTOCOL = '云端返回了无法解析的数据';

const AUTH_MSG: Record<'volc' | 'ali' | 'minimax', string> = {
  volc: '火山引擎 API Key 无效，请在「设置 → 云端服务」重新填写',
  ali: '百炼 API Key 无效，或与所选地域不匹配',
  minimax: 'MiniMax API Key 无效，请在「设置 → 云端服务」重新填写',
};

// ---------------------------------------------------------------- helpers

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** A fresh id: first char a letter, [A-Za-z0-9_-], 8–256 chars, safe ending. */
export function generatedVoiceId(prefix: string): string {
  const tail = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}${tail}`;
}

/** Ali prefixes allow letters/digits only, at most 10 characters. */
export function aliPrefix(): string {
  return `cs${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 10);
}

export function aliCustomizationUrl(
  prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace'>,
): string {
  const override = (process.env.COSYVOICE_DASHSCOPE_HTTP || '').trim();
  if (override) return override.replace(/\/+$/, '');

  const workspace = (prefs.aliWorkspace ?? '').trim();
  if (workspace) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(workspace)) {
      throw new CloudError('bad_request', '业务空间 ID 格式不对');
    }
    return `https://${workspace}.${prefs.aliRegion}.maas.aliyuncs.com/api/v1/services/audio/tts/customization`;
  }
  if (prefs.aliRegion === 'cn-beijing') {
    return 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization';
  }
  if (prefs.aliRegion === 'ap-southeast-1') {
    return 'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization';
  }
  throw new CloudError('bad_request', '法兰克福地域需要填写业务空间 ID');
}

async function readJson(resp: Response): Promise<Record<string, unknown>> {
  const text = await resp.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    if (!resp.ok) {
      throw new CloudError('server', `云端克隆失败（HTTP ${resp.status}）`, text.slice(0, 160));
    }
    throw new CloudError('protocol', MSG_PROTOCOL);
  }
}

function networkError(error: unknown, signal: AbortSignal): never {
  if (signal.aborted) throw new CloudError('cancelled', '已取消克隆');
  if (error instanceof CloudError) throw error;
  throw new CloudError('network', MSG_NETWORK);
}

// ---------------------------------------------------------------- MiniMax

interface MiniMaxBaseResp {
  status_code?: number;
  status_msg?: string;
}

function minimaxBaseResp(body: Record<string, unknown>): MiniMaxBaseResp | null {
  const base = body.base_resp;
  return base && typeof base === 'object' ? (base as MiniMaxBaseResp) : null;
}

function minimaxCheckBase(body: Record<string, unknown>): void {
  const base = minimaxBaseResp(body);
  if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
    throw mapMinimaxStatus(base.status_code, base.status_msg || '');
  }
}

function multipartBody(
  boundary: string,
  fields: Record<string, string>,
  file: { name: string; type: string; data: Uint8Array },
): Buffer {
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      'utf8',
    ));
  }
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n`
    + `Content-Type: ${file.type}\r\n\r\n`,
    'utf8',
  ));
  parts.push(Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(parts);
}

export async function minimaxClone(o: {
  apiKey: string;
  groupId: string;
  region?: 'cn' | 'intl';
  audio: Uint8Array;
  base?: string;
  signal: AbortSignal;
}): Promise<CloudCloneOk> {
  const base = (o.base || minimaxBase(o.region)).replace(/\/+$/, '');
  const query = o.groupId ? `?GroupId=${encodeURIComponent(o.groupId)}` : '';

  try {
    const boundary = `----cosyvoice${randomUUID().replace(/-/g, '')}`;
    const body = multipartBody(
      boundary,
      { purpose: 'voice_clone' },
      { name: 'clone.wav', type: 'audio/wav', data: o.audio },
    );
    // copy into a plain Uint8Array: Node's Buffer<ArrayBufferLike> is not
    // accepted by the DOM BodyInit type used for fetch
    const payload = new Uint8Array(body);
    const uploaded = await fetch(`${base}/v1/files/upload${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: payload,
      signal: o.signal,
    });
    const uploadJson = await readJson(uploaded);
    if (!uploaded.ok) {
      minimaxCheckBase(uploadJson);
      throw new CloudError(
        uploaded.status === 401 ? 'auth' : uploaded.status === 429 ? 'rate_limit' : 'server',
        uploaded.status === 401 ? AUTH_MSG.minimax : `MiniMax 上传失败（HTTP ${uploaded.status}）`,
      );
    }
    minimaxCheckBase(uploadJson);
    const file = uploadJson.file as { file_id?: unknown } | undefined;
    const fileId = file?.file_id;
    if (typeof fileId !== 'number' && typeof fileId !== 'string') {
      throw new CloudError('protocol', MSG_PROTOCOL);
    }

    const voiceId = generatedVoiceId('cvoice');
    const cloned = await fetch(`${base}/v1/voice_clone${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file_id: fileId, voice_id: voiceId }),
      signal: o.signal,
    });
    const cloneJson = await readJson(cloned);
    if (!cloned.ok) {
      minimaxCheckBase(cloneJson);
      throw new CloudError(
        cloned.status === 401 ? 'auth' : cloned.status === 429 ? 'rate_limit' : 'server',
        cloned.status === 401 ? AUTH_MSG.minimax : `MiniMax 克隆失败（HTTP ${cloned.status}）`,
      );
    }
    minimaxCheckBase(cloneJson);
    const returned = cloneJson.voice_id;
    return {
      ok: true,
      provider: 'minimax',
      voiceId: typeof returned === 'string' && returned ? returned : voiceId,
      name: '',
      message: '克隆成功',
    };
  } catch (error) {
    networkError(error, o.signal);
  }
}

// ---------------------------------------------------------------- Ali

function mapAliCode(code: string, message: string): CloudError {
  if (/^InvalidApiKey/i.test(code)) return new CloudError('auth', AUTH_MSG.ali, message);
  if (/^Arrearage/i.test(code)) return new CloudError('balance', '百炼账户欠费或余额不足', message);
  if (/^Throttling/i.test(code) || /rate/i.test(code)) {
    return new CloudError('rate_limit', '请求太频繁，请稍后再试', message);
  }
  if (/^AccessDenied/i.test(code)) {
    return new CloudError('forbidden', '当前账号不能复刻该模型音色，请确认已开通声音复刻', message);
  }
  if (/DataInspection/i.test(code)) {
    return new CloudError('bad_request', '样本没有通过内容安全审核', message);
  }
  if (/^InvalidParameter/i.test(code)) {
    return new CloudError('bad_request', `百炼参数有误：${message || code}`, message);
  }
  return new CloudError('server', `百炼克隆失败：${code}`, message);
}

export async function aliClone(o: {
  apiKey: string;
  url: string;
  audio: Uint8Array;
  targetModel: AliModel;
  signal: AbortSignal;
}): Promise<CloudCloneOk> {
  try {
    const resp = await fetch(o.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'voice-enrollment',
        input: {
          action: 'create_voice',
          target_model: o.targetModel,
          prefix: aliPrefix(),
          audio: `data:audio/wav;base64,${base64(o.audio)}`,
          language_hints: ['zh'],
          enable_volume_normalization: 'false',
        },
      }),
      signal: o.signal,
    });
    const body = await readJson(resp);
    const code = typeof body.code === 'string' ? body.code : '';
    const message = typeof body.message === 'string' ? body.message : '';
    if (code) throw mapAliCode(code, message);
    if (!resp.ok) {
      if (resp.status === 401) throw new CloudError('auth', AUTH_MSG.ali, message);
      if (resp.status === 429) throw new CloudError('rate_limit', '请求太频繁，请稍后再试', message);
      throw new CloudError('server', `百炼克隆失败（HTTP ${resp.status}）`, message);
    }
    const output = body.output as { voice_id?: unknown } | undefined;
    const voiceId = output?.voice_id;
    if (typeof voiceId !== 'string' || !voiceId) throw new CloudError('protocol', MSG_PROTOCOL);
    return {
      ok: true,
      provider: 'ali',
      voiceId,
      name: '',
      model: o.targetModel,
      message: '克隆成功',
    };
  } catch (error) {
    networkError(error, o.signal);
  }
}

// ---------------------------------------------------------------- Volc

function mapVolcBody(code: number, message: string, logId?: string): CloudError {
  const detail = logId || message || undefined;
  if (code === 401 || code === 403) return new CloudError('auth', AUTH_MSG.volc, detail);
  if (code === 429) return new CloudError('rate_limit', '请求太频繁，请稍后再试', detail);
  if (code === 400) return new CloudError('bad_request', `火山引擎参数有误：${message}`, detail);
  return new CloudError('server', `火山引擎克隆失败（${code}${message ? `：${message}` : ''}）`, detail);
}

export async function volcClone(o: {
  apiKey: string;
  audio: Uint8Array;
  language: number;
  signal: AbortSignal;
}): Promise<CloudCloneOk> {
  try {
    const resp = await fetch(`${volcBase()}/api/v3/tts/voice_clone`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': o.apiKey,
        'X-Api-Request-Id': randomUUID(),
      },
      body: JSON.stringify({
        speaker_id: 'custom_speaker_id',
        custom_speaker_id: generatedVoiceId('Cv'),
        audio: { data: base64(o.audio), format: 'wav' },
        language: o.language,
      }),
      signal: o.signal,
    });
    const logId = resp.headers.get('x-tt-logid') || undefined;
    const body = await readJson(resp);
    const code = typeof body.code === 'number' ? body.code : resp.ok ? 0 : resp.status;
    const message = typeof body.message === 'string' ? body.message : '';
    if (!resp.ok || code !== 0) throw mapVolcBody(code, message, logId);

    const speakerId = body.speaker_id;
    const status = typeof body.status === 'number' ? body.status : 0;
    if (typeof speakerId !== 'string' || !speakerId) throw new CloudError('protocol', MSG_PROTOCOL);
    if (status !== 2 && status !== 4) {
      throw new CloudError('server', '火山引擎音色还没有训练完成，请稍后重试', logId);
    }
    return {
      ok: true,
      provider: 'volc',
      voiceId: speakerId,
      name: '',
      message: '克隆成功',
    };
  } catch (error) {
    networkError(error, o.signal);
  }
}

// ---------------------------------------------------------------- dispatch

export async function cloudClone(o: {
  req: CloudCloneRequest;
  apiKey: string;
  prefs: Pick<CloudPrefs, 'aliRegion' | 'aliWorkspace' | 'minimaxRegion' | 'minimaxGroupId'>;
  signal: AbortSignal;
}): Promise<CloudCloneOk> {
  const { req } = o;
  if (req.provider === 'minimax') {
    return minimaxClone({
      apiKey: o.apiKey,
      groupId: o.prefs.minimaxGroupId,
      region: o.prefs.minimaxRegion,
      audio: req.audio,
      signal: o.signal,
    });
  }
  if (req.provider === 'ali') {
    const targetModel: unknown = req.targetModel;
    if (!isAliModel(targetModel)) {
      const shown = typeof targetModel === 'string' ? targetModel.trim() : '';
      throw new CloudError(
        'bad_request',
        shown ? `不支持的百炼模型：${shown}` : '请选择百炼音色要绑定的模型',
      );
    }
    return aliClone({
      apiKey: o.apiKey,
      url: aliCustomizationUrl(o.prefs),
      audio: req.audio,
      targetModel,
      signal: o.signal,
    });
  }
  return volcClone({
    apiKey: o.apiKey,
    audio: req.audio,
    language: typeof req.language === 'number' && Number.isFinite(req.language)
      ? Math.max(0, Math.round(req.language))
      : 0,
    signal: o.signal,
  });
}

export const CLONE_TIMEOUT_MESSAGE = MSG_TIMEOUT;
