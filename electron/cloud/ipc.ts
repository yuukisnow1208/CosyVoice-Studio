// Cloud IPC layer: the eight channels from contract.ts plus the testable
// service behind them. No Electron API is touched at import time — everything
// lives inside registerCloudIpc() so the unit tests can load this file in a
// plain Node process (esbuild marks `electron` external).
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import type {
  AliModel,
  AliParams,
  AliVoiceDesignResult,
  AsrResult,
  CloudAuditionResult,
  CloudCatalogResult,
  CloudCloneRequest,
  CloudCloneResult,
  CloudErrorCode,
  CloudPrefs,
  CloudProvider,
  CloudStartAck,
  CloudTestRequest,
  CloudTestResult,
  CloudTtsEvent,
  CloudTtsMetrics,
  CloudTtsRequest,
  MinimaxParams,
  MinimaxVoiceDesignResult,
  PolishRequest,
  PolishResult,
  SecretId,
  VolcParams,
} from './contract';
import {
  ALI_SAMPLE_RATES, ASR_MAX_AUDIO_BYTES, CLOUD_MAX_CHARS, CLONE_MAX_AUDIO_BYTES,
  CLONE_MAX_SECONDS, CLONE_MIN_SECONDS, MINIMAX_SAMPLE_RATES, VOLC_SAMPLE_RATES,
  isAliModel, isQwen3Model,
} from './contract';
import type { SynthOutcome, TtsSink } from './core';
import { CloudError } from './core';
import { aliSynthesize, aliTest, aliVoiceDesign, aliWsUrl, normalizeAliDesignRequest } from './aliyun';
import { asrTest, asrTranscribe, asrUrl } from './asr';
import { cloudCatalog } from './catalog';
import { cloudClone } from './clone';
import { deepseekTest, polish as deepseekPolish } from './deepseek';
import { sanitizeForEngine } from './markup';
import {
  minimaxSynthesize, minimaxTest, minimaxVoiceDesign, normalizeMinimaxDesignRequest,
} from './minimax';
import { createSecretStore, electronCipher } from './secrets';
import { volcSynthesize, volcTest } from './volc';

/** Every connectivity test gets this long before its AbortSignal fires. */
const TEST_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MESSAGE = '连接测试超时，请检查网络后重试';
const ASR_TIMEOUT_MS = 60_000;
const ASR_TIMEOUT_MESSAGE = '语音识别超时，请稍后再试';
/** Volc training can take a while; three providers share this budget. */
const CLONE_TIMEOUT_MS = 120_000;
const AUDITION_TIMEOUT_MS = 30_000;
const AUDITION_TEXT = '你好，这是音色试听。';
const EMPTY_AFTER_SANITIZE = '去掉不支持的标记后没有可合成的文字';
const GENERIC_SYNTH_MESSAGE = '云端合成失败';
const GENERIC_ASR_MESSAGE = '语音识别失败，请稍后再试';
const GENERIC_CATALOG_MESSAGE = '读取账号音色失败，请稍后再试';
const GENERIC_AUDITION_MESSAGE = '音色试听失败，请稍后再试';

export interface CloudServiceDeps {
  store: ReturnType<typeof createSecretStore>;
  send: (event: CloudTtsEvent) => void;
}

export interface CloudService {
  test(req: CloudTestRequest): Promise<CloudTestResult>;
  polish(req: PolishRequest): Promise<PolishResult>;
  cancelPolish(id: string): { ok: boolean };
  ttsStart(req: unknown): CloudStartAck;
  ttsCancel(id: string): { ok: boolean };
  asrTranscribe(req: unknown): Promise<AsrResult>;
  asrCancel(id: string): { ok: boolean };
  asrTest(): Promise<CloudTestResult>;
  clone(req: unknown): Promise<CloudCloneResult>;
  aliDesign(req: unknown): Promise<AliVoiceDesignResult>;
  aliDesignCancel(id: string): { ok: boolean };
  minimaxDesign(req: unknown): Promise<MinimaxVoiceDesignResult>;
  minimaxDesignCancel(id: string): { ok: boolean };
  catalog(req: unknown): Promise<CloudCatalogResult>;
  audition(req: unknown): Promise<CloudAuditionResult>;
  auditionCancel(id: string): { ok: boolean };
}

// ---------------------------------------------------------------- helpers

function providerName(id: CloudProvider): string {
  if (id === 'deepseek') return 'DeepSeek';
  if (id === 'volc') return '火山引擎';
  if (id === 'minimax') return 'MiniMax';
  return '百炼';
}

function noKeyMessage(id: CloudProvider): string {
  return `还没有填写 ${providerName(id)} API Key`;
}

function badRequest(message: string): CloudStartAck {
  return { ok: false, code: 'bad_request', message };
}

function aliModelMessage(model: unknown): string {
  return `不支持的百炼模型：${typeof model === 'string' && model.trim() ? model.trim() : '（空）'}`;
}

async function withTimeout<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<{ value: T; timedOut: boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    return { value: await run(controller.signal), timedOut };
  } finally {
    clearTimeout(timer);
  }
}

interface RunningJob {
  jobId: string;
  controller: AbortController;
}

function asrBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) {
    try {
      return Uint8Array.from(value as number[]);
    } catch {
      return null;
    }
  }
  return null;
}

function looksLikeWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44) return false;
  return (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
  );
}

/** Canonical mono PCM16 WAVs (what src/wav.ts writes): rate + duration. */
function wavInfo(bytes: Uint8Array): { rate: number; seconds: number } | null {
  if (!looksLikeWav(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1) return null;
  if (view.getUint16(34, true) !== 16) return null;
  const rate = view.getUint32(24, true);
  if (!rate) return null;
  return { rate, seconds: (bytes.byteLength - 44) / 2 / rate };
}

function cloneFail(code: CloudErrorCode, message: string): CloudCloneResult {
  return { ok: false, code, message };
}

// ---------------------------------------------------------------- service

export function createCloudService(deps: CloudServiceDeps): CloudService {
  const { store, send } = deps;

  /** Only one cloud synthesis may run at a time; starting another cancels it. */
  let currentJob: RunningJob | null = null;
  /** One AbortController per polish reqId; ai:polishCancel aborts the entry. */
  const polishJobs = new Map<string, AbortController>();
  /** Only one transcription may run at a time; a new request cancels the old one. */
  let currentAsr: RunningJob | null = null;
  /** Only one audition may run at a time; a new one cancels the old. */
  let currentAudition: RunningJob | null = null;
  /** One AbortController per voice-design reqId; cloud:aliDesignCancel aborts it. */
  const designJobs = new Map<string, AbortController>();

  // -------------------------------------------------------------- tests

  async function test(req: CloudTestRequest): Promise<CloudTestResult> {
    const raw = req as { provider?: unknown } | null | undefined;
    const provider = raw?.provider;
    if (
      provider !== 'deepseek' && provider !== 'volc' &&
      provider !== 'ali' && provider !== 'minimax'
    ) {
      return { ok: false, code: 'bad_request', message: '测试项不对' };
    }

    const apiKey = store.get(provider);
    if (!apiKey) return { ok: false, code: 'no_key', message: noKeyMessage(provider) };

    try {
      const { value, timedOut } = await withTimeout(TEST_TIMEOUT_MS, async (signal) => {
        if (provider === 'deepseek') {
          return deepseekTest({ apiKey, signal });
        }
        if (provider === 'volc') {
          const voiceId = typeof (raw as { voiceId?: unknown }).voiceId === 'string'
            ? ((raw as { voiceId: string }).voiceId)
            : '';
          if (!voiceId.trim()) {
            return { ok: false, code: 'bad_request', message: '音色 ID 不对' } as CloudTestResult;
          }
          return volcTest({ apiKey, voiceId, signal });
        }
        if (provider === 'minimax') {
          const mm = raw as { voiceId?: unknown; model?: unknown };
          const voiceId = typeof mm.voiceId === 'string' ? mm.voiceId.trim() : '';
          if (!voiceId) {
            return { ok: false, code: 'bad_request', message: '音色 ID 不对' } as CloudTestResult;
          }
          const prefs = store.prefs();
          return minimaxTest({
            apiKey,
            groupId: prefs.minimaxGroupId,
            region: prefs.minimaxRegion,
            voiceId,
            model: typeof mm.model === 'string' ? (mm.model as MinimaxParams['model']) : undefined,
            signal,
          });
        }

        const ali = raw as { model?: unknown; voice?: unknown };
        const model = ali.model;
        const voice = ali.voice;
        if (typeof voice !== 'string' || !voice.trim()) {
          return { ok: false, code: 'bad_request', message: '测试参数不对' } as CloudTestResult;
        }
        if (!isAliModel(model)) {
          return { ok: false, code: 'bad_request', message: aliModelMessage(model) } as CloudTestResult;
        }
        const prefs = store.prefs();
        const url = isQwen3Model(model) ? '' : aliWsUrl(prefs);
        return aliTest({ apiKey, url, prefs, model, voice, signal });
      });
      if (timedOut && !value.ok) {
        return { ok: false, code: 'timeout', message: TEST_TIMEOUT_MESSAGE };
      }
      return value;
    } catch (error) {
      if (error instanceof CloudError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return { ok: false, code: 'server', message: '连接测试失败，请稍后再试' };
    }
  }

  // -------------------------------------------------------------- polish

  async function runPolish(req: PolishRequest): Promise<PolishResult> {
    const apiKey = store.get('deepseek');
    if (!apiKey) return { ok: false, code: 'no_key', message: noKeyMessage('deepseek') };

    const reqId = String((req as { reqId?: unknown } | null | undefined)?.reqId ?? '');
    const previous = polishJobs.get(reqId);
    if (previous) previous.abort();

    const controller = new AbortController();
    polishJobs.set(reqId, controller);
    try {
      return await deepseekPolish({
        apiKey,
        model: store.prefs().deepseekModel,
        req,
        signal: controller.signal,
      });
    } finally {
      if (polishJobs.get(reqId) === controller) polishJobs.delete(reqId);
    }
  }

  function cancelPolish(id: string): { ok: boolean } {
    const controller = polishJobs.get(id);
    if (!controller) return { ok: false };
    controller.abort();
    return { ok: true };
  }

  // -------------------------------------------------------------- TTS

  async function runJob(job: RunningJob, request: CloudTtsRequest, apiKey: string): Promise<void> {
    const startedAt = Date.now();
    let sampleRate = request.params.sampleRate;
    let firstChunkAt = 0;
    let bytes = 0;
    /** Odd trailing byte waiting for the next PCM chunk. */
    let carry: number | null = null;

    try {
      const sanitized = sanitizeForEngine(request.text, request.engine, {
        volcClosedSet:
          request.engine === 'volc' && (request.params as VolcParams).fidelityBoost === true,
        ssml: (request.params as { ssml?: boolean }).ssml === true,
        inlineTags:
          request.engine === 'volc'
            ? (request.params as VolcParams).inlineTags !== false
            : undefined,
      });
      if (!sanitized.text.trim()) {
        send({
          jobId: job.jobId,
          type: 'error',
          code: 'bad_request',
          message: EMPTY_AFTER_SANITIZE,
        });
        return;
      }

      const sink: TtsSink = {
        start(info) {
          sampleRate = info.sampleRate;
          send({
            jobId: job.jobId,
            type: 'start',
            sampleRate: info.sampleRate,
            segments: info.segments,
            ignoredTags: sanitized.ignored,
          });
        },
        chunk(pcm) {
          let buf: Uint8Array;
          if (carry !== null) {
            buf = new Uint8Array(1 + pcm.length);
            buf[0] = carry;
            buf.set(pcm, 1);
            carry = null;
          } else {
            buf = pcm;
          }
          if (buf.length === 0) return;

          // 16-bit mono PCM: a chunk must contain whole samples. Carry a lone
          // trailing byte into the next chunk; a byte left at the very end is
          // half a sample and is dropped.
          if (buf.length % 2 === 1) {
            carry = buf[buf.length - 1];
            buf = buf.subarray(0, buf.length - 1);
          }
          if (buf.length === 0) return;

          if (!firstChunkAt) firstChunkAt = Date.now();
          bytes += buf.length;
          send({ jobId: job.jobId, type: 'chunk', pcm: new Uint8Array(buf) });
        },
        progress(done, total) {
          send({ jobId: job.jobId, type: 'progress', done, total });
        },
        timeline(stamps) {
          if (stamps.length === 0) return;
          send({ jobId: job.jobId, type: 'timeline', timeline: stamps });
        },
      };

      let outcome: SynthOutcome;
      if (request.engine === 'volc') {
        outcome = await volcSynthesize({
          apiKey,
          text: sanitized.text,
          params: request.params,
          sink,
          signal: job.controller.signal,
        });
      } else if (request.engine === 'minimax') {
        const prefs = store.prefs();
        outcome = await minimaxSynthesize({
          apiKey,
          groupId: prefs.minimaxGroupId,
          region: prefs.minimaxRegion,
          text: sanitized.text,
          params: request.params,
          sink,
          signal: job.controller.signal,
          // shared/providers.json: minimax.long_text = true -> async long-text path.
          longTextAsync: true,
        });
      } else {
        const prefs = store.prefs();
        const qwen = isQwen3Model((request.params as AliParams).model);
        outcome = await aliSynthesize({
          apiKey,
          text: sanitized.text,
          params: request.params,
          sink,
          signal: job.controller.signal,
          url: qwen ? '' : aliWsUrl(prefs),
          prefs,
        });
      }

      const metrics: CloudTtsMetrics = {
        firstMs: firstChunkAt ? firstChunkAt - startedAt : 0,
        totalMs: Date.now() - startedAt,
        durationSec: bytes / 2 / sampleRate,
        chars: request.text.length,
      };
      if (outcome.requestId) metrics.requestId = outcome.requestId;
      send({ jobId: job.jobId, type: 'done', metrics });
    } catch (error) {
      if (error instanceof CloudError) {
        send({ jobId: job.jobId, type: 'error', code: error.code, message: error.message });
      } else {
        // Never surface a raw TypeError (or anything else) to the renderer: it
        // may echo request internals.
        send({ jobId: job.jobId, type: 'error', code: 'server', message: GENERIC_SYNTH_MESSAGE });
      }
    } finally {
      if (currentJob === job) currentJob = null;
    }
  }

  function ttsStart(req: unknown): CloudStartAck {
    if (!req || typeof req !== 'object' || Array.isArray(req)) return badRequest('请求格式不对');
    const raw = req as Record<string, unknown>;

    const engine = raw.engine;
    if (engine !== 'volc' && engine !== 'ali' && engine !== 'minimax') {
      return badRequest('不支持的合成引擎');
    }

    const jobId = raw.jobId;
    if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 64) {
      return badRequest('任务 ID 格式不对');
    }

    const text = raw.text;
    if (typeof text !== 'string' || text.length === 0) return badRequest('没有可合成的文字');
    if (text.length > CLOUD_MAX_CHARS) return badRequest(`云端单次最多 ${CLOUD_MAX_CHARS} 字`);

    const params = raw.params;
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return badRequest('合成参数不对');
    }
    const p = params as Record<string, unknown>;
    const voice = engine === 'volc' || engine === 'minimax' ? p.voiceId : p.voice;
    if (typeof voice !== 'string' || voice.trim() === '') return badRequest('音色 ID 格式不对');
    if (engine === 'ali' && !isAliModel(p.model)) {
      return badRequest(aliModelMessage(p.model));
    }

    const rates: readonly number[] = engine === 'volc'
      ? VOLC_SAMPLE_RATES
      : engine === 'minimax' ? MINIMAX_SAMPLE_RATES : ALI_SAMPLE_RATES;
    if (typeof p.sampleRate !== 'number' || !rates.includes(p.sampleRate)) {
      return badRequest('采样率不支持');
    }

    const apiKey = store.get(engine as CloudProvider);
    if (!apiKey) return { ok: false, code: 'no_key', message: noKeyMessage(engine) };

    const request = { jobId, engine, text, params: p } as unknown as CloudTtsRequest;
    const previous = currentJob;
    if (previous) previous.controller.abort();

    const job: RunningJob = { jobId, controller: new AbortController() };
    currentJob = job;
    // The ack returns immediately; the work streams as tts:cloudEvent events.
    void runJob(job, request, apiKey);
    return { ok: true };
  }

  function ttsCancel(id: string): { ok: boolean } {
    if (!currentJob || currentJob.jobId !== id) return { ok: false };
    currentJob.controller.abort();
    return { ok: true };
  }

  // -------------------------------------------------------------- ASR

  function asrKey(): { apiKey: string | null; source: 'ali' | 'asr' } {
    const custom = store.prefs().asrKeyMode === 'custom';
    return custom
      ? { apiKey: store.get('asr'), source: 'asr' }
      : { apiKey: store.get('ali'), source: 'ali' };
  }

  async function runAsr(req: unknown): Promise<AsrResult> {
    const raw = req as {
      reqId?: unknown;
      audio?: unknown;
      language?: unknown;
    } | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, code: 'bad_request', message: '识别请求格式不对' };
    }

    const reqId = typeof raw.reqId === 'string' ? raw.reqId : '';
    if (!reqId || reqId.length > 64) {
      return { ok: false, code: 'bad_request', message: '识别任务 ID 格式不对' };
    }

    const audio = asrBytes(raw.audio);
    if (!audio || audio.byteLength <= 44 || !looksLikeWav(audio)) {
      return { ok: false, code: 'bad_request', message: '识别音频不是有效的 WAV' };
    }
    if (audio.byteLength > ASR_MAX_AUDIO_BYTES) {
      return { ok: false, code: 'too_long', message: '音频太大，请使用 30 秒以内的样本' };
    }

    const language = typeof raw.language === 'string' ? raw.language.trim() : '';
    if (language && !/^[a-z]{2,3}$/.test(language)) {
      return { ok: false, code: 'bad_request', message: '语种代码格式不对' };
    }

    const { apiKey, source } = asrKey();
    if (!apiKey) {
      return {
        ok: false,
        code: 'no_key',
        message: source === 'asr' ? '还没有填写语音识别 API Key' : '还没有填写百炼 API Key',
      };
    }

    let url: string;
    try {
      url = asrUrl(store.prefs());
    } catch (error) {
      if (error instanceof CloudError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return { ok: false, code: 'bad_request', message: '语音识别地址解析失败' };
    }

    const previous = currentAsr;
    if (previous) previous.controller.abort();

    const job: RunningJob = { jobId: reqId, controller: new AbortController() };
    currentAsr = job;

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      job.controller.abort();
    }, ASR_TIMEOUT_MS);

    try {
      const result = await asrTranscribe({
        apiKey,
        audio,
        language,
        signal: job.controller.signal,
        url,
      });
      const ok: AsrResult = {
        ok: true,
        text: result.text,
        durationSec: result.durationSec,
        language: result.language,
      };
      if (result.requestId) ok.requestId = result.requestId;
      if (result.confidence !== undefined) ok.confidence = result.confidence;
      if (result.emotion) ok.emotion = result.emotion;
      return ok;
    } catch (error) {
      if (timedOut) return { ok: false, code: 'timeout', message: ASR_TIMEOUT_MESSAGE };
      if (job.controller.signal.aborted) {
        return { ok: false, code: 'cancelled', message: '已取消识别' };
      }
      if (error instanceof CloudError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return { ok: false, code: 'server', message: GENERIC_ASR_MESSAGE };
    } finally {
      clearTimeout(timer);
      if (currentAsr === job) currentAsr = null;
    }
  }

  function asrCancel(id: string): { ok: boolean } {
    if (!currentAsr || currentAsr.jobId !== id) return { ok: false };
    currentAsr.controller.abort();
    return { ok: true };
  }

  async function testAsr(): Promise<CloudTestResult> {
    const { apiKey, source } = asrKey();
    if (!apiKey) {
      return {
        ok: false,
        code: 'no_key',
        message: source === 'asr' ? '还没有填写语音识别 API Key' : '还没有填写百炼 API Key',
      };
    }

    try {
      const url = asrUrl(store.prefs());
      const { value, timedOut } = await withTimeout(TEST_TIMEOUT_MS, (signal) =>
        asrTest({ apiKey, signal, url }),
      );
      if (timedOut && !value.ok) {
        return { ok: false, code: 'timeout', message: TEST_TIMEOUT_MESSAGE };
      }
      return value;
    } catch (error) {
      if (error instanceof CloudError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return { ok: false, code: 'server', message: '语音识别连接测试失败' };
    }
  }

  // -------------------------------------------------------------- account catalogue

  async function runCatalog(req: unknown): Promise<CloudCatalogResult> {
    const raw = req as { provider?: unknown; voiceId?: unknown } | null;
    const provider = raw?.provider;
    if (provider !== 'volc' && provider !== 'ali' && provider !== 'minimax') {
      return {
        ok: false, provider: 'volc', code: 'bad_request', message: '不支持的服务',
      };
    }

    const apiKey = store.get(provider);
    if (!apiKey) {
      return { ok: false, provider, code: 'no_key', message: noKeyMessage(provider) };
    }
    const voiceId = typeof raw?.voiceId === 'string' ? raw.voiceId.trim() : '';
    if (provider === 'volc' && !voiceId) {
      return { ok: false, provider, code: 'bad_request', message: '音色 ID 不对' };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TEST_TIMEOUT_MS);

    try {
      return await cloudCatalog({
        provider,
        apiKey,
        prefs: store.prefs(),
        voiceId,
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        return { ok: false, provider, code: 'timeout', message: TEST_TIMEOUT_MESSAGE };
      }
      if (controller.signal.aborted) {
        return { ok: false, provider, code: 'cancelled', message: '已取消读取音色' };
      }
      if (error instanceof CloudError) {
        const fail: CloudCatalogResult = {
          ok: false, provider, code: error.code, message: error.message,
        };
        if (error.detail) fail.detail = error.detail;
        return fail;
      }
      return { ok: false, provider, code: 'server', message: GENERIC_CATALOG_MESSAGE };
    } finally {
      clearTimeout(timer);
    }
  }

  // -------------------------------------------------------------- audition

  function auditionFail(code: CloudErrorCode, message: string, detail?: string): CloudAuditionResult {
    const fail: CloudAuditionResult = { ok: false, code, message };
    if (detail) fail.detail = detail;
    return fail;
  }

  async function runAudition(req: unknown): Promise<CloudAuditionResult> {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      return auditionFail('bad_request', '试听请求格式不对');
    }
    const raw = req as Record<string, unknown>;
    const provider = raw.provider;
    if (provider !== 'volc' && provider !== 'ali' && provider !== 'minimax') {
      return auditionFail('bad_request', '不支持的服务');
    }
    const reqId = typeof raw.reqId === 'string' ? raw.reqId : '';
    if (!reqId || reqId.length > 64) return auditionFail('bad_request', '试听任务 ID 格式不对');

    const params = raw.params;
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return auditionFail('bad_request', '试听参数不对');
    }
    const p = params as Record<string, unknown>;
    const voice = provider === 'ali' ? p.voice : p.voiceId;
    if (typeof voice !== 'string' || !voice.trim()) {
      return auditionFail('bad_request', '音色 ID 格式不对');
    }
    const rates: readonly number[] = provider === 'volc'
      ? VOLC_SAMPLE_RATES
      : provider === 'minimax' ? MINIMAX_SAMPLE_RATES : ALI_SAMPLE_RATES;
    if (typeof p.sampleRate !== 'number' || !rates.includes(p.sampleRate)) {
      return auditionFail('bad_request', '采样率不支持');
    }
    if (provider === 'ali' && !isAliModel(p.model)) {
      return auditionFail('bad_request', aliModelMessage(p.model));
    }

    const apiKey = store.get(provider);
    if (!apiKey) return auditionFail('no_key', noKeyMessage(provider));

    const previous = currentAudition;
    if (previous) previous.controller.abort();
    const job: RunningJob = { jobId: reqId, controller: new AbortController() };
    currentAudition = job;

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      job.controller.abort();
    }, AUDITION_TIMEOUT_MS);

    let sampleRate = p.sampleRate;
    const parts: Uint8Array[] = [];
    let carry: number | null = null;
    let bytes = 0;
    const sink: TtsSink = {
      start(info) {
        if (info.sampleRate > 0) sampleRate = info.sampleRate;
      },
      chunk(pcm) {
        let buf: Uint8Array;
        if (carry !== null) {
          buf = new Uint8Array(1 + pcm.length);
          buf[0] = carry;
          buf.set(pcm, 1);
          carry = null;
        } else {
          buf = pcm;
        }
        if (buf.length === 0) return;
        if (buf.length % 2 === 1) {
          carry = buf[buf.length - 1];
          buf = buf.subarray(0, buf.length - 1);
        }
        if (buf.length === 0) return;
        const copy = new Uint8Array(buf);
        parts.push(copy);
        bytes += copy.length;
      },
      progress() { /* one short sentence */ },
    };

    try {
      if (provider === 'volc') {
        await volcSynthesize({
          apiKey,
          text: AUDITION_TEXT,
          params: p as unknown as VolcParams,
          sink,
          signal: job.controller.signal,
        });
      } else if (provider === 'minimax') {
        const prefs = store.prefs();
        await minimaxSynthesize({
          apiKey,
          groupId: prefs.minimaxGroupId,
          region: prefs.minimaxRegion,
          text: AUDITION_TEXT,
          params: p as unknown as MinimaxParams,
          sink,
          signal: job.controller.signal,
        });
      } else {
        const prefs = store.prefs();
        const qwen = isQwen3Model((p as unknown as AliParams).model);
        await aliSynthesize({
          apiKey,
          text: AUDITION_TEXT,
          params: p as unknown as AliParams,
          sink,
          signal: job.controller.signal,
          url: qwen ? '' : aliWsUrl(prefs),
          prefs,
        });
      }

      if (bytes === 0) return auditionFail('protocol', '云端没有返回试听音频');
      const pcm = new Uint8Array(bytes);
      let at = 0;
      for (const part of parts) {
        pcm.set(part, at);
        at += part.length;
      }
      return {
        ok: true,
        pcm,
        sampleRate,
        durationSec: bytes / 2 / sampleRate,
        message: '试听成功',
      };
    } catch (error) {
      if (timedOut) return auditionFail('timeout', '试听超时，请稍后再试');
      if (job.controller.signal.aborted) return auditionFail('cancelled', '已取消试听');
      if (error instanceof CloudError) {
        return auditionFail(error.code, error.message, error.detail);
      }
      return auditionFail('server', GENERIC_AUDITION_MESSAGE);
    } finally {
      clearTimeout(timer);
      if (currentAudition === job) currentAudition = null;
    }
  }

  function auditionCancel(id: string): { ok: boolean } {
    if (!currentAudition || currentAudition.jobId !== id) return { ok: false };
    currentAudition.controller.abort();
    return { ok: true };
  }

  // -------------------------------------------------------------- Ali voice design

  async function aliDesign(req: unknown): Promise<AliVoiceDesignResult> {
    let normalized: ReturnType<typeof normalizeAliDesignRequest>;
    try {
      normalized = normalizeAliDesignRequest(req);
    } catch (error) {
      if (error instanceof CloudError) {
        const fail: AliVoiceDesignResult = { ok: false, code: error.code, message: error.message };
        if (error.detail !== undefined) fail.detail = error.detail;
        return fail;
      }
      return { ok: false, code: 'bad_request', message: '声音设计请求格式不对' };
    }
    if (!normalized.reqId) return { ok: false, code: 'bad_request', message: '声音设计任务 ID 格式不对' };

    const apiKey = store.get('ali');
    if (!apiKey) return { ok: false, code: 'no_key', message: noKeyMessage('ali') };

    const previous = designJobs.get(normalized.reqId);
    if (previous) previous.abort();
    const controller = new AbortController();
    designJobs.set(normalized.reqId, controller);
    try {
      return await aliVoiceDesign({
        apiKey,
        prefs: store.prefs(),
        request: normalized,
        signal: controller.signal,
      });
    } finally {
      if (designJobs.get(normalized.reqId) === controller) designJobs.delete(normalized.reqId);
    }
  }

  function aliDesignCancel(id: string): { ok: boolean } {
    const controller = designJobs.get(id);
    if (!controller) return { ok: false };
    controller.abort();
    return { ok: true };
  }

  // -------------------------------------------------------------- MiniMax voice design

  async function minimaxDesign(req: unknown): Promise<MinimaxVoiceDesignResult> {
    let normalized: ReturnType<typeof normalizeMinimaxDesignRequest>;
    try {
      normalized = normalizeMinimaxDesignRequest(req);
    } catch (error) {
      if (error instanceof CloudError) {
        const fail: MinimaxVoiceDesignResult = { ok: false, code: error.code, message: error.message };
        if (error.detail !== undefined) fail.detail = error.detail;
        return fail;
      }
      return { ok: false, code: 'bad_request', message: '声音设计请求格式不对' };
    }
    if (!normalized.reqId) return { ok: false, code: 'bad_request', message: '声音设计任务 ID 格式不对' };

    const apiKey = store.get('minimax');
    if (!apiKey) return { ok: false, code: 'no_key', message: noKeyMessage('minimax') };

    const previous = designJobs.get(normalized.reqId);
    if (previous) previous.abort();
    const controller = new AbortController();
    designJobs.set(normalized.reqId, controller);
    const prefs = store.prefs();
    try {
      return await minimaxVoiceDesign({
        apiKey,
        groupId: prefs.minimaxGroupId,
        region: prefs.minimaxRegion,
        request: normalized,
        signal: controller.signal,
      });
    } finally {
      if (designJobs.get(normalized.reqId) === controller) designJobs.delete(normalized.reqId);
    }
  }

  function minimaxDesignCancel(id: string): { ok: boolean } {
    const controller = designJobs.get(id);
    if (!controller) return { ok: false };
    controller.abort();
    return { ok: true };
  }

  // -------------------------------------------------------------- cloning

  async function runClone(req: unknown): Promise<CloudCloneResult> {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      return cloneFail('bad_request', '克隆请求格式不对');
    }
    const raw = req as Record<string, unknown>;
    const provider = raw.provider;
    if (provider !== 'volc' && provider !== 'ali' && provider !== 'minimax') {
      return cloneFail('bad_request', '不支持的云端克隆服务');
    }

    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
    if (!name) return cloneFail('bad_request', '请填写音色名称');

    const audio = asrBytes(raw.audio);
    const info = audio ? wavInfo(audio) : null;
    if (!audio || !info) {
      return cloneFail('bad_request', '克隆样本不是有效的 24 kHz 单声道 WAV');
    }
    if (audio.byteLength > CLONE_MAX_AUDIO_BYTES) {
      return cloneFail('too_long', '克隆样本不能超过 20 MB');
    }
    if (info.seconds < CLONE_MIN_SECONDS) {
      return cloneFail('bad_request', `云端克隆需要至少 ${CLONE_MIN_SECONDS} 秒的清晰人声`);
    }
    if (info.seconds > CLONE_MAX_SECONDS + 1) {
      return cloneFail('bad_request', `云端克隆最多使用 ${CLONE_MAX_SECONDS} 秒样本`);
    }

    let targetModel: AliModel | undefined;
    if (provider === 'ali') {
      const model = raw.targetModel;
      if (!isAliModel(model)) {
        return cloneFail('bad_request', aliModelMessage(model));
      }
      targetModel = model;
    }
    const language = provider === 'volc'
      && typeof raw.language === 'number' && Number.isFinite(raw.language)
      ? Math.max(0, Math.round(raw.language))
      : 0;

    const apiKey = store.get(provider);
    if (!apiKey) return cloneFail('no_key', noKeyMessage(provider));

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CLONE_TIMEOUT_MS);

    try {
      const cloneReq: CloudCloneRequest = { provider, name, audio, targetModel, language };
      const value = await cloudClone({
        req: cloneReq,
        apiKey,
        prefs: store.prefs(),
        signal: controller.signal,
      });
      return { ...value, name };
    } catch (error) {
      if (timedOut) return cloneFail('timeout', '云端克隆超时，请稍后再试');
      if (error instanceof CloudError) {
        const fail: CloudCloneResult = {
          ok: false, code: error.code, message: error.message,
        };
        if (error.detail) fail.detail = error.detail;
        return fail;
      }
      return cloneFail('server', '云端克隆失败，请稍后再试');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    test,
    polish: runPolish,
    cancelPolish,
    ttsStart,
    ttsCancel,
    asrTranscribe: runAsr,
    asrCancel,
    asrTest: testAsr,
    clone: runClone,
    aliDesign,
    aliDesignCancel,
    minimaxDesign,
    minimaxDesignCancel,
    catalog: runCatalog,
    audition: runAudition,
    auditionCancel,
  };
}

// ---------------------------------------------------------------- Electron wiring

/**
 * Register the eight contract channels. The store is created lazily on the
 * first IPC call (therefore after app 'ready', when safeStorage is usable).
 */
export function registerCloudIpc(getWin: () => BrowserWindow | null): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ipcMain } = require('electron') as typeof import('electron');

  let store: ReturnType<typeof createSecretStore> | null = null;
  let service: CloudService | null = null;

  const getStore = (): ReturnType<typeof createSecretStore> => {
    if (!store) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { app } = require('electron') as typeof import('electron');
      store = createSecretStore({
        file: path.join(app.getPath('userData'), 'cloud.json'),
        cipher: electronCipher(),
      });
    }
    return store;
  };

  const getService = (): CloudService => {
    if (!service) {
      service = createCloudService({
        store: getStore(),
        send: (event) => {
          const window = getWin();
          if (window && !window.isDestroyed()) {
            window.webContents.send('tts:cloudEvent', event);
          }
        },
      });
    }
    return service;
  };

  ipcMain.handle('cloud:config', () => getStore().config());
  ipcMain.handle('cloud:setSecret', (_e, id: SecretId, value: string | null) =>
    getStore().set(id, value),
  );
  ipcMain.handle('cloud:setPrefs', (_e, patch: Partial<CloudPrefs>) => getStore().setPrefs(patch));
  ipcMain.handle('cloud:test', (_e, req: CloudTestRequest) => getService().test(req));
  ipcMain.handle('ai:polish', (_e, req: PolishRequest) => getService().polish(req));
  ipcMain.handle('ai:polishCancel', (_e, reqId: string) => getService().cancelPolish(reqId));
  ipcMain.handle('tts:cloudStart', (_e, req: unknown) => getService().ttsStart(req));
  ipcMain.handle('tts:cloudCancel', (_e, jobId: string) => getService().ttsCancel(jobId));
  ipcMain.handle('asr:transcribe', (_e, req: unknown) => getService().asrTranscribe(req));
  ipcMain.handle('asr:cancel', (_e, reqId: string) => getService().asrCancel(reqId));
  ipcMain.handle('asr:test', () => getService().asrTest());
  ipcMain.handle('cloud:clone', (_e, req: unknown) => getService().clone(req));
  ipcMain.handle('cloud:aliDesign', (_e, req: unknown) => getService().aliDesign(req));
  ipcMain.handle('cloud:aliDesignCancel', (_e, reqId: string) => getService().aliDesignCancel(reqId));
  ipcMain.handle('cloud:minimaxDesign', (_e, req: unknown) => getService().minimaxDesign(req));
  ipcMain.handle('cloud:minimaxDesignCancel', (_e, reqId: string) => getService().minimaxDesignCancel(reqId));
  ipcMain.handle('cloud:catalog', (_e, req: unknown) => getService().catalog(req));
  ipcMain.handle('cloud:audition', (_e, req: unknown) => getService().audition(req));
  ipcMain.handle('cloud:auditionCancel', (_e, reqId: string) => getService().auditionCancel(reqId));
}