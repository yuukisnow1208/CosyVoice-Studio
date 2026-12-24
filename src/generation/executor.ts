import type {
  CloudTtsRequest,
  GenerationSnapshot,
  LocalEngineId,
  SentenceStamp,
  SynthParams,
  TtsEngineId,
  Voice,
  VolcParams,
  AliParams,
  MinimaxParams,
  SnapshotWeights,
} from '../types';
import type { GenMetrics, GenParams, StreamHandlers } from '../api';
import * as api from '../api';
import { cloudStreamTts } from '../cloud/stream';
import { buildWavBlob } from '../cloud/engines';
import { ALI_VOICES } from '../cloud/catalog';
import { buildExpressionInstruct } from '../expression';
import { buildGenerationSnapshot } from '../historyFormat';
import {
  buildProviderRequest, isBuiltinProvider, isNativeLongText,
  providerById, providerParamDefaults,
} from '../providers';

export type GenerationErrorCategory =
  | 'canceled'
  | 'offline'
  | 'timeout'
  | 'busy'
  | 'out_of_memory'
  | 'unsupported'
  | 'auth'
  | 'empty_audio'
  | 'not_installed'
  | 'unknown';

export class GenerationError extends Error {
  readonly category: GenerationErrorCategory;
  readonly retryable: boolean;
  constructor(category: GenerationErrorCategory, message: string) {
    super(message);
    this.name = 'GenerationError';
    this.category = category;
    this.retryable = category !== 'canceled' && category !== 'not_installed' && category !== 'unsupported';
  }
}

const ERROR_RULES: Array<{ category: GenerationErrorCategory; re: RegExp; message: string }> = [
  { category: 'canceled', re: /取消|cancel|abort/i, message: '已取消' },
  { category: 'auth', re: /(api\s*key|鉴权|未授权|401|403|无权限|额度|余额|quota)/i, message: '服务鉴权失败，请检查 API 设置' },
  { category: 'out_of_memory', re: /(显存|out of memory|\boom\b|cuda.*memory|内存不足)/i, message: '显存或内存不足，请释放资源后重试' },
  { category: 'busy', re: /(繁忙|busy|正在运行|占用|locked|lock|队列)/i, message: '引擎正在处理其他任务，请稍后重试' },
  { category: 'unsupported', re: /(不支持|not supported|unsupported)/i, message: '当前引擎不支持该能力' },
  { category: 'not_installed', re: /(尚未安装|未安装|not installed)/i, message: '引擎尚未安装，请前往 设置 → 下载管理 完成安装' },
  { category: 'timeout', re: /(超时|timeout|timed out)/i, message: '生成超时，请稍后重试' },
  { category: 'offline', re: /(离线|连接后端失败|连接中断|无法连接|network|fetch failed|socket|offline)/i, message: '推理服务不可用，请检查后端状态' },
  { category: 'empty_audio', re: /(没有返回音频|未返回音频|无音频|empty audio)/i, message: '模型没有返回音频' },
];

export function classifyGenerationError(raw: unknown): GenerationError {
  if (raw instanceof GenerationError) return raw;
  const message = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  const text = message.trim();
  for (const rule of ERROR_RULES) {
    if (rule.re.test(text)) return new GenerationError(rule.category, rule.message);
  }
  return new GenerationError('unknown', text || '生成失败');
}

export function describeGenerationError(raw: unknown): string {
  if (raw instanceof GenerationError) return raw.message;
  if (raw instanceof Error && raw.message) return raw.message;
  return typeof raw === 'string' && raw ? raw : '生成失败';
}

export interface TtsRunInput {
  engine: TtsEngineId;
  localEngine: LocalEngineId;
  text: string;
  voice: Voice | null;
  synthParams: SynthParams;
  localParams: Record<string, any>;
  chips: string[];
  customInstruct: string;
  localStream: boolean;
  cloudParams: Record<string, any>;
  /** Provider default sample rate used before the server reports one. */
  sampleRateHint?: number;
  /** User-configured seed used for the stale/source hash; may be null. */
  sourceSeed?: number | null;
  context?: {
    variant?: string;
    model?: string;
    weights?: SnapshotWeights;
    appVersion?: string;
  };
}

export interface TtsRunPlan {
  input: TtsRunInput;
  kind: 'local' | 'cloud';
  engine: TtsEngineId;
  localEngine: LocalEngineId;
  request: GenParams | CloudTtsRequest;
  requestParams: Record<string, unknown>;
  providerParams?: Record<string, unknown>;
  expression?: { chips: string[]; customInstruct: string };
  actualSeed: number | null;
  sourceSeed: number | null;
  defaultSampleRate: number;
  snapshot: GenerationSnapshot;
}

const LOCAL_ENGINE_PARAM_FALLBACK = (id: string): Record<string, any> => providerParamDefaults(id);

function aliParamsForRun(p: AliParams): AliParams {
  const voice = ALI_VOICES.find((v) => v.id === p.voice);
  if (!voice) return p;
  if (voice.instruct && voice.ssml) return p;
  return {
    ...p,
    instruction: voice.instruct ? p.instruction : '',
    ssml: voice.ssml ? p.ssml : false,
  };
}

function newCloudJobId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cloudSeedOf(engine: TtsEngineId, params: Record<string, unknown>): number | null {
  if (engine !== 'ali') return null;
  const seed = params.seed;
  return typeof seed === 'number' && Number.isFinite(seed) ? Math.max(0, Math.floor(seed)) : null;
}

function cloudSampleRateOf(engine: TtsEngineId, params: Record<string, unknown>, hint?: number): number {
  const rate = params.sampleRate;
  if (typeof rate === 'number' && rate > 0) return rate;
  if (hint && hint > 0) return hint;
  if (engine === 'volc') return 24000;
  if (engine === 'minimax') return 24000;
  return 24000;
}

function buildCloudRequest(engine: TtsEngineId, text: string, params: Record<string, any>): CloudTtsRequest {
  const jobId = newCloudJobId();
  if (engine === 'volc') return { jobId, engine: 'volc', text, params: params as VolcParams };
  if (engine === 'ali') return { jobId, engine: 'ali', text, params: aliParamsForRun(params as AliParams) };
  return { jobId, engine: 'minimax', text, params: params as MinimaxParams };
}

function sampleRateForLocal(engine: LocalEngineId): number {
  return Number(providerById(engine)?.sample_rate) || 24000;
}

export function buildTtsPlan(input: TtsRunInput): TtsRunPlan {
  const context = input.context || {};
  if (input.engine === 'local') {
    const le = input.localEngine;
    const p = input.synthParams;
    const builtin = isBuiltinProvider(le);
    const nativeLongText = isNativeLongText(le);
    const localStreamOn = nativeLongText ? true : input.localStream;
    const wantTimestamps = !nativeLongText;
    const actualSeed = p.seed ?? Math.floor(Math.random() * 1e8);
    const localParams = input.localParams || LOCAL_ENGINE_PARAM_FALLBACK(le);
    let req: GenParams;
    let expression: { chips: string[]; customInstruct: string } | undefined;
    let providerParams: Record<string, unknown> | undefined;
    if (builtin) {
      const instruct = buildExpressionInstruct(input.chips, input.customInstruct);
      expression = { chips: [...input.chips], customInstruct: input.customInstruct };
      req = {
        voice_id: input.voice?.id || '',
        text: input.text,
        instruct,
        seed: actualSeed,
        speed: p.speed,
        top_k: p.topK,
        flow_steps: p.flowSteps,
        max_ratio: p.maxRatio,
        min_ratio: p.minRatio,
        sent_min_len: p.sentMinLen,
        sentence_pause: p.sentencePause,
        text_frontend: p.textFrontend,
        fixed_sentence_seed: p.fixedSentenceSeed,
        lang: p.lang,
        timestamps: wantTimestamps,
        stream: localStreamOn,
        engine: le,
      };
    } else {
      req = buildProviderRequest(
        le,
        input.text,
        input.voice || { id: '', prompt_lang: 'auto' },
        localParams,
        { ...p, seed: actualSeed, stream: localStreamOn, timestamps: wantTimestamps },
      ) as GenParams;
      providerParams = localParams;
    }
    const sourceSeed = input.sourceSeed !== undefined ? input.sourceSeed : p.seed;
    const snapshot = buildGenerationSnapshot({
      kind: 'tts',
      engine: 'local',
      localEngine: le,
      text: input.text,
      voice: input.voice,
      params: req as unknown as Record<string, unknown>,
      providerParams,
      expression,
      seed: actualSeed,
      fixedSentenceSeed: p.fixedSentenceSeed,
      variant: context.variant,
      model: context.model,
      weights: context.weights,
      appVersion: context.appVersion,
    });
    return {
      input,
      kind: 'local',
      engine: 'local',
      localEngine: le,
      request: req,
      requestParams: { ...req } as unknown as Record<string, unknown>,
      providerParams,
      expression,
      actualSeed,
      sourceSeed,
      defaultSampleRate: sampleRateForLocal(le),
      snapshot,
    };
  }

  const engine = input.engine;
  const params = input.cloudParams || {};
  const request = buildCloudRequest(engine, input.text, params);
  const snapshotSeed = cloudSeedOf(engine, params);
  const sourceSeed = input.sourceSeed !== undefined ? input.sourceSeed : snapshotSeed;
  const sampleRate = cloudSampleRateOf(engine, params, input.sampleRateHint);
  const snapshot = buildGenerationSnapshot({
    kind: 'tts',
    engine,
    text: input.text,
    params,
    seed: snapshotSeed,
    fixedSentenceSeed: null,
    cloud: { sampleRate },
    appVersion: context.appVersion,
  });
  return {
    input,
    kind: 'cloud',
    engine,
    localEngine: input.localEngine,
    request,
    requestParams: { ...params },
    actualSeed: snapshotSeed,
    sourceSeed,
    defaultSampleRate: sampleRate,
    snapshot,
  };
}

export function buildPlanSnapshot(plan: TtsRunPlan, ignoredTags?: string[] | null): GenerationSnapshot {
  if (plan.kind === 'cloud') {
    const params = plan.requestParams;
    const cloudParams = (plan.request as CloudTtsRequest).params as unknown as Record<string, unknown>;
    return buildGenerationSnapshot({
      kind: 'tts',
      engine: plan.engine,
      text: plan.input.text,
      params: cloudParams,
      seed: plan.actualSeed,
      fixedSentenceSeed: null,
      ignoredTags,
      cloud: { sampleRate: plan.defaultSampleRate },
      appVersion: plan.input.context?.appVersion,
    });
  }
  return buildGenerationSnapshot({
    kind: 'tts',
    engine: 'local',
    localEngine: plan.localEngine,
    text: plan.input.text,
    voice: plan.input.voice,
    params: plan.requestParams,
    providerParams: plan.providerParams,
    expression: plan.expression,
    seed: plan.actualSeed,
    fixedSentenceSeed: plan.input.synthParams.fixedSentenceSeed,
    ignoredTags,
    variant: plan.input.context?.variant,
    model: plan.input.context?.model,
    weights: plan.input.context?.weights,
    appVersion: plan.input.context?.appVersion,
  });
}

export function startTtsPlan(
  plan: TtsRunPlan,
  handlers: StreamHandlers,
): { promise: Promise<void>; cancel(): void } {
  if (plan.kind === 'cloud') return cloudStreamTts(plan.request as CloudTtsRequest, handlers);
  return api.streamTts(plan.request as GenParams, handlers);
}

export interface TtsRunResult {
  blob: Blob;
  chunks: Int16Array[];
  sampleRate: number;
  timeline: SentenceStamp[];
  ignoredTags: string[];
  metrics: GenMetrics;
  elapsedSec: number;
  firstChunkMs: number;
  snapshot: GenerationSnapshot;
}

export interface TtsRunOptions {
  onStart?: (sampleRate: number, sentences: number, ignoredTags?: string[]) => void;
  onChunk?: (pcm: Int16Array) => void;
  onProgress?: (done: number, total: number) => void;
  onTimeline?: (timeline: SentenceStamp[]) => void;
  onWarning?: (message: string) => void;
}

export function runTtsPlan(plan: TtsRunPlan, opts: TtsRunOptions = {}): {
  promise: Promise<TtsRunResult>;
  cancel(): void;
} {
  const chunks: Int16Array[] = [];
  let rate = plan.defaultSampleRate;
  let timeline: SentenceStamp[] = [];
  let ignoredTags: string[] = [];
  let metrics: GenMetrics | null = null;
  let errorMessage = '';
  let done = false;
  let settled = false;
  let canceled = false;
  const startedAt = performance.now();
  let firstChunkMs = 0;
  let resolveResult: (value: TtsRunResult) => void = () => { /* replaced */ };
  let rejectResult: (err: Error) => void = () => { /* replaced */ };
  const promise = new Promise<TtsRunResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const settleReject = (err: unknown): void => {
    if (settled) return;
    settled = true;
    rejectResult(classifyGenerationError(err));
  };
  const settleResolve = (value: TtsRunResult): void => {
    if (settled) return;
    settled = true;
    resolveResult(value);
  };

  let handle: { promise: Promise<void>; cancel(): void } | null = null;
  try {
    handle = startTtsPlan(plan, {
      onStart: (sr, sentences, ignored) => {
        if (sr > 0) rate = sr;
        if (Array.isArray(ignored)) ignoredTags = ignored;
        opts.onStart?.(rate, sentences, ignored);
      },
      onChunk: (pcm) => {
        if (settled || canceled) return;
        if (!firstChunkMs) firstChunkMs = Math.max(0, performance.now() - startedAt);
        chunks.push(pcm);
        opts.onChunk?.(pcm);
      },
      onSentence: (d, t) => opts.onProgress?.(d, t),
      onWarning: (message) => opts.onWarning?.(message),
      onTimestamp: (stamp) => {
        timeline = [...timeline, stamp];
        opts.onTimeline?.(timeline);
      },
      onTimeline: (list) => {
        timeline = list;
        opts.onTimeline?.(list);
      },
      onDone: (m) => {
        done = true;
        metrics = m;
      },
      onError: (message) => {
        errorMessage = message || '生成失败';
      },
    });
  } catch (err) {
    settleReject(err);
    return { promise, cancel() { /* already settled */ } };
  }

  void handle.promise.then(() => {
    if (settled) return;
    const elapsedSec = Math.max(0, (performance.now() - startedAt) / 1000);
    if (canceled) {
      settleReject(new GenerationError('canceled', '已取消'));
      return;
    }
    if (errorMessage) {
      settleReject(classifyGenerationError(errorMessage));
      return;
    }
    if (!done || !metrics) {
      settleReject(new GenerationError('offline', '连接中断'));
      return;
    }
    if (!chunks.length) {
      settleReject(new GenerationError('empty_audio', '模型没有返回音频'));
      return;
    }
    const blob = buildWavBlob(chunks, rate || 24000);
    if (blob.size <= 44) {
      settleReject(new GenerationError('empty_audio', '模型没有返回音频'));
      return;
    }
    const snapshot = buildPlanSnapshot(plan, ignoredTags);
    settleResolve({
      blob,
      chunks,
      sampleRate: rate || 24000,
      timeline,
      ignoredTags,
      metrics,
      elapsedSec,
      firstChunkMs,
      snapshot,
    });
  }).catch((err: unknown) => settleReject(err));

  return {
    promise,
    cancel() {
      if (settled || canceled) return;
      canceled = true;
      try { handle?.cancel(); } catch { /* noop */ }
      settleReject(new GenerationError('canceled', '已取消'));
    },
  };
}
