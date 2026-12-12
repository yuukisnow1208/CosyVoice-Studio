/**
 * Account voice catalogues.
 *
 *   MiniMax  POST /v1/get_voice   { voice_type: 'all' } -> system / clone / design
 *   Ali      POST voice-enrollment { action: 'list_voice' } -> account clones
 *   Volc     the speech X-Api-Key endpoint has no list API; probe one voice
 *            with a short synthesis and report that voice's entitlement.
 *
 * The renderer merges these account rows with its bundled official catalogue.
 */
import { randomUUID } from 'node:crypto';
import type {
  AliModel,
  CloudCatalogOk,
  CloudCatalogVoice,
  CloudPrefs,
  CloudTestResult,
} from './contract';
import { CloudError } from './core';
import { aliCustomizationUrl } from './clone';
import { mapMinimaxStatus, minimaxBase } from './minimax';
import { volcTest } from './volc';

const MSG_NETWORK = '无法连接云端服务，请检查网络';
const MSG_PROTOCOL = '云端返回了无法解析的数据';
const AUTH_ALI = '百炼 API Key 无效，或与所选地域不匹配';

async function readJson(resp: Response): Promise<Record<string, unknown>> {
  const text = await resp.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new CloudError('protocol', MSG_PROTOCOL, text.slice(0, 160));
  }
}

function networkError(error: unknown, signal: AbortSignal): never {
  if (signal.aborted) throw new CloudError('cancelled', '已取消读取音色');
  if (error instanceof CloudError) throw error;
  throw new CloudError('network', MSG_NETWORK);
}

// ---------------------------------------------------------------- MiniMax

function minimaxVoices(body: Record<string, unknown>): CloudCatalogVoice[] {
  const base = body.base_resp as { status_code?: number; status_msg?: string } | undefined;
  if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
    throw mapMinimaxStatus(base.status_code, base.status_msg || '');
  }

  const out: CloudCatalogVoice[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, kind: 'system' | 'clone' | 'design', category: string): void => {
    if (!Array.isArray(value)) return;
    for (const raw of value) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, unknown>;
      const id = typeof row.voice_id === 'string' ? row.voice_id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = typeof row.voice_name === 'string' && row.voice_name.trim()
        ? row.voice_name.trim()
        : id;
      const desc = typeof row.description === 'string' ? row.description : '';
      const model = typeof row.model === 'string' ? row.model : '';
      out.push({
        id,
        name,
        kind,
        source: 'account',
        gender: row.gender === 'male' || row.gender === 'female' ? row.gender : '',
        langs: [],
        category,
        desc: desc || (model ? `MiniMax · ${model}` : 'MiniMax 账号音色'),
        status: 'available',
      });
    }
  };
  add(body.system_voice, 'system', '账号系统音色');
  add(body.voice_cloning, 'clone', '我的复刻音色');
  add(body.voice_generation, 'design', '我的设计音色');
  return out;
}

async function minimaxCatalog(o: {
  apiKey: string;
  prefs: Pick<CloudPrefs, 'minimaxRegion' | 'minimaxGroupId'>;
  signal: AbortSignal;
}): Promise<CloudCatalogVoice[]> {
  const base = minimaxBase(o.prefs.minimaxRegion).replace(/\/+$/, '');
  const query = o.prefs.minimaxGroupId
    ? `?GroupId=${encodeURIComponent(o.prefs.minimaxGroupId)}`
    : '';
  try {
    const resp = await fetch(`${base}/v1/get_voice${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        'Content-Type': 'application/json',
        'X-Request-Id': randomUUID(),
      },
      body: JSON.stringify({ voice_type: 'all' }),
      signal: o.signal,
    });
    const body = await readJson(resp);
    if (!resp.ok && !body.base_resp) {
      if (resp.status === 401 || resp.status === 403) {
        throw new CloudError('auth', 'MiniMax API Key 无效，请在「设置 → 云端服务」重新填写');
      }
      if (resp.status === 429) throw new CloudError('rate_limit', '请求太频繁，请稍后再试');
      throw new CloudError('server', `MiniMax 读取音色失败（HTTP ${resp.status}）`);
    }
    return minimaxVoices(body);
  } catch (error) {
    networkError(error, o.signal);
  }
}

// ---------------------------------------------------------------- Ali / Bailian

function mapAliCatalogError(code: string, message: string, status: number): CloudError {
  if (/^InvalidApiKey/i.test(code) || status === 401) return new CloudError('auth', AUTH_ALI, message || undefined);
  if (/^Arrearage/i.test(code) || status === 402) {
    return new CloudError('balance', '百炼账户欠费或余额不足', message || undefined);
  }
  if (/^Throttling/i.test(code) || /rate/i.test(code) || status === 429) {
    return new CloudError('rate_limit', '请求太频繁，请稍后再试', message || undefined);
  }
  if (/^AccessDenied/i.test(code) || status === 403) {
    return new CloudError('forbidden', '当前账号不能读取百炼复刻音色列表', message || undefined);
  }
  if (/^InvalidParameter/i.test(code) || status === 400) {
    return new CloudError('bad_request', `百炼参数有误：${message || code}`, message || undefined);
  }
  return new CloudError('server', `百炼读取音色失败（${code || status}）`, message || undefined);
}

function aliVoices(body: Record<string, unknown>): {
  voices: CloudCatalogVoice[];
  next: boolean;
} {
  const output = body.output as Record<string, unknown> | undefined;
  const rows = output?.voice_list;
  if (!Array.isArray(rows)) return { voices: [], next: false };

  const out: CloudCatalogVoice[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const id = typeof row.voice_id === 'string' ? row.voice_id.trim() : '';
    if (!id) continue;
    const status = typeof row.status === 'string' ? row.status.toUpperCase() : '';
    if (status && status !== 'OK' && status !== 'AVAILABLE') continue;
    const target = typeof row.target_model === 'string' ? row.target_model : '';
    const model = /^qwen-audio-3\.[01]-tts-(flash|plus)$/.test(target)
      ? target as AliModel
      : undefined;
    const name = typeof row.voice_name === 'string' && row.voice_name.trim()
      ? row.voice_name.trim()
      : id;
    const voice: CloudCatalogVoice = {
      id,
      name,
      kind: 'clone',
      source: 'account',
      gender: '',
      langs: ['zh'],
      category: '我的复刻音色',
      desc: model ? `复刻音色 · 绑定 ${model}` : '百炼复刻音色',
      status: 'available',
    };
    if (model) {
      voice.model = model;
      voice.models = [model];
    }
    out.push(voice);
  }
  return { voices: out, next: rows.length >= 100 };
}

async function aliCatalog(o: {
  apiKey: string;
  url: string;
  signal: AbortSignal;
}): Promise<CloudCatalogVoice[]> {
  const out: CloudCatalogVoice[] = [];
  const seen = new Set<string>();
  try {
    for (let page = 1; page <= 5; page++) {
      const resp = await fetch(o.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${o.apiKey}`,
          'Content-Type': 'application/json',
          'X-DashScope-Request-Id': randomUUID(),
        },
        body: JSON.stringify({
          model: 'voice-enrollment',
          input: { action: 'list_voice', page_size: 100, page_index: page },
        }),
        signal: o.signal,
      });
      const body = await readJson(resp);
      const code = typeof body.code === 'string' ? body.code : '';
      const message = typeof body.message === 'string' ? body.message : '';
      if (code) throw mapAliCatalogError(code, message, resp.status);
      if (!resp.ok) throw mapAliCatalogError('', message, resp.status);

      const pageData = aliVoices(body);
      for (const v of pageData.voices) {
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        out.push(v);
      }
      if (!pageData.next) break;
    }
    return out;
  } catch (error) {
    networkError(error, o.signal);
  }
}

// ---------------------------------------------------------------- Volc

async function volcCatalog(o: {
  apiKey: string;
  voiceId: string;
  signal: AbortSignal;
}): Promise<Pick<CloudCatalogOk, 'message' | 'probe'>> {
  const result: CloudTestResult = await volcTest({
    apiKey: o.apiKey,
    voiceId: o.voiceId,
    signal: o.signal,
  });
  if (result.ok) {
    return {
      message: '火山引擎的语音 Key 不能列出账号音色；已确认当前音色可合成，其他音色请逐个试听验证。',
      probe: { id: o.voiceId, status: 'available' },
    };
  }

  if (result.code === 'forbidden' || result.code === 'not_found') {
    return {
      message: result.message,
      probe: {
        id: o.voiceId,
        status: result.code === 'forbidden' ? 'denied' : 'missing',
        detail: result.detail,
      },
    };
  }
  if (result.code === 'bad_request') {
    return {
      message: result.message,
      probe: { id: o.voiceId, status: 'missing', detail: result.detail },
    };
  }
  throw new CloudError(
    result.code ?? 'server',
    result.message || '火山引擎连接失败',
    result.detail,
  );
}

// ---------------------------------------------------------------- dispatch

export async function cloudCatalog(o: {
  provider: 'volc' | 'ali' | 'minimax';
  apiKey: string;
  prefs: CloudPrefs;
  voiceId?: string;
  signal: AbortSignal;
}): Promise<CloudCatalogOk> {
  const fetchedAt = Date.now();
  if (o.provider === 'volc') {
    const probe = await volcCatalog({
      apiKey: o.apiKey,
      voiceId: (o.voiceId || '').trim(),
      signal: o.signal,
    });
    const ok: CloudCatalogOk = {
      ok: true,
      provider: 'volc',
      supported: false,
      voices: [],
      fetchedAt,
    };
    if (probe.message) ok.message = probe.message;
    if (probe.probe) ok.probe = probe.probe;
    return ok;
  }

  if (o.provider === 'minimax') {
    const voices = await minimaxCatalog({
      apiKey: o.apiKey,
      prefs: o.prefs,
      signal: o.signal,
    });
    return {
      ok: true,
      provider: 'minimax',
      supported: true,
      voices,
      fetchedAt,
    };
  }

  const voices = await aliCatalog({
    apiKey: o.apiKey,
    url: aliCustomizationUrl(o.prefs),
    signal: o.signal,
  });
  return {
    ok: true,
    provider: 'ali',
    supported: true,
    voices,
    fetchedAt,
  };
}
