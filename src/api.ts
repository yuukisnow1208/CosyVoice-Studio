import type { LocalEngineId, LocalEngineInfo, SentenceStamp, Voice } from './types';

let base = 'http://127.0.0.1:51701';
let apiKey = '';
let clientToken = '';

export function setApiKey(key: string): void { apiKey = key; }

function authHeaders(): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

export async function initBase(): Promise<string> {
  if (window.studio) {
    base = await window.studio.serverUrl();
    try {
      clientToken = (await window.studio.app.clientToken()) || '';
    } catch { clientToken = ''; }
  }
  return base;
}

export const baseUrl = () => base;

export interface HealthPayload {
  status: string;
  model: string;
  /** Directory basename of the weights on disk (llm filenames repeat across drops). */
  model_version?: string;
  model_dir?: string;
  /** true when the server started with no weights on disk (first run). */
  model_missing?: boolean;
  model_error?: string;
  loaded: boolean;
  device: string;
  /** Warm-up state reported by the server (model load runs in the background). */
  warmup?: 'idle' | 'loading' | 'ready' | 'error';
  warmup_secs?: number;
  warmup_error?: string;
  sample_rate?: number;
  local_engine?: LocalEngineId;
  local_engines?: Record<string, LocalEngineInfo>;
  local_engine_status?: LocalEngineInfo | null;
}

export async function getHealth(): Promise<HealthPayload> {
  const r = await fetch(`${base}/api/health`, { headers: authHeaders() });
  if (!r.ok) throw new Error('health failed');
  return r.json();
}

export interface ModelEntry {
  id: string;
  label: string;
  file: string;
  size_gb: number;
}

export interface ModelsPayload {
  current: string;
  models: ModelEntry[];
  fixed?: boolean;
  engine?: string;
  ov_installed?: boolean;
}

export async function getModels(): Promise<ModelsPayload> {
  const r = await fetch(`${base}/api/models`, { headers: authHeaders() });
  if (!r.ok) throw new Error('models failed');
  return r.json();
}

export type KeepMode = 'always' | 'idle' | 'on_use';
export type DevicePref = 'auto' | 'cpu' | `cuda:${number}`;

/**
 * Inference engine. `torch` runs the PyTorch modules on the discrete GPU;
 * the `ov-*` ids run the converted OpenVINO graphs and leave that GPU alone.
 */
export type EngineId = 'torch' | 'ov-igpu' | 'ov-npu' | 'ov-cpu';

export interface EngineEntry {
  id: EngineId;
  label: string;
  hint: string;
  available: boolean;
  reason: string;
}

export interface DeviceEntry {
  id: string;
  label: string;
  available: boolean;
  name?: string;
}

export interface SystemInfo {
  os: string;
  cpu: { name: string; cores: number };
  ram_gb: number;
  python: string;
  pytorch: string;
  cuda_runtime: string;
  driver: string;
  onnxruntime: string;
  torch_alloc_gb: number;
  gpus: { index: number; name: string; vram_gb: number; driver: string; vram_used_gb: number; vram_total_gb: number; util_pct: number }[];
}

export async function getSystem(): Promise<SystemInfo> {
  const r = await fetch(`${base}/api/system`, { headers: authHeaders() });
  if (!r.ok) throw new Error('system failed');
  return r.json();
}

export async function getSettings(): Promise<{
  keep_mode: KeepMode; idle_minutes: number; resident: string;
  device: DevicePref; active_device: string; devices: DeviceEntry[];
  auto_load: boolean; last_transport?: TransportEngineId; model_loaded: boolean;
  engine: EngineId; engines: EngineEntry[];
  ov_devices: { id: string; name: string }[];
  ov_model_dir: string;
  torch_fp16: boolean;
  local_engine?: LocalEngineId;
  local_engines?: Record<string, LocalEngineInfo>;
  engine_label?: string;
  engine_device?: string;
  engine_is_ov?: boolean;
  supports_weights_switch?: boolean;
  supports_offload?: boolean;
  supports_seed?: boolean;
}> {
  const r = await fetch(`${base}/api/settings`, { headers: authHeaders() });
  if (!r.ok) throw new Error('settings failed');
  return r.json();
}

export async function getEngines(): Promise<{ current: LocalEngineId; engines: LocalEngineInfo[] }> {
  const r = await fetch(`${base}/api/engines`, { headers: authHeaders() });
  if (!r.ok) throw new Error('engines failed');
  return r.json();
}

export interface VllmCompatInfo {
  installed: boolean;
  version: string;
  compatible: boolean;
  available: boolean;
  reason: string;
}

export interface DiagGpu {
  index: number;
  name: string;
  vram_gb: number;
  driver: string;
  vram_used_gb: number;
  vram_total_gb: number;
  util_pct: number;
}

export interface DiagWarmup {
  state: string;
  t0: number;
  secs: number;
  error: string;
}

export interface DiagEngineStatus {
  id?: string;
  name?: string;
  state?: string;
  variant?: string;
  error?: string;
  installed?: boolean;
  needs_env?: boolean;
  [key: string]: unknown;
}

export interface DiagWorker {
  id?: string;
  name?: string;
  builtin?: boolean;
  state?: string;
  error?: string;
  probe?: Record<string, unknown>;
  fallbacks?: string[];
  last_fallbacks?: string[];
  active_options?: Record<string, unknown>;
  requested_options?: Record<string, unknown>;
  vllm?: VllmCompatInfo;
  load_denoiser?: boolean;
  inference_mode?: string;
  log?: string;
  [key: string]: unknown;
}

export interface DiagRecentTask {
  ts: number;
  engine: string;
  text_len: number;
  duration: number | null;
  total_ms: number | null;
  rtf: number | null;
  ok: boolean;
  error: string;
  fallbacks: string[];
}

export interface DiagFallback {
  ts: number;
  engine: string;
  reason: string;
}

export interface DiagnosticsPayload {
  ts: number;
  device: {
    active: string;
    pref: string;
    cuda_supported?: boolean;
    torch: string;
    cuda_runtime: string;
    engine?: Record<string, unknown>;
  };
  gpus: DiagGpu[];
  torch_alloc_gb: number;
  resident: string;
  keep_mode: string;
  warmup: DiagWarmup;
  model: { id: string; loaded: boolean };
  local_engine: string;
  local_engine_status: DiagEngineStatus | null;
  engines: DiagEngineStatus[];
  workers: Record<string, DiagWorker>;
  index25_vllm: VllmCompatInfo;
  recent_tasks: DiagRecentTask[];
  fallbacks: DiagFallback[];
  logs: {
    dir: string;
    engine_workers: Record<string, string>;
  };
  telemetry: boolean;
}

export async function getDiagnostics(): Promise<DiagnosticsPayload> {
  const r = await fetch(`${base}/api/diagnostics`, { headers: authHeaders() });
  return jsonOrThrow<DiagnosticsPayload>(r, 'diagnostics failed');
}

export async function setEngineOption(
  eid: string,
  key: string,
  value: unknown,
): Promise<{
  ok: boolean;
  options?: Record<string, unknown>;
  restarted?: boolean;
  restart_secs?: number;
  restart_required?: boolean;
  note?: string;
  engine?: unknown;
}> {
  const r = await fetch(`${base}/api/engines/${encodeURIComponent(eid)}/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ key, value }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.detail || j?.error || '设置引擎选项失败');
  return j as {
    ok: boolean;
    options?: Record<string, unknown>;
    restarted?: boolean;
    restart_secs?: number;
    restart_required?: boolean;
    note?: string;
    engine?: unknown;
  };
}

export async function reloadLocalEngine(id: LocalEngineId): Promise<{ ok: boolean; engines?: Record<string, LocalEngineInfo> }> {
  const r = await fetch(`${base}/api/engines/reload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ id }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    throw new Error(j?.detail || 'reload engine failed');
  }
  return r.json();
}

export interface TrainStep {
  id: string;
  label: string;
  state: 'pending' | 'running' | 'done' | 'error' | 'cancelled' | 'dry_run';
}

export interface TrainArtifact {
  gpt?: string;
  sovits?: string;
  lora?: string;
  llm?: string;
  flow?: string;
  hifigan?: string;
}

export interface TrainJob {
  id: string;
  engine?: string;
  state: string;
  stage?: string;
  exp_name?: string;
  variant?: string;
  dry_run?: boolean;
  step_index?: number;
  steps?: TrainStep[];
  progress?: number;
  params?: Record<string, any>;
  artifacts?: TrainArtifact;
  error?: string;
  log?: string;
  created_at?: number;
  started_at?: number;
  finished_at?: number;
  plan?: { id: string; label: string; cmd: string[]; env: string[] }[];
  paths?: Record<string, string>;
  dataset?: Record<string, any>;
}

async function jsonOrThrow<T>(r: Response, fallback: string): Promise<T> {
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.detail || j?.error || fallback);
  return j as T;
}

export async function gsvTrainStart(body: Record<string, any>): Promise<TrainJob> {
  const r = await fetch(`${base}/api/engines/gsv5/train`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  return jsonOrThrow<TrainJob>(r, '启动训练失败');
}

export async function gsvTrainLatest(): Promise<TrainJob | null> {
  const r = await fetch(`${base}/api/engines/gsv5/train`, { headers: authHeaders() });
  const j = await jsonOrThrow<{ job: TrainJob | null }>(r, '读取训练状态失败');
  return j.job;
}

export async function gsvTrainGet(id: string): Promise<TrainJob> {
  const r = await fetch(`${base}/api/engines/gsv5/train/${encodeURIComponent(id)}`, { headers: authHeaders() });
  return jsonOrThrow<TrainJob>(r, '读取训练状态失败');
}

export async function gsvTrainCancel(id: string): Promise<TrainJob> {
  const r = await fetch(`${base}/api/engines/gsv5/train/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: '{}',
  });
  return jsonOrThrow<TrainJob>(r, '取消训练失败');
}

export interface VoxManifestResult {
  ok: boolean;
  total: number;
  valid: number;
  errors: { line: number; message: string }[];
  error_count: number;
}

export async function validateVoxManifest(path: string): Promise<VoxManifestResult> {
  const r = await fetch(`${base}/api/engines/voxcpm/validate-manifest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ path }),
  });
  return jsonOrThrow<VoxManifestResult>(r, '校验清单失败');
}

export type TrainingEngineId = 'cosyvoice' | 'gsv5' | 'voxcpm' | 'index25';
export type TransportEngineId = LocalEngineId | 'volc' | 'ali' | 'minimax';

export interface TrainingEngineMeta {
  id: TrainingEngineId;
  name: string;
  training: boolean;
  method: string;
  reason: string;
}

export interface TrainingEnginesStatus {
  engines: TrainingEngineMeta[];
  active: TrainJob[];
}

export async function trainingEngines(): Promise<TrainingEnginesStatus> {
  const r = await fetch(`${base}/api/training/engines`, { headers: authHeaders() });
  return jsonOrThrow<TrainingEnginesStatus>(r, '读取训练引擎失败');
}

export async function trainingStart(engine: string, body: Record<string, any>): Promise<TrainJob> {
  const r = await fetch(`${base}/api/training/${encodeURIComponent(engine)}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  return jsonOrThrow<TrainJob>(r, '启动训练失败');
}

export async function trainingLatest(engine: string): Promise<TrainJob | null> {
  const r = await fetch(`${base}/api/training/${encodeURIComponent(engine)}/latest`, { headers: authHeaders() });
  const j = await jsonOrThrow<{ job: TrainJob | null }>(r, '读取训练状态失败');
  return j.job;
}

export async function trainingGet(id: string): Promise<TrainJob> {
  const r = await fetch(`${base}/api/training/jobs/${encodeURIComponent(id)}`, { headers: authHeaders() });
  return jsonOrThrow<TrainJob>(r, '读取训练状态失败');
}

export async function trainingCancel(id: string): Promise<TrainJob> {
  const r = await fetch(`${base}/api/training/jobs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: '{}',
  });
  return jsonOrThrow<TrainJob>(r, '取消训练失败');
}

export interface CosyWeightsStatus {
  model_dir: string;
  backups: { flow: boolean; hifigan: boolean };
  trained_llm: string[];
  current_llm: string;
  engine_kind: string;
  fixed: boolean;
}

export interface CosyApplyResult {
  ok: boolean;
  applied: string[];
  reload_required: boolean;
  model_dir: string;
}

export interface CosyRestoreResult {
  ok: boolean;
  restored: string[];
  reload_required: boolean;
  model_dir: string;
}

export async function cosyWeightsStatus(): Promise<CosyWeightsStatus> {
  const r = await fetch(`${base}/api/training/cosyvoice/weights`, { headers: authHeaders() });
  return jsonOrThrow<CosyWeightsStatus>(r, '读取权重状态失败');
}

export async function cosyApply(body: { job_id?: string; targets: string[] }): Promise<CosyApplyResult> {
  const r = await fetch(`${base}/api/training/cosyvoice/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  return jsonOrThrow<CosyApplyResult>(r, '应用训练权重失败');
}

export async function cosyRestore(): Promise<CosyRestoreResult> {
  const r = await fetch(`${base}/api/training/cosyvoice/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: '{}',
  });
  return jsonOrThrow<CosyRestoreResult>(r, '恢复原始权重失败');
}

export interface TrainingAsset {
  id: string;
  engine: string;
  name: string;
  method?: string;
  created_at?: number;
  finished_at?: number;
  files?: Record<string, string>;
  targets?: string[];
  variant?: string;
  base_llm?: string;
  model_key?: string;
  compatible?: boolean;
  missing?: string[];
  available_targets?: string[];
  ready: boolean;
  partial?: boolean;
  legacy?: boolean;
  dataset?: Record<string, any>;
  params?: Record<string, any>;
}

export interface ActiveAssetInfo {
  engine: string;
  kind: 'base' | 'trained' | 'partial' | 'custom';
  asset_id?: string;
  name?: string;
  detail?: string;
  targets?: string[];
  variant?: string;
}

export interface TrainingAssetsResult {
  assets: TrainingAsset[];
  active: ActiveAssetInfo;
  current_model_key?: string;
}

export interface ActivateAssetResult {
  ok: boolean;
  engine: string;
  active: ActiveAssetInfo;
  reload_required?: boolean;
  applied?: string[];
  restored?: string[];
  engines?: Record<string, LocalEngineInfo>;
}

export async function trainingAssets(engine: string): Promise<TrainingAssetsResult> {
  const r = await fetch(`${base}/api/training/assets?engine_id=${encodeURIComponent(engine)}`, { headers: authHeaders() });
  return jsonOrThrow<TrainingAssetsResult>(r, '读取训练权重失败');
}

export async function activateTrainingAsset(engine: string, assetId: string | null): Promise<ActivateAssetResult> {
  const r = await fetch(`${base}/api/training/${encodeURIComponent(engine)}/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ asset_id: assetId }),
  });
  return jsonOrThrow<ActivateAssetResult>(r, '切换训练权重失败');
}

export async function postSettings(patch: {
  keep_mode?: KeepMode; device?: DevicePref; auto_load?: boolean;
  last_transport?: TransportEngineId;
  engine?: EngineId; torch_fp16?: boolean; local_engine?: LocalEngineId;
}): Promise<{
  keep_mode: KeepMode; resident: string; device: DevicePref; active_device: string;
  engine?: EngineId; local_engine?: LocalEngineId; local_engines?: Record<string, LocalEngineInfo>;
  auto_load?: boolean; last_transport?: TransportEngineId;
  engine_label?: string; engine_device?: string;
  engine_is_ov?: boolean; supports_weights_switch?: boolean;
  supports_offload?: boolean; supports_seed?: boolean;
}> {
  const r = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error((await r.json()).detail || 'settings failed');
  return r.json();
}

export interface ServiceConfig {
  tts_enabled: boolean;
  listen: 'local' | 'lan';
  port: number;
  configured_port: number;
  restart_required: boolean | null;
  urls: { local: string; lan: string | null; lan_ip: string };
  auth_enabled: boolean;
  api_key_set: boolean;
  default_voice_id: string;
  gen_defaults: {
    stream: boolean; speed: number; top_k: number; flow_steps: number;
    max_ratio: number; min_ratio: number; sent_min_len: number; text_frontend: boolean;
    sentence_pause?: number; fixed_sentence_seed?: boolean;
  };
}

export async function getService(): Promise<ServiceConfig> {
  const r = await fetch(`${base}/api/service`);
  if (!r.ok) throw new Error('service failed');
  return r.json();
}

export async function postService(patch: {
  tts_enabled?: boolean;
  listen?: 'local' | 'lan';
  port?: number;
  api_key?: string;
  auth_enabled?: boolean;
  default_voice_id?: string;
  gen_defaults?: ServiceConfig['gen_defaults'];
}): Promise<ServiceConfig> {
  const r = await fetch(`${base}/api/service`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error((await r.json()).detail || 'service failed');
  return r.json();
}

export interface CosyModelChoiceResult {
  choice: 'base' | 'rl' | 'ov';
  local_engine: LocalEngineId;
  engine: EngineId;
  current: string;
  ov_model_dir: string;
  active_device: string;
  resident: string;
  local_engines?: Record<string, LocalEngineInfo>;
  engines?: EngineEntry[];
}

export async function selectCosyModel(
  choice: 'base' | 'rl' | 'ov',
  ovEngine?: EngineId,
): Promise<CosyModelChoiceResult> {
  const body: Record<string, string> = { choice };
  if (ovEngine) body.engine = ovEngine;
  const r = await fetch(`${base}/api/cosyvoice/model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  return jsonOrThrow<CosyModelChoiceResult>(r, 'switch model failed');
}

export async function switchModel(id: string): Promise<void> {
  const r = await fetch(`${base}/api/model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ id }),
  });
  if (!r.ok) throw new Error((await r.json()).detail || 'switch failed');
}

export async function getVoices(): Promise<Voice[]> {
  const r = await fetch(`${base}/api/voices`, { headers: authHeaders() });
  if (!r.ok) throw new Error('voices failed');
  return r.json();
}

export function voiceSampleUrl(id: string): string {
  return `${base}/api/voices/${id}/sample`;
}

export async function cloneVoice(
  file: File,
  promptText: string,
  name: string,
  tags: string,
  engine: LocalEngineId = 'cosyvoice',
  promptLang = 'auto',
  origin?: Record<string, unknown>,
): Promise<Voice> {
  const fd = new FormData();
  fd.append('wav', file);
  fd.append('prompt_text', promptText);
  fd.append('name', name);
  fd.append('tags', tags);
  fd.append('engine', engine);
  fd.append('prompt_lang', promptLang);
  if (origin && Object.keys(origin).length > 0) fd.append('origin', JSON.stringify(origin));
  const r = await fetch(`${base}/api/clone`, { method: 'POST', body: fd, headers: authHeaders() });
  if (!r.ok) throw new Error((await r.json()).detail || 'clone failed');
  return r.json();
}

/** Transcode an upload the browser cannot decode (wma…) via the backend's
 *  decode chain into a mono wav blob. Throws when no decoder can (needs
 *  ffmpeg on the machine). */
export async function decodeAudio(file: File): Promise<Blob> {
  const fd = new FormData();
  fd.append('file', file);
  const r = await fetch(`${base}/api/decode`, { method: 'POST', body: fd, headers: authHeaders() });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    throw new Error(j?.detail || 'transcode failed');
  }
  return r.blob();
}

/** Trim silence and/or denoise a sample into a 24 kHz mono WAV. */
export async function preprocessAudio(
  file: File,
  opts: { trim?: boolean; denoise?: boolean },
): Promise<Blob> {
  const fd = new FormData();
  fd.append('file', file);
  if (opts.trim) fd.append('trim', 'true');
  if (opts.denoise) fd.append('denoise', 'true');
  const r = await fetch(`${base}/api/audio/preprocess`, { method: 'POST', body: fd, headers: authHeaders() });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    throw new Error(j?.detail || 'preprocess failed');
  }
  return r.blob();
}

/** Remove a voice. `purge` really deletes preset files from disk; without it
 *  presets are only hidden (files stay, restorable). Clones always go away. */
export async function deleteVoice(id: string, purge = false): Promise<{ hidden: boolean }> {
  const r = await fetch(`${base}/api/voices/${id}${purge ? '?purge=1' : ''}`, { method: 'DELETE', headers: authHeaders() });
  if (!r.ok) throw new Error('delete failed');
  const j = await r.json().catch(() => ({}));
  return { hidden: !!j?.hidden };
}

/** Presets the user removed that can still be restored. */
export async function getHiddenVoices(): Promise<string[]> {
  const r = await fetch(`${base}/api/voices/hidden`, { headers: authHeaders() });
  if (!r.ok) throw new Error('hidden voices failed');
  const j = await r.json();
  return Array.isArray(j?.ids) ? j.ids.filter((x: unknown) => typeof x === 'string') : [];
}

export async function restoreVoices(ids?: string[]): Promise<number> {
  const r = await fetch(`${base}/api/voices/hidden/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(ids ? { ids } : {}),
  });
  if (!r.ok) throw new Error('restore failed');
  const j = await r.json().catch(() => ({}));
  return typeof j?.restored === 'number' ? j.restored : 0;
}

export async function favoriteVoice(id: string, fav: boolean): Promise<void> {
  const r = await fetch(`${base}/api/voices/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ favorite: fav }),
  });
  if (!r.ok) throw new Error('update failed');
}

export async function updateVoice(
  id: string,
  patch: { name?: string; tags?: string[]; prompt_text?: string; bindings?: Voice['bindings'] },
): Promise<Voice> {
  const r = await fetch(`${base}/api/voices/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'update failed');
  return r.json();
}

export async function getVoiceSample(id: string): Promise<Blob> {
  const r = await fetch(`${base}/api/voices/${id}/sample`, { headers: authHeaders() });
  if (!r.ok) throw new Error('sample unavailable');
  return r.blob();
}

export interface GenParams {
  voice_id: string;
  text: string;
  instruct?: string;
  speed?: number;
  seed?: number;
  fixed_sentence_seed?: boolean;
  stream?: boolean;
  top_k?: number;
  flow_steps?: number;
  max_ratio?: number;
  min_ratio?: number;
  text_frontend?: boolean;
  sent_min_len?: number;
  sentence_pause?: number;
  timestamps?: boolean;
  engine?: LocalEngineId;
  lang?: string;
  prompt_lang?: string;
  duration_factor?: number;
  emo_alpha?: number;
  emo_vector?: number[];
  use_emo_text?: boolean;
  emo_text?: string;
  variant?: string;
  sample_steps?: number | null;
  cfg_rate?: number | null;
  top_p?: number;
  temperature?: number;
  repetition_penalty?: number;
  mode?: string;
  style?: string;
  normalize?: boolean;
  retry_badcase?: boolean;
  emo_audio_prompt?: string;
  max_text_tokens_per_segment?: number;
  interval_silence?: number;
  cfg_value?: number;
  inference_timesteps?: number;
  text_split_method?: string;
  fragment_interval?: number;
}

export interface GenMetrics {
  first_ms: number;
  total_ms: number;
  duration: number;
  rtf: number | null;
}

export interface StreamHandlers {
  /** sentences = how many sentences the server will synthesize (0 = unknown);
   *  VC uses the same field for its segments. ignoredTags = cloud markup removed
   *  before synthesis; main reports it on start. */
  onStart(sampleRate: number, sentences: number, ignoredTags?: string[]): void;
  onChunk(pcm: Int16Array): void;
  /** a whole sentence / VC segment is out. */
  onSentence?(done: number, total: number): void;
  /** non-fatal advice from the server (e.g. a hard split with no silence). */
  onWarning?(message: string): void;
  /** live sentence timestamp (local streaming only). */
  onTimestamp?(stamp: SentenceStamp): void;
  /** complete sentence timeline delivered with `done` when timestamps were requested. */
  onTimeline?(timeline: SentenceStamp[]): void;
  onDone(metrics: GenMetrics): void;
  onError(message: string): void;
}

export interface VcSegmentInfo {
  start: number;
  end: number;
  hard_split: boolean;
}

export interface VcSourceInfo {
  source_id: string;
  name: string;
  duration: number;
  sample_rate: number;
  segments: VcSegmentInfo[];
  warnings: string[];
}

export interface VcRequest {
  source_id: string;
  voice_id: string;
  speed?: number;
  seed?: number;
  flow_steps?: number;
  stream?: boolean;
}

/** Upload a source clip; the server decodes it, checks 2 s–10 min and returns
 *  the final segment plan before the user starts converting. */
export async function uploadVcSource(file: File): Promise<VcSourceInfo> {
  const fd = new FormData();
  fd.append('file', file);
  const r = await fetch(`${base}/api/vc/source`, {
    method: 'POST',
    body: fd,
    headers: authHeaders(),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    const detail = j?.detail;
    throw new Error(typeof detail === 'string' ? detail : '源音频处理失败');
  }
  return r.json();
}

function streamWs(
  type: 'tts' | 'vc',
  req: GenParams | VcRequest,
  h: StreamHandlers,
): { promise: Promise<void>; cancel(): void } {
  const tokenQ = apiKey ? `?token=${encodeURIComponent(apiKey)}` : '';
  const protocols = clientToken ? ['voice-desktop', clientToken] : undefined;
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/ws${tokenQ}`, protocols);
  // PCM frames must not go through an async Blob→ArrayBuffer hop: the server
  // sends 'done' right after the last frame, and a promise that has not settled
  // yet means the caller builds its WAV from "no chunks" — that is how history
  // entries ended up as 44-byte headers with nothing to play.
  ws.binaryType = 'arraybuffer';
  let cancelled = false;
  // chunks still run through one ordered queue so they always land before done
  let queue: Promise<void> = Promise.resolve();
  const promise = new Promise<void>((resolve) => {
    ws.onopen = () => ws.send(JSON.stringify({ type, ...req }));
    ws.onmessage = (ev) => {
      if (cancelled) return;
      if (typeof ev.data === 'string') {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'start') {
          h.onStart(msg.sample_rate, msg.sentences ?? msg.segments ?? 0, msg.ignored_tags);
          (Array.isArray(msg.warnings) ? msg.warnings : []).forEach((w: string) => h.onWarning?.(w));
        } else if (msg.type === 'progress') {
          h.onSentence?.(msg.done ?? 0, msg.total ?? 0);
        } else if (msg.type === 'sentence' && typeof msg.index === 'number') {
          h.onTimestamp?.({
            index: msg.index,
            text: String(msg.text || ''),
            start: Number(msg.start) || 0,
            end: Number(msg.end) || 0,
          });
        } else if (msg.type === 'warning') {
          h.onWarning?.(msg.message || '');
        } else if (msg.type === 'done') {
          queue.then(() => {
            if (cancelled) return;
            if (Array.isArray(msg.timeline)) {
              h.onTimeline?.(msg.timeline.map((s: any) => ({
                index: Number(s.index) || 0,
                text: String(s.text || ''),
                start: Number(s.start) || 0,
                end: Number(s.end) || 0,
              })));
            }
            h.onDone({
              first_ms: msg.first_ms ?? 0,
              total_ms: msg.total_ms ?? 0,
              duration: msg.duration ?? 0,
              rtf: msg.rtf ?? null,
            });
            ws.close();
            resolve();
          });
        } else if (msg.type === 'error') { h.onError(msg.message); ws.close(); resolve(); }
      } else {
        const data = ev.data as unknown;
        queue = queue.then(async () => {
          if (cancelled) return;
          const buf = data instanceof ArrayBuffer
            ? data
            : await (data as Blob).arrayBuffer();
          // a truncated odd byte would make Int16Array throw and lose the frame
          const even = buf.byteLength % 2 ? buf.slice(0, buf.byteLength - 1) : buf;
          if (even.byteLength) h.onChunk(new Int16Array(even));
        }).catch(() => { /* one bad frame must not kill the run */ });
      }
    };
    ws.onerror = () => { if (!cancelled) { h.onError('连接后端失败'); resolve(); } };
    ws.onclose = () => resolve();
  });
  return {
    promise,
    cancel() {
      cancelled = true;
      try { ws.close(); } catch { /* noop */ }
    },
  };
}

export function streamTts(
  req: GenParams,
  h: StreamHandlers,
): { promise: Promise<void>; cancel(): void } {
  return streamWs('tts', req, h);
}

export function streamVc(
  req: VcRequest,
  h: StreamHandlers,
): { promise: Promise<void>; cancel(): void } {
  return streamWs('vc', req, h);
}
