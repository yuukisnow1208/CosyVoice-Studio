/**
 * Shared contract for the cloud features (0.4.0):
 *   - AI 润色: DeepSeek rewrites the TTS script with engine-specific markup
 *   - cloud TTS: Volcengine Doubao Seed-TTS 3.0 and Alibaba Bailian Qwen-Audio-TTS
 *
 * Imported by the main process, the preload and the renderer (through
 * src/types.ts), so this file must stay platform-neutral: no Node, Electron or
 * DOM types, no imports. Change it only together with every consumer.
 *
 * IPC channels (literal strings in main/preload so scripts/verify-ipc.cjs can
 * audit them; everything is registered by electron/cloud/ipc.ts):
 *   invoke  cloud:config      ()                        -> CloudConfig
 *   invoke  cloud:setSecret   (id, value | null)        -> CloudConfig
 *   invoke  cloud:setPrefs    (Partial<CloudPrefs>)     -> CloudConfig
 *   invoke  cloud:test        (CloudTestRequest)        -> CloudTestResult
 *   invoke  ai:polish         (PolishRequest)           -> PolishResult
 *   invoke  ai:polishCancel   (reqId)                   -> { ok }
 *   invoke  tts:cloudStart    (CloudTtsRequest)         -> CloudStartAck   (returns at once; work streams as events)
 *   invoke  tts:cloudCancel   (jobId)                   -> { ok }
 *   invoke  asr:transcribe    (AsrRequest)              -> AsrResult
 *   invoke  asr:cancel        (reqId)                   -> { ok }
 *   invoke  asr:test          ()                        -> CloudTestResult
 *   invoke  cloud:clone       (CloudCloneRequest)       -> CloudCloneResult
 *   invoke  cloud:catalog     (CloudCatalogRequest)     -> CloudCatalogResult
 *   invoke  cloud:audition    (CloudAuditionRequest)    -> CloudAuditionResult
 *   invoke  cloud:auditionCancel (reqId)                -> { ok }
 *   invoke  cloud:aliDesign   (AliVoiceDesignRequest)   -> AliVoiceDesignResult
 *   invoke  cloud:aliDesignCancel (reqId)               -> { ok }
 *   event   tts:cloudEvent    main -> renderer          CloudTtsEvent
 *
 * Environment overrides (tests point these at scripts/mock-cloud.mjs):
 *   COSYVOICE_DEEPSEEK_BASE  default https://api.deepseek.com
 *   COSYVOICE_VOLC_BASE      default https://voice.cn-beijing.volces.com
 *   COSYVOICE_DASHSCOPE_WS   full ws(s) URL; overrides region/workspace resolution
 *   COSYVOICE_DASHSCOPE_ASR  full HTTP URL; overrides region/workspace resolution
 *   COSYVOICE_DASHSCOPE_HTTP full HTTP URL; overrides the voice-enrollment endpoint
 *   COSYVOICE_DASHSCOPE_QWEN3 full HTTP URL; overrides the Qwen3-TTS HTTP endpoint
 *   COSYVOICE_MINIMAX_BASE   http(s) base URL; overrides region resolution
 */

export type TtsEngineId = 'local' | 'volc' | 'ali' | 'minimax';
export type CloudEngineId = Exclude<TtsEngineId, 'local'>;
export type CloudProvider = 'deepseek' | 'volc' | 'ali' | 'minimax';
/** Secret slots: the four service keys plus the optional standalone ASR key. */
export type SecretId = CloudProvider | 'asr';
export type AsrProvider = 'ali';
export type AsrKeyMode = 'reuse' | 'custom';

// ---------------------------------------------------------------- settings

export interface SecretState {
  set: boolean;
  /** masked preview such as "sk-…a1b2"; '' when not set. Never the key itself. */
  hint: string;
}

export type DeepseekModel = 'deepseek-flash' | 'deepseek-v4-pro';
export type AliRegion = 'cn-beijing' | 'ap-southeast-1' | 'eu-central-1';
export type MinimaxRegion = 'cn' | 'intl';

export interface CloudPrefs {
  deepseekModel: DeepseekModel;
  aliRegion: AliRegion;
  /** Bailian business-space (业务空间) id; '' -> legacy dashscope host (Beijing / Singapore only). */
  aliWorkspace: string;
  /** ASR provider; only Ali Qwen3-ASR-Flash for now. */
  asrProvider: AsrProvider;
  /** reuse -> the saved bailian (`ali`) key; custom -> the separate `asr` key. */
  asrKeyMode: AsrKeyMode;
  /** MiniMax hosting region; cn = api.minimax.chat, intl = api.minimaxi.chat. */
  minimaxRegion: MinimaxRegion;
  /** MiniMax GroupId (numeric); '' -> omitted from the URL. */
  minimaxGroupId: string;
}

export const CLOUD_PREFS_DEFAULT: CloudPrefs = {
  deepseekModel: 'deepseek-flash',
  aliRegion: 'cn-beijing',
  aliWorkspace: '',
  asrProvider: 'ali',
  asrKeyMode: 'reuse',
  minimaxRegion: 'cn',
  minimaxGroupId: '',
};

export interface CloudConfig {
  /** true -> keys persist encrypted with safeStorage (DPAPI); false -> kept in memory for this run only */
  encryption: boolean;
  secrets: Record<SecretId, SecretState>;
  prefs: CloudPrefs;
}

export type CloudTestRequest =
  | { provider: 'deepseek' }
  | { provider: 'volc'; voiceId: string }
  | { provider: 'ali'; model: AliModel; voice: string }
  | { provider: 'minimax'; voiceId: string; model?: MinimaxModel };

export interface CloudTestResult {
  ok: boolean;
  /** one Chinese sentence for the UI, e.g. "连接成功，余额 ¥12.34" or the mapped error */
  message: string;
  /** optional extra line (balance breakdown, request id, raw server message) */
  detail?: string;
  code?: CloudErrorCode;
}

// ---------------------------------------------------------------- speech recognition

/** Qwen3-ASR-Flash accepts Base64 audio up to 10 MB (5 minutes). */
export const ASR_MAX_AUDIO_BYTES = 10_000_000;

export interface AsrRequest {
  reqId: string;
  /** 16 kHz mono PCM16 WAV, already trimmed to the clone's 30-second window. */
  audio: Uint8Array;
  /** BCP-47-ish Qwen language code such as 'zh'; '' = auto-detect. */
  language: string;
}

export interface AsrOk {
  ok: true;
  text: string;
  /** audio seconds reported by the service */
  durationSec: number;
  /** detected language, e.g. 'zh'; '' when absent */
  language: string;
  requestId?: string;
  /** provider-reported confidence (0–1) when the service returns one */
  confidence?: number;
  /** provider-reported emotion label when present */
  emotion?: string;
}

export interface AsrFail {
  ok: false;
  code: CloudErrorCode;
  message: string;
}

export type AsrResult = AsrOk | AsrFail;

// ---------------------------------------------------------------- markup vocabulary
// electron/cloud/markup.json holds the data (MarkupSpec); both main and renderer import it.

export interface TagDef {
  /** exact token, e.g. "[happy]", "[breath]", or "<strong></strong>" for a pair tag */
  tag: string;
  /** short Chinese label for buttons and prompts */
  zh: string;
  /** control: changes delivery from here on; sound: inserts a non-verbal sound here; pair: wraps words */
  kind: 'control' | 'sound' | 'pair';
  /** volc only: member of the 36-tag closed set (usable with fidelity_boost=true) */
  closed?: boolean;
}

export type LocalChipGroup = 'e' | 's' | 'v' | 't';

export interface ChipRef {
  label: string;
  group: LocalChipGroup;
}

export interface MarkupSpec {
  local: TagDef[];
  volc: TagDef[];
  ali: TagDef[];
  /** local tone chips the polisher may suggest (dialect group excluded on purpose) */
  localChips: ChipRef[];
}

// ---------------------------------------------------------------- AI polish

export type PolishDensity = 'light' | 'medium' | 'rich';

export const POLISH_MAX_CHARS = 6000;
export const POLISH_EXTRA_MAX = 200;

export interface PolishRequest {
  reqId: string;
  /** 1 … POLISH_MAX_CHARS characters */
  text: string;
  /** whose markup vocabulary to use */
  target: TtsEngineId;
  /** target === 'local': the local model the request is for (cosyvoice/index25/gsv5/voxcpm; missing -> cosyvoice) */
  localEngine?: string;
  /** local voxcpm only: synthesis mode frozen with the request (style is used in clone/design, cleared in ultimate/basic) */
  voxcpmMode?: string;
  /** true: keep every word, only insert markup and adjust punctuation; false: light spoken-style rewrite allowed */
  preserveWords: boolean;
  density: PolishDensity;
  /** free-form wish from the user, '' = none, at most POLISH_EXTRA_MAX characters */
  extra: string;
  /** volc only: restrict to the 36-tag closed set (true when fidelity_boost is on) */
  volcClosedSet: boolean;
  /** exact literal terms the model must keep unchanged (never translate, rewrite or tag inside) */
  protectedTerms?: string[];
  /** exact character spans (UTF-16 offsets into text) the model must keep unchanged */
  protectedSpans?: { start: number; end: number }[];
}

export type PolishErrorCode =
  | 'no_key' | 'auth' | 'balance' | 'rate_limit' | 'timeout' | 'cancelled'
  | 'truncated' | 'bad_output' | 'too_long' | 'bad_request' | 'network' | 'server';

export interface PolishOk {
  ok: true;
  /** annotated text; every tag is valid for the target engine */
  text: string;
  /** suggested delivery line ('' = none); local CosyVoice -> 自定义指令, local VoxCPM -> style (clone/design only),
   *  volc -> instructions, ali -> instruction; IndexTTS-2.5 / GPT-SoVITS V5 / MiniMax -> '' */
  instruction: string;
  /** CosyVoice3 only: validated chip labels, at most one per group, at most 3 */
  chips: string[];
  /** at most 5 short Chinese notes on what was marked and why */
  notes: string[];
  /** tags the model produced that the target does not support (they were stripped) */
  removedTags: string[];
  /** the text without markup differs from the original beyond punctuation and whitespace */
  wordsChanged: boolean;
  model: string;
  usage?: { promptTokens: number; completionTokens: number };
}

export interface PolishFail {
  ok: false;
  code: PolishErrorCode;
  /** Chinese, ready to show */
  message: string;
}

export type PolishResult = PolishOk | PolishFail;

// ---------------------------------------------------------------- cloud TTS

export const CLOUD_MAX_CHARS = 100000;

export const VOLC_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000] as const;
export const ALI_SAMPLE_RATES = [8000, 16000, 22050, 24000, 44100, 48000] as const;
export const MINIMAX_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100] as const;

export const ALI_MODEL_IDS = [
  'qwen-audio-3.1-tts-flash',
  'qwen-audio-3.1-tts-plus',
  'qwen-audio-3.0-tts-flash',
  'qwen-audio-3.0-tts-plus',
  'qwen3-tts-flash',
] as const;

export type AliModel = (typeof ALI_MODEL_IDS)[number];

/** True only for the confirmed Qwen-Audio/Qwen3-TTS model ids above. */
export function isAliModel(value: unknown): value is AliModel {
  return typeof value === 'string' && (ALI_MODEL_IDS as readonly string[]).includes(value);
}

/** Qwen3-TTS models use the HTTP multimodal-generation endpoint, not the duplex WS task API. */
export function isQwen3Model(model: unknown): boolean {
  return isAliModel(model) && /^qwen3-/i.test(model);
}

/** Only the confirmed Qwen-Audio 3.1 models support voice design. */
export const ALI_DESIGN_TARGET_MODELS = [
  'qwen-audio-3.1-tts-plus',
  'qwen-audio-3.1-tts-flash',
] as const;

export function isAliDesignModel(value: unknown): value is AliModel {
  return typeof value === 'string'
    && (ALI_DESIGN_TARGET_MODELS as readonly string[]).includes(value);
}

export const ALI_DESIGN_PROMPT_MAX = 500;
export const ALI_DESIGN_PREVIEW_MIN = 15;
export const ALI_DESIGN_PREVIEW_MAX = 200;
export const ALI_DESIGN_SAMPLE_RATES = [16000, 24000, 48000] as const;
export const ALI_DESIGN_FORMATS = ['wav', 'pcm', 'mp3'] as const;
export type AliDesignLanguageHint = 'zh' | 'en';
export type AliDesignSampleRate = (typeof ALI_DESIGN_SAMPLE_RATES)[number];
export type AliDesignFormat = (typeof ALI_DESIGN_FORMATS)[number];

/** POST voice-enrollment { action: 'create_voice', voice_prompt, preview_text, … }. */
export interface AliVoiceDesignRequest {
  reqId: string;
  targetModel: AliModel;
  /** voice description, 1–500 characters */
  voicePrompt: string;
  /** preview sentence, 15–200 characters */
  previewText: string;
  /** alphanumeric prefix, at most 10 characters; omitted -> generated */
  prefix?: string;
  /** language hints (subset of zh/en); omitted -> ['zh'] */
  languageHints?: AliDesignLanguageHint[];
  /** preview audio sample rate; omitted -> 24000 */
  sampleRate?: AliDesignSampleRate;
  /** preview audio format; omitted -> 'wav' */
  responseFormat?: AliDesignFormat;
}

export interface AliVoiceDesignOk {
  ok: true;
  voiceId: string;
  /** model echoed by the service, or the requested target when omitted */
  model: AliModel;
  targetModel: AliModel;
  /** decoded preview audio bytes (raw provider payload; may be WAV or PCM) */
  previewAudio: Uint8Array;
  /** preview audio exactly as returned, base64 */
  previewBase64: string;
  previewSampleRate: number;
  previewFormat: string;
  /** raw server status, e.g. OK / DEPLOYING / UNDEPLOYED (never rewritten) */
  status: string;
  message: string;
  requestId?: string;
}

export interface AliVoiceDesignFail {
  ok: false;
  code: CloudErrorCode;
  message: string;
  detail?: string;
}

export type AliVoiceDesignResult = AliVoiceDesignOk | AliVoiceDesignFail;

export const MINIMAX_DESIGN_PROMPT_MAX = 500;
export const MINIMAX_DESIGN_PREVIEW_MAX = 500;

/** POST /v1/voice_design { prompt, preview_text }. */
export interface MinimaxVoiceDesignRequest {
  reqId: string;
  /** voice description, 1–500 characters */
  prompt: string;
  /** preview sentence, 1–500 characters */
  previewText: string;
}

export interface MinimaxVoiceDesignOk {
  ok: true;
  voiceId: string;
  prompt: string;
  previewText: string;
  /** decoded preview audio bytes (WAV or MP3) */
  previewAudio: Uint8Array;
  previewBase64: string;
  previewFormat: 'wav' | 'mp3';
  requestId?: string;
  traceId?: string;
}

export interface MinimaxVoiceDesignFail {
  ok: false;
  code: CloudErrorCode;
  message: string;
  detail?: string;
}

export type MinimaxVoiceDesignResult = MinimaxVoiceDesignOk | MinimaxVoiceDesignFail;

export interface ReplaceRule {
  from: string;
  to: string;
}

/** Seed-TTS 3.0 HTTP JSONL endpoint (POST /api/v3/text-to-speech/{voice_id}/streaming). */
export interface VolcParams {
  /** preset *_v3_uranus_bigtts id or a cloned speaker_id (path segment) */
  voiceId: string;
  /** 'auto' or a language/dialect code (language_code) */
  languageCode: string;
  /** output_format.sample_rate, one of VOLC_SAMPLE_RATES (format is always pcm) */
  sampleRate: number;
  /** voice_settings.speed 0.5–2.0 */
  speed: number;
  /** voice_settings.volume 0.5–2.0 */
  volume: number;
  /** voice_settings.pitch integer −12…12 (semitones) */
  pitch: number;
  /** voice_settings.instructions = [instructions] when non-empty */
  instructions: string;
  /** voice_settings.fidelity_boost; true = quality first (36 closed-set tags), false = faster first packet + all 82 tags */
  fidelityBoost: boolean;
  /** voice_settings.dialect_boost (reads instructions[0]) */
  dialectBoost: boolean;
  /** voice_settings.similarity_boost, cloned voices only */
  similarityBoost: boolean;
  /** text_normalization */
  textNormalization: boolean;
  /** enable_markdown_filter */
  markdownFilter: boolean;
  /** enable_inline_tag */
  inlineTags: boolean;
  /** silence_duration 0–30000 ms, appended after the last sentence */
  silenceMs: number;
  /** pronunciation_dictionary.tone as "from/to" rules: 北京/(bei3)(jing1) or omg/oh my god */
  pronunciation: ReplaceRule[];
  /** send the text as `ssml` instead of `text` (wrapped in <speak> when missing); inline tags are stripped */
  ssml: boolean;
  /** session_id; '' = a fresh id per job (all segments of one job share it) */
  sessionId: string;
  /** watermark.aigc_watermark */
  watermark: boolean;
}

/** Qwen-Audio-TTS run-task WebSocket protocol. */
export interface AliParams {
  model: AliModel;
  /** system / cloned / designed voice id that belongs to `model` */
  voice: string;
  /** one of ALI_SAMPLE_RATES (format is always pcm) */
  sampleRate: number;
  /** rate 0.5–2.0 */
  rate: number;
  /** pitch 0.5–2.0 */
  pitch: number;
  /** volume integer 0–100 */
  volume: number;
  /** instruction; '' = omit */
  instruction: string;
  /** seed 0–65535; null = omit */
  seed: number | null;
  /** language_hints = [languageHint]; '' = omit */
  languageHint: string;
  /** enable_ssml: exactly one continue-task with the whole document (wrapped in <speak> when missing); inline tags are stripped */
  ssml: boolean;
  /** enable_markdown_filter */
  markdownFilter: boolean;
  /** hot_fix.pronunciation, e.g. { from: '天气', to: 'tian1 qi4' } */
  pronunciation: ReplaceRule[];
  /** hot_fix.replace, e.g. { from: '今天', to: '金天' } */
  replace: ReplaceRule[];
}

export type MinimaxModel =
  | 'speech-02-hd'
  | 'speech-02-turbo'
  | 'speech-2.8-hd'
  | 'speech-2.8-turbo';

export type MinimaxEmotion = '' | 'happy' | 'sad' | 'angry' | 'fearful' | 'disgusted' | 'surprised' | 'calm';

/** MiniMax T2A v2 (POST /v1/t2a_v2), SSE with hex PCM. */
export interface MinimaxParams {
  model: MinimaxModel;
  /** preset voice_id, a cloned id, or a voice-design id */
  voiceId: string;
  /** audio_setting.sample_rate, one of MINIMAX_SAMPLE_RATES (format is always pcm) */
  sampleRate: number;
  /** voice_setting.speed 0.5–2.0 */
  speed: number;
  /** voice_setting.vol 0–10 (10 = normal) */
  volume: number;
  /** voice_setting.pitch integer −12…12 (semitones) */
  pitch: number;
  /** voice_setting.emotion; '' = omit */
  emotion: MinimaxEmotion;
  /** language_boost; 'auto' = omit */
  languageBoost: string;
}

export type CloudTtsRequest =
  | { jobId: string; engine: 'volc'; text: string; params: VolcParams }
  | { jobId: string; engine: 'ali'; text: string; params: AliParams }
  | { jobId: string; engine: 'minimax'; text: string; params: MinimaxParams };

// ---------------------------------------------------------------- voice cloning
// All three providers take a 24 kHz mono PCM16 WAV. The renderer normalises and
// trims to 60 s first; every provider requires at least 10 s.

export const CLONE_MAX_AUDIO_BYTES = 20_000_000;
export const CLONE_MIN_SECONDS = 10;
export const CLONE_MAX_SECONDS = 60;

export interface CloudCloneRequest {
  provider: CloudEngineId;
  /** label for 我的云端音色 (providers get a generated id, not this name) */
  name: string;
  /** normalised 24 kHz mono PCM16 WAV, 10–60 s */
  audio: Uint8Array;
  /** ali: the voice is created for and bound to this model */
  targetModel?: AliModel;
  /** volc: language id from the Seed-TTS 3.0 语种列表; 0 = Chinese */
  language?: number;
}

export interface CloudCloneOk {
  ok: true;
  provider: CloudEngineId;
  voiceId: string;
  name: string;
  /** ali: the target model the voice is bound to */
  model?: AliModel;
  message: string;
}

export interface CloudCloneFail {
  ok: false;
  code: CloudErrorCode;
  message: string;
  detail?: string;
}

export type CloudCloneResult = CloudCloneOk | CloudCloneFail;

// ---------------------------------------------------------------- account catalogue & audition

/** Renderer-side service state; no key means the provider is not connected. */
export type CloudServiceStatus = 'no-key' | 'checking' | 'ready' | 'error' | 'empty';

/** Per-voice probe result. Official Volc voices stay `unverified` until auditioned. */
export type CloudVoiceStatus = 'available' | 'unverified' | 'denied' | 'missing' | 'error';

export interface CloudCatalogRequest {
  provider: CloudEngineId;
  /** volc: probe this voice so the key's entitlement can be checked */
  voiceId?: string;
  /** ali/minimax: current model, used only for the request envelope */
  model?: AliModel | MinimaxModel;
}

export interface CloudCatalogVoice {
  id: string;
  name: string;
  /** system = provider preset; clone = account clone; design = synthesized voice design */
  kind: 'system' | 'clone' | 'design';
  /** account = returned by the account API; official = bundled catalogue */
  source: 'account' | 'official';
  gender: 'male' | 'female' | '';
  langs: string[];
  category: string;
  desc: string;
  model?: AliModel;
  models?: AliModel[];
  instruct?: string;
  ssml?: boolean;
  langHints?: string[];
  status?: CloudVoiceStatus;
}

export interface CloudCatalogOk {
  ok: true;
  provider: CloudEngineId;
  /** false for Volc: the speech key cannot enumerate account speakers */
  supported: boolean;
  voices: CloudCatalogVoice[];
  fetchedAt: number;
  message?: string;
  /** volc: result of probing the currently selected voice */
  probe?: { id: string; status: CloudVoiceStatus; detail?: string };
}

export interface CloudCatalogFail {
  ok: false;
  provider: CloudEngineId;
  code: CloudErrorCode;
  message: string;
  detail?: string;
}

export type CloudCatalogResult = CloudCatalogOk | CloudCatalogFail;

export type CloudAuditionRequest =
  | { reqId: string; provider: 'volc'; params: VolcParams }
  | { reqId: string; provider: 'ali'; params: AliParams }
  | { reqId: string; provider: 'minimax'; params: MinimaxParams };

export interface CloudAuditionOk {
  ok: true;
  /** 16-bit little-endian mono PCM */
  pcm: Uint8Array;
  sampleRate: number;
  durationSec: number;
  message: string;
}

export interface CloudAuditionFail {
  ok: false;
  code: CloudErrorCode;
  message: string;
  detail?: string;
}

export type CloudAuditionResult = CloudAuditionOk | CloudAuditionFail;

export type CloudErrorCode =
  | 'no_key' | 'auth' | 'balance' | 'forbidden' | 'not_found' | 'bad_request'
  | 'too_long' | 'rate_limit' | 'timeout' | 'network' | 'server' | 'protocol'
  | 'cancelled' | 'no_speech';

export interface CloudStartAck {
  ok: boolean;
  code?: CloudErrorCode;
  message?: string;
}

export interface SentenceStamp {
  index: number;
  text: string;
  start: number;
  end: number;
}

export interface CloudTtsMetrics {
  firstMs: number;
  totalMs: number;
  durationSec: number;
  chars: number;
  requestId?: string;
}

export type CloudTtsEvent =
  | { jobId: string; type: 'start'; sampleRate: number; segments: number; ignoredTags: string[] }
  /** 16-bit little-endian mono PCM, always an even number of bytes */
  | { jobId: string; type: 'chunk'; pcm: Uint8Array }
  | { jobId: string; type: 'progress'; done: number; total: number }
  /** cumulative sentence timeline from provider alignment/subtitle data */
  | { jobId: string; type: 'timeline'; timeline: SentenceStamp[] }
  | { jobId: string; type: 'done'; metrics: CloudTtsMetrics }
  | { jobId: string; type: 'error'; code: CloudErrorCode; message: string };

/** window.studio.cloud, exposed by electron/preload.ts */
export interface CloudBridge {
  config(): Promise<CloudConfig>;
  setSecret(id: SecretId, value: string | null): Promise<CloudConfig>;
  setPrefs(patch: Partial<CloudPrefs>): Promise<CloudConfig>;
  test(req: CloudTestRequest): Promise<CloudTestResult>;
  polish(req: PolishRequest): Promise<PolishResult>;
  cancelPolish(reqId: string): Promise<{ ok: boolean }>;
  ttsStart(req: CloudTtsRequest): Promise<CloudStartAck>;
  ttsCancel(jobId: string): Promise<{ ok: boolean }>;
  /** returns an unsubscribe function */
  onTtsEvent(cb: (e: CloudTtsEvent) => void): () => void;
  asrTranscribe(req: AsrRequest): Promise<AsrResult>;
  asrCancel(reqId: string): Promise<{ ok: boolean }>;
  asrTest(): Promise<CloudTestResult>;
  clone(req: CloudCloneRequest): Promise<CloudCloneResult>;
  catalog(req: CloudCatalogRequest): Promise<CloudCatalogResult>;
  audition(req: CloudAuditionRequest): Promise<CloudAuditionResult>;
  auditionCancel(reqId: string): Promise<{ ok: boolean }>;
  aliDesign(req: AliVoiceDesignRequest): Promise<AliVoiceDesignResult>;
  aliDesignCancel(reqId: string): Promise<{ ok: boolean }>;
  minimaxDesign(req: MinimaxVoiceDesignRequest): Promise<MinimaxVoiceDesignResult>;
  minimaxDesignCancel(reqId: string): Promise<{ ok: boolean }>;
}
