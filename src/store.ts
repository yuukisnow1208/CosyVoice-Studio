import { create } from 'zustand';
import type { Voice, HistoryItem, GenStatus, ModelEntry, InstallKind, InstallProgress, ServerPhase, ServerState, SynthParams, TonePreset, TtsEngineId, CloudConfig, CloudPrefs, SecretId, CloudTestRequest, CloudTestResult, AsrRequest, AsrResult, VolcParams, AliParams, MinimaxParams, CloudTtsRequest, CloudCloneRequest, CloudCloneResult, AliModel, CloudEngineId, PolishOk, SynthMode, VcParams, VcSource, VcSegment, CloudCatalogRequest, CloudAuditionRequest, CloudAuditionResult, CloudVoiceStatus, LocalEngineId, LocalEngineInfo, LocalEngineParams, SentenceStamp, GenerationSnapshot, SnapshotVc, SnapshotWeights } from './types';
import type { KeepMode, DevicePref, DeviceEntry, SystemInfo, GenParams, GenMetrics, ServiceConfig, HealthPayload, EngineId, EngineEntry, StreamHandlers } from './api';
import { INSTRUCT_CHIPS, SYNTH_DEFAULTS, VC_DEFAULTS, LOCAL_ENGINE_PARAMS_DEFAULT } from './types';
import {
  LOCAL_PROVIDER_IDS, DEFAULT_LOCAL_PROVIDER_ID, buildProviderRequest, isBuiltinProvider, isNativeLongText,
  isProviderNoRef, isProviderUsable,
  providerById, providerName, providerNoRefLabel, providerParamDefaults,
  providerDefaultVariant, sanitizeProviderParams, supportsCapability,
} from './providers';
import {
  buildExpressionInstruct, capturePresetValues, externalSynthPatch, normalizePresetEngine,
} from './expression';
import { voiceFit } from './voiceFit';
import * as api from './api';
import { StreamPlayer } from './audio';
import { toWavFile, trimWavFile, decodeMono, encodeWav, resampleMono } from './wav';
import { idbPut, idbGet, idbDel, idbClear } from './idb';
import { ALI_VOICES } from './cloud/catalog';
import {
  ALI_DEFAULTS, MINIMAX_DEFAULTS, VOLC_DEFAULTS, buildWavBlob, cloudEngineShort,
  cloudVoiceName, sanitizeAliParams, sanitizeMinimaxParams, sanitizeVolcParams,
} from './cloud/engines';
import { cloudStreamTts } from './cloud/stream';
import {
  addCloudVoiceRecord, loadCloudVoices, removeCloudVoiceRecord, saveCloudVoices,
} from './cloud/cloudVoices';
import type { CloudVoiceRecord } from './cloud/cloudVoices';
import type { CloudCatalogState, CloudVoiceProbe } from './cloud/service';
import { voiceStatusKey } from './cloud/service';
import { acceptPatch, buildPolishRequest } from './cloud/polish';
import type { PolishOpts } from './cloud/polish';
import { parseDictionaryStorage, sanitizeDictionaryEntries, serializeDictionaryStorage } from './dictionary';
import type { DictionaryEntry } from './dictionary';
import {
  applyCloudDictionaryParams, dictionaryProtectionTerms, resolveDictionaryForRun,
} from './dictionaryRun';
import type { DictionaryTermRef } from './dictionaryRun';
import { normalizeLocalPolishEngine, normalizeVoxcpmMode } from '../electron/cloud/profiles';
import { applyDocumentLang, loadLang, LANG_KEY, type Lang } from './i18n';
import { planCuts } from './cloud/v2v';
import { CLOUD_MAX_CHARS, POLISH_EXTRA_MAX, POLISH_MAX_CHARS } from '../electron/cloud/contract';
import {
  SNAPSHOT_VERSION, buildGenerationSnapshot, diffGenerationSnapshots,
  parseGenerationSnapshot, synthParamsFromSnapshot, vcParamsFromSnapshot,
} from './historyFormat';
import type { ReproduceResult, SnapshotDiff } from './historyFormat';
import { buildPlanSnapshot, buildTtsPlan, startTtsPlan, type TtsRunInput, type TtsRunPlan } from './generation/executor';

type View = 'square' | 'projects' | 'synth' | 'clone' | 'train' | 'history' | 'settings';
export type SettingsTab = 'studio' | 'perf' | 'cloud' | 'dictionary' | 'diagnostics' | 'downloads' | 'about';

const SAMPLE_RATE = 24000;
const WAVE_BARS = 48;
const sampleRateOf = (id: string): number => Number(providerById(id)?.sample_rate) || SAMPLE_RATE;
export const voiceEngine = (v: Voice): LocalEngineId => v.engine || DEFAULT_LOCAL_PROVIDER_ID;
/** User voices are shared across every local engine; presets stay engine-specific. */
export const voiceMatchesEngine = (v: Voice, engine: LocalEngineId): boolean =>
  v.source === 'user' || voiceEngine(v) === engine;
export const voicesForEngine = (voices: Voice[], engine: LocalEngineId): Voice[] =>
  voices.filter((v) => voiceMatchesEngine(v, engine));
const LOCAL_ENGINE_IDS: LocalEngineId[] = LOCAL_PROVIDER_IDS;
function normalizeLocalEngine(v: unknown): LocalEngineId {
  return typeof v === 'string' && LOCAL_PROVIDER_IDS.includes(v) ? v : DEFAULT_LOCAL_PROVIDER_ID;
}
function pickVoiceForEngine(voices: Voice[], currentId: string, engine: LocalEngineId): string {
  const cur = voices.find((v) => v.id === currentId);
  const curOk = cur && voiceMatchesEngine(cur, engine) ? cur : undefined;
  if (curOk && voiceFit(curOk, engine).status !== 'blocked') return curOk.id;
  const matched = voices.filter((v) => voiceMatchesEngine(v, engine));
  const fit = matched.find((v) => voiceFit(v, engine).status !== 'blocked');
  if (fit) return fit.id;
  return curOk?.id || matched[0]?.id || '';
}
const CATALOG_TTL_MS = 5 * 60_000;
const catalogInflight = new Map<CloudEngineId, Promise<void>>();

function withoutProvider<T>(record: Record<string, T>, provider: CloudEngineId): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== provider && !key.startsWith(`${provider}:`)) next[key] = value;
  }
  return next;
}

function buildWaveBars(rms: number[]): number[] {
  // Fractional windows: with 48 fixed buckets the sample count is rarely 48 —
  // long audio arrives in few big WS frames (one per sentence), so a naive
  // `slice(i*per, (i+1)*per)` left buckets beyond the sample count empty and
  // the ripple died mid-track. Mapping each bucket to a fractional slice of
  // the samples covers both directions: samples > buckets (average) and
  // samples < buckets (neighbours repeat), so the bars always span the track.
  const bars: number[] = [];
  if (rms.length === 0) return Array.from({ length: WAVE_BARS }, () => 0.08);
  const per = rms.length / WAVE_BARS;
  for (let i = 0; i < WAVE_BARS; i++) {
    const a = Math.floor(i * per);
    const b = Math.max(a + 1, Math.ceil((i + 1) * per));
    const slice = rms.slice(a, b);
    const v = slice.reduce((acc, c) => acc + c, 0) / slice.length;
    bars.push(Math.max(0.08, Math.min(1, v * 3.4)));
  }
  return bars;
}

/** Stable 0–359 hue for a cloud voice id (no catalog hue to borrow). */
function hashHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

function newJobId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** R6: a catalog Ali voice may not support instruction / SSML at all. The
 *  stored values stay untouched so switching back restores them; only the
 *  request copy is cleared. Custom ids keep everything. */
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

interface CloudSegAudio {
  pcm: Int16Array[];
  rate: number;
  firstMs: number;
  totalMs: number;
  duration: number;
}

/** One cloud TTS call collected into whole-segment PCM for V2V assembly. */
function cloudSegmentTts(req: CloudTtsRequest): {
  promise: Promise<CloudSegAudio>;
  cancel(): void;
} {
  const chunks: Int16Array[] = [];
  let rate = 0;
  let firstMs = 0;
  let settled = false;
  const t0 = performance.now();
  let resolve: (v: CloudSegAudio) => void = () => { /* replaced */ };
  let reject: (e: Error) => void = () => { /* replaced */ };
  const promise = new Promise<CloudSegAudio>((res, rej) => { resolve = res; reject = rej; });

  const run = cloudStreamTts(req, {
    onStart: (r) => { if (r > 0) rate = r; },
    onChunk: (pcm) => {
      if (!firstMs) firstMs = performance.now() - t0;
      chunks.push(pcm);
    },
    onDone: (m) => {
      if (settled) return;
      settled = true;
      resolve({
        pcm: chunks,
        rate: rate || 24000,
        firstMs: firstMs || m.total_ms,
        totalMs: m.total_ms,
        duration: m.duration,
      });
    },
    onError: (message) => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    },
  });

  return {
    promise,
    cancel() {
      if (!settled) {
        settled = true;
        reject(new Error('cancelled'));
      }
      run.cancel();
    },
  };
}

function fmt(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `0${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function loadLocalApiKey(): string {
  return (localStorage.getItem('cosy-api-key') || '').trim();
}

// module-scoped audio session (not part of reactive state)
const player = new StreamPlayer();
let pcmChunks: Int16Array[] = [];
let rmsHist: number[] = [];
let lastBlob: Blob | null = null;
let cancelHandle: { cancel(): void } | null = null;
let genTick: ReturnType<typeof setInterval> | null = null;
let rafId = 0;
// R4: a run is in flight from the moment generate() accepts it, not from the
// moment status flips after the audio graph is ready. `startingRun` is the id
// of a run inside that window; a second generate() cancels it instead of
// starting another (billed) cloud job.
let runSeq = 0;
let startingRun = 0;
let cancelledStart = 0;

export type InstallPhase = 'extract' | 'finalize' | 'starting' | 'done' | 'error' | 'paused';

export interface InstallJob {
  kind: InstallKind;
  title: string;
  subtitle?: string;
  percent: number;
  phase: InstallPhase;
  stage: string;
  error?: string;
  /** online job controls: only set for real model/env/engine downloads */
  canPause?: boolean;
  canCancel?: boolean;
  paused?: boolean;
  pausing?: boolean;
  cancelling?: boolean;
  minimized?: boolean;
  onResume?: () => void;
  onCancel?: () => void;
}

export interface AppDialog {
  tone: 'ok' | 'warn' | 'error';
  title: string;
  message: string;
  /** primary action label; omit for a plain notice */
  confirmLabel?: string;
  cancelLabel?: string;
  /** offer the one-click restart button */
  restart?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

/** One AI-polish run: the text, engine and options are frozen at start so a
 *  later engine switch, toggle or edit can never be applied by mistake. */
export interface PolishState {
  status: 'idle' | 'running' | 'done' | 'error';
  reqId: string;
  target: TtsEngineId;
  source: string;
  result: PolishOk | null;
  error: string;
  startedAt: number;
  /** volc closed-set flag used by the request (preview highlighting) */
  closedSet: boolean;
  /** preserve-words setting used by the request (words-changed warning) */
  preserveWords: boolean;
  /** local model frozen at start ('' for cloud targets) */
  localEngine: string;
  /** VoxCPM mode frozen at start ('' unless local model is voxcpm) */
  voxcpmMode: string;
  /** dictionary terms whose hits are protected during polish */
  dictionary: DictionaryTermRef[];
}

/** Everything 采用 changed, so 撤销 can put the composer back exactly. */
export interface PolishUndo {
  text: string;
  chips: string[];
  customInstruct: string;
  volcInstructions: string;
  aliInstruction: string;
  voxcpmStyle: string;
}

interface StudioState {
  view: View;
  settingsTab: SettingsTab;
  downloadsFocus: { engine: string; nonce: number } | null;
  theme: 'light' | 'dark';
  lang: Lang;
  setLang(lang: Lang): void;
  serverOnline: boolean;
  // ---- backend boot telemetry (driven by main via server:state) ----
  serverPhase: ServerPhase;
  serverSince: number | null;
  serverHint: string;
  serverAttempt: number;
  serverElapsedMs: number;
  /** Mirror a `server:state` payload into the store (phase + online flag). */
  applyServerState(s: ServerState): void;
  /** Ask main to bring the backend up; joins an in-flight boot instead of racing it. */
  ensureBackend(): Promise<boolean>;
  health: HealthPayload | null;
  models: ModelEntry[];
  modelSwitching: boolean;
  modelError: string | null;
  keepMode: KeepMode;
  resident: string;
  keepSaving: boolean;
  devicePref: DevicePref;
  activeDevice: string;
  devices: DeviceEntry[];
  deviceSaving: boolean;
  /** active local inference engine; `ov-*` runs on the Intel iGPU / NPU instead of CUDA */
  inferEngine: EngineId;
  engines: EngineEntry[];
  engineSaving: boolean;
  /** where the OpenVINO IR drop lives on disk ('' = not downloaded) */
  ovModelDir: string;
  torchFp16: boolean;
  sysInfo: SystemInfo | null;
  /** active local TTS engine (cosyvoice is the builtin; the rest are workers) */
  localEngine: LocalEngineId;
  localEngines: LocalEngineInfo[];
  localEngineSaving: boolean;
  localEngineError: string;
  localParams: LocalEngineParams;
  trainingAssets: Record<string, api.TrainingAsset[]>;
  trainingAssetActive: Record<string, api.ActiveAssetInfo>;
  trainingAssetModelKey: Record<string, string>;
  weightSwitching: string;
  weightError: string;
  weightModalEngine: string;
  openWeightModal(engine?: string): void;
  closeWeightModal(): void;
  refreshTrainingAssets(engine?: string): Promise<void>;
  activateTrainingAsset(engine: string, assetId: string | null): Promise<boolean>;
  setLocalEngine(id: LocalEngineId): Promise<boolean>;
  setLocalEngineConfig(
    id: string,
    patch: { variant?: string; device?: string; env_kind?: string; gpt_weights?: string; sovits_weights?: string; lora_weights?: string },
  ): Promise<boolean>;
  refreshLocalEngines(): Promise<void>;
  setLocalParams(engine: string, patch: Record<string, any>): void;
  resetLocalParams(engine: string): void;
  voices: Voice[];
  /** preset ids removed from the library — restorable, the files stay on disk */
  hiddenVoices: string[];
  currentVoiceId: string;
  search: string;

  text: string;
  chips: string[]; // selected chip labels
  /** free-form instruct line, appended after the chips */
  customInstruct: string;
  /** 合成 page sub-page: text-to-speech or voice conversion */
  synthMode: SynthMode;
  synthParams: SynthParams;
  /** true once the user touched a knob: the panel then stops mirroring the server defaults */
  synthDirty: boolean;
  /** local runs: send sentence PCM as it is generated instead of buffering all */
  localStream: boolean;
  /** voice-conversion source; only the derived upload metadata is kept here */
  vcSource: VcSource | null;
  vcUploading: boolean;
  vcError: string;
  vcNotice: string;
  vcParams: VcParams;
  /** seed actually used by the last run (kept for "reproduce this clip") */
  lastRunSeed: number | null;
  /** which sub-page produced the current result; prevents cross-tab bleed */
  lastRunKind: SynthMode | null;
  /** local engine and draft captured when the last local run started */
  lastRunEngine: LocalEngineId | null;
  lastRunText: string;
  /** sentence-level timeline of the last run (empty when unavailable). */
  lastTimeline: SentenceStamp[];
  status: GenStatus;
  genProgress: number; // 0..1 finished sentences
  genTotal: number; // sentences the server plans to synthesize (0 = unknown)
  genDone: number; // sentences already out
  playProgress: number; // 0..1 played
  pcmError: string | null;
  waveBars: number[];
  liveBars: number;
  playedRatio: number;
  timeLabel: string;
  paused: boolean;
  hasAudio: boolean;
  lastMetrics: GenMetrics | null;
  serviceConfig: ServiceConfig | null;
  localApiKey: string;

  // ---- cloud TTS engines (renderer-side transport choice + parameters) ----
  /** which transport generate() uses; persisted as cosy-engine */
  engine: TtsEngineId;
  cloud: CloudConfig | null;
  volcParams: VolcParams;
  aliParams: AliParams;
  minimaxParams: MinimaxParams;
  /** cloned cloud voices saved on this machine: label, provider and voice id */
  cloudVoices: CloudVoiceRecord[];
  /** account catalogues keyed by provider; cleared when keys or endpoints change */
  cloudCatalogs: Partial<Record<CloudEngineId, CloudCatalogState>>;
  /** per-voice audition/probe results keyed `${provider}:${voiceId}` */
  cloudVoiceStatus: Record<string, CloudVoiceProbe>;
  loadCloudCatalog(provider: CloudEngineId, force?: boolean): Promise<void>;
  setCloudVoiceStatus(provider: CloudEngineId, voiceId: string, status: CloudVoiceStatus, detail?: string): void;
  auditionCloudVoice(req: CloudAuditionRequest): Promise<CloudAuditionResult>;
  cancelCloudAudition(reqId: string): Promise<boolean>;
  cloneCloudVoice(req: CloudCloneRequest): Promise<CloudCloneResult>;
  rememberCloudVoice(rec: CloudVoiceRecord): void;
  removeCloudVoice(engine: CloudEngineId, id: string): void;
  /** make a saved cloud voice current (also restores Ali's bound model) */
  useCloudVoice(rec: CloudVoiceRecord): void;
  /** create (or reuse) a provider clone from a shared local user voice and bind it */
  bindVoiceToCloud(
    voiceId: string,
    provider: CloudEngineId,
    targetModel?: AliModel,
  ): Promise<{ ok: boolean; message: string; voiceId?: string; model?: AliModel }>;
  /** PCM rate of the current/last run: 24 kHz locally, the engine's pick in the cloud */
  lastSampleRate: number;
  /** tags main removed before synthesis in the current run (cloud only) */
  ignoredTags: string[];
  /** voice label captured when a cloud run starts, so later engine/voice
   *  switches cannot relabel the result card; null for a local run */
  runLabel: string | null;

  history: HistoryItem[];
  historyOpen: boolean;
  modalVoice: Voice | null;

  // ---- package install overlay / blocking dialogs (blurred backdrop) ----
  installJob: InstallJob | null;
  dialog: AppDialog | null;
  beginInstall(job: { kind: InstallKind; title: string; subtitle?: string; canPause?: boolean; canCancel?: boolean }): void;
  patchInstall(patch: Partial<InstallJob>): void;
  finishInstall(patch?: Partial<InstallJob>): void;
  clearInstall(): void;
  showDialog(d: AppDialog): void;
  closeDialog(): void;
  /** Reconnect after an install: start/restart the backend, then re-bootstrap. */
  reconnectBackend(): Promise<boolean>;

  // ---- pending-restart banner --------------------------------------------
  // Big installs (env archives, model packages) only take effect after the
  // app restarts. Instead of restarting the backend right away and then
  // asking the user to restart the app anyway (a wasted boot), installs set
  // this hint; a banner above every page offers a one-click relaunch and the
  // user is free to keep downloading other things first.
  restartHint: string | null;
  setRestartHint(reason: string): void;
  clearRestartHint(): void;

  // history playback (single global <audio>, so only one clip plays at a time)
  histId: string | null;
  histPlaying: boolean;
  histProgress: number; // 0..1
  histElapsed: number;
  histDuration: number;
  histError: string | null;
  playHistory(id: string): Promise<void>;
  reproduceHistory(id: string): Promise<ReproduceResult>;
  toggleHistoryPlay(id: string): Promise<void>;
  stopHistory(): void;
  downloadHistory(id: string): Promise<void>;
  exportHistory(ids: string[]): Promise<{ ok: number; failed: number; canceled: boolean }>;
  /** Save a text file (CSV/JSON) through the same one-folder bridge used for WAV batches. */
  exportFile(name: string, text: string, mime?: string): Promise<boolean>;

  setView(v: View): void;
  openSettings(tab?: SettingsTab): void;
  openDownloads(engine: string): void;
  setServiceConfig(patch: Parameters<typeof api.postService>[0]): Promise<void>;
  setLocalApiKey(key: string): void;
  /** switch the synthesis transport (local / volc / ali); renderer-only */
  setEngine(e: TtsEngineId): void;
  refreshCloud(): Promise<void>;
  setCloudSecret(id: SecretId, value: string | null): Promise<{ ok: boolean; message: string }>;
  setCloudPrefs(patch: Partial<CloudPrefs>): Promise<{ ok: boolean; message: string }>;
  testCloud(req: CloudTestRequest): Promise<CloudTestResult>;
  transcribeAudio(req: AsrRequest): Promise<AsrResult>;
  cancelTranscribe(reqId: string): Promise<boolean>;
  testAsr(): Promise<CloudTestResult>;
  setVolcParams(patch: Partial<VolcParams>): void;
  resetVolcParams(): void;
  setAliParams(patch: Partial<AliParams>): void;
  resetAliParams(): void;
  setMinimaxParams(patch: Partial<MinimaxParams>): void;
  resetMinimaxParams(): void;
  setSynthMode(mode: SynthMode): void;
  setVcParams(patch: Partial<VcParams>): void;
  resetVcParams(): void;
  /** Decode/normalise (when possible) and upload a source; builds the segment plan. */
  loadVcSource(file: File): Promise<void>;
  clearVcSource(): void;
  runVc(): Promise<void>;
  generate(): Promise<void>;
  cancelGenerate(): void;
  togglePlay(): Promise<void>;
  replay(): void;
  downloadWav(): void;
  /** save the last local clip as a reusable cloned voice (VoxCPM design results) */
  saveGeneratedVoice(name: string, tags: string): Promise<{ ok: boolean; voice?: Voice; message?: string }>;
  toggleTheme(): void;
  bootstrap(): Promise<void>;
  /** Cheap health-only poll (used while the model warms up). */
  refreshHealth(): Promise<void>;
  refreshVoices(): Promise<void>;
  /** Remove a voice (clones are deleted, presets are hidden). */
  deleteVoice(id: string, purge?: boolean): Promise<boolean>;
  /** Bring removed presets back; no ids restores all of them. */
  restorePresets(ids?: string[]): Promise<number>;
  switchModel(id: string): Promise<void>;
  /** Unified CosyVoice3 model pick: Base / RL (torch) or OV (OpenVINO), one rebuild. */
  selectCosyChoice(choice: 'base' | 'rl' | 'ov', ovEngine?: EngineId): Promise<void>;
  setKeepMode(mode: KeepMode): Promise<void>;
  setDevicePref(pref: DevicePref): Promise<void>;
  /** Switch inference engine; rebuilds the model, so it can take ~20 s. */
  setInferEngine(id: EngineId): Promise<void>;
  setTorchFp16(on: boolean): Promise<void>;
  loadSystemInfo(): Promise<void>;
  refreshResidency(): Promise<void>;
  selectVoice(id: string): void;
  setSearch(s: string): void;
  setText(t: string): void;
  toggleChip(label: string, group: string): void;
  /** radio-style select for a whole group (used by the dialect dropdown); '' clears it */
  setGroupChip(group: string, label: string): void;
  setCustomInstruct(v: string): void;
  // ---- AI 润色 (DeepSeek) ----
  /** unified pronunciation dictionary (global scope) */
  dictionary: DictionaryEntry[];
  setDictionary(entries: DictionaryEntry[]): void;
  polishOpts: PolishOpts;
  setPolishOpts(patch: Partial<PolishOpts>): void;
  polish: PolishState;
  /** composer snapshot taken by 采用, restored by 撤销; typing clears it */
  polishUndo: PolishUndo | null;
  /** true once the button was pressed; 放弃/采用 close the panel again */
  polishOpen: boolean;
  openPolish(): void;
  runPolish(): Promise<void>;
  cancelPolish(): void;
  acceptPolish(applySuggestions: boolean, selectedIds?: string[]): void;
  discardPolish(): void;
  undoPolish(): void;
  setSynthParams(patch: Partial<SynthParams>): void;
  /** fall back to the server's own defaults */
  resetSynthParams(): void;
  setLocalStream(on: boolean): void;
  /** named 语气 bundles (chips + free-form line + delivery knobs) */
  tonePresets: TonePreset[];
  /** Save the current tone under `name`; an existing name is overwritten in place. */
  saveTonePreset(name: string): TonePreset | null;
  applyTonePreset(id: string): void;
  deleteTonePreset(id: string): void;
  setHistoryOpen(open: boolean): void;
  setModalVoice(v: Voice | null): void;
  addHistory(item: HistoryItem): void;
  removeHistory(id: string): void;
  clearHistory(clearFiles?: boolean): void;
  setStatus(s: GenStatus, patch?: Partial<StudioState>): void;
}

const HISTORY_KEY = 'cosy-studio-history';
const HISTORY_CAP = 200;
const ART_KINDS = ['bars', 'rings', 'petals', 'dots', 'sunburst', 'zigzag'];

// ---- history playback: one shared <audio> element, one clip at a time ----
const histAudio = new Audio();
histAudio.preload = 'metadata';
let histUrl: string | null = null;

function releaseHistUrl(): void {
  if (histUrl) {
    URL.revokeObjectURL(histUrl);
    histUrl = null;
  }
}

async function loadHistoryBlob(id: string): Promise<Blob | undefined> {
  const hit = useStudio.getState().history.find((h) => h.id === id);
  if (hit?.audio) return hit.audio;
  return idbGet(id);
}

// A WAV that is only its 44-byte RIFF header carries no samples, so the audio
// element will refuse it. 0.3.x wrote such clips when the PCM frames were still
// in flight at 'done' time; nothing can be recovered, so say what happened
// instead of blaming the sound card.
const HEADER_ONLY = 44;
const EMPTY_CLIP_HINT = '这段音频是空文件（旧版本写入缺陷），请用同样的内容重新合成一次';

function isHeaderOnly(blob: Blob | undefined): boolean {
  return !!blob && blob.size <= HEADER_ONLY;
}

async function playHistoryTrack(id: string): Promise<void> {
  const blob = await loadHistoryBlob(id);
  if (!blob) {
    useStudio.setState({ histId: id, histPlaying: false, histError: '音频文件已丢失（可能已被清理）' });
    return;
  }
  if (isHeaderOnly(blob)) {
    useStudio.setState({ histId: id, histPlaying: false, histProgress: 0, histError: EMPTY_CLIP_HINT });
    return;
  }
  histAudio.pause();
  releaseHistUrl();
  histUrl = URL.createObjectURL(blob);
  histAudio.src = histUrl;
  useStudio.setState({
    histId: id, histPlaying: false, histProgress: 0, histElapsed: 0,
    histDuration: 0, histError: null,
  });
  try {
    await histAudio.play();
    useStudio.setState({ histPlaying: true });
  } catch {
    useStudio.setState({ histPlaying: false, histError: '播放失败，请检查系统音频输出' });
  }
}

function triggerDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// localStorage can be hand-edited and survives upgrades, so treat what comes
// back as untrusted: coerce every field the UI renders and drop rows that
// cannot be repaired. (A record without `chips` used to blank the whole page.)
function loadHistory(): HistoryItem[] {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];

  const out: HistoryItem[] = [];
  let needsHeal = false;
  for (const row of raw as Array<Record<string, unknown>>) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id : '';
    const text = typeof row.text === 'string' ? row.text : '';
    if (!id || !text) continue;
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const createdAt = num(row.createdAt);
    const duration = num(row.duration);
    const hue = num(row.hue);
    const sampleRate = num(row.sampleRate);
    const engine = row.engine === 'local' || row.engine === 'volc' || row.engine === 'ali'
      || row.engine === 'minimax'
      ? row.engine
      : undefined;
    const kind = row.kind === 'tts' || row.kind === 'vc' ? row.kind : undefined;
    const segments = num(row.segments);
    const localEngine = typeof row.localEngine === 'string'
      && (LOCAL_ENGINE_IDS as string[]).includes(row.localEngine)
      ? row.localEngine as LocalEngineId
      : undefined;
    const timeline = Array.isArray(row.timeline)
      ? loadTimeline(row.timeline)
      : [];
    const rawSnapshot = row.snapshot;
    const rawSnapshotVersion = rawSnapshot && typeof rawSnapshot === 'object' && !Array.isArray(rawSnapshot)
      ? (rawSnapshot as Record<string, unknown>).version
      : undefined;
    const snapshot = rawSnapshot !== undefined ? parseGenerationSnapshot(rawSnapshot) : undefined;
    if (rawSnapshot !== undefined && (!snapshot || rawSnapshotVersion !== SNAPSHOT_VERSION)) {
      needsHeal = true;
    }
    out.push({
      id,
      text,
      voiceId: typeof row.voiceId === 'string' ? row.voiceId : '',
      voiceName: typeof row.voiceName === 'string' ? row.voiceName : '未知音色',
      hue: typeof hue === 'number' ? ((hue % 360) + 360) % 360 : 18,
      art: typeof row.art === 'string' && ART_KINDS.includes(row.art) ? row.art : 'bars',
      chips: Array.isArray(row.chips) ? row.chips.filter((c): c is string => typeof c === 'string') : [],
      duration: typeof duration === 'number' ? Math.max(0, duration) : 0,
      createdAt: typeof createdAt === 'number' ? createdAt : Date.now(),
      ...(engine ? { engine } : {}),
      ...(localEngine ? { localEngine } : {}),
      ...(kind ? { kind } : {}),
      ...(kind === 'vc' && typeof row.sourceName === 'string' ? { sourceName: row.sourceName } : {}),
      ...(kind === 'vc' && typeof segments === 'number' ? { segments: Math.max(0, Math.floor(segments)) } : {}),
      ...(typeof sampleRate === 'number' && sampleRate >= 1000 && sampleRate <= 384000 ? { sampleRate } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(timeline.length ? { timeline } : {}),
    });
    if (out.length >= HISTORY_CAP) break;
  }

  // Self-heal: rows that had to be dropped (junk, missing id/text, overflow)
  // or snapshots that were malformed/migrated should not survive into the next launch.
  if (raw.length !== out.length || needsHeal) {
    try {
      saveHistory(out);
    } catch {
      /* storage full / blocked — the in-memory list is still correct */
    }
  }
  return out;
}

function saveHistory(items: HistoryItem[]): void {
  // blobs are not JSON-serializable; persist metadata only
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items.map(({ audio, ...rest }) => rest)));
}

// ---------------------------------------------------------------- snapshots
// The version is also baked in by Vite; main-process app.info() refreshes it
// once the bridge is ready so packaged builds never trust a stale constant.
let cachedAppVersion: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';

async function refreshAppVersion(): Promise<void> {
  try {
    const info = await window.studio?.app?.info?.();
    if (info && typeof info.version === 'string' && info.version) cachedAppVersion = info.version;
  } catch { /* browser preview */ }
}

async function sha256Blob(blob: Blob): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return '';
    const digest = await subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

function baseNameOf(path: unknown): string {
  const s = typeof path === 'string' ? path.trim() : '';
  if (!s) return '';
  const parts = s.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || '';
}

function weightsOf(
  st: Pick<StudioState, 'trainingAssetActive' | 'localEngines'>,
  localEngine: LocalEngineId,
): SnapshotWeights | undefined {
  const active = st.trainingAssetActive[localEngine];
  const info = st.localEngines.find((e) => e.id === localEngine);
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

function localVariantOf(
  st: Pick<StudioState, 'inferEngine' | 'localEngines' | 'localParams'>,
  localEngine: LocalEngineId,
): string | undefined {
  if (localEngine === DEFAULT_LOCAL_PROVIDER_ID) return st.inferEngine || 'torch';
  const info = st.localEngines.find((e) => e.id === localEngine);
  const fromParams = st.localParams[localEngine]?.variant;
  return info?.variant || fromParams || providerDefaultVariant(localEngine) || undefined;
}

function localModelOf(
  st: Pick<StudioState, 'health'>,
  localEngine: LocalEngineId,
): string | undefined {
  if (localEngine === DEFAULT_LOCAL_PROVIDER_ID) {
    const h = st.health;
    const parts = [h?.model_version || '', h?.model || ''].filter(Boolean);
    return parts.length ? parts.join(' / ') : undefined;
  }
  return providerById(localEngine)?.verification?.version || undefined;
}

function effectiveCloudParams(
  st: Pick<StudioState, 'volcParams' | 'aliParams' | 'minimaxParams'>,
  engine: CloudEngineId,
): Record<string, unknown> {
  if (engine === 'volc') return st.volcParams as unknown as Record<string, unknown>;
  if (engine === 'ali') return aliParamsForRun(st.aliParams) as unknown as Record<string, unknown>;
  return st.minimaxParams as unknown as Record<string, unknown>;
}

function dictionaryContextFor(
  st: Pick<StudioState, 'dictionary' | 'volcParams' | 'aliParams' | 'minimaxParams'>,
  engine: TtsEngineId,
  voice: Voice | null,
) {
  return {
    global: st.dictionary,
    voice: voice || null,
    cloudParams: engine === 'local' ? null : effectiveCloudParams(st, engine as CloudEngineId),
  };
}

function dictionaryVoiceFor(
  st: Pick<StudioState, 'engine' | 'localEngine' | 'voices' | 'currentVoiceId'>,
): Voice | null {
  if (st.engine === 'local') {
    return st.voices.find((v) => v.id === st.currentVoiceId && voiceMatchesEngine(v, st.localEngine))
      || st.voices.find((v) => voiceMatchesEngine(v, st.localEngine))
      || null;
  }
  return st.voices.find((v) => v.id === st.currentVoiceId) || st.voices[0] || null;
}

function cloudSeedFor(engine: CloudEngineId, params: Record<string, unknown>): number | null {
  if (engine !== 'ali') return null;
  const seed = params.seed;
  return typeof seed === 'number' && Number.isFinite(seed) ? Math.max(0, Math.floor(seed)) : null;
}

function cloudRequestFor(
  st: Pick<StudioState, 'volcParams' | 'aliParams' | 'minimaxParams'>,
  engine: CloudEngineId,
  text: string,
): CloudTtsRequest {
  if (engine === 'volc') return { jobId: newJobId(), engine: 'volc', text, params: st.volcParams };
  if (engine === 'ali') return { jobId: newJobId(), engine: 'ali', text, params: aliParamsForRun(st.aliParams) };
  return { jobId: newJobId(), engine: 'minimax', text, params: st.minimaxParams };
}

function pickLocalVoiceFor(
  st: Pick<StudioState, 'voices' | 'currentVoiceId'>,
  localEngine: LocalEngineId,
): Voice | null {
  return st.voices.find((v) => v.id === st.currentVoiceId && voiceMatchesEngine(v, localEngine))
    || st.voices.find((v) => voiceMatchesEngine(v, localEngine))
    || null;
}

function vcInfoFromSource(src: VcSource | null): SnapshotVc | undefined {
  if (!src) return undefined;
  return {
    sourceName: src.name,
    segments: src.segments.length,
    ...(src.sourceHash ? { sourceHash: src.sourceHash } : {}),
  };
}

/** Rebuild the snapshot a run would carry if it started with the current state. */
function snapshotForState(st: StudioState, kind: SynthMode): GenerationSnapshot {
  const engine = st.engine;
  if (kind === 'vc') {
    const vc = vcInfoFromSource(st.vcSource);
    if (engine === 'local') {
      const le = st.localEngine;
      const voice = pickLocalVoiceFor(st, le);
      const vp = st.vcParams;
      const req: Record<string, unknown> = {
        source_id: st.vcSource?.sourceId || '',
        voice_id: voice?.id || '',
        speed: vp.speed,
        seed: vp.seed,
        flow_steps: vp.flowSteps,
        stream: vp.stream,
      };
      return buildGenerationSnapshot({
        kind: 'vc',
        engine: 'local',
        localEngine: le,
        text: '',
        voice,
        params: req,
        seed: vp.seed,
        fixedSentenceSeed: null,
        vc,
        variant: localVariantOf(st, le),
        model: localModelOf(st, le),
        weights: weightsOf(st, le),
        appVersion: cachedAppVersion,
      });
    }
    const cloudEngine = engine as CloudEngineId;
    const params = effectiveCloudParams(st, cloudEngine);
    return buildGenerationSnapshot({
      kind: 'vc',
      engine: cloudEngine,
      text: '',
      params,
      seed: cloudSeedFor(cloudEngine, params),
      fixedSentenceSeed: null,
      vc,
      appVersion: cachedAppVersion,
    });
  }

  if (engine === 'local') {
    const le = st.localEngine;
    const localParameters = st.localParams[le] || providerParamDefaults(le);
    const noRef = isProviderNoRef(le, localParameters);
    const voice = noRef ? null : pickLocalVoiceFor(st, le);
    const p = st.synthParams;
    const builtin = isBuiltinProvider(le);
    const nativeLongText = isNativeLongText(le);
    const resolved = resolveDictionaryForRun(st.text, 'local', le, dictionaryContextFor(st, 'local', voice));
    const text = resolved ? resolved.finalText : st.text;
    const localStreamOn = nativeLongText ? true : st.localStream;
    const wantTimestamps = !nativeLongText;
    let req: Record<string, unknown>;
    let expression: { chips: string[]; customInstruct: string } | undefined;
    if (builtin) {
      const instruct = buildExpressionInstruct(st.chips, st.customInstruct);
      expression = { chips: [...st.chips], customInstruct: st.customInstruct };
      req = {
        voice_id: voice?.id || '',
        text,
        instruct,
        seed: p.seed ?? 0,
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
        text,
        voice || { id: '', prompt_lang: 'auto' },
        localParameters,
        { ...p, seed: p.seed ?? 0, stream: localStreamOn, timestamps: wantTimestamps },
      ) as unknown as Record<string, unknown>;
    }
    return buildGenerationSnapshot({
      kind: 'tts',
      engine: 'local',
      localEngine: le,
      text,
      voice: voice || null,
      params: req,
      providerParams: builtin ? undefined : localParameters,
      expression,
      seed: p.seed,
      fixedSentenceSeed: p.fixedSentenceSeed,
      variant: localVariantOf(st, le),
      model: localModelOf(st, le),
      weights: weightsOf(st, le),
      appVersion: cachedAppVersion,
    });
  }

  const cloudEngine = engine as CloudEngineId;
  const voice = dictionaryVoiceFor(st);
  const resolved = resolveDictionaryForRun(
    st.text, cloudEngine, st.localEngine, dictionaryContextFor(st, cloudEngine, voice),
  );
  const text = resolved ? resolved.finalText : st.text;
  const params = applyCloudDictionaryParams(cloudEngine, effectiveCloudParams(st, cloudEngine), resolved);
  return buildGenerationSnapshot({
    kind: 'tts',
    engine: cloudEngine,
    text,
    params,
    seed: cloudSeedFor(cloudEngine, params),
    fixedSentenceSeed: null,
    appVersion: cachedAppVersion,
  });
}

export function loadTimeline(raw: unknown): SentenceStamp[] {
  if (!Array.isArray(raw)) return [];
  const out: SentenceStamp[] = [];
  for (const row of raw as Array<Record<string, unknown>>) {
    if (!row || typeof row !== 'object') continue;
    const index = typeof row.index === 'number' && Number.isFinite(row.index) ? Math.max(0, Math.floor(row.index)) : out.length;
    const text = typeof row.text === 'string' ? row.text : '';
    const start = typeof row.start === 'number' && Number.isFinite(row.start) ? Math.max(0, row.start) : 0;
    const end = typeof row.end === 'number' && Number.isFinite(row.end) ? Math.max(start, row.end) : start;
    if (!text) continue;
    out.push({ index, text, start, end });
    if (out.length >= 500) break;
  }
  return out;
}

const SYNTH_KEY = 'cosy-synth-params';
const SYNTH_LANGS = ['auto', 'zh', 'en', 'ja', 'ko', 'de', 'es', 'fr', 'it', 'ru'];

// Settings are typed by hand into localStorage too, so clamp everything back
// into the range the backend accepts before it reaches a request.
function loadSynthParams(): { params: SynthParams; dirty: boolean } {
  const p: SynthParams = { ...SYNTH_DEFAULTS };
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(SYNTH_KEY) || 'null');
  } catch {
    return { params: p, dirty: false };
  }
  if (!raw || typeof raw !== 'object') return { params: p, dirty: false };
  const row = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb);
  const seed = row.seed;
  return {
    params: {
      speed: Math.round(num(row.speed, 0.5, 2, p.speed) * 100) / 100,
      seed: typeof seed === 'number' && Number.isFinite(seed) ? Math.max(0, Math.floor(seed)) : null,
      fixedSentenceSeed: typeof row.fixedSentenceSeed === 'boolean' ? row.fixedSentenceSeed : p.fixedSentenceSeed,
      topK: Math.round(num(row.topK, 1, 100, p.topK)),
      flowSteps: Math.round(num(row.flowSteps, 2, 40, p.flowSteps)),
      maxRatio: Math.round(num(row.maxRatio, 2, 60, p.maxRatio)),
      minRatio: Math.round(num(row.minRatio, 1, 20, p.minRatio)),
      sentMinLen: Math.round(num(row.sentMinLen, 4, 80, p.sentMinLen)),
      sentencePause: Math.round(num(row.sentencePause, 0, 3, p.sentencePause) * 100) / 100,
      textFrontend: typeof row.textFrontend === 'boolean' ? row.textFrontend : p.textFrontend,
      lang: typeof row.lang === 'string' && SYNTH_LANGS.includes(row.lang) ? row.lang : p.lang,
    },
    dirty: true,
  };
}

const initialSynth = loadSynthParams();

// ---- session restore -------------------------------------------------------
// Reopening the app should feel like coming back to the desk, not a fresh
// boot: the voice, the draft text and the instruct chips all come back the
// way the user left them. Same trust posture as the other localStorage files:
// clamp every field, drop junk, keep going on parse errors.
const SESSION_KEY = 'cosy-session';

function loadSession(): { voiceId: string; text: string; chips: string[]; customInstruct: string } {
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return { voiceId: '', text: '', chips: [], customInstruct: '' };
  }
  if (!raw || typeof raw !== 'object') return { voiceId: '', text: '', chips: [], customInstruct: '' };
  const row = raw as Record<string, unknown>;
  return {
    voiceId: typeof row.voiceId === 'string' ? row.voiceId : '',
    text: typeof row.text === 'string' ? row.text.slice(0, 50000) : '',
    chips: Array.isArray(row.chips)
      ? row.chips.filter((c): c is string => typeof c === 'string' && INSTRUCT_CHIPS.some((k) => k.label === c))
      : [],
    customInstruct: typeof row.customInstruct === 'string' ? row.customInstruct.slice(0, 500) : '',
  };
}

const initialSession = loadSession();

// ---- AI polish options -----------------------------------------------------
// Same posture as every other localStorage file: clamp and validate on read
// and on write, so a hand-edited density or an over-long wish cannot reach the
// request builder.
const POLISH_OPTS_KEY = 'cosy-polish-opts';

export const POLISH_OPTS_DEFAULT: PolishOpts = {
  preserveWords: true,
  density: 'medium',
  extra: '',
};

function sanitizePolishOpts(raw: unknown): PolishOpts {
  if (!raw || typeof raw !== 'object') return { ...POLISH_OPTS_DEFAULT };
  const r = raw as Record<string, unknown>;
  const density: PolishOpts['density'] =
    r.density === 'light' || r.density === 'medium' || r.density === 'rich'
      ? r.density
      : POLISH_OPTS_DEFAULT.density;
  return {
    preserveWords: typeof r.preserveWords === 'boolean' ? r.preserveWords : POLISH_OPTS_DEFAULT.preserveWords,
    density,
    extra: typeof r.extra === 'string' ? r.extra.slice(0, POLISH_EXTRA_MAX) : '',
  };
}

function loadPolishOpts(): PolishOpts {
  try {
    return sanitizePolishOpts(JSON.parse(localStorage.getItem(POLISH_OPTS_KEY) || 'null'));
  } catch {
    return { ...POLISH_OPTS_DEFAULT };
  }
}

const initialPolishOpts = loadPolishOpts();

const DICTIONARY_KEY = 'cosy-dictionary';
function loadDictionary(): DictionaryEntry[] {
  try {
    return parseDictionaryStorage(localStorage.getItem(DICTIONARY_KEY));
  } catch {
    return [];
  }
}
const initialDictionary = loadDictionary();

const TONE_KEY = 'cosy-tone-presets';
const TONE_CAP = 40;

// Same posture as history: the file is hand-editable, so repair instead of
// trusting it. A preset missing its params would crash the chip row on load.
function loadTonePresets(): TonePreset[] {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(TONE_KEY) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const d = SYNTH_DEFAULTS;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb);
  const out: TonePreset[] = [];
  for (const row of raw as Array<Record<string, unknown>>) {
    if (!row || typeof row !== 'object') continue;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!name) continue;
    const p = (row.params && typeof row.params === 'object' ? row.params : {}) as Record<string, unknown>;
    const engine = normalizePresetEngine(row.engine);
    const values = capturePresetValues(engine, row.values);
    out.push({
      id: typeof row.id === 'string' && row.id ? row.id : `t_${out.length}_${Date.now()}`,
      name: name.slice(0, 40),
      engine,
      chips: engine === DEFAULT_LOCAL_PROVIDER_ID && Array.isArray(row.chips)
        ? row.chips.filter((c): c is string => typeof c === 'string')
        : [],
      customInstruct: engine === DEFAULT_LOCAL_PROVIDER_ID && typeof row.customInstruct === 'string'
        ? row.customInstruct : '',
      params: {
        speed: Math.round(num(p.speed, 0.5, 2, d.speed) * 100) / 100,
        fixedSentenceSeed: typeof p.fixedSentenceSeed === 'boolean' ? p.fixedSentenceSeed : d.fixedSentenceSeed,
        topK: Math.round(num(p.topK, 1, 100, d.topK)),
        flowSteps: Math.round(num(p.flowSteps, 2, 40, d.flowSteps)),
        maxRatio: Math.round(num(p.maxRatio, 2, 60, d.maxRatio)),
        minRatio: Math.round(num(p.minRatio, 1, 20, d.minRatio)),
        sentMinLen: Math.round(num(p.sentMinLen, 4, 80, d.sentMinLen)),
        sentencePause: Math.round(num(p.sentencePause, 0, 3, d.sentencePause) * 100) / 100,
        textFrontend: typeof p.textFrontend === 'boolean' ? p.textFrontend : d.textFrontend,
        lang: typeof p.lang === 'string' && SYNTH_LANGS.includes(p.lang) ? p.lang : d.lang,
      },
      ...(values ? { values } : {}),
      createdAt: typeof row.createdAt === 'number' ? row.createdAt : Date.now(),
    });
    if (out.length >= TONE_CAP) break;
  }
  return out;
}

function saveTonePresets(items: TonePreset[]): void {
  try {
    localStorage.setItem(TONE_KEY, JSON.stringify(items));
  } catch {
    /* storage full — the in-memory list is still usable this session */
  }
}

// ---- cloud engine state ----------------------------------------------------
const ENGINE_KEY = 'cosy-engine';
const VOLC_KEY = 'cosy-volc-params';
const ALI_KEY = 'cosy-ali-params';
const MINIMAX_KEY = 'cosy-minimax-params';
const LOCAL_STREAM_KEY = 'cosy-local-stream';

function loadLocalStream(): boolean {
  try {
    return localStorage.getItem(LOCAL_STREAM_KEY) !== '0';
  } catch {
    return true;
  }
}

const SYNTH_MODE_KEY = 'cosy-synth-mode';
const VC_PARAMS_KEY = 'cosy-vc-params';

function loadSynthMode(): SynthMode {
  try {
    return localStorage.getItem(SYNTH_MODE_KEY) === 'vc' ? 'vc' : 'tts';
  } catch {
    return 'tts';
  }
}

function sanitizeVcParams(raw: unknown): VcParams {
  const d = VC_DEFAULTS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb);
  const seed = r.seed;
  return {
    speed: Math.round(num(r.speed, 0.5, 2, d.speed) * 100) / 100,
    flowSteps: Math.round(num(r.flowSteps, 2, 40, d.flowSteps)),
    seed: typeof seed === 'number' && Number.isFinite(seed) ? Math.max(0, Math.floor(seed)) : null,
    stream: typeof r.stream === 'boolean' ? r.stream : d.stream,
  };
}

function loadVcParams(): VcParams {
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(VC_PARAMS_KEY) || 'null');
  } catch {
    return { ...VC_DEFAULTS };
  }
  return sanitizeVcParams(raw);
}

const initialSynthMode = loadSynthMode();
const initialVcParams = loadVcParams();

function loadEngine(): TtsEngineId {
  try {
    const v = localStorage.getItem(ENGINE_KEY);
    if (v === 'volc' || v === 'ali' || v === 'minimax') return v;
  } catch {
    /* storage blocked */
  }
  return 'local';
}

// Same posture as history: localStorage is hand-editable, so clamp/validate
// what comes back and write the repaired copy out so junk does not survive the
// next launch.
function loadStoredParams<T>(key: string, sanitize: (raw: unknown) => T, defaults: T): T {
  let raw: unknown = null;
  let present = false;
  try {
    const text = localStorage.getItem(key);
    if (text != null) {
      present = true;
      raw = JSON.parse(text);
    }
  } catch {
    return sanitize(defaults);
  }
  if (!present) return sanitize(defaults);
  const clean = sanitize(raw);
  try {
    if (JSON.stringify(clean) !== JSON.stringify(raw)) localStorage.setItem(key, JSON.stringify(clean));
  } catch {
    /* storage full — the in-memory copy is still correct */
  }
  return clean;
}

const initialEngine = loadEngine();
const initialVolcParams = loadStoredParams(VOLC_KEY, sanitizeVolcParams, VOLC_DEFAULTS);
const initialAliParams = loadStoredParams(ALI_KEY, sanitizeAliParams, ALI_DEFAULTS);
const initialMinimaxParams = loadStoredParams(MINIMAX_KEY, sanitizeMinimaxParams, MINIMAX_DEFAULTS);

// ---- external local engines (IndexTTS-2.5 / GPT-SoVITS V5) ------------------
const LOCAL_ENGINE_KEY = 'cosy-local-engine';
const LOCAL_PARAMS_KEY = 'cosy-local-engine-params';

function sanitizeLocalParams(raw: unknown): LocalEngineParams {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const out: LocalEngineParams = {};
  for (const id of LOCAL_PROVIDER_IDS) out[id] = sanitizeProviderParams(id, r[id]);
  return out;
}

function loadLocalEngine(): LocalEngineId {
  try {
    return normalizeLocalEngine(localStorage.getItem(LOCAL_ENGINE_KEY));
  } catch {
    return 'cosyvoice';
  }
}

const initialLocalEngine = loadLocalEngine();
const initialLocalParams = loadStoredParams(LOCAL_PARAMS_KEY, sanitizeLocalParams, LOCAL_ENGINE_PARAMS_DEFAULT);

export const useStudio = create<StudioState>((set, get) => ({
  view: 'square',
  settingsTab: 'studio',
  downloadsFocus: null,
  theme: (localStorage.getItem('cosy-studio-theme') as 'light' | 'dark') || 'light',
  lang: loadLang(),
  serverOnline: false,
  serverPhase: 'stopped',
  serverSince: null,
  serverHint: '',
  serverAttempt: 0,
  serverElapsedMs: 0,
  applyServerState: (s) => {
    const online = !!s.running;
    set({
      serverOnline: online,
      serverPhase: online ? 'ready' : s.phase,
      serverSince: s.startedAt,
      serverHint: s.hint || '',
      serverAttempt: s.attempt || 0,
      serverElapsedMs: s.elapsedMs || 0,
    });
  },
  ensureBackend: async () => {
    const bridge = typeof window !== 'undefined' ? window.studio?.server : undefined;
    if (!bridge) return false;
    // paint the ring immediately; main will broadcast the authoritative phase
    set((s) => (s.serverOnline ? {} : { serverPhase: 'starting', serverHint: s.serverHint || '正在启动推理服务…' }));
    try {
      const r = await bridge.start();
      get().applyServerState(r);
      if (!r.ok) return false;
      await get().bootstrap();
      return get().serverOnline;
    } catch {
      return false;
    }
  },
  health: null,
  models: [],
  modelSwitching: false,
  modelError: null,
  keepMode: 'always',
  resident: 'cuda',
  keepSaving: false,
  devicePref: 'auto' as DevicePref,
  activeDevice: 'cpu',
  devices: [],
  deviceSaving: false,
  inferEngine: 'torch' as EngineId,
  engines: [],
  engineSaving: false,
  ovModelDir: '',
  torchFp16: false,
  sysInfo: null,
  localEngine: initialLocalEngine,
  localEngines: [],
  localEngineSaving: false,
  localEngineError: '',
  localParams: initialLocalParams,
  trainingAssets: {},
  trainingAssetActive: {},
  trainingAssetModelKey: {},
  weightSwitching: '',
  weightError: '',
  weightModalEngine: '',
  voices: [],
  hiddenVoices: [],
  currentVoiceId: initialSession.voiceId,
  search: '',

  text: initialSession.text,
  chips: initialSession.chips,
  customInstruct: initialSession.customInstruct,
  synthMode: initialSynthMode,
  vcSource: null,
  vcUploading: false,
  vcError: '',
  vcNotice: '',
  vcParams: initialVcParams,
  lastRunKind: null,
  lastRunEngine: null,
  lastRunText: '',
  lastTimeline: [],
  dictionary: initialDictionary,
  polishOpts: initialPolishOpts,
  polish: {
    status: 'idle', reqId: '', target: 'local', source: '', result: null, error: '', startedAt: 0,
    closedSet: false, preserveWords: true, localEngine: '', voxcpmMode: '', dictionary: [],
  },
  polishUndo: null,
  polishOpen: false,
  synthParams: initialSynth.params,
  synthDirty: initialSynth.dirty,
  localStream: loadLocalStream(),
  tonePresets: loadTonePresets(),
  lastRunSeed: null,
  status: 'idle',
  genProgress: 0,
  genTotal: 0,
  genDone: 0,
  playProgress: 0,
  pcmError: null,
  waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
  liveBars: 0,
  playedRatio: 0,
  timeLabel: '00:00 / 00:00',
  paused: false,
  hasAudio: false,
  lastMetrics: null,
  serviceConfig: null,
  localApiKey: loadLocalApiKey(),

  engine: initialEngine,
  cloud: null,
  volcParams: initialVolcParams,
  aliParams: initialAliParams,
  minimaxParams: initialMinimaxParams,
  cloudVoices: loadCloudVoices(),
  cloudCatalogs: {},
  cloudVoiceStatus: {},
  lastSampleRate: SAMPLE_RATE,
  ignoredTags: [],
  runLabel: null,

  history: loadHistory(),
  historyOpen: false,
  modalVoice: null,

  installJob: null,
  dialog: null,
  beginInstall: (job) => set({
    installJob: {
      kind: job.kind,
      title: job.title,
      subtitle: job.subtitle,
      percent: 0,
      phase: 'extract',
      stage: '准备解压…',
      canPause: job.canPause,
      canCancel: job.canCancel,
      paused: false,
      pausing: false,
      cancelling: false,
      minimized: false,
    },
  }),
  patchInstall: (patch) => set((s) => (s.installJob ? { installJob: { ...s.installJob, ...patch } } : {})),
  finishInstall: (patch) => set((s) => (s.installJob ? { installJob: { ...s.installJob, ...patch, percent: 100 } } : {})),
  clearInstall: () => set({ installJob: null }),
  restartHint: null,
  setRestartHint: (reason) => set({ restartHint: reason }),
  clearRestartHint: () => set({ restartHint: null }),
  showDialog: (dialog) => set({ dialog }),
  closeDialog: () => set({ dialog: null }),
  reconnectBackend: async () => {
    const bridge = typeof window !== 'undefined' ? window.studio?.server : undefined;
    try {
      if (bridge) {
        set({ serverPhase: 'starting', serverHint: '正在重启推理服务…' });
        const r = await bridge.restart();
        get().applyServerState(r);
        if (!r.ok) { set({ serverOnline: false }); return false; }
      }
      // give the server a beat, then run the normal bootstrap so voices/models refresh
      await new Promise((r) => setTimeout(r, 300));
      await get().bootstrap();
      return get().serverOnline;
    } catch {
      set({ serverOnline: false });
      return false;
    }
  },

  histId: null,
  histPlaying: false,
  histProgress: 0,
  histElapsed: 0,
  histDuration: 0,
  histError: null,

  playHistory: async (id) => {
    if (get().histId === id && histAudio.src) {
      try { await histAudio.play(); } catch { /* keep state */ }
      return;
    }
    await playHistoryTrack(id);
  },
  reproduceHistory: async (id) => {
    const st = get();
    if (st.status === 'generating' || startingRun !== 0) {
      return { ok: false, reason: 'busy', exact: false, diffs: [] };
    }
    const item = st.history.find((x) => x.id === id);
    const saved = item?.snapshot ? parseGenerationSnapshot(item.snapshot) : null;
    if (!item || !saved) return { ok: false, reason: 'no-snapshot', exact: false, diffs: [] };

    get().setSynthMode(saved.kind);
    if (saved.kind === 'tts') get().setText(item.text);

    if (saved.engine === 'local') {
      get().setEngine('local');
      const target = normalizeLocalEngine(saved.localEngine);
      if (get().localEngine !== target) {
        const switched = await get().setLocalEngine(target);
        if (!switched) {
          const nowEngine = get().localEngine;
          const diffs: SnapshotDiff[] = [{
            key: 'localEngine',
            title: '本地模型',
            from: providerName(target),
            to: `${providerName(nowEngine)} · 无法切换`,
          }];
          if (!get().serverOnline) {
            diffs.push({ key: 'runtime:server', title: '推理服务', from: '在线', to: '离线' });
          }
          return { ok: true, exact: false, diffs };
        }
      }
      if (saved.voiceId) {
        const voice = get().voices.find((v) => v.id === saved.voiceId);
        if (voice) get().selectVoice(voice.id);
      }
      if (saved.kind === 'tts') {
        const le = get().localEngine;
        if (isBuiltinProvider(le)) {
          const chips = saved.expression
            ? saved.expression.chips.filter((label) => INSTRUCT_CHIPS.some((c) => c.label === label))
            : [];
          const custom = saved.expression
            ? saved.expression.customInstruct
            : (typeof saved.params.instruct === 'string' ? saved.params.instruct : '');
          set({ chips, customInstruct: custom });
        } else if (saved.providerParams) {
          const patch = { ...saved.providerParams };
          delete patch.variant;
          if (Object.keys(patch).length) get().setLocalParams(le, patch);
        }
        const synth = synthParamsFromSnapshot(saved);
        if (Object.keys(synth).length) get().setSynthParams(synth);
      } else {
        const vcPatch = vcParamsFromSnapshot(saved);
        if (Object.keys(vcPatch).length) get().setVcParams(vcPatch);
      }
    } else {
      get().setEngine(saved.engine);
      if (saved.engine === 'volc') get().setVolcParams(saved.params as Partial<VolcParams>);
      else if (saved.engine === 'ali') get().setAliParams(saved.params as Partial<AliParams>);
      else get().setMinimaxParams(saved.params as Partial<MinimaxParams>);
    }

    const current = snapshotForState(get(), saved.kind);
    const diffs: SnapshotDiff[] = diffGenerationSnapshots(saved, current);
    const now = get();
    if (saved.engine === 'local') {
      if (!now.serverOnline) {
        diffs.push({ key: 'runtime:server', title: '推理服务', from: '在线', to: '离线' });
      }
    } else {
      if (!now.cloud?.secrets?.[saved.engine]?.set) {
        diffs.push({ key: 'runtime:cloud', title: '云端 API', from: '已配置', to: '未配置' });
      }
      if (saved.kind === 'vc') {
        const asrKey = now.cloud?.prefs?.asrKeyMode === 'custom'
          ? now.cloud?.secrets?.asr?.set
          : now.cloud?.secrets?.ali?.set;
        if (!asrKey) {
          diffs.push({ key: 'runtime:asr', title: '语音识别 API', from: '已配置', to: '未配置' });
        }
      }
    }
    return { ok: true, exact: diffs.length === 0, diffs };
  },
  toggleHistoryPlay: async (id) => {
    if (get().histId === id && histAudio.src) {
      if (histAudio.paused) {
        try { await histAudio.play(); } catch { set({ histError: '播放失败' }); }
      } else {
        histAudio.pause();
      }
      return;
    }
    await playHistoryTrack(id);
  },
  stopHistory: () => {
    histAudio.pause();
    histAudio.currentTime = 0;
    set({ histPlaying: false, histProgress: 0, histElapsed: 0 });
  },
  downloadHistory: async (id) => {
    const h = get().history.find((x) => x.id === id);
    const blob = await loadHistoryBlob(id);
    if (!blob) { set({ histError: '音频文件已丢失（可能已被清理）' }); return; }
    if (isHeaderOnly(blob)) { set({ histError: EMPTY_CLIP_HINT }); return; }
    triggerDownload(blob, `cosyvoice_${h?.voiceId || 'voice'}_${id.replace(/^h_/, '')}.wav`);
  },
  exportHistory: async (ids) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const nameOf = (id: string) => {
      const h = get().history.find((x) => x.id === id);
      const d = new Date(h?.createdAt || Date.now());
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
      return `cosyvoice_${h?.voiceId || 'voice'}_${stamp}.wav`;
    };

    const items: { id: string; name: string; data: Uint8Array<ArrayBuffer> }[] = [];
    let missing = 0;
    for (const id of ids) {
      const blob = await loadHistoryBlob(id);
      if (!blob || isHeaderOnly(blob)) { missing += 1; continue; }
      items.push({ id, name: nameOf(id), data: new Uint8Array(await blob.arrayBuffer()) });
    }
    if (items.length === 0) return { ok: 0, failed: missing, canceled: false };

    // Electron: one folder picker + one write pass. A plain <a download> per
    // clip would show a Save-As dialog for every single file.
    const bridge = typeof window !== 'undefined' ? window.studio?.media?.exportBatch : undefined;
    if (bridge) {
      try {
        const r = await bridge(items.map(({ name, data }) => ({ name, data })));
        return { ok: r.ok, failed: r.failed + missing, canceled: !!r.canceled };
      } catch {
        /* fall through to the browser path */
      }
    }

    let ok = 0;
    let failed = missing;
    for (const it of items) {
      triggerDownload(new Blob([it.data], { type: 'audio/wav' }), it.name);
      ok += 1;
      await new Promise((r) => setTimeout(r, 420));
    }
    return { ok, failed, canceled: false };
  },

  exportFile: async (name, text, mime = 'text/plain;charset=utf-8') => {
    const bytes = new TextEncoder().encode(text);
    const bridge = typeof window !== 'undefined' ? window.studio?.media?.exportBatch : undefined;
    if (bridge) {
      try {
        const r = await bridge([{ name, data: bytes }]);
        return !r.canceled && r.ok > 0;
      } catch {
        /* fall through to the browser path */
      }
    }
    triggerDownload(new Blob([bytes], { type: mime }), name);
    return true;
  },

  setView: (view) => set(view === 'settings' ? { view, settingsTab: 'studio' } : { view }),
  openSettings: (tab = 'studio') => set({ view: 'settings', settingsTab: tab }),
  openDownloads: (engine) => set((s) => ({ view: 'settings', settingsTab: 'downloads', downloadsFocus: { engine, nonce: (s.downloadsFocus?.nonce || 0) + 1 } })),
  setServiceConfig: async (patch) => {
    try {
      const cfg = await api.postService(patch);
      set({ serviceConfig: cfg });
    } catch { /* keep previous */ }
  },
  setLocalApiKey: (key) => {
    const clean = key.trim();
    localStorage.setItem('cosy-api-key', clean);
    api.setApiKey(clean);
    set({ localApiKey: clean });
  },
  setEngine: (engine) => {
    try { localStorage.setItem(ENGINE_KEY, engine); } catch { /* storage blocked */ }
    set({ engine });
    void api.postSettings({ last_transport: engine }).catch(() => {});
  },
  setLocalEngine: async (id) => {
    const st = get();
    if (st.localEngine === id) return true;
    if (st.localEngineSaving) return false;
    if (!st.serverOnline) {
      set({ localEngineError: '推理服务离线，先启动后端' });
      return false;
    }
    const info = st.localEngines.find((e) => e.id === id);
    if (info && !isProviderUsable(id, info)) {
      set({ localEngineError: `${providerName(id)} 尚未安装，请前往 设置 → 下载管理 完成安装` });
      return false;
    }
    set({ localEngineSaving: true, localEngineError: '' });
    try {
      const r = await api.postSettings({ local_engine: id });
      const next = normalizeLocalEngine(r.local_engine ?? id);
      let engines = st.localEngines;
      try {
        const g = await api.getEngines();
        if (Array.isArray(g.engines)) engines = g.engines;
      } catch { /* older server */ }
      let health = st.health;
      try { health = await api.getHealth(); } catch { /* noop */ }
      try { localStorage.setItem(LOCAL_ENGINE_KEY, next); } catch { /* storage blocked */ }
      set((s) => ({
        localEngine: next,
        localEngines: engines,
        ...(health ? { health } : {}),
        currentVoiceId: pickVoiceForEngine(s.voices, s.currentVoiceId, next),
        lastSampleRate: sampleRateOf(next),
      }));
      return true;
    } catch (e) {
      set({ localEngineError: e instanceof Error ? e.message : '切换本地引擎失败' });
      return false;
    } finally {
      set({ localEngineSaving: false });
    }
  },
  openWeightModal: (engine) => {
    const st = get();
    const eid = engine || (st.engine === 'local' ? st.localEngine : '');
    if (st.engine !== 'local' || eid !== st.localEngine) return;
    if (!['cosyvoice', 'gsv5', 'voxcpm'].includes(eid)) return;
    if (eid === 'cosyvoice' && st.inferEngine.startsWith('ov')) return;
    set({ weightModalEngine: eid, weightError: '' });
  },
  closeWeightModal: () => set({ weightModalEngine: '', weightError: '' }),
  refreshTrainingAssets: async (engine) => {
    const ids = engine ? [engine] : ['cosyvoice', 'gsv5', 'voxcpm'];
    const assets = { ...get().trainingAssets };
    const active = { ...get().trainingAssetActive };
    const modelKeys = { ...get().trainingAssetModelKey };
    await Promise.all(ids.map(async (eid) => {
      if (eid === 'index25') return;
      try {
        const r = await api.trainingAssets(eid);
        assets[eid] = Array.isArray(r.assets) ? r.assets : [];
        if (r.active) active[eid] = r.active;
        if (r.current_model_key !== undefined) modelKeys[eid] = r.current_model_key;
      } catch { /* backend offline or older server */ }
    }));
    set({ trainingAssets: assets, trainingAssetActive: active, trainingAssetModelKey: modelKeys });
  },
  activateTrainingAsset: async (engine, assetId) => {
    const st = get();
    if (st.weightSwitching || st.localEngineSaving || st.modelSwitching) return false;
    set({ weightSwitching: engine, weightError: '' });
    try {
      const r = await api.activateTrainingAsset(engine, assetId);
      let localEngines = get().localEngines;
      if (r.engines) {
        localEngines = Object.values(r.engines);
      } else {
        try {
          const g = await api.getEngines();
          if (Array.isArray(g.engines)) localEngines = g.engines;
        } catch { /* older server */ }
      }
      let health = get().health;
      try { health = await api.getHealth(); } catch { /* noop */ }
      const active = { ...get().trainingAssetActive };
      if (r.active) active[engine] = r.active;
      set((s) => ({
        trainingAssetActive: active,
        localEngines,
        ...(health ? { health } : {}),
      }));
      if (engine === 'cosyvoice') {
        try { const m = await api.getModels(); set({ models: m.models }); } catch { /* noop */ }
      }
      await get().refreshTrainingAssets(engine);
      return true;
    } catch (e) {
      set({ weightError: e instanceof Error ? e.message : '切换训练权重失败' });
      return false;
    } finally {
      set({ weightSwitching: '' });
    }
  },
  setLocalEngineConfig: async (id, patch) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.providers : undefined;
    const legacy = typeof window !== 'undefined' ? window.studio?.engines : undefined;
    if (!bridge && !legacy) {
      set({ localEngineError: '仅桌面版支持配置本地引擎' });
      return false;
    }
    if (get().localEngineSaving) return false;
    set({ localEngineSaving: true, localEngineError: '' });
    const curVariant = get().localEngines.find((e) => e.id === id)?.variant;
    const variantChanged = patch.variant !== undefined && (!curVariant || curVariant !== patch.variant);
    const sendPatch = id === 'gsv5' && variantChanged
      && patch.gpt_weights === undefined && patch.sovits_weights === undefined
      ? { ...patch, gpt_weights: '', sovits_weights: '' }
      : patch;
    try {
      const r = bridge ? await bridge.configure(id, sendPatch) : await legacy!.configure(id, sendPatch);
      if (!r.ok) throw new Error(r.message || '保存引擎配置失败');
      if (patch.variant) {
        const field = providerById(id)?.param_schema.find((f) => f.type === 'variant');
        if (field) get().setLocalParams(id, { [field.key]: patch.variant });
      }
      if (get().serverOnline) {
        try {
          await api.reloadLocalEngine(id);
        } catch (e) {
          throw new Error(e instanceof Error ? e.message : '重启引擎失败');
        }
      }
      await get().refreshLocalEngines();
      if (id === 'cosyvoice' || id === 'gsv5' || id === 'voxcpm') void get().refreshTrainingAssets(id);
      return true;
    } catch (e) {
      set({ localEngineError: e instanceof Error ? e.message : '保存引擎配置失败' });
      await get().refreshLocalEngines();
      return false;
    } finally {
      set({ localEngineSaving: false });
    }
  },
  refreshLocalEngines: async () => {
    try {
      const r = await api.getEngines();
      let health: HealthPayload | null = null;
      try { health = await api.getHealth(); } catch { /* noop */ }
      const next = normalizeLocalEngine(r.current || health?.local_engine || get().localEngine);
      set((s) => ({
        localEngines: Array.isArray(r.engines) ? r.engines : s.localEngines,
        ...(next !== s.localEngine ? {
          localEngine: next,
          currentVoiceId: pickVoiceForEngine(s.voices, s.currentVoiceId, next),
          lastSampleRate: sampleRateOf(next),
        } : {}),
        ...(health ? { health } : {}),
      }));
    } catch {
      /* offline: keep the last known engine list */
    }
  },
  setLocalParams: (engine, patch) => {
    const next = sanitizeLocalParams({
      ...get().localParams,
      [engine]: { ...(get().localParams[engine] || {}), ...patch },
    });
    try { localStorage.setItem(LOCAL_PARAMS_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ localParams: next });
  },
  resetLocalParams: (engine) => {
    const next = sanitizeLocalParams({
      ...get().localParams,
      [engine]: providerParamDefaults(engine),
    });
    try { localStorage.setItem(LOCAL_PARAMS_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ localParams: next });
  },
  refreshCloud: async () => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return;
    try { set({ cloud: await bridge.config() }); } catch { /* offline — keep the last view */ }
  },
  setCloudSecret: async (id, value) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return { ok: false, message: '需要在桌面版中保存 API Key' };
    try {
      const next = await bridge.setSecret(id, value);
      const provider = id === 'volc' || id === 'ali' || id === 'minimax' ? id : null;
      if (provider) {
        set((s) => ({
          cloud: next,
          cloudCatalogs: withoutProvider(s.cloudCatalogs, provider),
          cloudVoiceStatus: withoutProvider(s.cloudVoiceStatus, provider),
        }));
      } else {
        set({ cloud: next });
      }
      return { ok: true, message: '' };
    } catch (e) {
      // drop the Electron invoke wrapper so the user sees "Key 格式不对";
      // never echo a message that happens to contain the key itself
      const raw = e instanceof Error ? e.message : '';
      const msg = raw
        .replace(/^Error invoking remote method '[^']+':\s*/, '')
        .replace(/^\w*Error:\s*/, '')
        .trim();
      const leaks = typeof value === 'string' && value !== ''
        && (msg.includes(value) || msg.includes(value.trim()));
      return { ok: false, message: leaks || !msg ? '保存失败，请稍后再试' : msg };
    }
  },
  setCloudPrefs: async (patch) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return { ok: false, message: '需要在桌面版中保存设置' };
    try {
      const next = await bridge.setPrefs(patch);
      const endpointChanged = patch.aliRegion !== undefined || patch.aliWorkspace !== undefined
        || patch.minimaxRegion !== undefined || patch.minimaxGroupId !== undefined;
      if (endpointChanged) set({ cloud: next, cloudCatalogs: {}, cloudVoiceStatus: {} });
      else set({ cloud: next });
      return { ok: true, message: '' };
    } catch (e) {
      const raw = e instanceof Error ? e.message : '';
      const msg = raw
        .replace(/^Error invoking remote method '[^']+':\s*/, '')
        .replace(/^\w*Error:\s*/, '')
        .trim();
      return { ok: false, message: msg || '设置保存失败，请稍后再试' };
    }
  },
  testCloud: async (req) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return { ok: false, message: '需要在桌面版中测试云端连接' };
    try {
      return await bridge.test(req);
    } catch {
      return { ok: false, message: '测试失败，请稍后再试' };
    }
  },
  transcribeAudio: async (req) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) {
      return { ok: false, code: 'bad_request', message: '需要在桌面版中使用云语音识别' };
    }
    try {
      return await bridge.asrTranscribe(req);
    } catch {
      return { ok: false, code: 'server', message: '语音识别失败，请稍后再试' };
    }
  },
  cancelTranscribe: async (reqId) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return false;
    try {
      return (await bridge.asrCancel(reqId)).ok;
    } catch {
      return false;
    }
  },
  testAsr: async () => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return { ok: false, message: '需要在桌面版中测试语音识别' };
    try {
      return await bridge.asrTest();
    } catch {
      return { ok: false, message: '语音识别连接测试失败' };
    }
  },
  loadCloudCatalog: async (provider, force = false) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return;
    const st = get();
    if (!st.cloud?.secrets?.[provider]?.set) {
      set((s) => ({
        cloudCatalogs: withoutProvider(s.cloudCatalogs, provider),
        cloudVoiceStatus: withoutProvider(s.cloudVoiceStatus, provider),
      }));
      return;
    }

    const existing = st.cloudCatalogs[provider];
    if (!force && existing) {
      if (existing.status === 'checking' || existing.status === 'error') return;
      if (Date.now() - existing.fetchedAt < CATALOG_TTL_MS) return;
    }
    const running = catalogInflight.get(provider);
    if (running && !force) return running;

    const req: CloudCatalogRequest = { provider };
    if (provider === 'volc') req.voiceId = st.volcParams.voiceId;
    else if (provider === 'ali') req.model = st.aliParams.model;
    else req.model = st.minimaxParams.model;

    set((s) => ({
      cloudCatalogs: {
        ...s.cloudCatalogs,
        [provider]: {
          status: 'checking',
          voices: existing?.voices ?? [],
          fetchedAt: existing?.fetchedAt ?? 0,
          supported: existing?.supported ?? false,
          probe: existing?.probe,
        },
      },
    }));

    const task: Promise<void> = (async () => {
      try {
        const res = await bridge.catalog(req);
        if (!res.ok) {
          set((s) => ({
            cloudCatalogs: {
              ...s.cloudCatalogs,
              [provider]: {
                status: 'error',
                voices: [],
                fetchedAt: 0,
                supported: false,
                message: res.message,
                detail: res.detail,
                code: res.code,
              },
            },
          }));
          return;
        }
        set((s) => {
          const statuses = { ...s.cloudVoiceStatus };
          if (res.probe) {
            statuses[voiceStatusKey(provider, res.probe.id)] = {
              status: res.probe.status,
              detail: res.probe.detail,
            };
          }
          return {
            cloudCatalogs: {
              ...s.cloudCatalogs,
              [provider]: {
                status: 'ready',
                voices: res.voices,
                fetchedAt: res.fetchedAt,
                supported: res.supported,
                message: res.message,
                probe: res.probe,
              },
            },
            cloudVoiceStatus: statuses,
          };
        });
      } catch {
        set((s) => ({
          cloudCatalogs: {
            ...s.cloudCatalogs,
            [provider]: {
              status: 'error',
              voices: [],
              fetchedAt: 0,
              supported: false,
              message: '读取账号音色失败，请稍后再试',
              code: 'server',
            },
          },
        }));
      }
    })();
    catalogInflight.set(provider, task);
    void task.finally(() => {
      if (catalogInflight.get(provider) === task) catalogInflight.delete(provider);
    });
    return task;
  },
  setCloudVoiceStatus: (provider, voiceId, status, detail) => {
    set((s) => ({
      cloudVoiceStatus: {
        ...s.cloudVoiceStatus,
        [voiceStatusKey(provider, voiceId)]: { status, detail },
      },
    }));
  },
  auditionCloudVoice: async (req) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) {
      return { ok: false, code: 'no_key', message: '需要在桌面版中试听云端音色' };
    }
    const provider = req.provider;
    const voiceId = provider === 'ali' ? req.params.voice : req.params.voiceId;
    let res: CloudAuditionResult;
    try {
      res = await bridge.audition(req);
    } catch {
      res = { ok: false, code: 'server', message: '试听失败，请稍后再试' };
    }
    if (res.ok) {
      get().setCloudVoiceStatus(provider, voiceId, 'available');
    } else if (res.code !== 'cancelled') {
      const status: CloudVoiceStatus = res.code === 'forbidden'
        ? 'denied'
        : res.code === 'not_found' ? 'missing' : 'error';
      get().setCloudVoiceStatus(provider, voiceId, status, res.detail);
    }
    return res;
  },
  cancelCloudAudition: async (reqId) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return false;
    try {
      return (await bridge.auditionCancel(reqId)).ok;
    } catch {
      return false;
    }
  },
  cloneCloudVoice: async (req) => {
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) {
      return { ok: false, code: 'bad_request', message: '需要在桌面版中克隆云端音色' };
    }
    let res: CloudCloneResult;
    try {
      res = await bridge.clone(req);
    } catch {
      return { ok: false, code: 'server', message: '云端克隆失败，请稍后再试' };
    }
    if (res.ok) {
      const rec: CloudVoiceRecord = {
        id: res.voiceId,
        name: res.name || req.name,
        engine: res.provider,
        createdAt: Date.now(),
      };
      if (res.model) rec.model = res.model;
      const list = addCloudVoiceRecord(get().cloudVoices, rec);
      saveCloudVoices(list);
      set({ cloudVoices: list });
    }
    return res;
  },
  rememberCloudVoice: (rec) => {
    const list = addCloudVoiceRecord(get().cloudVoices, rec);
    saveCloudVoices(list);
    set({ cloudVoices: list });
  },
  removeCloudVoice: (engine, id) => {
    const list = removeCloudVoiceRecord(get().cloudVoices, engine, id);
    saveCloudVoices(list);
    set({ cloudVoices: list });
  },
  useCloudVoice: (rec) => {
    get().setEngine(rec.engine);
    if (rec.engine === 'volc') {
      get().setVolcParams({ voiceId: rec.id });
    } else if (rec.engine === 'ali') {
      const model = rec.model ?? get().aliParams.model;
      get().setAliParams({ model, voice: rec.id });
    } else {
      get().setMinimaxParams({ voiceId: rec.id });
    }
  },
  bindVoiceToCloud: async (voiceId, provider, targetModel) => {
    const st = get();
    const voice = st.voices.find((v) => v.id === voiceId);
    if (!voice || voice.source !== 'user') return { ok: false, message: '音色不存在' };
    if (!st.serverOnline) return { ok: false, message: '本地推理服务离线，无法读取参考音频' };
    if (!st.cloud?.secrets?.[provider]?.set) return { ok: false, message: `尚未配置 ${cloudEngineShort(provider)} API Key` };
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) return { ok: false, message: '需要在桌面版中创建云端副本' };
    try {
      const blob = await api.getVoiceSample(voiceId);
      const raw = new File([blob], `${voice.name || voiceId}.wav`, { type: 'audio/wav' });
      const normalized = await trimWavFile(await toWavFile(raw, 24000), 60);
      const seconds = Math.max(0, (normalized.size - 44) / 2 / 24000);
      if (seconds < 10) {
        return { ok: false, message: `云端复刻需要至少 10 秒参考音频（当前约 ${seconds.toFixed(1)} 秒）` };
      }
      const audio = new Uint8Array(await normalized.arrayBuffer());
      const res = await get().cloneCloudVoice({
        provider,
        name: voice.name,
        audio,
        ...(provider === 'ali' ? { targetModel: targetModel ?? get().aliParams.model } : {}),
        ...(provider === 'volc' ? { language: 0 } : {}),
      });
      if (!res.ok) {
        return { ok: false, message: res.detail ? `${res.message}（${res.detail}）` : res.message };
      }
      const boundModel = provider === 'ali' ? (res.model ?? targetModel ?? get().aliParams.model) : undefined;
      const nextBindings = {
        ...(voice.bindings || {}),
        [provider]: { id: res.voiceId, ...(boundModel ? { model: boundModel } : {}) },
      };
      await api.updateVoice(voiceId, { bindings: nextBindings });
      await get().refreshVoices();
      return { ok: true, message: res.message || '已创建云端副本', voiceId: res.voiceId, model: boundModel };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '创建云端副本失败' };
    }
  },
  setVolcParams: (patch) => {
    // sanitize on every write: the merged object can carry a hand-edited or
    // programmatically-set value that the contract would reject
    const next = sanitizeVolcParams({ ...get().volcParams, ...patch });
    try { localStorage.setItem(VOLC_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ volcParams: next });
  },
  resetVolcParams: () => {
    try { localStorage.removeItem(VOLC_KEY); } catch { /* storage blocked */ }
    set({ volcParams: sanitizeVolcParams(VOLC_DEFAULTS) });
  },
  setAliParams: (patch) => {
    // sanitizeAliParams also applies the model rule: a catalog voice that the
    // new model does not offer falls back to that model's default, while an id
    // the catalog does not know (a clone/design) is kept.
    const next = sanitizeAliParams({ ...get().aliParams, ...patch });
    try { localStorage.setItem(ALI_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ aliParams: next });
  },
  resetAliParams: () => {
    try { localStorage.removeItem(ALI_KEY); } catch { /* storage blocked */ }
    set({ aliParams: sanitizeAliParams(ALI_DEFAULTS) });
  },
  setMinimaxParams: (patch) => {
    const next = sanitizeMinimaxParams({ ...get().minimaxParams, ...patch });
    try { localStorage.setItem(MINIMAX_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ minimaxParams: next });
  },
  resetMinimaxParams: () => {
    try { localStorage.removeItem(MINIMAX_KEY); } catch { /* storage blocked */ }
    set({ minimaxParams: sanitizeMinimaxParams(MINIMAX_DEFAULTS) });
  },
  cancelGenerate: () => {
    // a stop during the pre-await startup window must prevent the run entirely
    if (startingRun !== 0) {
      cancelledStart = startingRun;
      startingRun = 0;
    }
    cancelHandle?.cancel();
    cancelHandle = null;
    if (genTick) { clearInterval(genTick); genTick = null; }
    cancelAnimationFrame(rafId);
    set({ status: 'idle', genProgress: 0, genTotal: 0, genDone: 0, timeLabel: '00:00 / 00:00' });
  },
  loadVcSource: async (file) => {
    const prev = get().vcSource;
    set({ vcUploading: true, vcError: '', vcNotice: '' });
    const sourceHashPromise = sha256Blob(file);
    try {
      // The browser covers wav/mp3/m4a/ogg/webm; normalise those locally so a
      // clean install without ffmpeg still works. Exotic containers go raw and
      // the backend decode chain gets a chance.
      let upload = file;
      if (file.type !== 'audio/wav') {
        try { upload = await toWavFile(file); } catch { /* backend will try */ }
      }
      let sourceId = '';
      let duration = 0;
      let segments: VcSegment[] = [];
      let warnings: string[] = [];
      try {
        const info = await api.uploadVcSource(upload);
        sourceId = info.source_id;
        duration = info.duration;
        segments = info.segments.map((s) => ({
          start: s.start, end: s.end, hardSplit: s.hard_split,
        }));
        warnings = info.warnings;
      } catch (e) {
        // Cloud conversion does not need the local backend: decode here and
        // plan the cuts ourselves so a cloud-only machine still works.
        if (get().engine === 'local') throw e;
        try {
          const decoded = await decodeMono(upload);
          segments = planCuts(decoded.samples, decoded.rate);
          duration = decoded.samples.length / decoded.rate;
          warnings = ['推理服务离线：已在本地按静音点切段。'];
        } catch {
          throw e;
        }
      }
      if (prev?.url) URL.revokeObjectURL(prev.url);
      if (get().lastRunKind === 'vc' && get().status !== 'generating') {
        player.clear();
        pcmChunks = [];
        rmsHist = [];
        lastBlob = null;
        cancelAnimationFrame(rafId);
        set({
          hasAudio: false, lastRunKind: null, status: 'idle', paused: false,
          timeLabel: '00:00 / 00:00', waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
        });
      }
      const sourceHash = await sourceHashPromise;
      set({
        vcSource: {
          sourceId,
          name: file.name,
          url: URL.createObjectURL(upload),
          duration,
          segments,
          warnings,
          ...(sourceHash ? { sourceHash } : {}),
        },
        vcUploading: false,
        vcError: '',
        vcNotice: warnings.join(' '),
      });
    } catch (e) {
      set({
        vcUploading: false,
        vcError: e instanceof Error ? e.message : '源音频处理失败',
      });
    }
  },
  clearVcSource: () => {
    const src = get().vcSource;
    if (src?.url) URL.revokeObjectURL(src.url);
    if (get().lastRunKind === 'vc' && get().status !== 'generating') {
      player.clear();
      pcmChunks = [];
      rmsHist = [];
      lastBlob = null;
      cancelAnimationFrame(rafId);
      set({
        hasAudio: false, lastRunKind: null, status: 'idle', paused: false,
        timeLabel: '00:00 / 00:00', waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
      });
    }
    set({ vcSource: null, vcError: '', vcNotice: '' });
  },
  runVc: async () => {
    const st = get();
    if (st.status === 'generating') { get().cancelGenerate(); return; }
    if (startingRun !== 0) return;
    const src = st.vcSource;
    const engine = st.engine;
    const cloudRun = engine !== 'local';
    if (!cloudRun && !supportsCapability(st.localEngine, 'vc')) {
      set({ vcError: '当前本地引擎不支持语音转换' });
      return;
    }
    const voice = cloudRun
      ? (st.voices.find((v) => v.id === st.currentVoiceId) || st.voices[0])
      : (st.voices.find((v) => v.id === st.currentVoiceId && voiceMatchesEngine(v, st.localEngine))
          || st.voices.find((v) => voiceMatchesEngine(v, st.localEngine)));
    if (!src) { set({ vcError: '先添加一段源语音' }); return; }
    if (!cloudRun && !voice) { set({ vcError: '音色库里还没有可用音色' }); return; }
    if (!cloudRun && !st.serverOnline) { set({ vcError: '推理服务离线，先启动后端' }); return; }
    if (!cloudRun && !src.sourceId) {
      set({ vcError: '这段源语音是按云端方式解析的，切回本地转换前请重新添加' });
      return;
    }

    const cloudVoiceId = engine === 'volc'
      ? st.volcParams.voiceId
      : engine === 'ali' ? st.aliParams.voice
        : engine === 'minimax' ? st.minimaxParams.voiceId : '';
    if (cloudRun) {
      const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
      if (!bridge) { set({ vcError: '当前环境不支持云端语音转换' }); return; }
      if (!st.cloud) { set({ vcError: '云端配置还没有加载，请稍后再试' }); return; }
      if (!st.cloud.secrets[engine]?.set) {
        set({ vcError: `还没有填写 ${cloudEngineShort(engine)} API Key，请先在设置中填写` });
        return;
      }
      const asrKey = st.cloud.prefs.asrKeyMode === 'custom'
        ? st.cloud.secrets.asr.set
        : st.cloud.secrets.ali.set;
      if (!asrKey) {
        set({ vcError: '云端语音转换需要语音识别 API Key，请先在「设置 → 云端服务」填写' });
        return;
      }
      const catalog = st.cloudCatalogs[engine];
      if (catalog?.status !== 'ready') {
        set({
          vcError: catalog?.status === 'error'
            ? `${cloudEngineShort(engine)} 服务不可用，请检查 API 设置`
            : `正在验证 ${cloudEngineShort(engine)} API，请稍候…`,
        });
        return;
      }
    }

    const cloudRate = engine === 'volc'
      ? st.volcParams.sampleRate
      : engine === 'ali' ? st.aliParams.sampleRate
        : engine === 'minimax' ? st.minimaxParams.sampleRate : SAMPLE_RATE;
    const myRun = ++runSeq;
    startingRun = myRun;
    try {
      await player.ensure(cloudRun ? cloudRate : sampleRateOf(st.localEngine));
    } finally {
      if (startingRun === myRun) startingRun = 0;
    }
    if (cancelledStart === myRun) return;

    if (cloudRun) {
      // Cloud V2V: recognise each source segment, re-speak it with the cloud
      // voice, and rebuild the timeline so the original pauses survive. The
      // voice — and therefore the prosody — is new on purpose.
      let cancelled = false;
      let activeAsr: string | null = null;
      let activeTts: { cancel(): void } | null = null;
      const startedAt = Date.now();
      let firstAudioMs = 0;
      let runRate = cloudRate;
      let cursor = 0;
      const totalSegments = src.segments.length;
      const live = st.vcParams.stream;
      const cloudParams = effectiveCloudParams(st, engine as CloudEngineId);
      const cloudSeed = cloudSeedFor(engine as CloudEngineId, cloudParams);

      histAudio.pause();
      player.clear();
      pcmChunks = [];
      rmsHist = [];
      lastBlob = null;
      set({
        status: 'generating', synthMode: 'vc', lastRunKind: 'vc', lastRunEngine: null, lastRunText: '',
        lastTimeline: [],
        genProgress: 0, genTotal: totalSegments, genDone: 0,
        liveBars: 0, playedRatio: 0, paused: false,
        hasAudio: false, lastMetrics: null, lastRunSeed: null,
        lastSampleRate: runRate,
        runLabel: `${cloudVoiceName(engine, cloudVoiceId)} · ${cloudEngineShort(engine)} · 云端语音转换`,
        ignoredTags: [], vcError: '', vcNotice: '保留内容与停顿，不保留原韵律。',
        waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
        timeLabel: '正在解析源语音…',
      });
      cancelHandle = {
        cancel() {
          cancelled = true;
          if (activeAsr) void get().cancelTranscribe(activeAsr);
          activeTts?.cancel();
        },
      };

      const addPiece = (pcm: Int16Array, speech: boolean) => {
        if (!pcm.length) return;
        pcmChunks.push(pcm);
        if (live) player.push(pcm);
        if (speech) {
          if (!firstAudioMs) firstAudioMs = Date.now() - startedAt;
          let sum = 0;
          for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
          rmsHist.push(Math.sqrt(sum / pcm.length));
        } else {
          rmsHist.push(0);
        }
        set({ liveBars: get().liveBars + 1, hasAudio: true });
      };
      const pushGap = (seconds: number) => {
        let left = Math.round(seconds * runRate);
        while (left > 0) {
          const n = Math.min(left, runRate);
          addPiece(new Int16Array(n), false);
          left -= n;
        }
      };

      try {
        let decoded: { samples: Float32Array; rate: number };
        try {
          const resp = await fetch(src.url);
          decoded = await decodeMono(await resp.blob());
        } catch {
          throw new Error('这段源语音无法在本地解码，请换 WAV、MP3 或 M4A');
        }
        if (cancelled) return;

        for (let i = 0; i < src.segments.length; i++) {
          if (cancelled) return;
          const seg = src.segments[i];
          const startSec = Math.max(0, Math.min(seg.start, decoded.samples.length / decoded.rate));
          const endSec = Math.max(startSec, Math.min(seg.end, decoded.samples.length / decoded.rate));
          if (startSec - cursor > 0.01) pushGap(startSec - cursor);

          set({ timeLabel: `识别第 ${i + 1}/${totalSegments} 段…` });
          const a = Math.floor(startSec * decoded.rate);
          const b = Math.min(
            decoded.samples.length,
            Math.ceil(Math.min(endSec, startSec + 30) * decoded.rate),
          );
          const slice = decoded.samples.subarray(a, b);
          const pcm16 = await resampleMono(slice, decoded.rate, 16000);
          const wav = new Uint8Array(await encodeWav(pcm16, 16000).arrayBuffer());
          const reqId = `asr_${myRun}_${i}`;
          activeAsr = reqId;
          const asr = await get().transcribeAudio({ reqId, audio: wav, language: '' });
          activeAsr = null;
          if (cancelled) return;
          if (!asr.ok) {
            if (asr.code !== 'no_speech') throw new Error(asr.message);
            cursor = seg.end;
            set({ genDone: i + 1, genProgress: Math.min(0.99, (i + 1) / totalSegments) });
            continue;
          }
          const text = asr.text.trim();
          if (!text) {
            cursor = seg.end;
            set({ genDone: i + 1, genProgress: Math.min(0.99, (i + 1) / totalSegments) });
            continue;
          }

          set({ timeLabel: `合成第 ${i + 1}/${totalSegments} 段…` });
          const ttsReq = cloudRequestFor(st, engine as CloudEngineId, text);
          const segRun = cloudSegmentTts(ttsReq);
          activeTts = segRun;
          const audio = await segRun.promise;
          activeTts = null;
          if (cancelled) return;
          if (!audio.pcm.length) throw new Error('云端没有返回音频数据，本次未记录');
          if (audio.rate > 0 && audio.rate !== runRate) runRate = audio.rate;
          for (const chunk of audio.pcm) addPiece(chunk, true);
          cursor = seg.end;
          set({
            genDone: i + 1,
            genProgress: Math.min(0.99, (i + 1) / totalSegments),
            lastSampleRate: runRate,
          });
        }
        if (cancelled) return;
        if (!pcmChunks.length) throw new Error('云端没有返回音频数据，本次未记录');

        lastBlob = buildWavBlob(pcmChunks, runRate);
        if (lastBlob.size <= HEADER_ONLY) throw new Error('云端没有返回音频数据，本次未记录');
        const totalSamples = pcmChunks.reduce((n, c) => n + c.length, 0);
        const duration = totalSamples / runRate;
        const historyId = `h_${Date.now()}`;
        void idbPut(historyId, lastBlob);
        const snapshot = buildGenerationSnapshot({
          kind: 'vc',
          engine: engine as CloudEngineId,
          text: '',
          params: cloudParams,
          seed: cloudSeed,
          fixedSentenceSeed: null,
          cloud: { sampleRate: runRate },
          vc: vcInfoFromSource(src),
          appVersion: cachedAppVersion,
        });
        get().addHistory({
          id: historyId,
          kind: 'vc',
          engine,
          sampleRate: runRate,
          sourceName: src.name,
          segments: totalSegments,
          voiceId: `${engine}:${cloudVoiceId}`,
          voiceName: `${cloudVoiceName(engine, cloudVoiceId)} · ${cloudEngineShort(engine)}`,
          hue: hashHue(cloudVoiceId),
          art: 'rings',
          text: `云端语音转换 · ${src.name}`,
          chips: [],
          duration,
          createdAt: Date.now(),
          snapshot,
          audio: lastBlob,
        });
        if (!live) pcmChunks.forEach((c) => player.push(c));
        const totalMs = Date.now() - startedAt;
        set({
          status: 'playing',
          lastMetrics: {
            first_ms: firstAudioMs || totalMs,
            total_ms: totalMs,
            duration,
            rtf: duration > 0 ? totalMs / 1000 / duration : null,
          },
          waveBars: buildWaveBars(rmsHist),
          timeLabel: `00:00 / ${fmt(duration)}`,
        });
        const paint = () => {
          const total = Math.max(0.1, player.receivedSec);
          set({ playedRatio: Math.min(1, player.playedSec / total), timeLabel: `${fmt(player.playedSec)} / ${fmt(total)}` });
          if (!player.paused && player.done) { set({ status: 'idle', paused: false }); return; }
          rafId = requestAnimationFrame(paint);
        };
        rafId = requestAnimationFrame(paint);
      } catch (e) {
        if (!cancelled) {
          set({ status: 'idle', vcError: e instanceof Error ? e.message : '云端语音转换失败' });
        }
      } finally {
        cancelHandle = null;
        if (cancelled && get().status === 'generating') set({ status: 'idle' });
      }
      return;
    }

    if (!voice) return;
    const p = st.vcParams;
    const seed = p.seed ?? Math.floor(Math.random() * 1e8);
    const localVcReq = {
      source_id: src.sourceId,
      voice_id: voice.id,
      speed: p.speed,
      seed,
      flow_steps: p.flowSteps,
      stream: p.stream,
    };
    histAudio.pause();
    player.clear();
    pcmChunks = [];
    rmsHist = [];
    lastBlob = null;
    const totalSegments = src.segments.length;
    set({
      status: 'generating', synthMode: 'vc', lastRunKind: 'vc', lastRunEngine: null, lastRunText: '',
      lastTimeline: [],
      genProgress: 0, genTotal: totalSegments, genDone: 0,
      liveBars: 0, playedRatio: 0, paused: false,
      hasAudio: false, lastMetrics: null, lastRunSeed: seed,
      lastSampleRate: sampleRateOf(st.localEngine), runLabel: `${voice.name} · 语音转换`,
      ignoredTags: [], vcError: '', vcNotice: src.warnings.join(' '),
      waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
      timeLabel: '生成中 0.0 秒',
    });

    const t0 = Date.now();
    if (genTick) clearInterval(genTick);
    genTick = setInterval(() => {
      if (get().status !== 'generating') return;
      set({ timeLabel: `生成中 ${((Date.now() - t0) / 1000).toFixed(1)} 秒` });
    }, 200);

    let runRate = sampleRateOf(st.localEngine);
    const handlers: StreamHandlers = {
      onStart: (sampleRate, total) => {
        if (sampleRate > 0) runRate = sampleRate;
        set({
          genTotal: total || totalSegments,
          lastSampleRate: runRate,
        });
      },
      onWarning: (message) => set({ vcNotice: message }),
      onSentence: (done, total) => set({
        genDone: done, genTotal: total,
        genProgress: total > 0 ? Math.min(0.99, done / total) : 0,
      }),
      onChunk: (pcm) => {
        pcmChunks.push(pcm);
        player.push(pcm);
        let sum = 0;
        for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
        rmsHist.push(Math.sqrt(sum / pcm.length));
        set({ liveBars: get().liveBars + 1, hasAudio: true });
      },
      onDone: (metrics) => {
        if (genTick) { clearInterval(genTick); genTick = null; }
        lastBlob = buildWavBlob(pcmChunks, runRate);
        if (lastBlob.size <= HEADER_ONLY) {
          set({ status: 'idle', vcError: '后端没有返回音频数据，本次未记录' });
          return;
        }
        const historyId = `h_${Date.now()}`;
        void idbPut(historyId, lastBlob);
        const snapshot = buildGenerationSnapshot({
          kind: 'vc',
          engine: 'local',
          localEngine: st.localEngine,
          text: '',
          voice,
          params: localVcReq,
          seed,
          fixedSentenceSeed: null,
          vc: vcInfoFromSource(src),
          variant: localVariantOf(st, st.localEngine),
          model: localModelOf(st, st.localEngine),
          weights: weightsOf(st, st.localEngine),
          appVersion: cachedAppVersion,
        });
        get().addHistory({
          id: historyId,
          kind: 'vc',
          engine: 'local',
          localEngine: st.localEngine,
          sampleRate: runRate,
          sourceName: src.name,
          segments: totalSegments,
          voiceId: voice.id, voiceName: voice.name, hue: voice.hue, art: voice.art,
          text: `语音转换 · ${src.name}`,
          chips: [], duration: metrics.duration,
          createdAt: Date.now(), snapshot, audio: lastBlob,
        });
        set({
          status: 'playing', lastMetrics: metrics,
          waveBars: buildWaveBars(rmsHist),
          timeLabel: `00:00 / ${fmt(metrics.duration)}`,
        });
        const paint = () => {
          const total = Math.max(0.1, player.receivedSec);
          set({ playedRatio: Math.min(1, player.playedSec / total), timeLabel: `${fmt(player.playedSec)} / ${fmt(total)}` });
          if (!player.paused && player.done) { set({ status: 'idle', paused: false }); return; }
          rafId = requestAnimationFrame(paint);
        };
        rafId = requestAnimationFrame(paint);
      },
      onError: (msg) => {
        if (genTick) { clearInterval(genTick); genTick = null; }
        set({ status: 'idle', vcError: msg, timeLabel: msg });
      },
    };

    const handle = api.streamVc(localVcReq, handlers);
    cancelHandle = handle;
    void handle.promise.then(() => {
      if (genTick) { clearInterval(genTick); genTick = null; }
      if (get().status === 'generating') set({ status: 'idle' });
    });
  },
  generate: async () => {
    const st = get();
    // R3: stop wins over every other guard — while a run is in flight the
    // button says 停止 and must work even if the textarea was cleared.
    if (st.status === 'generating') { get().cancelGenerate(); return; }
    // R4: a start is already in progress (the buttons still say 开始合成).
    // Ignore the second press instead of treating it as 停止, so a double
    // click yields exactly one run. A real stop request during this window
    // reaches cancelGenerate() directly and still prevents the run.
    if (startingRun !== 0) return;
    const engine = st.engine;
    if (!st.text.trim()) return;

    const localEngine = st.localEngine;
    const localParameters = st.localParams[localEngine] || providerParamDefaults(localEngine);
    const noRef = engine === 'local' && isProviderNoRef(localEngine, localParameters);
    const noRefVoice: Voice = {
      id: '',
      name: providerNoRefLabel(localEngine, localParameters),
      tags: [],
      cat: 'user',
      hue: 18,
      art: 'rings',
      duration: 0,
      favorite: false,
      source: 'user',
      engine: localEngine,
      prompt_lang: 'auto',
      prompt_text: '',
    };
    const voice = noRef
      ? noRefVoice
      : engine === 'local'
        ? (st.voices.find((v) => v.id === st.currentVoiceId && voiceMatchesEngine(v, localEngine))
            || st.voices.find((v) => voiceMatchesEngine(v, localEngine)))
        : (st.voices.find((v) => v.id === st.currentVoiceId) || st.voices[0]);
    // The local engine needs its backend (and a matching voice); a cloud
    // engine runs even when the local server is stopped.
    if (engine === 'local') {
      if (!voice) {
        set({ timeLabel: `${providerName(localEngine)} 还没有可用音色，请先在声音广场克隆或导入` });
        return;
      }
      const info = st.localEngines.find((e) => e.id === localEngine);
      if (info && (!info.installed || info.needs_env)) {
        set({ timeLabel: `${providerName(localEngine)} 尚未安装，请前往 设置 → 下载管理 完成安装` });
        return;
      }
      if (!st.serverOnline) {
        set({ timeLabel: '推理服务离线，先启动后端' });
        return;
      }
      if (st.synthMode === 'vc' && !supportsCapability(localEngine, 'vc')) {
        set({ timeLabel: '当前本地引擎不支持语音转换' });
        return;
      }
      if (!noRef) {
        const fit = voiceFit(voice, localEngine, { voxMode: String(localParameters.mode || '') });
        if (fit.status === 'blocked') {
          set({ timeLabel: fit.reason });
          return;
        }
      }
    }
    if (engine !== 'local' && !st.cloud?.secrets?.[engine]?.set) {
      set({ timeLabel: `还没有接入 ${cloudEngineShort(engine)} API，请先在设置中填写 Key` });
      return;
    }
    // The key is the service switch, but a key alone is not enough: the run
    // may only start once the account catalog has been read and verified.
    if (engine !== 'local') {
      const catalog = st.cloudCatalogs[engine];
      if (catalog?.status !== 'ready') {
        set({
          timeLabel: catalog?.status === 'error'
            ? `${cloudEngineShort(engine)} 服务不可用，请检查 API 设置`
            : `正在验证 ${cloudEngineShort(engine)} API，请稍候…`,
        });
        return;
      }
    }
    const cloudParamsEffective = engine === 'local' ? {} : effectiveCloudParams(st, engine as CloudEngineId);
    const resolvedDictionary = resolveDictionaryForRun(
      st.text, engine, localEngine, dictionaryContextFor(st, engine, voice || null),
    );
    const finalText = resolvedDictionary ? resolvedDictionary.finalText : st.text;
    const cloudParamsForRun = applyCloudDictionaryParams(
      engine, cloudParamsEffective, resolvedDictionary,
    ) as Record<string, unknown>;
    if (engine !== 'local' && finalText.length > CLOUD_MAX_CHARS) {
      set({ timeLabel: `云端单次最多 ${CLOUD_MAX_CHARS} 字` });
      return;
    }

    // One rate for this run: AudioContext, WAV header and replay all use it.
    // The transport decides where the audio comes from, not where it goes.
    const rate = engine === 'volc'
      ? st.volcParams.sampleRate
      : engine === 'ali' ? st.aliParams.sampleRate
        : engine === 'minimax' ? st.minimaxParams.sampleRate
          : sampleRateOf(localEngine);
    let runRate = rate;
    // R4: mark the run in flight synchronously, before the first await, so a
    // second click can only stop it — never start a second cloud job.
    const myRun = ++runSeq;
    startingRun = myRun;
    try {
      await player.ensure(rate);
    } finally {
      if (startingRun === myRun) startingRun = 0;
    }
    if (cancelledStart === myRun) return;

    // R8: freeze the result label now; switching engine/voice later must not
    // relabel audio that belongs to this run.
    const cloudVoiceId = engine === 'volc'
      ? st.volcParams.voiceId
      : engine === 'ali' ? st.aliParams.voice
        : engine === 'minimax' ? st.minimaxParams.voiceId : '';
    const cloudShort = engine === 'local' ? '' : cloudEngineShort(engine);
    const runLabel = engine === 'local' ? null : `${cloudVoiceName(engine, cloudVoiceId)} · ${cloudShort}`;

    histAudio.pause();
    player.clear();
    pcmChunks = [];
    rmsHist = [];
    lastBlob = null;
    set({
      status: 'generating', synthMode: 'tts', lastRunKind: 'tts',
      lastRunEngine: engine === 'local' ? localEngine : null,
      lastRunText: engine === 'local' ? st.text : '',
      lastTimeline: [],
      genProgress: 0, genTotal: 0, genDone: 0,
      liveBars: 0, playedRatio: 0, paused: false,
      hasAudio: false, lastMetrics: null, lastRunSeed: null,
      lastSampleRate: rate,
      runLabel, ignoredTags: [],
      waveBars: Array.from({ length: WAVE_BARS }, () => 0.16),
      timeLabel: '生成中 0.0 秒',
    });

    // the clock is the only honest signal before a sentence lands: the model
    // finishes a sentence at a time, so a short text has no intermediate
    // percentage to show at all
    const t0 = Date.now();
    if (genTick) clearInterval(genTick);
    genTick = setInterval(() => {
      if (get().status !== 'generating') return;
      set({ timeLabel: `生成中 ${((Date.now() - t0) / 1000).toFixed(1)} 秒` });
    }, 200);

    // ---------- one handler set for both transports ----------
    let runTimeline: SentenceStamp[] = [];
    let plan: TtsRunPlan | null = null;
    let runIgnoredTags: string[] | undefined;
    const handlers: StreamHandlers = {
      onStart: (sampleRate, sentences, ignoredTags) => {
        if (sampleRate > 0) runRate = sampleRate;
        if (Array.isArray(ignoredTags)) runIgnoredTags = ignoredTags;
        set({ genTotal: sentences, lastSampleRate: runRate, ignoredTags: ignoredTags ?? [] });
      },
      onTimestamp: (stamp) => {
        runTimeline = [...runTimeline, stamp];
        set({ lastTimeline: runTimeline });
      },
      onTimeline: (list) => {
        runTimeline = list;
        set({ lastTimeline: list });
      },
      onSentence: (done, total) => set({
        genDone: done, genTotal: total,
        genProgress: total > 0 ? Math.min(0.99, done / total) : 0,
      }),
      onChunk: (pcm) => {
        pcmChunks.push(pcm);
        player.push(pcm);
        let sum = 0;
        for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
        rmsHist.push(Math.sqrt(sum / pcm.length));
        set({
          liveBars: get().liveBars + 1,
          hasAudio: true,
        });
      },
      onDone: (metrics) => {
        if (genTick) { clearInterval(genTick); genTick = null; }
        lastBlob = buildWavBlob(pcmChunks, runRate);
        // no samples means there is nothing to replay: do not leave a dead
        // entry in the history that can only fail later
        if (lastBlob.size <= HEADER_ONLY) {
          set({ status: 'idle', timeLabel: '后端没有返回音频数据，本次未记录' });
          return;
        }
        // one id for both IndexedDB key and history entry, otherwise the
        // two Date.now() calls can differ and replay after restart breaks
        const historyId = `h_${Date.now()}`;
        void idbPut(historyId, lastBlob);
        if (!plan) return;
        if (engine === 'local') {
          if (voice) {
            const snapshot = buildPlanSnapshot(plan, runIgnoredTags);
            get().addHistory({
              id: historyId,
              engine: 'local',
              localEngine,
              sampleRate: runRate,
              voiceId: voice.id, voiceName: voice.name, hue: voice.hue, art: voice.art,
              text: st.text, chips: st.chips, duration: metrics.duration,
              createdAt: Date.now(), snapshot, audio: lastBlob,
              ...(runTimeline.length ? { timeline: runTimeline } : {}),
            });
          }
        } else {
          const snapshot = buildPlanSnapshot(plan, runIgnoredTags);
          get().addHistory({
            id: historyId,
            engine,
            sampleRate: runRate,
            voiceId: `${engine}:${cloudVoiceId}`,
            voiceName: `${cloudVoiceName(engine, cloudVoiceId)} · ${cloudShort}`,
            hue: hashHue(cloudVoiceId),
            art: 'rings',
            text: st.text,
            chips: [],
            duration: metrics.duration,
            createdAt: Date.now(), snapshot,
            audio: lastBlob,
            ...(runTimeline.length ? { timeline: runTimeline } : {}),
          });
        }
        set({
          status: 'playing', lastMetrics: metrics,
          waveBars: buildWaveBars(rmsHist),
          timeLabel: `00:00 / ${fmt(metrics.duration)}`,
        });
        const paint = () => {
          const total = Math.max(0.1, player.receivedSec);
          set({ playedRatio: Math.min(1, player.playedSec / total), timeLabel: `${fmt(player.playedSec)} / ${fmt(total)}` });
          if (!player.paused && player.done) { set({ status: 'idle', paused: false }); return; }
          rafId = requestAnimationFrame(paint);
        };
        rafId = requestAnimationFrame(paint);
      },
      onError: (msg) => {
        if (genTick) { clearInterval(genTick); genTick = null; }
        set({ status: 'idle', timeLabel: msg });
      },
    };

    // ---------- shared executor: request, stream transport, snapshot ----------
    const input: TtsRunInput = {
      engine,
      localEngine,
      text: finalText,
      voice: voice || null,
      synthParams: st.synthParams,
      localParams: engine === 'local' ? (localParameters as unknown as Record<string, unknown>) : {},
      chips: st.chips,
      customInstruct: st.customInstruct,
      localStream: st.localStream,
      cloudParams: cloudParamsForRun as Record<string, unknown>,
      sampleRateHint: rate,
      context: engine === 'local'
        ? {
          variant: localVariantOf(st, localEngine),
          model: localModelOf(st, localEngine),
          weights: weightsOf(st, localEngine),
          appVersion: cachedAppVersion,
        }
        : { appVersion: cachedAppVersion },
    };
    plan = buildTtsPlan(input);
    if (plan.kind === 'local') set({ lastRunSeed: plan.actualSeed });
    const handle = startTtsPlan(plan, handlers);
    cancelHandle = handle;
    void handle.promise.then(() => {
      if (genTick) { clearInterval(genTick); genTick = null; }
      if (get().status === 'generating') set({ status: 'idle' });
    });
  },
  togglePlay: async () => {
    if (pcmChunks.length === 0) return;
    if (player.paused) {
      await player.ensure(get().lastSampleRate);
      await player.resume();
      set({ paused: false, status: 'playing' });
      const paint = () => {
        const total = Math.max(0.1, player.receivedSec);
        set({ playedRatio: Math.min(1, player.playedSec / total), timeLabel: `${fmt(player.playedSec)} / ${fmt(total)}` });
        if (!player.paused && player.done) { set({ status: 'idle', paused: false }); return; }
        rafId = requestAnimationFrame(paint);
      };
      rafId = requestAnimationFrame(paint);
    } else if (get().status === 'playing') {
      player.pause();
      cancelAnimationFrame(rafId);
      set({ paused: true });
    }
  },
  replay: () => {
    if (pcmChunks.length === 0) return;
    void player.ensure(get().lastSampleRate).then(() => {
      player.clear();
      pcmChunks.forEach((c) => player.push(c));
      set({ status: 'playing', paused: false });
      const paint = () => {
        const total = Math.max(0.1, player.receivedSec);
        set({ playedRatio: Math.min(1, player.playedSec / total), timeLabel: `${fmt(player.playedSec)} / ${fmt(total)}` });
        if (!player.paused && player.done) { set({ status: 'idle', paused: false }); return; }
        rafId = requestAnimationFrame(paint);
      };
      rafId = requestAnimationFrame(paint);
    });
  },
  downloadWav: () => {
    if (pcmChunks.length === 0) return;
    const blob = buildWavBlob(pcmChunks, get().lastSampleRate);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cosyvoice_${Date.now()}.wav`;
    a.click();
    URL.revokeObjectURL(url);
  },
  saveGeneratedVoice: async (name, tags) => {
    const st = get();
    if (!lastBlob || st.lastRunEngine !== 'voxcpm') {
      return { ok: false, message: '没有可保存的 VoxCPM2 音频' };
    }
    const label = name.trim().slice(0, 40) || '我的设计音色';
    try {
      const file = new File([lastBlob], 'voxcpm.wav', { type: 'audio/wav' });
      const voice = await api.cloneVoice(file, st.lastRunText || label, label, tags.trim() || '声音设计', 'voxcpm', 'auto');
      const voices = await api.getVoices();
      set({
        voices,
        currentVoiceId: pickVoiceForEngine(voices, voice.id, st.localEngine),
      });
      if (st.localParams.voxcpm?.mode && st.localParams.voxcpm.mode !== 'clone') {
        get().setLocalParams('voxcpm', { mode: 'clone' });
      }
      return { ok: true, voice };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '保存失败' };
    }
  },
  toggleTheme: () => {
    const theme = get().theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('cosy-studio-theme', theme);
    set({ theme });
  },
  setLang: (lang) => {
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* storage blocked */ }
    applyDocumentLang(lang);
    try { window.studio?.app?.setLang?.(lang); } catch { /* browser preview */ }
    set({ lang });
  },
  bootstrap: async () => {
    // cloud config is independent of the local backend, so fetch it even when
    // the Python server is down (a cloud-only user still gets their keys)
    void get().refreshCloud();
    void refreshAppVersion();
    try {
      await api.initBase();
      // install the persisted key BEFORE any fetch: with auth enabled the
      // first voices/settings calls would 401 otherwise, killing the whole
      // bootstrap and showing 启动失败 even though the server is fine
      if (get().localApiKey) api.setApiKey(get().localApiKey);
      const health = await api.getHealth();
      const voices = await api.getVoices();
      let hidden: string[] = [];
      try { hidden = await api.getHiddenVoices(); } catch { /* older server */ }
      let models: ModelEntry[] = [];
      try { models = (await api.getModels()).models; } catch { /* older server */ }
      let settings: Awaited<ReturnType<typeof api.getSettings>> | null = null;
      try { settings = await api.getSettings(); } catch { /* noop */ }
      let engineState: Awaited<ReturnType<typeof api.getEngines>> | null = null;
      try { engineState = await api.getEngines(); } catch { /* older server */ }
      let service: ServiceConfig | null = null;
      try { service = await api.getService(); } catch { /* noop */ }
      const localEngine = normalizeLocalEngine(
        engineState?.current || health.local_engine || settings?.local_engine || get().localEngine,
      );
      const localEngines: LocalEngineInfo[] = engineState?.engines
        || (health.local_engines ? Object.values(health.local_engines) : null)
        || (settings?.local_engines ? Object.values(settings.local_engines) : null)
        || get().localEngines;
      // untouched knobs mirror the server's defaults; once the user moved one,
      // our override wins (and survives a restart).
      const gd = service?.gen_defaults;
      const mirror: Partial<StudioState> = gd && !get().synthDirty
        ? {
          synthParams: {
            ...get().synthParams,
            speed: gd.speed, topK: gd.top_k, flowSteps: gd.flow_steps,
            maxRatio: gd.max_ratio, minRatio: gd.min_ratio,
            sentMinLen: gd.sent_min_len, sentencePause: gd.sentence_pause ?? 0,
            textFrontend: gd.text_frontend,
            fixedSentenceSeed: gd.fixed_sentence_seed ?? true,
          },
        }
        : {};
      set({
        serverOnline: true,
        serverPhase: 'ready',
        serverHint: '',
        health,
        voices,
        hiddenVoices: hidden,
        models,
        keepMode: settings?.keep_mode ?? 'always',
        resident: settings?.resident ?? 'cuda',
        devicePref: settings?.device ?? 'auto',
        activeDevice: settings?.active_device ?? 'cpu',
        devices: settings?.devices ?? [],
        inferEngine: settings?.engine ?? 'torch',
        engines: settings?.engines ?? [],
        ovModelDir: settings?.ov_model_dir ?? '',
        torchFp16: settings?.torch_fp16 ?? false,
        serviceConfig: service,
        localEngine,
        localEngines,
        currentVoiceId: pickVoiceForEngine(voices, get().currentVoiceId, localEngine),
      });
      if (Object.keys(mirror).length) set(mirror);
      void api.postSettings({ last_transport: get().engine }).catch(() => {});
      void get().refreshTrainingAssets();
    } catch {
      set({ serverOnline: false });
    }
  },
  refreshVoices: async () => {
    try {
      const voices = await api.getVoices();
      let hidden = get().hiddenVoices;
      try { hidden = await api.getHiddenVoices(); } catch { /* older server */ }
      // the selected voice may be gone now: fall forward instead of keeping a
      // ghost selection that would make the next synthesis fail
      const current = get().currentVoiceId;
      set({
        voices,
        hiddenVoices: hidden,
        currentVoiceId: pickVoiceForEngine(voices, current, get().localEngine),
      });
    } catch { /* offline */ }
  },
  deleteVoice: async (id, purge) => {
    try {
      await api.deleteVoice(id, purge);
      await get().refreshVoices();
      return true;
    } catch {
      return false;
    }
  },
  restorePresets: async (ids) => {
    try {
      const n = await api.restoreVoices(ids);
      await get().refreshVoices();
      return n;
    } catch {
      return 0;
    }
  },
  refreshHealth: async () => {
    try {
      const h = await api.getHealth();
      const patch: Partial<StudioState> = { health: h };
      if (h.local_engine) {
        const next = normalizeLocalEngine(h.local_engine);
        if (next !== get().localEngine) {
          patch.localEngine = next;
          patch.currentVoiceId = pickVoiceForEngine(get().voices, get().currentVoiceId, next);
          patch.lastSampleRate = sampleRateOf(next);
        }
      }
      if (h.local_engines && typeof h.local_engines === 'object') {
        patch.localEngines = Object.values(h.local_engines);
      }
      set(patch);
    } catch { /* offline — main will broadcast the phase change */ }
  },
  switchModel: async (id) => {
    if (get().modelSwitching) return;
    set({ modelSwitching: true, modelError: null });
    try {
      await api.switchModel(id);
      const health = await api.getHealth();
      let models: ModelEntry[] = [];
      try { models = (await api.getModels()).models; } catch { /* noop */ }
      set({ health, models });
    } catch (e) {
      set({ modelError: e instanceof Error ? e.message : '切换失败' });
    } finally {
      set({ modelSwitching: false });
    }
  },
  selectCosyChoice: async (choice, ovEngine) => {
    const st = get();
    if (st.modelSwitching || st.localEngineSaving) return;
    if (!st.serverOnline) {
      set({ modelError: '推理服务离线，先启动后端' });
      return;
    }
    set({ modelSwitching: true, modelError: null, localEngineError: '' });
    try {
      const r = await api.selectCosyModel(choice, ovEngine);
      const next = normalizeLocalEngine(r.local_engine ?? 'cosyvoice');
      try { localStorage.setItem(LOCAL_ENGINE_KEY, next); } catch { /* storage blocked */ }
      set((s) => ({
        inferEngine: (r.engine ?? s.inferEngine) as EngineId,
        ovModelDir: r.ov_model_dir ?? s.ovModelDir,
        activeDevice: r.active_device ?? s.activeDevice,
        resident: r.resident ?? s.resident,
        localEngine: next,
        localEngines: r.local_engines ? Object.values(r.local_engines) : s.localEngines,
        engines: r.engines ?? s.engines,
        ...(next !== s.localEngine ? {
          currentVoiceId: pickVoiceForEngine(s.voices, s.currentVoiceId, next),
          lastSampleRate: sampleRateOf(next),
        } : {}),
      }));
      get().setEngine('local');
      await get().refreshHealth();
      await get().refreshTrainingAssets('cosyvoice');
    } catch (e) {
      set({ modelError: e instanceof Error ? e.message : '切换模型失败' });
    } finally {
      set({ modelSwitching: false });
    }
  },
  setKeepMode: async (mode) => {
    if (get().keepSaving) return;
    set({ keepSaving: true });
    try {
      const r = await api.postSettings({ keep_mode: mode });
      set({ keepMode: r.keep_mode, resident: r.resident });
    } catch { /* keep previous */ }
    finally { set({ keepSaving: false }); }
  },
  setDevicePref: async (pref) => {
    if (get().deviceSaving) return;
    set({ deviceSaving: true });
    try {
      const r = await api.postSettings({ device: pref });
      set({ devicePref: r.device, activeDevice: r.active_device, resident: r.resident });
    } catch { /* keep previous */ }
    finally { set({ deviceSaving: false }); }
  },
  setInferEngine: async (id) => {
    if (get().engineSaving || get().inferEngine === id) return;
    set({ engineSaving: true });
    try {
      const r = await api.postSettings({ engine: id });
      set({
        inferEngine: (r.engine ?? id) as EngineId,
        activeDevice: r.active_device,
        resident: r.resident,
      });
      // the engine switch rebuilds the model; refresh what the pages read
      await get().refreshHealth();
    } catch { /* keep previous */ }
    finally { set({ engineSaving: false }); }
  },
  setTorchFp16: async (on) => {
    if (get().engineSaving) return;
    set({ engineSaving: true });
    try {
      await api.postSettings({ torch_fp16: on });
      set({ torchFp16: on });
      await get().refreshHealth();
    } catch { /* keep previous */ }
    finally { set({ engineSaving: false }); }
  },
  refreshResidency: async () => {
    try {
      const s = await api.getSettings();
      const next = normalizeLocalEngine(s.local_engine ?? get().localEngine);
      set((state) => ({
        resident: s.resident, keepMode: s.keep_mode, activeDevice: s.active_device,
        devices: s.devices, engines: s.engines, inferEngine: s.engine,
        ovModelDir: s.ov_model_dir, torchFp16: s.torch_fp16,
        localEngine: next,
        localEngines: s.local_engines ? Object.values(s.local_engines) : state.localEngines,
        ...(next !== state.localEngine ? {
          currentVoiceId: pickVoiceForEngine(state.voices, state.currentVoiceId, next),
          lastSampleRate: sampleRateOf(next),
        } : {}),
      }));
    } catch { /* noop */ }
  },
  loadSystemInfo: async () => {
    try { set({ sysInfo: await api.getSystem() }); } catch { /* noop */ }
  },
  selectVoice: (id) => set({ currentVoiceId: id }),
  setSearch: (search) => set({ search }),
  setText: (text) => set({ text, polishUndo: null }),
  toggleChip: (label, group) => {
    const chips = [...get().chips];
    const idx = chips.indexOf(label);
    if (idx >= 0) {
      chips.splice(idx, 1);
    } else {
      INSTRUCT_CHIPS.filter((c) => c.group === group && c.label !== label).forEach((c) => {
        const i = chips.indexOf(c.label);
        if (i >= 0) chips.splice(i, 1);
      });
      chips.push(label);
    }
    set({ chips });
  },
  setGroupChip: (group, label) => {
    const rest = get().chips.filter((c) => !INSTRUCT_CHIPS.some((d) => d.label === c && d.group === group));
    set({ chips: label ? [...rest, label] : rest });
  },
  setCustomInstruct: (customInstruct) => set({ customInstruct }),
  setDictionary: (entries) => {
    const next = sanitizeDictionaryEntries(entries);
    try { localStorage.setItem(DICTIONARY_KEY, serializeDictionaryStorage(next)); } catch { /* storage full */ }
    set({ dictionary: next });
  },
  setPolishOpts: (patch) => {
    const next = sanitizePolishOpts({ ...get().polishOpts, ...patch });
    try { localStorage.setItem(POLISH_OPTS_KEY, JSON.stringify(next)); } catch { /* storage full */ }
    set({ polishOpts: next });
  },
  openPolish: () => set({ polishOpen: true }),
  runPolish: async () => {
    const st = get();
    const target = st.engine;
    const source = st.text;
    // freeze the options and model identity the result's rendering depends on
    const closedSet = target === 'volc' && st.volcParams.fidelityBoost === true;
    const preserveWords = st.polishOpts.preserveWords;
    const localEngine = target === 'local' ? normalizeLocalPolishEngine(st.localEngine) : '';
    const voxcpmMode = localEngine === 'voxcpm'
      ? normalizeVoxcpmMode(st.localParams.voxcpm?.mode)
      : '';
    const dictionary = dictionaryProtectionTerms(
      target,
      normalizeLocalPolishEngine(localEngine),
      dictionaryContextFor(st, target, dictionaryVoiceFor(st)),
    );

    if (!source.trim()) {
      set({
        polishOpen: true,
        polish: {
          status: 'error', reqId: '', target, source, result: null,
          error: '先输入要润色的文字', startedAt: 0, closedSet, preserveWords,
          localEngine, voxcpmMode, dictionary,
        },
      });
      return;
    }

    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (!bridge) {
      set({
        polishOpen: true,
        polish: {
          status: 'error', reqId: '', target, source, result: null,
          error: '需要在桌面版中使用', startedAt: 0, closedSet, preserveWords,
          localEngine, voxcpmMode, dictionary,
        },
      });
      return;
    }
    if (source.length > POLISH_MAX_CHARS) {
      set({
        polishOpen: true,
        polish: {
          status: 'error', reqId: '', target, source, result: null,
          error: `一次最多润色 ${POLISH_MAX_CHARS} 字，请分段处理`, startedAt: Date.now(),
          closedSet, preserveWords, localEngine, voxcpmMode, dictionary,
        },
      });
      return;
    }

    // 重新润色 may arrive while a run is still going; stop the old one first
    if (st.polish.status === 'running' && st.polish.reqId) {
      void bridge.cancelPolish(st.polish.reqId);
    }
    const reqId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      polishOpen: true,
      polish: {
        status: 'running', reqId, target, source, result: null, error: '',
        startedAt: Date.now(), closedSet, preserveWords, localEngine, voxcpmMode, dictionary,
      },
    });

    try {
      const result = await bridge.polish(buildPolishRequest({
        text: source,
        engine: target,
        volcParams: st.volcParams,
        opts: st.polishOpts,
        localEngine,
        voxcpmMode,
        dictionary,
      }, reqId));
      // a cancel or a newer run wins over anything still in flight
      if (get().polish.reqId !== reqId || get().polish.status !== 'running') return;
      if (result.ok) {
        set((s) => ({ polish: { ...s.polish, status: 'done', result } }));
      } else {
        set((s) => ({ polish: { ...s.polish, status: 'error', result: null, error: result.message } }));
      }
    } catch {
      if (get().polish.reqId !== reqId || get().polish.status !== 'running') return;
      set((s) => ({ polish: { ...s.polish, status: 'error', result: null, error: '润色失败，请稍后再试' } }));
    }
  },
  cancelPolish: () => {
    const { polish } = get();
    if (polish.status !== 'running') {
      set({ polishOpen: false });
      return;
    }
    const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
    if (bridge && polish.reqId) void bridge.cancelPolish(polish.reqId);
    set((s) => ({
      polishOpen: false,
      polish: { ...s.polish, status: 'idle', reqId: '', result: null, error: '' },
    }));
  },
  acceptPolish: (applySuggestions, selectedIds) => {
    const st = get();
    const p = st.polish;
    if (p.status !== 'done' || !p.result) return;

    const currentVoxcpmMode = st.localEngine === 'voxcpm'
      ? normalizeVoxcpmMode(st.localParams.voxcpm?.mode)
      : undefined;
    const patch = acceptPatch(
      p.result,
      {
        text: st.text, source: p.source, engine: p.target,
        currentEngine: st.engine, chips: st.chips,
        localEngine: p.localEngine,
        currentLocalEngine: st.engine === 'local' ? st.localEngine : undefined,
        voxcpmMode: p.voxcpmMode,
        currentVoxcpmMode,
        closedSet: p.closedSet,
        dictionary: p.dictionary,
      },
      applySuggestions,
      selectedIds,
    );
    if (!patch.ok) {
      set((s) => ({ polish: { ...s.polish, status: 'error', result: null, error: patch.message } }));
      return;
    }

    // snapshot everything 采用 is about to change, not just the text
    const undo: PolishUndo = {
      text: patch.undo,
      chips: [...st.chips],
      customInstruct: st.customInstruct,
      volcInstructions: st.volcParams.instructions,
      aliInstruction: st.aliParams.instruction,
      voxcpmStyle: String(st.localParams.voxcpm?.style ?? ''),
    };
    const next: Partial<StudioState> = {
      // `set`, not setText: setText clears polishUndo by design
      text: patch.text,
      polishUndo: undo,
      polishOpen: false,
      polish: { ...p, status: 'idle', reqId: '', result: null, error: '' },
    };
    if (patch.chips) next.chips = patch.chips;
    if (patch.customInstruct !== undefined) next.customInstruct = patch.customInstruct;
    set(next);

    if (patch.volcInstructions !== undefined) get().setVolcParams({ instructions: patch.volcInstructions });
    if (patch.aliInstruction !== undefined) get().setAliParams({ instruction: patch.aliInstruction });
    if (patch.voxcpmStyle !== undefined) get().setLocalParams('voxcpm', { style: patch.voxcpmStyle });
  },
  discardPolish: () => set((s) => ({
    polishOpen: false,
    polish: { ...s.polish, status: 'idle', reqId: '', result: null, error: '' },
  })),
  undoPolish: () => {
    const undo = get().polishUndo;
    if (!undo) return;
    set({
      text: undo.text,
      chips: [...undo.chips],
      customInstruct: undo.customInstruct,
      polishUndo: null,
    });
    get().setVolcParams({ instructions: undo.volcInstructions });
    get().setAliParams({ instruction: undo.aliInstruction });
    get().setLocalParams('voxcpm', { style: undo.voxcpmStyle });
  },
  setSynthMode: (mode) => {
    if (get().status === 'generating') return;
    try { localStorage.setItem(SYNTH_MODE_KEY, mode); } catch { /* storage blocked */ }
    set({ synthMode: mode, vcError: '' });
  },
  setVcParams: (patch) => {
    const next = { ...get().vcParams, ...patch };
    try { localStorage.setItem(VC_PARAMS_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
    set({ vcParams: next });
  },
  resetVcParams: () => {
    try { localStorage.removeItem(VC_PARAMS_KEY); } catch { /* storage blocked */ }
    set({ vcParams: { ...VC_DEFAULTS } });
  },
  setSynthParams: (patch) => {
    const next = { ...get().synthParams, ...patch };
    localStorage.setItem(SYNTH_KEY, JSON.stringify(next));
    set({ synthParams: next, synthDirty: true });
  },
  setLocalStream: (on) => {
    try { localStorage.setItem(LOCAL_STREAM_KEY, on ? '1' : '0'); } catch { /* storage blocked */ }
    set({ localStream: on });
  },
  resetSynthParams: () => {
    localStorage.removeItem(SYNTH_KEY);
    const gd = get().serviceConfig?.gen_defaults;
    const next: SynthParams = gd
      ? {
        speed: gd.speed, seed: null, fixedSentenceSeed: gd.fixed_sentence_seed ?? true,
        topK: gd.top_k, flowSteps: gd.flow_steps,
        maxRatio: gd.max_ratio, minRatio: gd.min_ratio, sentMinLen: gd.sent_min_len,
        sentencePause: gd.sentence_pause ?? 0,
        textFrontend: gd.text_frontend, lang: 'auto',
      }
      : { ...SYNTH_DEFAULTS };
    set({ synthParams: next, synthDirty: false });
  },
  saveTonePreset: (rawName) => {
    const name = rawName.trim().slice(0, 40);
    if (!name) return null;
    const { chips, customInstruct, synthParams: p, tonePresets, localEngine, localParams } = get();
    const { seed: _seed, ...params } = p;
    const values = capturePresetValues(
      localEngine,
      localEngine === DEFAULT_LOCAL_PROVIDER_ID ? undefined : (localParams[localEngine] || providerParamDefaults(localEngine)),
    );
    const isBuiltin = localEngine === DEFAULT_LOCAL_PROVIDER_ID;
    const prev = tonePresets.find(
      (t) => normalizePresetEngine(t.engine) === localEngine && t.name === name,
    );
    // same name on the same engine = "update this preset", independently per engine
    const entry: TonePreset = {
      id: prev?.id || `t_${Date.now().toString(36)}`,
      name,
      engine: localEngine,
      chips: isBuiltin ? [...chips] : [],
      customInstruct: isBuiltin ? customInstruct : '',
      params,
      ...(values ? { values } : {}),
      createdAt: Date.now(),
    };
    const next = prev
      ? tonePresets.map((t) => (t.id === prev.id ? entry : t))
      : [entry, ...tonePresets].slice(0, TONE_CAP);
    saveTonePresets(next);
    set({ tonePresets: next });
    return entry;
  },
  applyTonePreset: (id) => {
    const t = get().tonePresets.find((x) => x.id === id);
    if (!t) return;
    const engine = normalizePresetEngine(t.engine);
    if (engine !== get().localEngine) return;
    if (engine === DEFAULT_LOCAL_PROVIDER_ID) {
      set({ chips: [...t.chips], customInstruct: t.customInstruct });
      // goes through setSynthParams so the preset sticks across a restart
      get().setSynthParams(t.params);
      return;
    }
    get().setLocalParams(engine, t.values || providerParamDefaults(engine));
    const synth = externalSynthPatch(engine, t.params);
    if (Object.keys(synth).length) get().setSynthParams(synth);
  },
  deleteTonePreset: (id) => {
    const next = get().tonePresets.filter((t) => t.id !== id);
    saveTonePresets(next);
    set({ tonePresets: next });
  },
  setHistoryOpen: (historyOpen) => set({ historyOpen }),  setModalVoice: (modalVoice) => set({ modalVoice }),
  addHistory: (item) => {
    const prev = get().history;
    const history = [item, ...prev].slice(0, HISTORY_CAP);
    const kept = new Set(history.map((h) => h.id));
    // Anything pushed out of the ring buffer is unreachable from the UI, so
    // release its IndexedDB row and disk copy instead of leaking them.
    const evicted = prev.filter((h) => !kept.has(h.id));
    evicted.forEach((h) => {
      h.audio = undefined;
      void idbDel(h.id);
    });
    saveHistory(history);
    set({ history });
  },
  removeHistory: (id) => {
    const history = get().history.filter((h) => h.id !== id);
    saveHistory(history);
    void idbDel(id);
    if (get().histId === id) {
      histAudio.pause();
      releaseHistUrl();
      set({ histId: null, histPlaying: false, histProgress: 0, histElapsed: 0, histDuration: 0 });
    }
    set({ history });
  },
  clearHistory: (clearFiles = true) => {
    histAudio.pause();
    releaseHistUrl();
    saveHistory([]);
    if (clearFiles) void idbClear();
    set({ history: [], histId: null, histPlaying: false, histProgress: 0, histElapsed: 0, histDuration: 0 });
  },
  setStatus: (status, patch) => set({ status, ...patch }),
}));

// keep history playback state in sync with the shared <audio> element
histAudio.addEventListener('play', () => useStudio.setState({ histPlaying: true, histError: null }));
histAudio.addEventListener('pause', () => useStudio.setState({ histPlaying: false }));
histAudio.addEventListener('ended', () => useStudio.setState({ histPlaying: false, histProgress: 1 }));
histAudio.addEventListener('loadedmetadata', () => {
  useStudio.setState({ histDuration: Number.isFinite(histAudio.duration) ? histAudio.duration : 0 });
});
histAudio.addEventListener('timeupdate', () => {
  const d = histAudio.duration;
  useStudio.setState({
    histElapsed: histAudio.currentTime,
    histProgress: Number.isFinite(d) && d > 0 ? Math.min(1, histAudio.currentTime / d) : 0,
  });
});
histAudio.addEventListener('error', () => {
  if (histAudio.src) useStudio.setState({ histPlaying: false, histError: '音频解码失败' });
});


// Session restore: whenever the user changes the voice, the draft text or the
// instruct chips, debounce-write them back so the next launch picks up where
// this one left off. (bootstrap may also legitimately rewrite currentVoiceId
// when the previously selected voice is gone — that fallback persists too.)
let sessionTimer: ReturnType<typeof setTimeout> | null = null;
useStudio.subscribe((s, prev) => {
  if (
    s.currentVoiceId === prev.currentVoiceId && s.text === prev.text
    && s.chips === prev.chips && s.customInstruct === prev.customInstruct
  ) return;
  if (sessionTimer) clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    const { currentVoiceId, text, chips, customInstruct } = useStudio.getState();
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        voiceId: currentVoiceId, text, chips, customInstruct,
      }));
    } catch { /* storage full — in-memory state is still fine */ }
  }, 300);
});

// Debug handle for the UI smoke test (and for diagnosing a stuck overlay in the
// field). Exposing the zustand store is read/write but purely renderer-side.
if (typeof window !== 'undefined') {
  (window as unknown as { __cosy?: typeof useStudio }).__cosy = useStudio;
}
