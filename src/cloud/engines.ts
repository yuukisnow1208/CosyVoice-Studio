// Task 7: engine defaults, persisted-parameter sanitizers, the generate gate,
// voice labels and the WAV container.
//
// Pure renderer-side helpers: no store, no DOM beyond Blob (and `window` only
// for the bridge probe), so the test runner can load this module directly.
import type {
  AliModel,
  AliParams,
  CloudConfig,
  CloudEngineId,
  MinimaxEmotion,
  MinimaxParams,
  ReplaceRule,
  TtsEngineId,
  VolcParams,
} from '../types';
import {
  ALI_DEFAULT_VOICE,
  ALI_LANGUAGE_HINTS,
  ALL_ALI_VOICES,
  ALI_MODELS,
  MINIMAX_DEFAULT_VOICE,
  MINIMAX_LANGUAGE_BOOSTS,
  MINIMAX_MODELS,
  MINIMAX_VOICES,
  VOLC_DEFAULT_VOICE,
  VOLC_LANGUAGES,
  VOLC_VOICES,
  voicesForAli,
} from './catalog';
import {
  ALI_SAMPLE_RATES, MINIMAX_SAMPLE_RATES, VOLC_SAMPLE_RATES,
} from '../../electron/cloud/contract';

export const ENGINE_OPTIONS: { id: TtsEngineId; label: string; short: string }[] = [
  { id: 'local', label: '本地 CosyVoice', short: '本地' },
  { id: 'volc', label: '火山豆包 Seed-TTS 3.0', short: '火山' },
  { id: 'ali', label: '阿里云百炼 Qwen-TTS', short: '百炼' },
  { id: 'minimax', label: 'MiniMax Speech', short: 'MiniMax' },
];

export const VOLC_DEFAULTS: VolcParams = {
  voiceId: VOLC_DEFAULT_VOICE,
  languageCode: 'auto',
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

export const MINIMAX_DEFAULTS: MinimaxParams = {
  model: 'speech-02-hd',
  voiceId: MINIMAX_DEFAULT_VOICE,
  sampleRate: 24000,
  speed: 1,
  volume: 10,
  pitch: 0,
  emotion: '',
  languageBoost: 'auto',
};

const ALI_DEFAULT_MODEL: AliModel = 'qwen-audio-3.1-tts-flash';

export const ALI_DEFAULTS: AliParams = {
  model: ALI_DEFAULT_MODEL,
  voice: ALI_DEFAULT_VOICE[ALI_DEFAULT_MODEL],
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

// ---------------------------------------------------------------- sanitizing
// Everything persisted in localStorage is hand-editable, so treat it as
// untrusted: clamp numbers into the contract range, snap sample rates onto the
// engine's list, check enum fields and fall back field by field.

const VOLC_LANG_CODES = new Set(VOLC_LANGUAGES.map((l) => l.code));
const ALI_LANG_CODES = new Set(ALI_LANGUAGE_HINTS.map((l) => l.code));
const ALI_MODEL_SET = new Set<string>(ALI_MODELS.map((m) => m.id));

/** Confirm the model id is one of the supported Ali models; never substitute unknown ids. */
export function isSupportedAliModel(value: unknown): value is AliModel {
  return typeof value === 'string' && ALI_MODEL_SET.has(value);
}

export function assertSupportedAliModel(value: unknown): asserts value is AliModel {
  if (!isSupportedAliModel(value)) {
    throw new Error(`不支持的百炼模型：${typeof value === 'string' && value ? value : '（空）'}`);
  }
}

function str(value: unknown, fallback: string, max = 500): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function num(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(hi, Math.max(lo, value));
}

function int(value: unknown, lo: number, hi: number, fallback: number): number {
  return Math.round(num(value, lo, hi, fallback));
}

/** 23000 -> 24000: pick the first allowed rate at or above the request. */
function snapRate(value: unknown, allowed: readonly number[], fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  for (const rate of allowed) if (value <= rate) return rate;
  return allowed[allowed.length - 1];
}

const RULES_CAP = 100;

function sanitizeRules(value: unknown): ReplaceRule[] {
  if (!Array.isArray(value)) return [];
  const out: ReplaceRule[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.from !== 'string' || typeof r.to !== 'string') continue;
    const from = r.from.trim();
    const to = r.to.trim();
    if (!from || !to) continue;
    out.push({ from: from.slice(0, 200), to: to.slice(0, 200) });
    if (out.length >= RULES_CAP) break;
  }
  return out;
}

export function sanitizeVolcParams(raw: unknown): VolcParams {
  const d = VOLC_DEFAULTS;
  if (!raw || typeof raw !== 'object') return { ...d, pronunciation: [] };
  const r = raw as Record<string, unknown>;
  const languageCode = typeof r.languageCode === 'string' && VOLC_LANG_CODES.has(r.languageCode)
    ? r.languageCode
    : d.languageCode;
  return {
    voiceId: str(r.voiceId, d.voiceId),
    languageCode,
    sampleRate: snapRate(r.sampleRate, VOLC_SAMPLE_RATES, d.sampleRate),
    speed: num(r.speed, 0.5, 2, d.speed),
    volume: num(r.volume, 0.5, 2, d.volume),
    pitch: int(r.pitch, -12, 12, d.pitch),
    instructions: str(r.instructions, d.instructions),
    fidelityBoost: bool(r.fidelityBoost, d.fidelityBoost),
    dialectBoost: bool(r.dialectBoost, d.dialectBoost),
    similarityBoost: bool(r.similarityBoost, d.similarityBoost),
    textNormalization: bool(r.textNormalization, d.textNormalization),
    markdownFilter: bool(r.markdownFilter, d.markdownFilter),
    inlineTags: bool(r.inlineTags, d.inlineTags),
    silenceMs: int(r.silenceMs, 0, 30000, d.silenceMs),
    pronunciation: sanitizeRules(r.pronunciation),
    ssml: bool(r.ssml, d.ssml),
    sessionId: str(r.sessionId, d.sessionId),
    watermark: bool(r.watermark, d.watermark),
  };
}

/** A cloned/designed voice is any id the catalog does not know; keep it. */
function sanitizeAliVoice(raw: unknown, model: AliModel): string {
  if (typeof raw !== 'string' || !raw.trim()) return ALI_DEFAULT_VOICE[model];
  const voice = raw.trim();
  if (voicesForAli(model).some((v) => v.id === voice)) return voice;
  if (ALL_ALI_VOICES.some((v) => v.id === voice)) return ALI_DEFAULT_VOICE[model];
  return voice;
}

export function sanitizeAliParams(raw: unknown): AliParams {
  const d = ALI_DEFAULTS;
  if (!raw || typeof raw !== 'object') {
    return { ...d, voice: ALI_DEFAULT_VOICE[d.model], pronunciation: [], replace: [] };
  }
  const r = raw as Record<string, unknown>;
  if (r.model !== undefined) {
    assertSupportedAliModel(r.model);
  }
  const model: AliModel = isSupportedAliModel(r.model) ? r.model : d.model;
  const seed = r.seed === null
    ? null
    : typeof r.seed === 'number' && Number.isFinite(r.seed)
      ? int(r.seed, 0, 65535, 0)
      : d.seed;
  const languageHint = typeof r.languageHint === 'string' && ALI_LANG_CODES.has(r.languageHint)
    ? r.languageHint
    : d.languageHint;
  return {
    model,
    voice: sanitizeAliVoice(r.voice, model),
    sampleRate: snapRate(r.sampleRate, ALI_SAMPLE_RATES, d.sampleRate),
    rate: num(r.rate, 0.5, 2, d.rate),
    pitch: num(r.pitch, 0.5, 2, d.pitch),
    volume: int(r.volume, 0, 100, d.volume),
    instruction: str(r.instruction, d.instruction),
    seed,
    languageHint,
    ssml: bool(r.ssml, d.ssml),
    markdownFilter: bool(r.markdownFilter, d.markdownFilter),
    pronunciation: sanitizeRules(r.pronunciation),
    replace: sanitizeRules(r.replace),
  };
}

const MINIMAX_MODEL_IDS = new Set<string>(MINIMAX_MODELS.map((m) => m.id));
const MINIMAX_EMOTIONS = new Set<string>(['', 'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm']);
const MINIMAX_LANG_VALUES = new Set<string>(MINIMAX_LANGUAGE_BOOSTS.map((l) => l.value));

export function sanitizeMinimaxParams(raw: unknown): MinimaxParams {
  const d = MINIMAX_DEFAULTS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Record<string, unknown>;
  const model = typeof r.model === 'string' && MINIMAX_MODEL_IDS.has(r.model)
    ? (r.model as MinimaxParams['model'])
    : d.model;
  const emotion = typeof r.emotion === 'string' && MINIMAX_EMOTIONS.has(r.emotion)
    ? (r.emotion as MinimaxEmotion)
    : d.emotion;
  const languageBoost = typeof r.languageBoost === 'string' && MINIMAX_LANG_VALUES.has(r.languageBoost)
    ? r.languageBoost
    : d.languageBoost;
  const voiceId = typeof r.voiceId === 'string' && r.voiceId.trim()
    ? r.voiceId.trim().slice(0, 256)
    : d.voiceId;
  return {
    model,
    voiceId,
    sampleRate: snapRate(r.sampleRate, MINIMAX_SAMPLE_RATES, d.sampleRate),
    speed: num(r.speed, 0.5, 2, d.speed),
    volume: int(r.volume, 0, 10, d.volume),
    pitch: int(r.pitch, -12, 12, d.pitch),
    emotion,
    languageBoost,
  };
}

// ---------------------------------------------------------------- gate / labels

/** Local needs the backend; a cloud engine needs the desktop bridge and a key. */
export function canSynthesize(s: {
  engine: TtsEngineId;
  serverOnline: boolean;
  cloud: CloudConfig | null;
}): boolean {
  if (s.engine === 'local') return s.serverOnline;
  const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
  const provider = s.engine as CloudEngineId;
  return !!bridge && !!s.cloud?.secrets?.[provider]?.set;
}

/** Catalog name for a preset voice; custom ids are their own label. */
export function cloudVoiceName(engine: CloudEngineId, voiceId: string): string {
  const list = engine === 'volc'
    ? VOLC_VOICES
    : engine === 'ali' ? ALL_ALI_VOICES : MINIMAX_VOICES;
  return list.find((v) => v.id === voiceId)?.name ?? voiceId;
}

/** Full / short provider labels used in result rows and history. */
export function cloudEngineName(engine: CloudEngineId): string {
  if (engine === 'volc') return '火山引擎';
  if (engine === 'ali') return '百炼';
  return 'MiniMax';
}

export function cloudEngineShort(engine: CloudEngineId): string {
  if (engine === 'volc') return '火山';
  if (engine === 'ali') return '百炼';
  return 'MiniMax';
}

// ---------------------------------------------------------------- WAV

/** 16-bit little-endian mono PCM in a RIFF/WAVE container at `sampleRate`. */
export function buildWavBlob(chunks: Int16Array[], sampleRate: number): Blob {
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buf);
  const w = (off: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(off + i, text.charCodeAt(i));
  };
  w(0, 'RIFF'); view.setUint32(4, 36 + total * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  w(36, 'data'); view.setUint32(40, total * 2, true);
  let off = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) view.setInt16(off + i * 2, chunk[i], true);
    off += chunk.length * 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}