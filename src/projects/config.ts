import type {
  AliParams,
  CloudConfig,
  CloudEngineId,
  GenerationSnapshot,
  LocalEngineId,
  MinimaxParams,
  SnapshotWeights,
  SynthParams,
  TtsEngineId,
  Voice,
  VolcParams,
} from '../types';
import type { LocalEngineInfo, LocalEngineParams } from '../types';
import type { ActiveAssetInfo, HealthPayload } from '../api';
import type { CloudCatalogState } from '../cloud/service';
import { CLOUD_MAX_CHARS } from '../../electron/cloud/contract';
import {
  ALI_DEFAULTS, MINIMAX_DEFAULTS, VOLC_DEFAULTS,
  cloudEngineShort, sanitizeAliParams, sanitizeMinimaxParams, sanitizeVolcParams,
} from '../cloud/engines';
import {
  DEFAULT_LOCAL_PROVIDER_ID, LOCAL_PROVIDER_IDS, isProviderNoRef, isProviderUsable,
  providerById, providerDefaultVariant, providerName, providerParamDefaults,
} from '../providers';
import { synthParamsFromSnapshot } from '../historyFormat';
import { voiceFit } from '../voiceFit';
import { SYNTH_DEFAULTS } from '../types';
import {
  projectSourceHash, sanitizePartialSnapshot,
  type ProjectDictionaryEntry, type ProjectFile, type ProjectSegmentFile, type ProjectSnapshot, type ProjectTakeFile,
} from '../../electron/projectModel';
import { buildTtsPlan, type TtsRunInput, type TtsRunPlan } from '../generation/executor';
import { applyCloudDictionaryParams, resolveDictionaryForRun } from '../dictionaryRun';

export interface ProjectStudioContext {
  engine: TtsEngineId;
  localEngine: LocalEngineId;
  voices: Voice[];
  localEngines: LocalEngineInfo[];
  localParams: LocalEngineParams;
  synthParams: SynthParams;
  chips: string[];
  customInstruct: string;
  localStream: boolean;
  volcParams: VolcParams;
  aliParams: AliParams;
  minimaxParams: MinimaxParams;
  serverOnline: boolean;
  cloud: CloudConfig | null;
  cloudCatalogs: Partial<Record<CloudEngineId, CloudCatalogState>>;
  inferEngine: string;
  trainingAssetActive: Record<string, ActiveAssetInfo>;
  health: HealthPayload | null;
  globalDictionary?: ProjectDictionaryEntry[];
  appVersion?: string;
}

export const CLOUD_ENGINE_IDS: CloudEngineId[] = ['volc', 'ali', 'minimax'];
export const ALL_ENGINE_IDS: TtsEngineId[] = ['local', ...CLOUD_ENGINE_IDS];

function isCloudEngineId(value: unknown): value is CloudEngineId {
  return value === 'volc' || value === 'ali' || value === 'minimax';
}

function normalizeEngine(value: unknown, fallback: TtsEngineId): TtsEngineId {
  if (value === 'local') return 'local';
  return isCloudEngineId(value) ? value : fallback;
}

function normalizeLocalEngine(value: unknown, fallback: LocalEngineId): LocalEngineId {
  return typeof value === 'string' && LOCAL_PROVIDER_IDS.includes(value) ? value : fallback;
}

function baseNameOf(path: unknown): string {
  const s = typeof path === 'string' ? path.trim() : '';
  if (!s) return '';
  const parts = s.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || '';
}

function localVariantOf(ctx: ProjectStudioContext, localEngine: LocalEngineId): string | undefined {
  if (localEngine === DEFAULT_LOCAL_PROVIDER_ID) return ctx.inferEngine || 'torch';
  const info = ctx.localEngines.find((e) => e.id === localEngine);
  const fromParams = ctx.localParams[localEngine]?.variant;
  return info?.variant || fromParams || providerDefaultVariant(localEngine) || undefined;
}

function localModelOf(ctx: ProjectStudioContext, localEngine: LocalEngineId): string | undefined {
  if (localEngine === DEFAULT_LOCAL_PROVIDER_ID) {
    const h = ctx.health;
    const parts = [h?.model_version || '', h?.model || ''].filter(Boolean);
    return parts.length ? parts.join(' / ') : undefined;
  }
  return providerById(localEngine)?.verification?.version || undefined;
}

function weightsOf(ctx: ProjectStudioContext, localEngine: LocalEngineId): SnapshotWeights | undefined {
  const active = ctx.trainingAssetActive?.[localEngine];
  const info = ctx.localEngines.find((e) => e.id === localEngine);
  const configured = info?.weights || {};
  const hasConfigured = !!(configured.gpt || configured.sovits || configured.lora);
  const paths = hasConfigured ? configured : (info?.active_weights || {});
  const gpt = baseNameOf(paths.gpt);
  const sovits = baseNameOf(paths.sovits);
  const lora = baseNameOf(paths.lora);
  const kind = active?.kind;
  if (!kind || kind === 'base') {
    if (!gpt && !sovits && !lora) return undefined;
    return {
      ...(gpt ? { gpt } : {}),
      ...(sovits ? { sovits } : {}),
      ...(lora ? { lora } : {}),
    };
  }
  return {
    kind,
    ...(active?.asset_id ? { assetId: active.asset_id } : {}),
    ...(active?.name ? { name: active.name } : {}),
    ...(gpt ? { gpt } : {}),
    ...(sovits ? { sovits } : {}),
    ...(lora ? { lora } : {}),
  };
}

export function cloudParamsFromContext(ctx: ProjectStudioContext, engine: CloudEngineId): Record<string, any> {
  if (engine === 'volc') return { ...VOLC_DEFAULTS, ...(ctx.volcParams || {}) };
  if (engine === 'ali') return { ...ALI_DEFAULTS, ...(ctx.aliParams || {}) };
  return { ...MINIMAX_DEFAULTS, ...(ctx.minimaxParams || {}) };
}

function sanitizeCloudParams(engine: CloudEngineId, raw: unknown): Record<string, any> {
  if (engine === 'volc') return sanitizeVolcParams(raw) as unknown as Record<string, any>;
  if (engine === 'ali') return sanitizeAliParams(raw) as unknown as Record<string, any>;
  return sanitizeMinimaxParams(raw) as unknown as Record<string, any>;
}

export function cloudVoiceIdOf(engine: CloudEngineId, params: Record<string, any>): string {
  const value = engine === 'ali' ? params.voice : params.voiceId;
  return typeof value === 'string' ? value : '';
}

function withCloudVoice(engine: CloudEngineId, params: Record<string, any>, voiceId: string): Record<string, any> {
  if (!voiceId) return params;
  if (engine === 'ali') return { ...params, voice: voiceId };
  return { ...params, voiceId };
}

function pickLocalVoice(
  ctx: ProjectStudioContext,
  localEngine: LocalEngineId,
  voiceId: string | undefined,
): Voice | null {
  const matchEngine = (v: Voice): boolean => v.source === 'user' || !v.engine || v.engine === localEngine;
  if (voiceId) {
    const exact = ctx.voices.find((v) => v.id === voiceId && matchEngine(v));
    if (exact) return exact;
  }
  return ctx.voices.find(matchEngine) || null;
}

function clampNum(value: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(hi, Math.max(lo, n));
}

function mergeSynthParams(base: SynthParams, raw: unknown): SynthParams {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base };
  const r = raw as Record<string, unknown>;
  const out: SynthParams = { ...base };
  if (typeof r.speed === 'number') out.speed = clampNum(r.speed, 0.5, 2, base.speed);
  if (r.seed === null) out.seed = null;
  else if (typeof r.seed === 'number' && Number.isFinite(r.seed)) out.seed = Math.max(0, Math.floor(r.seed));
  if (typeof r.fixedSentenceSeed === 'boolean') out.fixedSentenceSeed = r.fixedSentenceSeed;
  if (typeof r.topK === 'number') out.topK = Math.round(clampNum(r.topK, 1, 100, base.topK));
  if (typeof r.flowSteps === 'number') out.flowSteps = Math.round(clampNum(r.flowSteps, 2, 40, base.flowSteps));
  if (typeof r.maxRatio === 'number') out.maxRatio = clampNum(r.maxRatio, 2, 60, base.maxRatio);
  if (typeof r.minRatio === 'number') out.minRatio = clampNum(r.minRatio, 1, 20, base.minRatio);
  if (typeof r.sentMinLen === 'number') out.sentMinLen = Math.round(clampNum(r.sentMinLen, 4, 80, base.sentMinLen));
  if (typeof r.sentencePause === 'number') out.sentencePause = clampNum(r.sentencePause, 0, 3, base.sentencePause);
  if (typeof r.textFrontend === 'boolean') out.textFrontend = r.textFrontend;
  if (typeof r.lang === 'string' && r.lang) out.lang = r.lang.slice(0, 16);
  return out;
}

function baseSynthFromSnapshot(snap: Partial<ProjectSnapshot> | null | undefined): SynthParams {
  if (!snap) return { ...SYNTH_DEFAULTS };
  if (snap.engine === 'local' && snap.kind !== 'vc') {
    try {
      return { ...SYNTH_DEFAULTS, ...synthParamsFromSnapshot(snap as GenerationSnapshot) };
    } catch {
      return { ...SYNTH_DEFAULTS };
    }
  }
  return { ...SYNTH_DEFAULTS };
}

export function buildStudioDefaultPlan(ctx: ProjectStudioContext, text = '', seedOverride?: number | null): TtsRunPlan {
  const engine = normalizeEngine(ctx.engine, 'local');
  const localEngine = normalizeLocalEngine(ctx.localEngine, DEFAULT_LOCAL_PROVIDER_ID);
  const localParams = { ...(ctx.localParams[localEngine] || providerParamDefaults(localEngine)) };
  const voice = pickLocalVoice(ctx, localEngine, undefined);
  const synthParams = { ...SYNTH_DEFAULTS, ...ctx.synthParams, ...(seedOverride !== undefined ? { seed: seedOverride } : {}) };
  const cloudParams = engine === 'local' ? {} : cloudParamsFromContext(ctx, engine as CloudEngineId);
  const resolved = resolveDictionaryForRun(text, engine, localEngine, {
    global: ctx.globalDictionary || [],
    voice: isProviderNoRef(localEngine, localParams) ? null : voice,
    cloudParams: engine === 'local' ? null : cloudParams,
  });
  const input: TtsRunInput = {
    engine,
    localEngine,
    text: resolved ? resolved.finalText : text,
    voice: isProviderNoRef(localEngine, localParams) ? null : voice,
    synthParams,
    localParams,
    chips: ctx.chips || [],
    customInstruct: ctx.customInstruct || '',
    localStream: ctx.localStream,
    cloudParams: applyCloudDictionaryParams(engine, cloudParams, resolved),
    sampleRateHint: providerById(engine)?.sample_rate,
    context: {
      variant: localVariantOf(ctx, localEngine),
      model: localModelOf(ctx, localEngine),
      weights: weightsOf(ctx, localEngine),
      appVersion: ctx.appVersion || undefined,
    },
  };
  return buildTtsPlan(input);
}

export function captureDefaultSnapshot(ctx: ProjectStudioContext): ProjectSnapshot {
  const seed = ctx.synthParams.seed;
  // The plan builder needs a concrete request seed; the project keeps the
  // configured seed separately (null = fresh seed per run) by patching it back.
  const plan = buildStudioDefaultPlan(ctx, '', seed ?? 0);
  const snapshot = plan.snapshot as ProjectSnapshot;
  if (plan.kind === 'local') {
    snapshot.seed = seed;
  }
  return sanitizePartialSnapshot(snapshot) as ProjectSnapshot;
}

export interface ResolvedSegmentConfig {
  plan: TtsRunPlan;
  engine: TtsEngineId;
  localEngine: LocalEngineId;
  voice: Voice | null;
  synthParams: SynthParams;
  localParams: Record<string, any>;
  cloudParams: Record<string, any>;
  chips: string[];
  customInstruct: string;
  sourceHash: string;
  staleReason: string;
  noRef: boolean;
  localInfo?: LocalEngineInfo;
}

function mergeLocalParams(
  base: ProjectSnapshot | undefined,
  localEngine: LocalEngineId,
  ctx: ProjectStudioContext,
): Record<string, any> {
  const fallback = { ...(ctx.localParams[localEngine] || providerParamDefaults(localEngine)) };
  if (base && base.engine === 'local' && base.localEngine === localEngine && base.providerParams) {
    return { ...fallback, ...base.providerParams };
  }
  return fallback;
}

function resolveCloudParams(
  project: ProjectFile,
  segment: ProjectSegmentFile,
  ctx: ProjectStudioContext,
  engine: CloudEngineId,
  baseSnap: ProjectSnapshot | undefined,
  voiceIdOverride: string | undefined,
): Record<string, any> {
  const override = segment.overrides || {};
  let params: Record<string, any>;
  if (baseSnap && baseSnap.engine === engine && baseSnap.params) {
    params = sanitizeCloudParams(engine, baseSnap.params);
  } else {
    params = cloudParamsFromContext(ctx, engine);
  }
  if (override.cloudParams) params = { ...params, ...override.cloudParams };
  const baseVoice = baseSnap && baseSnap.engine === engine
    ? cloudVoiceIdOf(engine, baseSnap.params as Record<string, any>)
    : '';
  const voiceId = voiceIdOverride || baseVoice || cloudVoiceIdOf(engine, params);
  params = withCloudVoice(engine, params, voiceId);
  return sanitizeCloudParams(engine, params);
}

export function resolveSegmentConfig(
  project: ProjectFile,
  segment: ProjectSegmentFile,
  ctx: ProjectStudioContext,
): ResolvedSegmentConfig {
  const baseSnap = project.defaultSnapshot as ProjectSnapshot | undefined;
  const override = segment.overrides || {};
  const baseEngine = normalizeEngine(baseSnap?.engine, normalizeEngine(ctx.engine, 'local'));
  let engine: TtsEngineId = baseEngine;
  if (override.engine) engine = normalizeEngine(override.engine, baseEngine);
  else if (override.localEngine) engine = 'local';

  const baseLocalEngine = normalizeLocalEngine(
    baseSnap?.localEngine,
    normalizeLocalEngine(ctx.localEngine, DEFAULT_LOCAL_PROVIDER_ID),
  );
  const localEngine = normalizeLocalEngine(override.localEngine, baseLocalEngine);
  const synthParams = mergeSynthParams(baseSynthFromSnapshot(baseSnap), override.synthParams);
  const baseVoiceId = typeof baseSnap?.voiceId === 'string' ? baseSnap.voiceId : undefined;
  const overrideVoiceId = typeof override.voiceId === 'string' && override.voiceId
    ? override.voiceId
    : undefined;
  const chips = Array.isArray(override.chips)
    ? override.chips
    : (Array.isArray(baseSnap?.expression?.chips) ? baseSnap.expression.chips as string[] : (ctx.chips || []));
  const customInstruct = typeof override.customInstruct === 'string'
    ? override.customInstruct
    : (typeof baseSnap?.expression?.customInstruct === 'string'
      ? baseSnap.expression.customInstruct
      : (ctx.customInstruct || ''));

  let localParams: Record<string, any> = {};
  let cloudParams: Record<string, any> = {};
  let voice: Voice | null = null;
  let noRef = false;
  let sourceSeed: number | null = null;

  if (engine === 'local') {
    localParams = override.localParams
      ? { ...(ctx.localParams[localEngine] || providerParamDefaults(localEngine)), ...override.localParams }
      : mergeLocalParams(baseSnap, localEngine, ctx);
    noRef = isProviderNoRef(localEngine, localParams);
    voice = noRef ? null : pickLocalVoice(ctx, localEngine, overrideVoiceId || baseVoiceId);
    sourceSeed = synthParams.seed;
  } else {
    cloudParams = resolveCloudParams(project, segment, ctx, engine, baseSnap, overrideVoiceId);
    sourceSeed = engine === 'ali' && typeof cloudParams.seed === 'number' ? cloudParams.seed : null;
  }

  const resolved = resolveDictionaryForRun(segment.text, engine, localEngine, {
    global: ctx.globalDictionary || [],
    project: project.dictionary || [],
    voice,
    cloudParams: engine === 'local' ? null : cloudParams,
  });
  const finalText = resolved ? resolved.finalText : segment.text;
  if (engine !== 'local') {
    cloudParams = applyCloudDictionaryParams(engine, cloudParams, resolved);
  }
  const input: TtsRunInput = {
    engine,
    localEngine,
    text: finalText,
    voice,
    synthParams,
    localParams,
    chips,
    customInstruct,
    localStream: ctx.localStream,
    cloudParams,
    sampleRateHint: providerById(engine)?.sample_rate,
    sourceSeed,
    context: {
      variant: localVariantOf(ctx, localEngine),
      model: localModelOf(ctx, localEngine),
      weights: weightsOf(ctx, localEngine),
      appVersion: ctx.appVersion || undefined,
    },
  };
  const plan = buildTtsPlan(input);

  const sourceHash = projectSourceHash({
    text: segment.text,
    snapshot: plan.snapshot as ProjectSnapshot,
    requestedSeed: plan.sourceSeed,
  });

  const localInfo = engine === 'local' ? ctx.localEngines.find((e) => e.id === localEngine) : undefined;
  return {
    plan,
    engine,
    localEngine,
    voice,
    synthParams,
    localParams,
    cloudParams,
    chips,
    customInstruct,
    sourceHash,
    staleReason: '',
    noRef,
    localInfo,
  };
}

export function takeIsStale(take: ProjectTakeFile, currentSourceHash: string): boolean {
  return !take.sourceHash || take.sourceHash !== currentSourceHash;
}

export function validateSegmentPlan(
  segment: ProjectSegmentFile,
  config: ResolvedSegmentConfig,
  ctx: ProjectStudioContext,
): string | null {
  if (segment.locked) return '片段已锁定，解锁后才能生成';
  if (!segment.text.trim()) return '片段文本为空';
  const { plan, engine, localEngine } = config;
  if (engine === 'local') {
    const info = config.localInfo;
    if (!info || !info.installed || info.needs_env) {
      return `${providerName(localEngine)} 尚未安装，请前往 设置 → 下载管理 完成安装`;
    }
    if (!ctx.serverOnline) return '推理服务离线，先启动后端';
    if (!config.noRef && !config.voice) return `${providerName(localEngine)} 没有可用音色，请先选择角色`;
    if (!config.noRef && config.voice) {
      const fit = voiceFit(config.voice, localEngine, { voxMode: String(config.localParams.mode || '') });
      if (fit.status === 'blocked') return fit.reason;
    }
    return null;
  }
  const cloudEngine = engine as CloudEngineId;
  if (!ctx.cloud?.secrets?.[cloudEngine]?.set) {
    return `还没有接入 ${cloudEngineShort(cloudEngine)} API，请先在设置中填写 Key`;
  }
  const catalog = ctx.cloudCatalogs?.[cloudEngine];
  if (catalog?.status !== 'ready') {
    return catalog?.status === 'error'
      ? `${cloudEngineShort(cloudEngine)} 服务不可用，请检查 API 设置`
      : `正在验证 ${cloudEngineShort(cloudEngine)} API，请稍候…`;
  }
  if (plan.input.text.length > CLOUD_MAX_CHARS) return `云端单次最多 ${CLOUD_MAX_CHARS} 字`;
  const voiceId = cloudVoiceIdOf(cloudEngine, plan.requestParams || config.cloudParams);
  if (!voiceId) return '未选择云端音色';
  return null;
}

export function localEngineLabel(id: LocalEngineId, ctx: Pick<ProjectStudioContext, 'localEngines'>): string {
  return providerName(id) || ctx.localEngines.find((e) => e.id === id)?.name || id;
}

export function engineDisplayLabel(engine: TtsEngineId, localEngine: LocalEngineId, ctx: ProjectStudioContext): string {
  if (engine === 'local') return localEngineLabel(localEngine, ctx);
  return cloudEngineShort(engine as CloudEngineId);
}

export function usableLocalEngines(ctx: ProjectStudioContext): Array<{ id: LocalEngineId; label: string }> {
  return LOCAL_PROVIDER_IDS
    .filter((id) => isProviderUsable(id, ctx.localEngines.find((e) => e.id === id)))
    .map((id) => ({ id, label: providerName(id) }));
}

export function usableCloudEngines(ctx: ProjectStudioContext): Array<{ id: CloudEngineId; label: string }> {
  return CLOUD_ENGINE_IDS.filter((id) => {
    if (!ctx.cloud?.secrets?.[id]?.set) return false;
    return ctx.cloudCatalogs?.[id]?.status === 'ready';
  }).map((id) => ({ id, label: cloudEngineShort(id) }));
}
