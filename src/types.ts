// Cloud feature contract. The single source of truth is electron/cloud/contract.ts
// (platform-neutral), re-exported here so renderer modules can import from one place.
export type {
  TtsEngineId,
  CloudEngineId,
  CloudProvider,
  SecretId,
  AsrProvider,
  AsrKeyMode,
  SecretState,
  DeepseekModel,
  AliRegion,
  CloudPrefs,
  CloudConfig,
  CloudTestRequest,
  CloudTestResult,
  AsrRequest,
  AsrOk,
  AsrFail,
  AsrResult,
  TagDef,
  LocalChipGroup,
  ChipRef,
  MarkupSpec,
  PolishDensity,
  PolishErrorCode,
  PolishOk,
  PolishFail,
  PolishRequest,
  PolishResult,
  AliModel,
  MinimaxModel,
  MinimaxEmotion,
  MinimaxRegion,
  ReplaceRule,
  VolcParams,
  AliParams,
  MinimaxParams,
  CloudTtsRequest,
  CloudErrorCode,
  CloudStartAck,
  CloudTtsMetrics,
  CloudTtsEvent,
  CloudCloneRequest,
  CloudCloneOk,
  CloudCloneFail,
  CloudCloneResult,
  CloudServiceStatus,
  CloudVoiceStatus,
  CloudCatalogRequest,
  CloudCatalogVoice,
  CloudCatalogOk,
  CloudCatalogFail,
  CloudCatalogResult,
  CloudAuditionRequest,
  CloudAuditionOk,
  CloudAuditionFail,
  CloudAuditionResult,
  CloudBridge,
} from '../electron/cloud/contract';

import type { CloudBridge, TtsEngineId } from '../electron/cloud/contract';
import type { CheckItem, SharePreview } from '../electron/voiceShareTypes';

export interface VoiceOrigin {
  schema?: string;
  imported_at?: number;
  audio_sha256?: string;
  author?: string;
}

export interface Voice {
  id: string;
  name: string;
  tags: string[];
  cat: string; // hot | dialect | lang | emo | user
  hue: number;
  art: 'bars' | 'rings' | 'petals' | 'dots' | 'sunburst' | 'zigzag';
  duration: number;
  favorite: boolean;
  source: 'preset' | 'user';
  /** Present when the voice arrived through an imported .cvvoice package. */
  origin?: VoiceOrigin | null;
}

export interface ModelEntry {
  id: string;
  label: string;
  file: string;
  size_gb: number;
}

export interface HistoryItem {
  id: string;
  voiceId: string;
  voiceName: string;
  hue: number;
  art: string;
  text: string;
  chips: string[];
  duration: number;
  createdAt: number;
  /** Which engine produced the clip; absent means the local engine (older rows). */
  engine?: TtsEngineId;
  /** Text-to-speech (absent for older rows) or voice conversion. */
  kind?: 'tts' | 'vc';
  /** VC only: the source file name that was converted. */
  sourceName?: string;
  /** VC only: how many slices the long source was split into. */
  segments?: number;
  /** PCM rate of the stored WAV; absent means 24000 (older local rows). */
  sampleRate?: number;
  audio?: Blob;
}

export type SynthMode = 'tts' | 'vc';

export interface VcSegment {
  start: number;
  end: number;
  hardSplit: boolean;
}

export interface VcSource {
  sourceId: string;
  name: string;
  url: string;
  duration: number;
  segments: VcSegment[];
  warnings: string[];
}

export interface VcParams {
  speed: number;
  flowSteps: number;
  seed: number | null;
  stream: boolean;
}

export const VC_DEFAULTS: VcParams = {
  speed: 1,
  flowSteps: 10,
  seed: null,
  stream: true,
};

export type GenStatus = 'idle' | 'generating' | 'playing';

export type InstallKind = 'env-gpu' | 'env-cpu' | 'models' | 'app-update';

export interface InstallProgress {
  kind: InstallKind;
  percent: number;
  phase: 'extract' | 'finalize';
}

export type ServerPhase = 'starting' | 'ready' | 'stopped' | 'error';

export interface ServerState {
  running: boolean;
  pid: number | null;
  port: number;
  /** Main-process boot state machine — `starting` means python is still warming. */
  phase: ServerPhase;
  /** Epoch ms when the current attempt started, so the UI can count seconds. */
  startedAt: number | null;
  /** Human hint parsed from python output ("正在加载模型权重…"). */
  hint: string;
  attempt: number;
  elapsedMs: number;
}

export interface AppInfo {
  name: string;
  version: string;
  packaged: boolean;
  electron: string;
  chrome: string;
  node: string;
  v8: string;
  platform: string;
  arch: string;
  osVersion: string;
  userData: string;
  logs: string;
  exec: string;
}

export type CloseAction = 'minimize' | 'quit';

export interface ClosePrefs {
  action: CloseAction;
  asked: boolean;
}

export interface WindowStudio {
  serverUrl(): Promise<string>;
  cloud: CloudBridge;
  server: {
    state(): Promise<ServerState>;
    start(): Promise<ServerState & { ok: boolean }>;
    stop(): Promise<{ ok: boolean; running: boolean }>;
    restart(opts?: { stopOnly?: boolean }): Promise<ServerState & { ok: boolean; elapsedMs?: number }>;
    onState(cb: (s: ServerState) => void): void;
  };
  app: {
    relaunch(): Promise<void>;
    showWindow(): Promise<void>;
    setLang(lang: 'zh' | 'en'): void;
    info(): Promise<AppInfo>;
    openFolder(which: 'userData' | 'logs' | 'install' | 'audio'): Promise<{ ok: boolean; message?: string }>;
    openExternal(url: string): Promise<{ ok: boolean; message?: string }>;
  };
  win: {
    minimize(): void;
    maximize(): void;
    close(): void;
    closePrefs(): Promise<ClosePrefs>;
    setCloseAction(action: CloseAction): Promise<ClosePrefs>;
    answerCloseAsk(action: CloseAction | 'cancel'): Promise<ClosePrefs>;
    onCloseAsk(cb: () => void): () => void;
    onMaximized(cb: (max: boolean) => void): void;
  };
  /** small independent windows: 语气 editor and 对外服务 cards */
  panel: {
    open(kind: 'tone' | 'stream', section?: string, opts?: { pin?: boolean; dark?: boolean }): Promise<{ ok: boolean }>;
    close(): Promise<{ ok: boolean }>;
    setPin(on: boolean): Promise<{ ok: boolean; pinned: boolean }>;
    state(): Promise<{ pinned: boolean }>;
    send(msg: unknown): Promise<{ ok: boolean }>;
    onMessage(cb: (msg: unknown) => void): () => void;
  };
  backend: {
    status(): Promise<{ installed: boolean; dir: string; envKind: 'gpu' | 'cpu' | 'none'; envDir: string; gpuInstalled: boolean; cpuInstalled: boolean; cpuBundled: boolean; cpuDownloaded: boolean; gpuCompatible: boolean; cpuCompatible: boolean; autoLoad: boolean }>;
    install(archivePath: string, kind: 'gpu' | 'cpu'): Promise<{ ok: boolean; message: string; dir?: string }>;
    uninstall(kind: 'gpu' | 'cpu'): Promise<{ ok: boolean; message: string }>;
    pickArchive(title: string): Promise<{ picked: boolean; path?: string }>;
    onInstallProgress(cb: (p: InstallProgress) => void): void;
    diagnostics(): Promise<{
      running: boolean; port: number; lastError: string; logPath: string; logPrev: string;
      phase: ServerPhase; startedAt: number | null; hint: string;
      python: string; pythonExists: boolean; codeDir: string;
      envKind: 'gpu' | 'cpu' | 'none'; envPath: string;
    }>;
    openLog(which?: 'prev'): Promise<{ ok: boolean; message: string }>;
  };
  models: {
    install(archivePath: string): Promise<{ ok: boolean; message: string; dir?: string }>;
    status(): Promise<{ found: boolean; dir: string }>;
    uninstall(): Promise<{ ok: boolean; message: string }>;
  };
  media: {
    saveAudio(id: string, data: Uint8Array): Promise<{ ok: boolean }>;
    readAudio(id: string): Promise<Uint8Array | null>;
    deleteAudio(id: string): Promise<{ ok: boolean }>;
    clearAudio(): Promise<{ ok: boolean }>;
    exportBatch(items: { name: string; data: Uint8Array }[]): Promise<{
      ok: number;
      failed: number;
      canceled: boolean;
      dir?: string;
    }>;
  };
  voiceSharing: {
    exportVoice(voiceId: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }>;
    pickPackage(): Promise<{ picked: boolean; path?: string }>;
    inspect(filePath: string): Promise<{
      ok: boolean;
      error?: string;
      token?: string;
      report?: CheckItem[];
      preview?: SharePreview;
      duplicate?: { id: string; name: string; source: 'user' | 'preset' } | null;
    }>;
    import(req: {
      token: string;
      skipCheck?: boolean;
      duplicateAction?: 'new' | 'replace';
      replaceId?: string;
    }): Promise<{ ok: boolean; voice?: { id: string; name: string }; message?: string }>;
    discard(token: string): Promise<{ ok: boolean }>;
    onProgress(cb: (p: { token: string; phase: string; message: string }) => void): () => void;
  };
  dl: {
    plan(refresh?: boolean): Promise<{ ok: boolean; files?: number; lite?: number; full?: number; ov?: number; message?: string }>;
    start(job: DlJob, variant?: ModelVariant): Promise<{ ok: boolean; message: string; dir?: string }>;
    pause(): Promise<{ ok: boolean }>;
    cancel(clean?: boolean): Promise<{ ok: boolean }>;
    status(): Promise<{
      running: boolean;
      last: DlProgress | null;
      plan: { files: number; lite: number; full: number; ov?: number } | null;
      modelInstalled: boolean;
      modelDir: string;
      ovInstalled?: boolean;
      ovDir?: string;
    }>;
    onProgress(cb: (p: DlProgress) => void): void;
    uninstallOv(): Promise<{ ok: boolean; message: string }>;
  };
  gpu(): Promise<{
    name: string; cuda: boolean; vramMb: number;
    adapters: { name: string; vramMb: number; virtual: boolean }[];
  }>;
  updater: {
    check(): Promise<{
      ok: boolean; message?: string;
      current?: string; latest?: string; file?: string; size?: number; notes?: string;
      updateAvailable?: boolean; staged?: boolean;
    }>;
    install(): Promise<{ ok: boolean; message?: string }>;
  };
  disk(target?: string): Promise<{ ok: boolean; free: number; total: number; message?: string }>;
}

export type DlJob = 'models' | 'env-gpu' | 'env-cpu' | 'ov' | 'app-update';
export type ModelVariant = 'lite' | 'full' | 'ov';

export type DlPhase = 'listing' | 'download' | 'verify' | 'extract' | 'done' | 'error' | 'paused';

/** Streamed from the main process while a ModelScope download runs. */
export interface DlProgress {
  job: DlJob;
  phase: DlPhase;
  percent: number;
  doneBytes: number;
  totalBytes: number;
  /** bytes/second, smoothed over the last few seconds */
  speed: number;
  etaSec: number;
  file: string;
  fileIndex: number;
  fileCount: number;
  message?: string;
}

declare global {
  interface Window {
    studio?: WindowStudio;
  }

  /** Injected by Vite from package.json; the bridge is the source of truth in
   *  Electron, this is only the fallback when the page runs in a plain browser. */
  const __APP_VERSION__: string;
}

export const CAT_LABELS: Record<string, string> = {
  hot: '热门音色',
  dialect: '方言专区',
  lang: '多语种',
  emo: '情绪演绎',
  user: '我的克隆',
};

// chips -> instruct2 fragment, grouped so only one per group applies.
// The dialect list is the exact set the model was trained on
// (cosyvoice/utils/common.py#instruct_list); the rest are natural-language
// controls the instruct model also follows.
export type ChipGroup = 'd' | 'e' | 's' | 'v' | 't';

export interface ChipDef {
  label: string;
  group: ChipGroup;
  instruct: string;
}

export const CHIP_GROUPS: { id: ChipGroup; label: string; kind: 'select' | 'chips' }[] = [
  { id: 'd', label: '方言', kind: 'select' },
  { id: 'e', label: '情绪', kind: 'chips' },
  { id: 's', label: '语速', kind: 'chips' },
  { id: 'v', label: '音量', kind: 'chips' },
  { id: 't', label: '风格', kind: 'chips' },
];

const DIALECTS = [
  '粤语', '四川话', '东北话', '天津话', '上海话', '河南话', '湖南话',
  '陕西话', '山东话', '闽南话', '湖北话', '江西话', '山西话', '云南话',
  '贵州话', '甘肃话', '宁夏话',
];

const DIALECT_INSTRUCT: Record<string, string> = {
  粤语: '请用广东话表达。',
  闽南话: '请用闽南话表达。',
};

export const INSTRUCT_CHIPS: ChipDef[] = [
  ...DIALECTS.map((label) => ({
    label,
    group: 'd' as ChipGroup,
    instruct: DIALECT_INSTRUCT[label] || `请用${label}表达。`,
  })),
  { label: '开心', group: 'e', instruct: '请非常开心地说一句话。' },
  { label: '伤心', group: 'e', instruct: '请非常伤心地说一句话。' },
  { label: '生气', group: 'e', instruct: '请非常生气地说一句话。' },
  { label: '平静', group: 'e', instruct: '请用平静、克制的语气说这句话。' },
  { label: '惊讶', group: 'e', instruct: '请用很惊讶的语气说这句话。' },
  { label: '撒娇', group: 'e', instruct: '请用撒娇的语气说这句话。' },
  { label: '委屈', group: 'e', instruct: '请用委屈、难过的语气说这句话。' },
  { label: '疲惫', group: 'e', instruct: '请用疲惫、有气无力的语气说这句话。' },
  { label: '极快', group: 's', instruct: '请用尽可能快地语速说一句话。' },
  { label: '稍快', group: 's', instruct: '请用稍快一点的语速说这句话。' },
  { label: '稍慢', group: 's', instruct: '请用稍慢一点的语速说这句话。' },
  { label: '极慢', group: 's', instruct: '请用尽可能慢地语速说一句话。' },
  { label: '轻声', group: 'v', instruct: 'Please say a sentence in a very soft voice.' },
  { label: '大声', group: 'v', instruct: 'Please say a sentence as loudly as possible.' },
  { label: '新闻播报', group: 't', instruct: '请用新闻播音员的语气播报这句话。' },
  { label: '讲故事', group: 't', instruct: '请像给孩子讲故事一样说这句话。' },
  { label: '耳语', group: 't', instruct: '请用耳语的音量说这句话。' },
  { label: '小猪佩奇', group: 't', instruct: '我想体验一下小猪佩奇风格，可以吗？' },
  { label: '机器人', group: 't', instruct: '你可以尝试用机器人的方式解答吗？' },
];

export const TAG_INSERTS: { label: string; tag: string }[] = [
  { label: 'breath', tag: '[breath]' },
  { label: 'laughter', tag: '[laughter]' },
  { label: 'sigh', tag: '[sigh]' },
  { label: 'cough', tag: '[cough]' },
  { label: 'noise', tag: '[noise]' },
  { label: 'lipsmack', tag: '[lipsmack]' },
  { label: 'strong', tag: '<strong></strong>' },
  { label: 'laughter 标签', tag: '<laughter></laughter>' },
];

/**
 * Per-synthesis overrides. Everything here maps 1:1 onto a backend inference
 * argument; the server's gen_defaults are the same numbers — reset on the
 * 合成 page falls back to them.
 */
export interface SynthParams {
  /** waveform time-stretch, 0.5 – 2.0 (backend `speed`) */
  speed: number;
  /** null -> a fresh random seed per run */
  seed: number | null;
  topK: number;
  flowSteps: number;
  maxRatio: number;
  minRatio: number;
  sentMinLen: number;
  textFrontend: boolean;
}

export const SYNTH_DEFAULTS: SynthParams = {
  speed: 1,
  seed: null,
  topK: 25,
  flowSteps: 10,
  maxRatio: 20,
  minRatio: 2,
  sentMinLen: 18,
  textFrontend: true,
};

/** The knobs a tone preset remembers. `seed` stays out on purpose: a preset
 *  is a way of speaking, not a way of reproducing one exact take. */
export type TonePresetParams = Omit<SynthParams, 'seed'>;

/** A named bundle of everything under 语气 plus the per-synthesis knobs that
 *  shape delivery. Applying one is a single click; the voice is left alone. */
export interface TonePreset {
  id: string;
  name: string;
  chips: string[];
  customInstruct: string;
  params: TonePresetParams;
  createdAt: number;
}
