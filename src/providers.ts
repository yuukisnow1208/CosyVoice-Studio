import rawManifest from '../shared/providers.json';

export interface LanguageOption {
  value: string;
  label: string;
}

export interface VerificationMetadata {
  version: string;
  checked_at: string;
  method: string;
}

export interface ProviderCapabilities {
  clone?: boolean;
  vc?: boolean;
  instruct?: boolean;
  tone?: boolean;
  inserts?: boolean;
  seed?: boolean;
  ssml?: boolean;
  emotion_vector?: boolean;
  emotion_text?: boolean;
  emotion_audio?: boolean;
  duration_factor?: boolean;
  cross_lingual?: boolean;
  pronunciation_control?: boolean;
  pronunciation_scripts?: string[];
  voice_design?: boolean;
  style_text?: boolean;
  control?: boolean;
  normalize?: boolean;
  retry_badcase?: boolean;
  denoise?: boolean;
  streaming?: boolean;
  long_text?: boolean;
  subtitle?: boolean;
  dual_stream?: boolean;
  experimental_perf?: boolean;
  load_denoiser?: boolean;
  vllm?: boolean;
  vllm_external?: boolean;
  vllm_mode?: boolean;
  lora_weights?: boolean;
  custom_weights?: boolean;
  fine_tune?: boolean;
  params?: string[];
}

export type ProviderCapabilityKey = Exclude<keyof ProviderCapabilities, 'params'>;

export interface LocalVariant {
  id: string;
  label?: string;
  short?: string;
}

export interface ParamField {
  key: string;
  label: string;
  type: 'select' | 'slider' | 'number' | 'emotion_vector' | 'emotion_text' | 'seed' | 'switch' | 'variant' | 'textarea' | 'audio_file' | 'audio_files';
  apiKey?: string;
  switchApiKey?: string;
  switchKey?: string;
  source?: 'synth' | 'provider';
  synthKey?: string;
  default?: any;
  textDefault?: string;
  min?: number;
  max?: number;
  step?: number;
  nullable?: boolean;
  placeholder?: string;
  format?: 'times' | 'fixed2' | 'ms';
  maxLength?: number;
  optionsFrom?: 'language_options' | 'variants';
  options?: { value: string; label: string }[];
  emotions?: { key: string; label: string }[];
  clearLabel?: string;
  disabledByVector?: string;
  disabledByAudio?: string;
  disabledByWarning?: string;
  disabledByField?: string;
  disabledByValues?: string[];
  summary_label?: string;
  experimental?: boolean;
  restartRequired?: boolean;
  costHint?: string;
  vramHint?: string;
}

export interface LocalProvider {
  id: string;
  name: string;
  short: string;
  vendor?: string;
  description?: string;
  license?: string;
  sample_rate: number;
  runtime: 'builtin' | 'worker';
  adapter?: string;
  builtin: boolean;
  worker?: string;
  vocab_dir?: string;
  model_layout?: 'separate' | 'embedded';
  python_label?: string;
  languages: string[];
  language_options?: LanguageOption[];
  variants: LocalVariant[];
  default_variant?: string;
  requires_prompt_text: boolean;
  prompt_min_seconds?: number;
  prompt_max_seconds: number;
  prompt_auto_trim?: boolean;
  capabilities: ProviderCapabilities;
  experimental?: string[];
  dialects?: LanguageOption[];
  verification?: VerificationMetadata;
  param_schema: ParamField[];
  summary_fields?: string[];
  assets: {
    model?: Record<string, any>;
    env?: { gpu?: Record<string, any>; cpu?: Record<string, any> };
    extras?: Record<string, any>[];
  };
}

export interface CloudProvider {
  id: string;
  name: string;
  short: string;
  vendor?: string;
  description?: string;
  capabilities?: ProviderCapabilities;
  experimental?: string[];
  verification?: VerificationMetadata;
}

interface ProvidersManifest {
  schema: number;
  asset_repo?: string;
  cloud: CloudProvider[];
  local: LocalProvider[];
}

export const PROVIDERS_MANIFEST = rawManifest as unknown as ProvidersManifest;
export const LOCAL_PROVIDERS: LocalProvider[] = PROVIDERS_MANIFEST.local || [];
export const CLOUD_PROVIDERS: CloudProvider[] = PROVIDERS_MANIFEST.cloud || [];
export const LOCAL_PROVIDER_IDS: string[] = LOCAL_PROVIDERS.map((p) => p.id);
export const DEFAULT_LOCAL_PROVIDER_ID = 'cosyvoice';

export function providerById(id: string): LocalProvider | undefined {
  return LOCAL_PROVIDERS.find((p) => p.id === id);
}

export function providerName(id: string): string {
  return providerById(id)?.name || id;
}

export function providerShort(id: string): string {
  return providerById(id)?.short || providerName(id);
}

export function isBuiltinProvider(id: string): boolean {
  return !!providerById(id)?.builtin;
}

export function providerCapabilities(id: string): ProviderCapabilities {
  return providerById(id)?.capabilities || {};
}

export function supportsCapability(id: string, cap: ProviderCapabilityKey): boolean {
  return !!providerCapabilities(id)[cap];
}

export function cloudProviderCapabilities(id: string): ProviderCapabilities {
  return CLOUD_PROVIDERS.find((p) => p.id === id)?.capabilities || {};
}

export function supportsCloudCapability(id: string, cap: ProviderCapabilityKey): boolean {
  return !!cloudProviderCapabilities(id)[cap];
}

export function providerParamField(id: string, key: string): ParamField | undefined {
  return providerById(id)?.param_schema?.find((f) => f.key === key);
}

export function providerExperimentalFields(id: string): ParamField[] {
  return (providerById(id)?.param_schema || []).filter((f) => f.experimental === true);
}

export function providerFieldRestartRequired(id: string, key: string): boolean {
  return providerParamField(id, key)?.restartRequired === true;
}

export function providerFieldCostHint(id: string, key: string): string {
  const f = providerParamField(id, key);
  return [f?.costHint, f?.vramHint].filter(Boolean).join(' · ');
}

export function providerExperimentalEnabled(id: string, values: Record<string, any>): boolean {
  return providerExperimentalFields(id).some((f) => {
    const v = values[f.key];
    return f.type === 'switch' ? v === true : (v !== undefined && v !== f.default);
  });
}

export type PronunciationScript = 'pinyin' | 'cmu' | 'kana';

export function providerPronunciationScripts(id: string): PronunciationScript[] {
  const raw = providerCapabilities(id).pronunciation_scripts;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is PronunciationScript => s === 'pinyin' || s === 'cmu' || s === 'kana');
}

export function providerUsesPromptLang(id: string): boolean {
  return Array.isArray(providerCapabilities(id).params)
    && (providerCapabilities(id).params || []).includes('prompt_lang');
}

export function providerNormalizePromptLang(id: string, value: string | undefined): string {
  const lang = String(value || '').trim().toLowerCase();
  if (!providerUsesPromptLang(id)) return 'auto';
  if (!lang) return '';
  return providerLanguageOptions(id).some((o) => o.value === lang) ? lang : 'auto';
}

/** Local models that take the whole text in one worker request and split/pause
 *  internally, so app-level sentence splitting, seam trim/fade and gap events
 *  do not apply. Mirrors SYNTH_PROFILES in server/synth_profiles.py. */
export function isNativeLongText(id: string): boolean {
  return id === 'index25' || id === 'gsv5';
}

/** VoxCPM2 design/basic modes run without a reference clip or saved voice. */
export function isProviderNoRef(id: string, values?: Record<string, any>): boolean {
  if (id !== 'voxcpm') return false;
  const mode = values?.mode ?? providerParamDefaults(id).mode ?? 'clone';
  return mode === 'design' || mode === 'basic';
}

export function providerNoRefLabel(id: string, values?: Record<string, any>): string {
  const mode = values?.mode ?? providerParamDefaults(id).mode ?? 'clone';
  const name = providerName(id);
  return mode === 'design' ? `${name} · 声音设计` : `${name} · 基础 TTS`;
}

export function providerLanguageOptions(id: string): LanguageOption[] {
  const p = providerById(id);
  if (!p) return [{ value: 'auto', label: '自动识别' }];
  if (p.language_options?.length) return p.language_options;
  return (p.languages || ['auto']).map((v) => ({ value: v, label: v }));
}

export function providerDialects(id: string): LanguageOption[] {
  return providerById(id)?.dialects || [];
}

export function providerLanguageLabel(id: string, value: string): string {
  if (value === 'auto') return '自动';
  return providerLanguageOptions(id).find((o) => o.value === value)?.label || value;
}

export function providerPromptMaxSeconds(id: string): number {
  return Number(providerById(id)?.prompt_max_seconds) || 30;
}

export function providerPromptMinSeconds(id: string): number {
  return Number(providerById(id)?.prompt_min_seconds) || 0;
}

export function providerPromptAutoTrim(id: string): boolean {
  return providerById(id)?.prompt_auto_trim === true;
}

export function providerRequiresPromptText(id: string): boolean {
  return providerById(id)?.requires_prompt_text !== false;
}

export function providerVariantIds(id: string): string[] {
  return (providerById(id)?.variants || []).map((v) => v.id);
}

export function providerDefaultVariant(id: string): string {
  const p = providerById(id);
  if (!p) return '';
  return p.default_variant || providerVariantIds(id)[0] || '';
}

export function providerVariantLabel(id: string, variant?: string): string {
  const p = providerById(id);
  const v = p?.variants?.find((x) => x.id === variant) || p?.variants?.[0];
  return v?.label || v?.id || variant || '';
}

export function providerVariantShort(id: string, variant?: string): string {
  const p = providerById(id);
  const v = p?.variants?.find((x) => x.id === variant) || p?.variants?.[0];
  return v?.short || v?.label || v?.id || variant || '';
}

export function fieldOptions(provider: LocalProvider, field: ParamField): { value: string; label: string }[] {
  if (field.options?.length) return field.options;
  if (field.optionsFrom === 'variants') {
    return (provider.variants || []).map((v) => ({ value: v.id, label: v.label || v.id }));
  }
  if (field.optionsFrom === 'language_options') return providerLanguageOptions(provider.id);
  return [];
}

function cloneValue<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => (Array.isArray(x) ? cloneValue(x) : x)) as unknown as T;
  if (v && typeof v === 'object') return { ...(v as Record<string, unknown>) } as T;
  return v;
}

/** Stored parameter defaults for a provider (fields sourced from synthParams are excluded). */
export function providerParamDefaults(id: string): Record<string, any> {
  const p = providerById(id);
  const out: Record<string, any> = {};
  for (const f of p?.param_schema || []) {
    if (f.source === 'synth') continue;
    if (f.type === 'emotion_text') {
      if (f.switchKey) out[f.switchKey] = !!f.default;
      out[f.key] = f.textDefault ?? '';
      continue;
    }
    out[f.key] = cloneValue(f.default);
  }
  return out;
}

function roundTo(v: number, step: number): number {
  const decimals = (String(step).split('.')[1] || '').length;
  const f = 10 ** Math.min(6, decimals);
  return Math.round(v * f) / f;
}

export function sanitizeProviderParams(id: string, raw: unknown): Record<string, any> {
  const p = providerById(id);
  const defaults = providerParamDefaults(id);
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : {};
  if (!p) return { ...defaults };
  const out: Record<string, any> = { ...defaults };
  for (const f of p.param_schema || []) {
    if (f.source === 'synth') continue;
    if (f.type === 'emotion_text') {
      if (f.switchKey) out[f.switchKey] = typeof r[f.switchKey] === 'boolean' ? r[f.switchKey] : !!f.default;
      const text = typeof r[f.key] === 'string' ? r[f.key] : (f.textDefault ?? '');
      out[f.key] = f.maxLength ? text.slice(0, f.maxLength) : text;
      continue;
    }
    const val = r[f.key];
    if (f.type === 'audio_files') {
      const src = Array.isArray(val) ? val : (Array.isArray(f.default) ? f.default : []);
      out[f.key] = src
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
        .slice(0, 5);
      continue;
    }
    if (f.type === 'textarea' || f.type === 'audio_file') {
      const s = typeof val === 'string' ? val : (typeof f.default === 'string' ? f.default : '');
      out[f.key] = f.maxLength ? s.slice(0, f.maxLength) : s;
      continue;
    }
    if (f.type === 'select') {
      const opts = fieldOptions(p, f).map((o) => o.value);
      out[f.key] = typeof val === 'string' && opts.includes(val) ? val : f.default;
    } else if (f.type === 'variant') {
      const opts = providerVariantIds(id);
      out[f.key] = typeof val === 'string' && opts.includes(val) ? val : (f.default || providerDefaultVariant(id));
    } else if (f.type === 'emotion_vector') {
      const length = f.emotions?.length || (Array.isArray(f.default) ? f.default.length : 8);
      const src = Array.isArray(val) && val.length === length ? val : f.default;
      out[f.key] = (src as unknown[]).map((x) => {
        const n = typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
        return Math.round(n * 100) / 100;
      });
    } else if (f.type === 'number') {
      if (f.nullable && (val === null || val === undefined || val === '')) {
        out[f.key] = null;
      } else {
        const lo = f.min ?? -Infinity;
        const hi = f.max ?? Infinity;
        const step = f.step ?? 1;
        const n = typeof val === 'number' && Number.isFinite(val) ? val : Number(f.default ?? lo);
        out[f.key] = roundTo(Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : 0)), step);
      }
    } else if (f.type === 'slider') {
      const lo = f.min ?? 0;
      const hi = f.max ?? 1;
      const step = f.step ?? 0.05;
      const n = typeof val === 'number' && Number.isFinite(val) ? val : Number(f.default ?? lo);
      out[f.key] = roundTo(Math.min(hi, Math.max(lo, n)), step);
    } else if (f.type === 'switch') {
      out[f.key] = typeof val === 'boolean' ? val : !!f.default;
    }
  }
  return out;
}

export function providerParamsDirty(id: string, values: Record<string, any>): boolean {
  return JSON.stringify(values) !== JSON.stringify(providerParamDefaults(id));
}

export function formatParamValue(field: ParamField, value: any, providerId: string, runtimeVariant?: string): string {
  if (field.type === 'variant') {
    return providerVariantLabel(providerId, runtimeVariant || value);
  }
  if (field.type === 'select') {
    const opt = fieldOptions(providerById(providerId)!, field).find((o) => o.value === value);
    return opt?.label || String(value ?? '');
  }
  if (field.type === 'number' || field.type === 'slider') {
    if (value === null || value === undefined) return '模型默认';
    if (field.format === 'times') return `${Number(value).toFixed(2)}×`;
    if (field.format === 'fixed2') return Number(value).toFixed(2);
    if (field.format === 'ms') return `${Math.round(Number(value))} ms`;
    return String(value);
  }
  return String(value ?? '');
}

export function providerSummaryChips(id: string, values: Record<string, any>, runtimeVariant?: string): string[] {
  const p = providerById(id);
  if (!p) return [];
  const chips: string[] = [];
  for (const key of p.summary_fields || []) {
    const f = (p.param_schema || []).find((x) => x.key === key);
    if (!f) continue;
    if (f.type === 'emotion_vector') {
      const vec = Array.isArray(values[f.key]) ? values[f.key] : [];
      if (vec.some((v: number) => v > 0)) {
        chips.push(f.label);
      } else {
        const audioField = (p.param_schema || []).find((x) => x.type === 'audio_file');
        const hasAudio = !!audioField && !!String(values[audioField.key] || '').trim();
        const textField = (p.param_schema || []).find((x) => x.type === 'emotion_text' && x.disabledByVector === f.key);
        const useText = !hasAudio && !!textField && !!values[textField.switchKey || ''] && !!String(values[textField.key] || '').trim();
        chips.push(hasAudio ? (audioField?.label || '情感音频') : useText ? (textField?.label || '情感文本') : '无情感引导');
      }
      continue;
    }
    if (f.type === 'emotion_text' || f.type === 'audio_file' || f.type === 'audio_files' || f.type === 'textarea') continue;
    let textVal: string;
    if (f.type === 'select' && values[f.key] === 'auto') {
      textVal = '自动';
    } else if (f.type === 'number' && (values[f.key] === null || values[f.key] === undefined)) {
      textVal = '默认';
    } else if (f.type === 'variant') {
      textVal = providerVariantLabel(id, runtimeVariant || values[f.key]);
    } else {
      textVal = formatParamValue(f, values[f.key], id, runtimeVariant);
    }
    chips.push(`${f.summary_label || f.label} ${textVal}`);
  }
  return chips;
}

export function buildProviderRequest(
  id: string,
  text: string,
  voice: { id: string; prompt_lang?: string },
  providerParams: Record<string, any>,
  synth: {
    speed: number; seed: number | null; sentMinLen: number; textFrontend: boolean; stream: boolean;
    sentencePause?: number; fixedSentenceSeed?: boolean; timestamps?: boolean;
  },
): Record<string, any> {
  const p = providerById(id);
  const seed = synth.seed ?? Math.floor(Math.random() * 1e8);
  const req: Record<string, any> = {
    voice_id: voice.id,
    text,
    seed,
    fixed_sentence_seed: synth.fixedSentenceSeed ?? true,
    prompt_lang: providerNormalizePromptLang(id, voice.prompt_lang || ''),
    sent_min_len: synth.sentMinLen,
    sentence_pause: synth.sentencePause ?? 0,
    text_frontend: synth.textFrontend,
    stream: synth.stream,
    timestamps: !!synth.timestamps,
    engine: id,
  };
  if (!p) return req;
  const audioField = (p.param_schema || []).find((x) => x.type === 'audio_file');
  const emoAudio = audioField ? String(providerParams[audioField.key] || '').trim() : '';
  const hasAudio = !!emoAudio;
  for (const f of p.param_schema || []) {
    if (f.source === 'synth') {
      if (f.key === 'seed') continue;
      if (!f.apiKey) continue;
      if (f.type === 'switch') {
        req[f.apiKey] = !!synth.textFrontend;
      } else if ((f as ParamField).synthKey === 'speed' || f.key === 'speed') {
        req[f.apiKey] = synth.speed;
      }
      continue;
    }
    if (f.type === 'variant') continue;
    if (f.type === 'emotion_text') {
      const vecKey = f.disabledByVector;
      const vec = vecKey && Array.isArray(providerParams[vecKey]) ? providerParams[vecKey] : [];
      const hasVector = vec.some((v: number) => v > 0);
      const useEmo = !!providerParams[f.switchKey || ''] && !hasVector && !hasAudio && !!String(providerParams[f.key] || '').trim();
      if (f.switchApiKey) req[f.switchApiKey] = useEmo;
      if (f.apiKey) req[f.apiKey] = useEmo ? String(providerParams[f.key]).trim() : '';
      continue;
    }
    if (f.type === 'emotion_vector') {
      const vec = Array.isArray(providerParams[f.key]) ? providerParams[f.key] : [];
      if (!hasAudio && vec.some((v: number) => v > 0) && f.apiKey) req[f.apiKey] = vec;
      continue;
    }
    if (f.type === 'audio_file') {
      if (emoAudio && f.apiKey) req[f.apiKey] = emoAudio;
      continue;
    }
    if (f.type === 'audio_files') {
      const files = Array.isArray(providerParams[f.key])
        ? (providerParams[f.key] as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      if (files.length && f.apiKey) req[f.apiKey] = files;
      continue;
    }
    if (f.type === 'textarea') {
      if (f.disabledByField && (f.disabledByValues || []).includes(String(providerParams[f.disabledByField] ?? ''))) {
        continue;
      }
      const txt = String(providerParams[f.key] || '').trim();
      if (txt && f.apiKey) req[f.apiKey] = txt;
      continue;
    }
    const val = providerParams[f.key];
    if (f.type === 'number' && f.nullable && (val === null || val === undefined || val === '')) continue;
    if (val === undefined) continue;
    if (f.apiKey) req[f.apiKey] = val;
  }
  return req;
}

export function isProviderUsable(id: string, info?: { installed?: boolean; needs_env?: boolean }): boolean {
  if (isBuiltinProvider(id)) return !info || info.installed !== false;
  return !!info && !!info.installed && !info.needs_env;
}

export function providerStateText(id: string, info?: {
  installed?: boolean; needs_env?: boolean; state?: string;
}): string {
  if (isBuiltinProvider(id)) return '';
  if (!info) return '未安装';
  if (!info.installed) return info.needs_env ? '需安装依赖' : '未安装';
  if (info.needs_env) return '需安装依赖';
  if (info.state === 'error') return '启动失败';
  if (info.state === 'loading') return '加载中';
  return '';
}

export function providerModelSizeLabel(id: string): string {
  const p = providerById(id);
  const model = p?.assets?.model;
  if (!model) return '';
  return model.size_label || '';
}

export function providerEnvSizeLabel(id: string, kind: 'gpu' | 'cpu'): string {
  return providerById(id)?.assets?.env?.[kind]?.size_label || '';
}

export function extDeviceResolved(
  device: string | undefined,
  devices: { id: string; available?: boolean }[],
): string {
  const raw = device || 'auto';
  if (raw === 'auto') {
    const firstCuda = devices.find((d) => d.id.startsWith('cuda') && d.available);
    return firstCuda?.id || (devices.some((d) => d.id !== 'auto') ? 'cpu' : 'auto');
  }
  return raw === 'cuda' ? 'cuda:0' : raw;
}

export function titleDeviceText(opts: {
  localExt: boolean;
  extDevice?: string;
  devices: { id: string; label?: string; available?: boolean }[];
  activeDevice?: string;
  inferEngine: string;
}): string {
  const backendLabel = opts.devices.find((d) => d.id.startsWith('cuda'))?.label?.split(' · ')[0] || 'GPU';
  if (opts.localExt) {
    const resolved = extDeviceResolved(opts.extDevice, opts.devices);
    return resolved.startsWith('cuda') ? `${backendLabel} 就绪` : 'CPU 就绪';
  }
  const ovPlan = opts.inferEngine.startsWith('ov') && opts.activeDevice && opts.activeDevice.toLowerCase() !== 'cpu'
    ? opts.activeDevice.replace(/\s*\/\s*/g, ' · ') : '';
  return ovPlan ? `${ovPlan} 就绪`
    : opts.activeDevice === 'cuda' ? `${backendLabel} 就绪` : 'CPU 就绪';
}

export function providerArchiveName(id: string, kind?: 'gpu' | 'cpu' | 'model' | string): string {
  const p = providerById(id);
  if (!p) return '';
  if (kind === 'gpu' || kind === 'cpu') return p.assets?.env?.[kind]?.archive || '';
  if (kind === 'model') return p.assets?.model?.archive || '';
  const extra = (p.assets?.extras || []).find((x) => x.id === kind);
  return extra?.archive || extra?.dir_name || '';
}
