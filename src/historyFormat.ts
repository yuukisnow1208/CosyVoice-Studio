// Shared formatting helpers for the synthesis history (drawer + page), plus the
// pure generation-snapshot builder, parser, diff and restore helpers.
import type {
  CloudEngineId,
  GenerationSnapshot,
  LocalEngineId,
  SnapshotCloud,
  SnapshotReference,
  SnapshotText,
  SnapshotVc,
  SnapshotWeights,
  SynthParams,
  TtsEngineId,
  VcParams,
  Voice,
} from './types';
import {
  CLOUD_PROVIDERS,
  DEFAULT_LOCAL_PROVIDER_ID,
  LOCAL_PROVIDER_IDS,
  isBuiltinProvider,
  providerById,
  providerLanguageLabel,
  providerLanguageOptions,
  providerName,
  providerNormalizePromptLang,
  providerUsesPromptLang,
  providerVariantIds,
  providerVariantLabel,
  sanitizeProviderParams,
} from './providers';
import {
  ALI_DEFAULTS,
  MINIMAX_DEFAULTS,
  cloudEngineName,
  cloudVoiceName,
  sanitizeAliParams,
  sanitizeMinimaxParams,
  sanitizeVolcParams,
} from './cloud/engines';
import { sanitizeForEngine } from '../electron/cloud/markup';

export function fmtDur(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Local calendar day key, YYYY-MM-DD. Never UTC: a record belongs to the day
 *  the user saw on their own clock. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseDayKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function shiftDayKey(key: string, delta: number): string {
  const d = parseDayKey(key);
  d.setDate(d.getDate() + delta);
  return dayKey(d.getTime());
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** Exact heading for one calendar day, e.g. "2026年12月15日 · 周二". */
export function dayTitle(key: string): string {
  const d = parseDayKey(key);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${WEEKDAYS[d.getDay()]}`;
}

/** Absolute timestamp for places without a date heading (drawer, tooltips). */
export function fmtDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clock(ts)}`;
}

// ---------------------------------------------------------------- snapshots

export const SNAPSHOT_VERSION = 1;

export const SNAPSHOT_LIMITS = {
  string: 8192,
  array: 200,
  object: 120,
  depth: 4,
} as const;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type PlainValue = string | number | boolean | null | PlainValue[] | { [key: string]: PlainValue };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function shortStr(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function clipString(value: string, max = SNAPSHOT_LIMITS.string): string {
  return value.length > max ? value.slice(0, max) : value;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sanitizePlain(value: unknown, depth = 0): PlainValue | undefined {
  if (value === null) return null;
  if (typeof value === 'string') return clipString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (depth >= SNAPSHOT_LIMITS.depth) return undefined;
  if (Array.isArray(value)) {
    const out: PlainValue[] = [];
    for (const item of value) {
      if (out.length >= SNAPSHOT_LIMITS.array) break;
      const clean = sanitizePlain(item, depth + 1);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: { [key: string]: PlainValue } = {};
    let count = 0;
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (count >= SNAPSHOT_LIMITS.object) break;
      if (!key || FORBIDDEN_KEYS.has(key)) continue;
      const clean = sanitizePlain(raw, depth + 1);
      if (clean === undefined) continue;
      out[key] = clean;
      count += 1;
    }
    return out;
  }
  return undefined;
}

function sanitizeRecord(value: unknown): Record<string, unknown> {
  const clean = sanitizePlain(value);
  return clean && !Array.isArray(clean) && typeof clean === 'object'
    ? clean as Record<string, unknown>
    : {};
}

export function hashText(text: string): string {
  const s = typeof text === 'string' ? text : '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i + 1;
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h1) + hex(h2);
}

export function shortHash(hash: string | null | undefined, length = 10): string {
  const raw = typeof hash === 'string' ? hash.trim() : '';
  if (!raw) return '无';
  return raw.slice(0, Math.max(4, Math.min(64, length)));
}

function defaultAppVersion(): string {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
}

function isCloudEngineId(value: unknown): value is CloudEngineId {
  return typeof value === 'string' && CLOUD_PROVIDERS.some((p) => p.id === value);
}

function isLocalEngineId(value: unknown): value is LocalEngineId {
  return typeof value === 'string' && LOCAL_PROVIDER_IDS.includes(value);
}

function parseEngineId(value: unknown): TtsEngineId | null {
  if (value === 'local') return 'local';
  return isCloudEngineId(value) ? value : null;
}

export function normalizeSnapshotLocalEngine(value: unknown): LocalEngineId {
  return isLocalEngineId(value) ? value : DEFAULT_LOCAL_PROVIDER_ID;
}

export function adapterVersionFor(engine: TtsEngineId, localEngine?: LocalEngineId | string): string {
  if (engine === 'local') {
    const id = normalizeSnapshotLocalEngine(localEngine);
    const p = providerById(id);
    return `${p?.runtime || 'unknown'}:${p?.adapter || 'unknown'}@${p?.verification?.version || 'unknown'}`;
  }
  const cp = CLOUD_PROVIDERS.find((p) => p.id === engine);
  return `cloud:${engine}@${cp?.verification?.version || 'unknown'}`;
}

export function buildReferenceSnapshot(
  localEngine: LocalEngineId | string,
  voice: Voice | null | undefined,
  requestParams?: Record<string, unknown>,
): SnapshotReference | null {
  if (!voice || typeof voice !== 'object') return null;
  const id = shortStr(voice.id, 256);
  const name = shortStr(voice.name, 256) || id;
  if (!id) return null;
  const rawDuration = finiteNumber(voice.duration);
  const duration = rawDuration !== undefined && rawDuration > 0 ? rawDuration : 0;
  const rawPrompt = typeof voice.prompt_text === 'string' ? voice.prompt_text : '';
  let promptText = rawPrompt;
  let promptLang = shortStr(voice.prompt_lang, 32) || 'auto';
  const promptSha256 = typeof voice.prompt_sha256 === 'string' && voice.prompt_sha256
    ? voice.prompt_sha256
    : (typeof voice.origin?.audio_sha256 === 'string' && voice.origin.audio_sha256
      ? voice.origin.audio_sha256
      : null);
  const le = normalizeSnapshotLocalEngine(localEngine);
  if (isBuiltinProvider(le)) {
    promptText = rawPrompt;
  } else {
    promptText = rawPrompt.trim();
    const requestLang = typeof requestParams?.prompt_lang === 'string'
      ? requestParams.prompt_lang.trim()
      : '';
    const voiceLang = typeof voice.prompt_lang === 'string' ? voice.prompt_lang : '';
    if (providerUsesPromptLang(le)) {
      const normalized = providerNormalizePromptLang(le, requestLang || voiceLang);
      promptLang = normalized || promptLang || 'auto';
    } else {
      promptLang = 'auto';
    }
  }
  return { voiceId: id, voiceName: name, promptSha256, promptText, duration, promptLang };
}

export function cloudVoiceIdFromParams(engine: CloudEngineId, params: Record<string, unknown>): string {
  const raw = engine === 'volc'
    ? params.voiceId
    : engine === 'ali' ? params.voice : params.voiceId;
  return typeof raw === 'string' ? raw.trim().slice(0, 256) : '';
}

function sanitizeCloudParams(engine: CloudEngineId, raw: unknown): Record<string, unknown> {
  if (engine === 'volc') return sanitizeVolcParams(raw) as unknown as Record<string, unknown>;
  if (engine === 'ali') return sanitizeAliParams(raw) as unknown as Record<string, unknown>;
  return sanitizeMinimaxParams(raw) as unknown as Record<string, unknown>;
}

const VOLC_MODEL_ID = 'doubao-seed-tts-3.0';

function sampleRateOf(engine: CloudEngineId, params: Record<string, unknown>, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.round(override);
  }
  const raw = finiteNumber(params.sampleRate);
  if (raw !== undefined && raw > 0) return Math.round(raw);
  if (engine === 'volc') return 24000;
  if (engine === 'ali') return ALI_DEFAULTS.sampleRate;
  return MINIMAX_DEFAULTS.sampleRate;
}

export function cloudInfoFor(
  engine: CloudEngineId,
  params: Record<string, unknown>,
  sampleRateOverride?: number,
): SnapshotCloud {
  const p = isRecord(params) ? params : {};
  const modelId = engine === 'volc'
    ? VOLC_MODEL_ID
    : engine === 'ali'
      ? (typeof p.model === 'string' && p.model ? p.model.slice(0, 120) : ALI_DEFAULTS.model)
      : (typeof p.model === 'string' && p.model ? p.model.slice(0, 120) : MINIMAX_DEFAULTS.model);
  const requestMode = engine === 'volc'
    ? 'http-jsonl'
    : engine === 'ali' ? 'websocket' : 'http-stream';
  return {
    provider: engine,
    modelId,
    requestMode,
    outputFormat: 'pcm_s16le',
    sampleRate: sampleRateOf(engine, p, sampleRateOverride),
  };
}

const LOCAL_RESERVED_TTS = new Set(['voice_id', 'text', 'seed', 'fixed_sentence_seed', 'stream', 'timestamps', 'engine']);
const LOCAL_RESERVED_VC = new Set(['source_id', 'voice_id', 'seed', 'stream']);

function sanitizeLocalTtsParams(raw: unknown): Record<string, unknown> {
  const rec = sanitizeRecord(raw);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (!LOCAL_RESERVED_TTS.has(key)) out[key] = value;
  }
  return out;
}

function sanitizeLocalVcParams(raw: unknown): Record<string, unknown> {
  const rec = sanitizeRecord(raw);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (!LOCAL_RESERVED_VC.has(key)) out[key] = value;
  }
  return out;
}

function normalizeExpression(
  raw: { chips: string[]; customInstruct: string },
): { chips: string[]; customInstruct: string } {
  const chips: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.chips)) {
    for (const item of raw.chips) {
      if (typeof item !== 'string') continue;
      const label = item.trim().slice(0, 80);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      chips.push(label);
      if (chips.length >= 60) break;
    }
  }
  return {
    chips,
    customInstruct: typeof raw.customInstruct === 'string' ? raw.customInstruct.slice(0, 4096) : '',
  };
}

function normalizeWeights(raw: unknown): SnapshotWeights | undefined {
  if (!isRecord(raw)) return undefined;
  const out: SnapshotWeights = {};
  if (raw.kind === 'base' || raw.kind === 'trained' || raw.kind === 'partial' || raw.kind === 'custom') {
    out.kind = raw.kind;
  }
  if (typeof raw.assetId === 'string' && raw.assetId.trim()) out.assetId = raw.assetId.trim().slice(0, 512);
  if (typeof raw.name === 'string' && raw.name.trim()) out.name = raw.name.trim().slice(0, 512);
  if (typeof raw.gpt === 'string' && raw.gpt.trim()) out.gpt = raw.gpt.trim().slice(0, 1024);
  if (typeof raw.sovits === 'string' && raw.sovits.trim()) out.sovits = raw.sovits.trim().slice(0, 1024);
  if (typeof raw.lora === 'string' && raw.lora.trim()) out.lora = raw.lora.trim().slice(0, 1024);
  const hasFile = !!(out.gpt || out.sovits || out.lora);
  if (!out.kind && !out.assetId && !out.name && !hasFile) return undefined;
  // The stock base weights have nothing to compare; keep custom/partial/trained
  // labels even when only an asset id/name is available.
  if ((!out.kind || out.kind === 'base') && !out.assetId && !out.name && !hasFile) return undefined;
  return out;
}

function normalizeVc(raw: SnapshotVc): SnapshotVc | undefined {
  const out: SnapshotVc = {};
  if (typeof raw.sourceName === 'string' && raw.sourceName) out.sourceName = raw.sourceName.slice(0, 600);
  const segments = finiteNumber(raw.segments);
  if (segments !== undefined && segments >= 0) out.segments = Math.floor(segments);
  if (typeof raw.sourceHash === 'string' && raw.sourceHash) out.sourceHash = raw.sourceHash.slice(0, 128);
  return Object.keys(out).length ? out : undefined;
}

function buildTextSnapshot(
  engine: TtsEngineId,
  localEngine: LocalEngineId,
  kind: 'tts' | 'vc',
  text: string,
  params: Record<string, unknown>,
  ignoredOverride?: string[] | null,
): SnapshotText {
  if (kind === 'vc') {
    return { originalHash: hashText(''), normalizedHash: hashText(''), ignoredTags: [] };
  }
  const raw = typeof text === 'string' ? text : '';
  if (engine === 'local') {
    if (isBuiltinProvider(localEngine)) {
      return { originalHash: hashText(raw), normalizedHash: hashText(raw), ignoredTags: [] };
    }
    const stripped = sanitizeForEngine(raw, 'local', { localEngine });
    return {
      originalHash: hashText(raw),
      normalizedHash: hashText(stripped.text.trim()),
      ignoredTags: stripped.ignored.slice(0, 50),
    };
  }
  const ssml = params.ssml === true;
  const stripped = sanitizeForEngine(raw, engine, {
    volcClosedSet: engine === 'volc' && params.fidelityBoost === true,
    ssml,
    inlineTags: engine === 'volc' ? params.inlineTags !== false : undefined,
  });
  const normalized = engine === 'volc' && ssml ? stripped.text.trim() : stripped.text;
  const ignored = Array.isArray(ignoredOverride)
    ? ignoredOverride.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, 50)
    : stripped.ignored.slice(0, 50);
  return {
    originalHash: hashText(raw),
    normalizedHash: hashText(normalized),
    ignoredTags: ignored,
  };
}

export interface SnapshotInput {
  kind: 'tts' | 'vc';
  engine: TtsEngineId;
  localEngine?: LocalEngineId;
  text: string;
  voice?: Voice | null;
  voiceId?: string;
  params: Record<string, unknown>;
  providerParams?: Record<string, unknown>;
  expression?: { chips: string[]; customInstruct: string } | null;
  seed: number | null;
  fixedSentenceSeed: boolean | null;
  ignoredTags?: string[] | null;
  cloud?: { sampleRate?: number } | null;
  vc?: SnapshotVc | null;
  variant?: string;
  model?: string;
  weights?: SnapshotWeights | null;
  appVersion?: string;
  adapterVersion?: string;
  generatedAt?: number;
}

export function buildGenerationSnapshot(input: SnapshotInput): GenerationSnapshot {
  const engine = input.engine;
  const isCloud = engine !== 'local';
  const localEngine = isCloud ? undefined : normalizeSnapshotLocalEngine(input.localEngine);
  const kind: 'tts' | 'vc' = input.kind === 'vc' ? 'vc' : 'tts';
  const cloudParams = isCloud ? sanitizeCloudParams(engine as CloudEngineId, input.params) : undefined;
  const params = isCloud
    ? cloudParams as Record<string, unknown>
    : kind === 'vc'
      ? sanitizeLocalVcParams(input.params)
      : sanitizeLocalTtsParams(input.params);
  const voice = !isCloud ? (input.voice || null) : null;
  const reference = !isCloud && localEngine ? buildReferenceSnapshot(localEngine, voice, params) : null;
  const cloud = isCloud
    ? cloudInfoFor(engine as CloudEngineId, params, input.cloud?.sampleRate)
    : undefined;
  const voiceId = isCloud
    ? cloudVoiceIdFromParams(engine as CloudEngineId, params)
    : shortStr(voice?.id || input.voiceId || '', 256);
  const seed = finiteNumber(input.seed);
  const fixedSentenceSeed = typeof input.fixedSentenceSeed === 'boolean' ? input.fixedSentenceSeed : null;
  const text = buildTextSnapshot(
    engine,
    localEngine || DEFAULT_LOCAL_PROVIDER_ID,
    kind,
    input.text,
    params,
    input.ignoredTags,
  );
  const expression = !isCloud && kind === 'tts' && localEngine && isBuiltinProvider(localEngine) && input.expression
    ? normalizeExpression(input.expression)
    : undefined;
  const providerParams = !isCloud && kind === 'tts' && localEngine && !isBuiltinProvider(localEngine) && input.providerParams
    ? sanitizeRecord(sanitizeProviderParams(localEngine, input.providerParams))
    : undefined;
  const weights = !isCloud ? normalizeWeights(input.weights) : undefined;
  const vc = input.vc && isRecord(input.vc) ? normalizeVc(input.vc as SnapshotVc) : undefined;
  const variant = typeof input.variant === 'string' && input.variant.trim()
    ? input.variant.trim().slice(0, 120)
    : undefined;
  const model = typeof input.model === 'string' && input.model.trim()
    ? input.model.trim().slice(0, 240)
    : undefined;
  const appVersion = typeof input.appVersion === 'string' && input.appVersion
    ? input.appVersion.slice(0, 64)
    : defaultAppVersion();
  const adapterVersion = typeof input.adapterVersion === 'string' && input.adapterVersion
    ? input.adapterVersion.slice(0, 160)
    : adapterVersionFor(engine, localEngine);
  const generatedAt = finiteNumber(input.generatedAt) !== undefined
    ? Math.trunc(input.generatedAt as number)
    : Date.now();
  return {
    version: SNAPSHOT_VERSION,
    kind,
    engine,
    ...(localEngine ? { localEngine } : {}),
    ...(variant ? { variant } : {}),
    ...(model ? { model } : {}),
    ...(weights ? { weights } : {}),
    voiceId,
    reference,
    params: sanitizeRecord(params),
    ...(providerParams ? { providerParams } : {}),
    seed: seed !== undefined ? Math.trunc(seed) : null,
    fixedSentenceSeed,
    text,
    ...(expression ? { expression } : {}),
    ...(cloud ? { cloud } : {}),
    ...(vc ? { vc } : {}),
    appVersion,
    adapterVersion,
    generatedAt,
  };
}

function parseExpression(raw: unknown): { chips: string[]; customInstruct: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const chips: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.chips)) {
    for (const item of raw.chips) {
      if (typeof item !== 'string') continue;
      const label = item.slice(0, 80);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      chips.push(label);
      if (chips.length >= 60) break;
    }
  }
  return {
    chips,
    customInstruct: shortStr(raw.customInstruct, 4096),
  };
}

function parseWeights(raw: unknown): SnapshotWeights | undefined {
  return normalizeWeights(raw);
}

function parseVc(raw: unknown): SnapshotVc | undefined {
  return isRecord(raw) ? normalizeVc(raw as SnapshotVc) : undefined;
}

function parseReference(raw: unknown): SnapshotReference | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const voiceId = shortStr(raw.voiceId, 256);
  if (!voiceId) return undefined;
  const voiceName = shortStr(raw.voiceName, 256) || voiceId;
  const promptText = clipString(typeof raw.promptText === 'string' ? raw.promptText : '');
  const duration = finiteNumber(raw.duration);
  return {
    voiceId,
    voiceName,
    promptSha256: typeof raw.promptSha256 === 'string' && raw.promptSha256
      ? raw.promptSha256.slice(0, 128)
      : null,
    promptText,
    duration: duration !== undefined && duration >= 0 ? duration : 0,
    promptLang: typeof raw.promptLang === 'string' && raw.promptLang
      ? raw.promptLang.slice(0, 32)
      : 'auto',
  };
}

function parseText(raw: unknown): SnapshotText | null {
  if (!isRecord(raw)) return null;
  const originalHash = shortStr(raw.originalHash, 128);
  const normalizedHash = shortStr(raw.normalizedHash, 128);
  if (!originalHash || !normalizedHash) return null;
  const ignoredTags = Array.isArray(raw.ignoredTags)
    ? raw.ignoredTags
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.slice(0, 80))
      .slice(0, 50)
    : [];
  return { originalHash, normalizedHash, ignoredTags };
}

function parseCloud(raw: unknown, engine: CloudEngineId): SnapshotCloud | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.provider !== engine) return undefined;
  if (raw.requestMode !== 'http-jsonl' && raw.requestMode !== 'websocket' && raw.requestMode !== 'http-stream') {
    return undefined;
  }
  if (raw.outputFormat !== 'pcm_s16le') return undefined;
  const modelId = shortStr(raw.modelId, 120);
  const sampleRate = finiteNumber(raw.sampleRate);
  if (!modelId || sampleRate === undefined || sampleRate < 1000 || sampleRate > 384000) return undefined;
  return {
    provider: engine,
    modelId,
    requestMode: raw.requestMode,
    outputFormat: 'pcm_s16le',
    sampleRate: Math.round(sampleRate),
  };
}

function parseSnapshotV1(raw: Record<string, unknown>): GenerationSnapshot | null {
  if (raw.kind !== 'tts' && raw.kind !== 'vc') return null;
  const kind: 'tts' | 'vc' = raw.kind;
  const engine = parseEngineId(raw.engine);
  if (!engine) return null;
  const isLocal = engine === 'local';
  if (!isRecord(raw.params)) return null;
  const params = isLocal
    ? sanitizeRecord(raw.params)
    : sanitizeCloudParams(engine as CloudEngineId, raw.params);
  const voiceId = shortStr(raw.voiceId, 256);
  if (typeof raw.voiceId !== 'string') return null;
  if (!('reference' in raw)) return null;
  const reference = parseReference(raw.reference);
  if (reference === undefined) return null;
  const text = parseText(raw.text);
  if (!text) return null;
  if (raw.seed !== null && !(typeof raw.seed === 'number' && Number.isFinite(raw.seed))) return null;
  const seed = raw.seed === null ? null : Math.trunc(raw.seed as number);
  if (raw.fixedSentenceSeed !== null && typeof raw.fixedSentenceSeed !== 'boolean') return null;
  const fixedSentenceSeed = raw.fixedSentenceSeed === null ? null : raw.fixedSentenceSeed;
  if (typeof raw.appVersion !== 'string' || typeof raw.adapterVersion !== 'string') return null;
  if (typeof raw.generatedAt !== 'number' || !Number.isFinite(raw.generatedAt)) return null;
  const localEngine = isLocal
    ? (raw.localEngine === undefined
      ? DEFAULT_LOCAL_PROVIDER_ID
      : isLocalEngineId(raw.localEngine) ? raw.localEngine : null)
    : undefined;
  if (isLocal && !localEngine) return null;
  let cloud: SnapshotCloud | undefined;
  if (!isLocal) {
    cloud = parseCloud(raw.cloud, engine as CloudEngineId);
    if (!cloud) return null;
  }
  let expression: { chips: string[]; customInstruct: string } | undefined;
  if (raw.expression !== undefined) {
    expression = parseExpression(raw.expression);
    if (!expression) return null;
  }
  let providerParams: Record<string, unknown> | undefined;
  if (raw.providerParams !== undefined) {
    if (!isRecord(raw.providerParams)) return null;
    providerParams = sanitizeRecord(raw.providerParams);
  }
  const weights = raw.weights === undefined ? undefined : parseWeights(raw.weights);
  const vc = raw.vc === undefined ? undefined : parseVc(raw.vc);
  const variant = typeof raw.variant === 'string' && raw.variant.trim()
    ? raw.variant.trim().slice(0, 120)
    : undefined;
  const model = typeof raw.model === 'string' && raw.model.trim()
    ? raw.model.trim().slice(0, 240)
    : undefined;
  if (!isLocal) {
    return {
      version: SNAPSHOT_VERSION,
      kind,
      engine,
      ...(variant ? { variant } : {}),
      ...(model ? { model } : {}),
      voiceId,
      reference,
      params,
      ...(providerParams ? { providerParams } : {}),
      seed,
      fixedSentenceSeed,
      text,
      ...(expression ? { expression } : {}),
      cloud,
      ...(vc ? { vc } : {}),
      appVersion: raw.appVersion.slice(0, 64),
      adapterVersion: raw.adapterVersion.slice(0, 160),
      generatedAt: Math.trunc(raw.generatedAt),
    };
  }
  return {
    version: SNAPSHOT_VERSION,
    kind,
    engine,
    localEngine: localEngine || DEFAULT_LOCAL_PROVIDER_ID,
    ...(variant ? { variant } : {}),
    ...(model ? { model } : {}),
    ...(weights ? { weights } : {}),
    voiceId,
    reference,
    params,
    ...(providerParams ? { providerParams } : {}),
    seed,
    fixedSentenceSeed,
    text,
    ...(expression ? { expression } : {}),
    ...(vc ? { vc } : {}),
    appVersion: raw.appVersion.slice(0, 64),
    adapterVersion: raw.adapterVersion.slice(0, 160),
    generatedAt: Math.trunc(raw.generatedAt),
  };
}

function migrateSnapshotV0(raw: Record<string, unknown>): GenerationSnapshot | null {
  const kind: 'tts' | 'vc' = raw.kind === 'vc' ? 'vc' : 'tts';
  const parsedEngine = parseEngineId(raw.engine);
  const engine: TtsEngineId = parsedEngine || 'local';
  const isLocal = engine === 'local';
  const localEngine = isLocal
    ? (raw.localEngine === undefined ? DEFAULT_LOCAL_PROVIDER_ID : normalizeSnapshotLocalEngine(raw.localEngine))
    : undefined;
  const paramsRaw = isRecord(raw.params) ? raw.params : {};
  const params = isLocal
    ? (kind === 'vc' ? sanitizeLocalVcParams(paramsRaw) : sanitizeLocalTtsParams(paramsRaw))
    : sanitizeCloudParams(engine as CloudEngineId, paramsRaw);
  const referenceRaw = 'reference' in raw ? parseReference(raw.reference) : null;
  const reference = referenceRaw === undefined ? null : referenceRaw;
  const textParsed = parseText(raw.text);
  const text: SnapshotText = textParsed || (
    typeof raw.text === 'string'
      ? { originalHash: hashText(raw.text), normalizedHash: hashText(raw.text), ignoredTags: [] }
      : { originalHash: '', normalizedHash: '', ignoredTags: [] }
  );
  let cloud: SnapshotCloud | undefined;
  if (!isLocal) {
    cloud = parseCloud(raw.cloud, engine as CloudEngineId)
      || cloudInfoFor(engine as CloudEngineId, params);
  }
  const seedValue = finiteNumber(raw.seed);
  const seed = seedValue !== undefined ? Math.trunc(seedValue) : null;
  const fixedSentenceSeed = typeof raw.fixedSentenceSeed === 'boolean' ? raw.fixedSentenceSeed : null;
  const appVersion = shortStr(raw.appVersion, 64);
  const adapterVersion = typeof raw.adapterVersion === 'string' && raw.adapterVersion
    ? raw.adapterVersion.slice(0, 160)
    : adapterVersionFor(engine, localEngine);
  const generatedAt = finiteNumber(raw.generatedAt) !== undefined
    ? Math.trunc(raw.generatedAt as number)
    : 0;
  const voiceIdRaw = shortStr(raw.voiceId, 256);
  const voiceId = voiceIdRaw
    || (reference ? reference.voiceId : '')
    || (!isLocal ? cloudVoiceIdFromParams(engine as CloudEngineId, params) : '');
  const expression = raw.expression === undefined ? undefined : parseExpression(raw.expression);
  const providerParams = raw.providerParams !== undefined && isRecord(raw.providerParams)
    ? sanitizeRecord(raw.providerParams)
    : undefined;
  const weights = parseWeights(raw.weights);
  const vc = parseVc(raw.vc);
  const variant = typeof raw.variant === 'string' && raw.variant.trim()
    ? raw.variant.trim().slice(0, 120)
    : undefined;
  const model = typeof raw.model === 'string' && raw.model.trim()
    ? raw.model.trim().slice(0, 240)
    : undefined;
  return {
    version: SNAPSHOT_VERSION,
    kind,
    engine,
    ...(localEngine ? { localEngine } : {}),
    ...(variant ? { variant } : {}),
    ...(model ? { model } : {}),
    ...(weights ? { weights } : {}),
    voiceId,
    reference: isLocal ? reference : null,
    params,
    ...(providerParams ? { providerParams } : {}),
    seed,
    fixedSentenceSeed,
    text,
    ...(expression ? { expression } : {}),
    ...(cloud ? { cloud } : {}),
    ...(vc ? { vc } : {}),
    appVersion,
    adapterVersion,
    generatedAt,
  };
}

/** Parse a stored snapshot as untrusted input. Returns null for malformed or
 *  future-version records; v0 records are migrated into the current shape. */
export function parseGenerationSnapshot(raw: unknown): GenerationSnapshot | null {
  if (!isRecord(raw)) return null;
  const versionRaw = raw.version;
  if (versionRaw !== undefined && (typeof versionRaw !== 'number' || !Number.isFinite(versionRaw))) {
    return null;
  }
  const version = versionRaw === undefined ? 0 : Math.trunc(versionRaw);
  if (version < 0 || version > SNAPSHOT_VERSION) return null;
  if (version < 1) return migrateSnapshotV0(raw);
  return parseSnapshotV1(raw);
}

// ---------------------------------------------------------------- diffing

export interface SnapshotDiff {
  key: string;
  title: string;
  from: string;
  to: string;
}

const KIND_LABELS: Record<'tts' | 'vc', string> = { tts: '语音合成', vc: '语音转换' };

const PARAM_LABELS: Record<string, string> = {
  speed: '语速',
  top_k: 'Top-K',
  flow_steps: '采样步数',
  max_ratio: '最大倍率',
  min_ratio: '最小倍率',
  sent_min_len: '最小句长',
  sentence_pause: '句间停顿',
  text_frontend: '文本归一化',
  lang: '语种',
  prompt_lang: '参考语种',
  instruct: '语气指令',
  duration_factor: '时长系数',
  emo_alpha: '情感强度',
  emo_vector: '情感向量',
  emo_text: '情感文本',
  emo_text_switch: '情感文本开关',
  emo_audio_prompt: '情感参考音频',
  max_text_tokens_per_segment: '分段字数',
  interval_silence: '句间停顿',
  mode: '合成模式',
  style: '风格描述',
  cfg_value: 'CFG 系数',
  inference_timesteps: '推理步数',
  normalize: '文本规范化',
  retry_badcase: '异常片段重试',
  text_split_method: '切分策略',
  fragment_interval: '片段间隔',
  aux_ref_audio_paths: '附加参考音频',
  sample_steps: '采样步数',
  cfg_rate: 'CFG 系数',
  top_p: 'Top-P',
  temperature: '温度',
  repetition_penalty: '重复惩罚',
  rate: '语速',
  pitch: '音调',
  volume: '音量',
  instruction: '指令',
  instructions: '指令',
  languageCode: '语种',
  languageHint: '语言提示',
  languageBoost: '语言增强',
  emotion: '情感',
  ssml: 'SSML',
  markdownFilter: 'Markdown 过滤',
  pronunciation: '发音词典',
  replace: '替换规则',
  fidelityBoost: '质量优先',
  dialectBoost: '方言增强',
  similarityBoost: '相似度增强',
  textNormalization: '文本规范化',
  inlineTags: '行内标记',
  silenceMs: '句末静音',
  sessionId: '会话 ID',
  watermark: '水印',
  model: '模型',
  sampleRate: '采样率',
};

function stableString(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map((item) => stableString(item)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort().filter((key) => rec[key] !== undefined);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableString(rec[key])}`).join(',')}}`;
}

function displayValue(value: unknown): string {
  if (value === undefined) return '缺失';
  if (value === null) return '默认';
  if (typeof value === 'boolean') return value ? '开' : '关';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
  }
  if (typeof value === 'string') return value === '' ? '空' : value;
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : '无';
  return JSON.stringify(value);
}

function engineLabel(snap: GenerationSnapshot): string {
  if (snap.engine === 'local') {
    return `本地 · ${providerName(snap.localEngine || DEFAULT_LOCAL_PROVIDER_ID)}`;
  }
  return cloudEngineName(snap.engine as CloudEngineId);
}

function variantLabel(snap: GenerationSnapshot): string {
  const variant = snap.variant || '';
  if (!variant) return '默认';
  if (snap.engine === 'local') {
    const le = snap.localEngine || DEFAULT_LOCAL_PROVIDER_ID;
    if (isBuiltinProvider(le)) {
      const known: Record<string, string> = {
        torch: 'PyTorch',
        'ov-igpu': 'OpenVINO iGPU',
        'ov-npu': 'OpenVINO NPU',
        'ov-cpu': 'OpenVINO CPU',
      };
      return known[variant] || variant;
    }
    if (providerVariantIds(le).includes(variant)) return providerVariantLabel(le, variant);
  }
  return variant;
}

function weightsKey(weights: SnapshotWeights | undefined): string {
  const normalized = normalizeWeights(weights);
  return normalized ? stableString(normalized) : '';
}

function formatWeights(weights: SnapshotWeights | undefined): string {
  const normalized = normalizeWeights(weights);
  if (!normalized) return '原始权重';
  const kind = normalized.kind || 'base';
  const kindLabel = kind === 'trained'
    ? '训练权重'
    : kind === 'partial'
      ? '部分权重'
      : kind === 'custom' ? '自定义权重' : '原始权重';
  const parts: string[] = [kindLabel];
  if (normalized.name) parts.push(normalized.name);
  else if (normalized.assetId) parts.push(normalized.assetId);
  const files: string[] = [];
  if (normalized.gpt) files.push(`GPT ${normalized.gpt}`);
  if (normalized.sovits) files.push(`SoVITS ${normalized.sovits}`);
  if (normalized.lora) files.push(`LoRA ${normalized.lora}`);
  if (files.length) parts.push(files.join(' / '));
  return parts.join(' · ');
}

function voiceIdentity(snap: GenerationSnapshot): string {
  if (snap.engine === 'local') {
    return snap.reference?.voiceId || snap.voiceId || '';
  }
  return snap.voiceId || '';
}

function voiceDisplay(snap: GenerationSnapshot): string {
  if (snap.engine === 'local') {
    if (snap.reference) {
      const name = snap.reference.voiceName || snap.reference.voiceId;
      return name === snap.reference.voiceId ? name : `${name}（${snap.reference.voiceId}）`;
    }
    return snap.voiceId || '无参考音色';
  }
  const engine = snap.engine as CloudEngineId;
  const id = snap.voiceId;
  if (!id) return '未选择';
  const name = cloudVoiceName(engine, id);
  return name === id ? id : `${name}（${id}）`;
}

function cloudSummary(cloud: SnapshotCloud | undefined): string {
  if (!cloud) return '缺失';
  return `${cloud.modelId} · ${cloud.requestMode} · ${cloud.sampleRate} Hz`;
}

function paramLabel(engine: TtsEngineId, localEngine: string | undefined, key: string): string {
  if (engine === 'local') {
    const p = providerById(localEngine || DEFAULT_LOCAL_PROVIDER_ID);
    const field = (p?.param_schema || []).find((f) => f.apiKey === key || f.key === key);
    if (field?.label) return field.label;
  }
  return PARAM_LABELS[key] || key;
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter((x) => typeof x === 'string'))].sort();
}

function sameSet(a: string[], b: string[]): boolean {
  return stableString(uniqueSorted(a)) === stableString(uniqueSorted(b));
}

function paramSkipSet(saved: GenerationSnapshot, current: GenerationSnapshot, expressionChanged: boolean): Set<string> {
  const skip = new Set(['seed', 'fixed_sentence_seed', 'voice_id', 'text', 'stream', 'timestamps', 'engine']);
  if (saved.engine !== 'local') {
    skip.add('seed');
    skip.add(saved.engine === 'ali' ? 'voice' : 'voiceId');
    skip.add('model');
    skip.add('sampleRate');
    return skip;
  }
  if (saved.kind === 'vc') {
    skip.add('source_id');
    return skip;
  }
  const le = saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID;
  if (isBuiltinProvider(le)) {
    if (expressionChanged) skip.add('instruct');
  } else if (saved.reference || current.reference) {
    skip.add('prompt_lang');
  }
  return skip;
}

function diffParams(
  saved: GenerationSnapshot,
  current: GenerationSnapshot,
  expressionChanged: boolean,
  out: SnapshotDiff[],
): void {
  const skip = paramSkipSet(saved, current, expressionChanged);
  const keys = new Set<string>([...Object.keys(saved.params), ...Object.keys(current.params)]);
  const ordered = [...keys].filter((key) => !skip.has(key)).sort();
  const le = saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID;
  for (const key of ordered) {
    const from = saved.params[key];
    const to = current.params[key];
    if (from === undefined && to === undefined) continue;
    if (stableString(from) === stableString(to)) continue;
    out.push({
      key: `param:${key}`,
      title: `参数 · ${paramLabel(saved.engine, le, key)}`,
      from: displayValue(from),
      to: displayValue(to),
    });
  }
}

function diffReference(
  saved: GenerationSnapshot,
  current: GenerationSnapshot,
  out: SnapshotDiff[],
): void {
  const a = saved.reference;
  const b = current.reference;
  if (!a && !b) return;
  const le = saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID;
  if (!a || !b) {
    const describe = (ref: SnapshotReference): string => (
      `${ref.voiceName} · ${shortHash(ref.promptSha256)} · ${ref.duration.toFixed(2)} 秒`
    );
    out.push({
      key: 'reference:presence',
      title: '参考音频',
      from: a ? describe(a) : '不使用参考音频',
      to: b ? describe(b) : '不使用参考音频',
    });
    return;
  }
  const hashA = a.promptSha256 || '';
  const hashB = b.promptSha256 || '';
  if (hashA !== hashB) {
    out.push({
      key: 'reference:sha256',
      title: '参考音频哈希',
      from: shortHash(hashA),
      to: shortHash(hashB),
    });
  }
  if (a.promptText !== b.promptText) {
    out.push({
      key: 'reference:promptText',
      title: '参考文本',
      from: a.promptText || '空',
      to: b.promptText || '空',
    });
  }
  if (Math.abs(a.duration - b.duration) > 0.05) {
    out.push({
      key: 'reference:duration',
      title: '参考音频时长',
      from: `${a.duration.toFixed(2)} 秒`,
      to: `${b.duration.toFixed(2)} 秒`,
    });
  }
  if (a.promptLang !== b.promptLang) {
    out.push({
      key: 'reference:promptLang',
      title: '参考语种',
      from: providerLanguageLabel(le, a.promptLang),
      to: providerLanguageLabel(le, b.promptLang),
    });
  }
}

function diffCloud(
  saved: GenerationSnapshot,
  current: GenerationSnapshot,
  out: SnapshotDiff[],
): void {
  const a = saved.cloud;
  const b = current.cloud;
  if (!a || !b) {
    if (!a && !b) return;
    out.push({
      key: 'cloud:presence',
      title: '云端接口',
      from: cloudSummary(a),
      to: cloudSummary(b),
    });
    return;
  }
  if (a.modelId !== b.modelId) {
    out.push({ key: 'cloud:modelId', title: '云端模型', from: a.modelId, to: b.modelId });
  }
  if (a.requestMode !== b.requestMode) {
    out.push({ key: 'cloud:requestMode', title: '请求模式', from: a.requestMode, to: b.requestMode });
  }
  if (a.outputFormat !== b.outputFormat) {
    out.push({ key: 'cloud:outputFormat', title: '输出格式', from: a.outputFormat, to: b.outputFormat });
  }
  if (a.sampleRate !== b.sampleRate) {
    out.push({
      key: 'cloud:sampleRate',
      title: '采样率',
      from: `${a.sampleRate} Hz`,
      to: `${b.sampleRate} Hz`,
    });
  }
}

function diffVc(saved: GenerationSnapshot, current: GenerationSnapshot, out: SnapshotDiff[]): void {
  if (saved.kind !== 'vc') return;
  const a = saved.vc;
  const b = current.vc;
  const label = (vc: SnapshotVc | undefined): string => {
    if (!vc || (!vc.sourceName && !vc.sourceHash && vc.segments === undefined)) return '未重新载入';
    const name = vc.sourceName || '源语音';
    const hash = vc.sourceHash ? ` · ${shortHash(vc.sourceHash)}` : '';
    return `${name}${hash}`;
  };
  if (!a || !b) {
    if (!a && !b) return;
    out.push({ key: 'vc:source', title: '源语音', from: label(a), to: label(b) });
    return;
  }
  const hasA = !!(a.sourceName || a.sourceHash || a.segments !== undefined);
  const hasB = !!(b.sourceName || b.sourceHash || b.segments !== undefined);
  if (hasA !== hasB) {
    out.push({ key: 'vc:source', title: '源语音', from: label(a), to: label(b) });
    return;
  }
  if ((a.sourceName || '') !== (b.sourceName || '')) {
    out.push({
      key: 'vc:sourceName',
      title: '源语音',
      from: a.sourceName || '缺失',
      to: b.sourceName || '缺失',
    });
  }
  if ((a.sourceHash || '') !== (b.sourceHash || '')) {
    out.push({
      key: 'vc:sourceHash',
      title: '源语音哈希',
      from: a.sourceHash ? shortHash(a.sourceHash) : '缺失',
      to: b.sourceHash ? shortHash(b.sourceHash) : '缺失',
    });
  }
  if (a.segments !== b.segments) {
    out.push({
      key: 'vc:segments',
      title: '分段数量',
      from: a.segments === undefined ? '缺失' : String(a.segments),
      to: b.segments === undefined ? '缺失' : String(b.segments),
    });
  }
}

function diffText(
  saved: GenerationSnapshot,
  current: GenerationSnapshot,
  out: SnapshotDiff[],
): void {
  if (saved.kind !== 'tts') return;
  const a = saved.text;
  const b = current.text;
  if (a.originalHash !== b.originalHash) {
    out.push({
      key: 'text:original',
      title: '文本',
      from: a.originalHash ? shortHash(a.originalHash, 12) : '缺失',
      to: b.originalHash ? shortHash(b.originalHash, 12) : '缺失',
    });
    return;
  }
  if (a.normalizedHash !== b.normalizedHash) {
    out.push({
      key: 'text:normalized',
      title: '归一化文本',
      from: a.normalizedHash ? shortHash(a.normalizedHash, 12) : '缺失',
      to: b.normalizedHash ? shortHash(b.normalizedHash, 12) : '缺失',
    });
  }
  if (!sameSet(a.ignoredTags, b.ignoredTags)) {
    const list = (tags: string[]): string => {
      const sorted = uniqueSorted(tags);
      return sorted.length ? sorted.join(' ') : '无';
    };
    out.push({
      key: 'text:ignoredTags',
      title: '引擎忽略标记',
      from: list(a.ignoredTags),
      to: list(b.ignoredTags),
    });
  }
}

/** Compare a saved snapshot with the state a reproduction would run with. */
export function diffGenerationSnapshots(
  saved: GenerationSnapshot,
  current: GenerationSnapshot,
): SnapshotDiff[] {
  const out: SnapshotDiff[] = [];
  if (saved.kind !== current.kind) {
    out.push({
      key: 'kind',
      title: '类型',
      from: KIND_LABELS[saved.kind],
      to: KIND_LABELS[current.kind],
    });
    return out;
  }
  if (saved.engine !== current.engine) {
    out.push({
      key: 'engine',
      title: '引擎',
      from: engineLabel(saved),
      to: engineLabel(current),
    });
    return out;
  }
  if (saved.engine === 'local' && saved.localEngine !== current.localEngine) {
    out.push({
      key: 'localEngine',
      title: '本地模型',
      from: providerName(saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID),
      to: providerName(current.localEngine || DEFAULT_LOCAL_PROVIDER_ID),
    });
    return out;
  }

  if ((saved.variant || '') !== (current.variant || '')) {
    out.push({
      key: 'variant',
      title: saved.engine === 'local'
        && isBuiltinProvider(saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID)
        ? '推理后端'
        : '模型版本',
      from: variantLabel(saved),
      to: variantLabel(current),
    });
  }
  if ((saved.model || '') !== (current.model || '')) {
    out.push({
      key: 'model',
      title: '模型',
      from: saved.model || '默认',
      to: current.model || '默认',
    });
  }
  if (weightsKey(saved.weights) !== weightsKey(current.weights)) {
    out.push({
      key: 'weights',
      title: '训练权重',
      from: formatWeights(saved.weights),
      to: formatWeights(current.weights),
    });
  }

  const idA = voiceIdentity(saved);
  const idB = voiceIdentity(current);
  if (idA !== idB) {
    out.push({
      key: 'voice',
      title: saved.engine === 'local' ? '声音' : '云端音色',
      from: voiceDisplay(saved),
      to: voiceDisplay(current),
    });
  } else if (saved.engine === 'local' && saved.reference && current.reference
    && saved.reference.voiceName !== current.reference.voiceName) {
    out.push({
      key: 'voice:name',
      title: '声音名称',
      from: saved.reference.voiceName,
      to: current.reference.voiceName,
    });
  }

  if (saved.engine === 'local') diffReference(saved, current, out);
  else diffCloud(saved, current, out);

  const seedLabel = (value: number | null): string => (value === null ? '随机' : String(value));
  if (saved.seed !== current.seed) {
    out.push({
      key: 'seed',
      title: '随机种子',
      from: seedLabel(saved.seed),
      to: seedLabel(current.seed),
    });
  }
  if (saved.fixedSentenceSeed !== current.fixedSentenceSeed) {
    const fixedLabel = (value: boolean | null): string => (
      value === null ? '未知' : value ? '开' : '关'
    );
    out.push({
      key: 'fixedSentenceSeed',
      title: '逐句固定种子',
      from: fixedLabel(saved.fixedSentenceSeed),
      to: fixedLabel(current.fixedSentenceSeed),
    });
  }

  let expressionChanged = false;
  if (saved.engine === 'local' && saved.kind === 'tts'
    && isBuiltinProvider(saved.localEngine || DEFAULT_LOCAL_PROVIDER_ID)
    && saved.expression && current.expression) {
    const chipsA = uniqueSorted(saved.expression.chips);
    const chipsB = uniqueSorted(current.expression.chips);
    if (stableString(chipsA) !== stableString(chipsB)) {
      expressionChanged = true;
      out.push({
        key: 'expression:chips',
        title: '语气标签',
        from: chipsA.length ? chipsA.join('、') : '无',
        to: chipsB.length ? chipsB.join('、') : '无',
      });
    }
    const customA = saved.expression.customInstruct.trim();
    const customB = current.expression.customInstruct.trim();
    if (customA !== customB) {
      expressionChanged = true;
      out.push({
        key: 'expression:customInstruct',
        title: '自定义指令',
        from: customA || '无',
        to: customB || '无',
      });
    }
  }

  diffParams(saved, current, expressionChanged, out);
  diffText(saved, current, out);
  diffVc(saved, current, out);

  if (saved.adapterVersion && current.adapterVersion && saved.adapterVersion !== current.adapterVersion) {
    out.push({
      key: 'adapterVersion',
      title: '引擎适配版本',
      from: saved.adapterVersion,
      to: current.adapterVersion,
    });
  }
  if (saved.appVersion && current.appVersion && saved.appVersion !== current.appVersion) {
    out.push({
      key: 'appVersion',
      title: '应用版本',
      from: saved.appVersion,
      to: current.appVersion,
    });
  }
  return out;
}

// ---------------------------------------------------------------- restore

const BUILTIN_LANGS = new Set(providerLanguageOptions(DEFAULT_LOCAL_PROVIDER_ID).map((o) => o.value));

function clampNum(value: unknown, lo: number, hi: number, step: number): number | undefined {
  const n = finiteNumber(value);
  if (n === undefined) return undefined;
  const clamped = Math.min(hi, Math.max(lo, n));
  const decimals = (String(step).split('.')[1] || '').length;
  const f = 10 ** Math.min(6, decimals);
  return Math.round(clamped * f) / f;
}

/** Global synth knobs needed to rebuild the same local TTS run. */
export function synthParamsFromSnapshot(snap: GenerationSnapshot): Partial<SynthParams> {
  if (snap.engine !== 'local' || snap.kind !== 'tts') return {};
  const le = snap.localEngine || DEFAULT_LOCAL_PROVIDER_ID;
  const p = snap.params;
  const out: Partial<SynthParams> = {};
  if (typeof snap.seed === 'number') out.seed = Math.max(0, Math.floor(snap.seed));
  else if (snap.seed === null) out.seed = null;
  if (typeof snap.fixedSentenceSeed === 'boolean') out.fixedSentenceSeed = snap.fixedSentenceSeed;

  const speed = clampNum(p.speed, 0.5, 2, 0.01);
  if (speed !== undefined) out.speed = speed;
  const sentMinLen = clampNum(p.sent_min_len ?? p.sentMinLen, 4, 80, 1);
  if (sentMinLen !== undefined) out.sentMinLen = Math.round(sentMinLen);
  const sentencePause = clampNum(p.sentence_pause ?? p.sentencePause, 0, 3, 0.01);
  if (sentencePause !== undefined) out.sentencePause = sentencePause;
  const textFrontend = typeof p.text_frontend === 'boolean'
    ? p.text_frontend
    : typeof p.textFrontend === 'boolean' ? p.textFrontend : undefined;
  if (textFrontend !== undefined) out.textFrontend = textFrontend;

  if (isBuiltinProvider(le)) {
    const topK = clampNum(p.top_k ?? p.topK, 1, 100, 1);
    if (topK !== undefined) out.topK = Math.round(topK);
    const flowSteps = clampNum(p.flow_steps ?? p.flowSteps, 2, 40, 1);
    if (flowSteps !== undefined) out.flowSteps = Math.round(flowSteps);
    const maxRatio = clampNum(p.max_ratio ?? p.maxRatio, 2, 60, 0.5);
    if (maxRatio !== undefined) out.maxRatio = maxRatio;
    const minRatio = clampNum(p.min_ratio ?? p.minRatio, 1, 20, 0.5);
    if (minRatio !== undefined) out.minRatio = minRatio;
    const lang = typeof p.lang === 'string' && BUILTIN_LANGS.has(p.lang) ? p.lang : undefined;
    if (lang !== undefined) out.lang = lang;
  }
  return out;
}

/** Local VC knobs (speed, flow steps and the top-level seed). */
export function vcParamsFromSnapshot(snap: GenerationSnapshot): Partial<VcParams> {
  if (snap.kind !== 'vc') return {};
  const out: Partial<VcParams> = {};
  if (snap.engine !== 'local') {
    if (snap.seed === null) out.seed = null;
    else if (typeof snap.seed === 'number') out.seed = Math.max(0, Math.floor(snap.seed));
    return out;
  }
  const p = snap.params;
  const speed = clampNum(p.speed, 0.5, 2, 0.01);
  if (speed !== undefined) out.speed = speed;
  const flowSteps = clampNum(p.flow_steps ?? p.flowSteps, 2, 40, 1);
  if (flowSteps !== undefined) out.flowSteps = Math.round(flowSteps);
  if (snap.seed === null) out.seed = null;
  else if (typeof snap.seed === 'number') out.seed = Math.max(0, Math.floor(snap.seed));
  return out;
}

export interface ReproduceResult {
  ok: boolean;
  reason?: 'no-snapshot' | 'busy';
  exact: boolean;
  diffs: SnapshotDiff[];
}
