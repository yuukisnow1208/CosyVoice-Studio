// Pure project data model: validation, schema migration and source hashing.
// Kept free of Electron and Node imports so the renderer and unit tests can
// share the same rules.

export const PROJECT_SCHEMA_VERSION = 1;
export const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const PROJECT_TAKE_FILE_RE = /^audio\/([A-Za-z0-9_-]{1,64})\.wav$/;
export const PROJECT_AUDIO_SAMPLE_RATES = [16000, 22050, 24000, 32000, 44100, 48000] as const;

export const PROJECT_LIMITS = {
  title: 120,
  chapterTitle: 120,
  text: 20000,
  chapters: 200,
  segmentsPerChapter: 500,
  segments: 2000,
  takesPerSegment: 100,
  timeline: 500,
  pauseMs: 10000,
  ignoredTags: 50,
  snapshotString: 8192,
  snapshotDepth: 5,
  snapshotItems: 240,
  audioBytes: 200 * 1024 * 1024,
  projectJsonBytes: 20 * 1024 * 1024,
} as const;

export const DEFAULT_OUTPUT_SAMPLE_RATE = 24000;

export class ProjectError extends Error {
  code: string;

  constructor(message: string, code = 'project_error') {
    super(message);
    this.name = 'ProjectError';
    this.code = code;
  }
}

export interface ProjectSentenceStamp {
  index: number;
  text: string;
  start: number;
  end: number;
}

export interface ProjectSnapshot {
  version: number;
  kind: 'tts' | 'vc';
  engine: string;
  localEngine?: string;
  variant?: string;
  model?: string;
  weights?: Record<string, unknown>;
  voiceId: string;
  reference?: Record<string, unknown> | null;
  params: Record<string, unknown>;
  providerParams?: Record<string, unknown>;
  seed?: number | null;
  fixedSentenceSeed?: boolean | null;
  text?: { originalHash?: string; normalizedHash?: string; ignoredTags?: string[] };
  expression?: { chips?: string[]; customInstruct?: string };
  cloud?: Record<string, unknown>;
  vc?: Record<string, unknown>;
  appVersion?: string;
  adapterVersion?: string;
  generatedAt?: number;
  [key: string]: unknown;
}

export interface ProjectTake<S = ProjectSnapshot> {
  id: string;
  audioFile: string;
  audioHash: string;
  durationMs: number;
  sampleRate: number;
  timeline: ProjectSentenceStamp[];
  sourceHash: string;
  ignoredTags: string[];
  snapshot: S;
  createdAt: number;
}

export interface SegmentOverrides {
  voiceId?: string;
  engine?: string;
  localEngine?: string;
  synthParams?: Record<string, unknown>;
  localParams?: Record<string, unknown>;
  cloudParams?: Record<string, unknown>;
  chips?: string[];
  customInstruct?: string;
}

export type SegmentState = 'idle' | 'queued' | 'generating' | 'interrupted' | 'failed';

export interface ProjectSegment<S = ProjectSnapshot> {
  id: string;
  roleId?: string;
  text: string;
  locked: boolean;
  pauseBeforeMs: number;
  pauseAfterMs: number;
  activeTakeId: string;
  takes: ProjectTake<S>[];
  state: SegmentState;
  stateMessage: string;
  overrides?: SegmentOverrides;
}

export interface ProjectChapter<S = ProjectSnapshot> {
  id: string;
  title: string;
  order: number;
  segments: ProjectSegment<S>[];
}

export type ProjectDictionaryEngineId = 'cosyvoice' | 'index25' | 'volc' | 'ali' | 'minimax';
export type ProjectDictionaryMode = 'annotation' | 'hotword' | 'replace' | 'instruction';
export type ProjectDictionaryScript = 'pinyin' | 'cmu' | 'kana' | 'text';

export interface ProjectDictionaryOverride {
  reading: string;
  script: ProjectDictionaryScript;
  mode: ProjectDictionaryMode;
}

export interface ProjectDictionaryEntry {
  id: string;
  term: string;
  caseSensitive: boolean;
  priority: number;
  overrides: Partial<Record<ProjectDictionaryEngineId, ProjectDictionaryOverride>>;
}

export interface Project<S = ProjectSnapshot> {
  schemaVersion: number;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  outputSampleRate: number;
  defaultSnapshot: Partial<S>;
  /** project-scoped dictionary entries overriding the global dictionary */
  dictionary?: ProjectDictionaryEntry[];
  chapters: ProjectChapter<S>[];
}

export type ProjectFile = Project<ProjectSnapshot>;
export type ProjectTakeFile = ProjectTake<ProjectSnapshot>;
export type ProjectSegmentFile = ProjectSegment<ProjectSnapshot>;

export interface ProjectSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  chapters: number;
  segments: number;
  generated: number;
  locked: number;
  interrupted: number;
  durationMs: number;
}

export interface ProjectLayoutSummary {
  subtitleLevel: 'sentence' | 'segment';
  hasAlignment: boolean;
  outputSampleRate: number;
  totalMs: number;
  totalSamples: number;
  segments: number;
  skipped: { segmentId: string; takeId: string; reason: string }[];
  resampledTakes: { takeId: string; from: number; to: number }[];
}

export interface ReadProjectResult {
  project: ProjectFile;
  migratedFrom?: number;
}

// ---------------------------------------------------------------- sanitize

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_KEY_RE = /(api[-_]?key|secret|token|password|authorization|cookie|credential)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clipStr(value: unknown, max: number): string {
  return typeof value === 'string' ? (value.length > max ? value.slice(0, max) : value) : '';
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = finiteNum(value);
  if (n === undefined) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizePlain(value: unknown, depth = 0): unknown {
  if (value === null) return null;
  if (typeof value === 'string') return value.length > PROJECT_LIMITS.snapshotString
    ? value.slice(0, PROJECT_LIMITS.snapshotString)
    : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (depth >= PROJECT_LIMITS.snapshotDepth) return undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (out.length >= PROJECT_LIMITS.snapshotItems) break;
      const clean = sanitizePlain(item, depth + 1);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, raw] of Object.entries(value)) {
      if (count >= PROJECT_LIMITS.snapshotItems) break;
      if (!key || FORBIDDEN_KEYS.has(key) || SECRET_KEY_RE.test(key)) continue;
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
  const clean = sanitizePlain(value, 0);
  return isRecord(clean) ? clean : {};
}

export function sanitizeSnapshot(raw: unknown): ProjectSnapshot {
  const clean = sanitizeRecord(raw);
  const kind = clean.kind === 'vc' ? 'vc' : 'tts';
  const seed = finiteNum(clean.seed);
  const fixed = typeof clean.fixedSentenceSeed === 'boolean' ? clean.fixedSentenceSeed : null;
  return {
    ...clean,
    version: clampInt(clean.version, 1, 1000, 1),
    kind,
    engine: typeof clean.engine === 'string' && clean.engine ? clean.engine : 'local',
    voiceId: clipStr(clean.voiceId, 256),
    params: sanitizeRecord(clean.params),
    seed: seed !== undefined ? Math.trunc(seed) : null,
    fixedSentenceSeed: fixed,
  };
}

export function sanitizePartialSnapshot(raw: unknown): Partial<ProjectSnapshot> {
  return sanitizeRecord(raw) as Partial<ProjectSnapshot>;
}

const DICT_ENGINES: ProjectDictionaryEngineId[] = ['cosyvoice', 'index25', 'volc', 'ali', 'minimax'];
const DICT_MODES: Record<ProjectDictionaryEngineId, ProjectDictionaryMode[]> = {
  cosyvoice: ['annotation', 'replace'],
  index25: ['annotation', 'replace'],
  volc: ['hotword', 'instruction', 'replace'],
  ali: ['hotword', 'replace', 'instruction'],
  minimax: ['replace'],
};
const DICT_SCRIPTS: Record<ProjectDictionaryEngineId, Record<ProjectDictionaryMode, ProjectDictionaryScript[]>> = {
  cosyvoice: { annotation: ['pinyin', 'cmu'], replace: ['text'], hotword: [], instruction: [] },
  index25: { annotation: ['pinyin', 'cmu', 'kana'], replace: ['text'], hotword: [], instruction: [] },
  volc: { annotation: [], replace: ['text'], hotword: ['text'], instruction: ['text'] },
  ali: { annotation: [], replace: ['text'], hotword: ['text'], instruction: ['text'] },
  minimax: { annotation: [], replace: ['text'], hotword: [], instruction: [] },
};
const DICT_BAD = /[\u0000-\u001f\u007f<>|]/;

export function sanitizeProjectDictionary(raw: unknown): ProjectDictionaryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectDictionaryEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && out.length < 500; i += 1) {
    const row = raw[i];
    if (!isRecord(row)) continue;
    const term = typeof row.term === 'string' ? row.term.trim().replace(/\s+/g, ' ') : '';
    if (!term || term.length > 40 || DICT_BAD.test(term)) continue;
    const rawId = typeof row.id === 'string' ? row.id.trim() : '';
    const id = /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : `d_${i}_${out.length}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const overrides: ProjectDictionaryEntry['overrides'] = {};
    if (isRecord(row.overrides)) {
      for (const engine of DICT_ENGINES) {
        const value = row.overrides[engine];
        if (!isRecord(value)) continue;
        const reading = typeof value.reading === 'string' ? value.reading.trim() : '';
        if (!reading || reading.length > 200 || /[\u0000-\u001f\u007f<>|]/.test(reading)) continue;
        const modes = DICT_MODES[engine];
        const mode = typeof value.mode === 'string' && modes.includes(value.mode as ProjectDictionaryMode)
          ? value.mode as ProjectDictionaryMode
          : modes[0];
        const scripts = DICT_SCRIPTS[engine][mode];
        const script = typeof value.script === 'string' && scripts.includes(value.script as ProjectDictionaryScript)
          ? value.script as ProjectDictionaryScript
          : scripts[0];
        if (!script) continue;
        overrides[engine] = { reading, script, mode };
      }
    }
    const priorityRaw = typeof row.priority === 'number' && Number.isFinite(row.priority) ? row.priority : 0;
    out.push({
      id,
      term,
      caseSensitive: row.caseSensitive === true,
      priority: Math.round(Math.max(-999, Math.min(999, priorityRaw))),
      overrides,
    });
  }
  return out;
}

export function sanitizeOverrides(raw: unknown): SegmentOverrides | undefined {
  if (!isRecord(raw)) return undefined;
  const out: SegmentOverrides = {};
  if (typeof raw.voiceId === 'string' && raw.voiceId.trim()) out.voiceId = clipStr(raw.voiceId.trim(), 256);
  if (typeof raw.engine === 'string' && raw.engine.trim()) out.engine = clipStr(raw.engine.trim(), 64);
  if (typeof raw.localEngine === 'string' && raw.localEngine.trim()) out.localEngine = clipStr(raw.localEngine.trim(), 64);
  if (isRecord(raw.synthParams)) out.synthParams = sanitizeRecord(raw.synthParams);
  if (isRecord(raw.localParams)) out.localParams = sanitizeRecord(raw.localParams);
  if (isRecord(raw.cloudParams)) out.cloudParams = sanitizeRecord(raw.cloudParams);
  if (Array.isArray(raw.chips)) {
    out.chips = raw.chips
      .filter((x): x is string => typeof x === 'string' && !!x.trim())
      .map((x) => clipStr(x.trim(), 80))
      .slice(0, 60);
  }
  if (typeof raw.customInstruct === 'string' && raw.customInstruct.trim()) {
    out.customInstruct = clipStr(raw.customInstruct, 4096);
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeTimeline(raw: unknown): ProjectSentenceStamp[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectSentenceStamp[] = [];
  for (const row of raw) {
    if (!isRecord(row)) continue;
    const text = clipStr(row.text, 2000);
    if (!text) continue;
    const start = Math.max(0, finiteNum(row.start) ?? 0);
    const end = Math.max(start, finiteNum(row.end) ?? start);
    const index = clampInt(row.index, 0, 100000, out.length);
    out.push({ index, text, start, end });
    if (out.length >= PROJECT_LIMITS.timeline) break;
  }
  return out;
}

function normalizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const s = item.trim().slice(0, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function requireId(value: unknown, what: string): string {
  if (typeof value !== 'string' || !PROJECT_ID_RE.test(value)) {
    throw new ProjectError(`${what} ID 无效`, 'bad_id');
  }
  return value;
}

export function takeAudioFile(takeId: string): string {
  return `audio/${takeId}.wav`;
}

export function parseTakeAudioFile(audioFile: unknown): string | null {
  if (typeof audioFile !== 'string') return null;
  const m = PROJECT_TAKE_FILE_RE.exec(audioFile);
  return m ? m[1] : null;
}

function normalizeTake(raw: unknown, segmentId: string): ProjectTakeFile {
  if (!isRecord(raw)) throw new ProjectError(`片段 ${segmentId} 的 take 数据无效`, 'bad_take');
  const id = requireId(raw.id, 'take ');
  const expected = takeAudioFile(id);
  if (raw.audioFile !== undefined && raw.audioFile !== expected) {
    throw new ProjectError(`take ${id} 的音频路径无效`, 'bad_audio_path');
  }
  const audioHash = typeof raw.audioHash === 'string' && /^[0-9a-f]{64}$/.test(raw.audioHash)
    ? raw.audioHash
    : '';
  const durationMs = Math.max(0, Math.round(finiteNum(raw.durationMs) ?? 0));
  const sampleRate = clampInt(raw.sampleRate, 8000, 96000, DEFAULT_OUTPUT_SAMPLE_RATE);
  const snapshotRaw = isRecord(raw.snapshot) ? raw.snapshot : null;
  if (!snapshotRaw) throw new ProjectError(`take ${id} 缺少快照`, 'bad_snapshot');
  return {
    id,
    audioFile: expected,
    audioHash,
    durationMs,
    sampleRate,
    timeline: normalizeTimeline(raw.timeline),
    sourceHash: clipStr(raw.sourceHash, 128),
    ignoredTags: normalizeStringList(raw.ignoredTags, PROJECT_LIMITS.ignoredTags, 80),
    snapshot: sanitizeSnapshot(snapshotRaw),
    createdAt: Math.max(0, Math.round(finiteNum(raw.createdAt) ?? 0)),
  };
}

function normalizeSegment(raw: unknown): ProjectSegmentFile {
  if (!isRecord(raw)) throw new ProjectError('片段数据无效', 'bad_segment');
  const id = requireId(raw.id, '片段');
  const takesRaw = Array.isArray(raw.takes) ? raw.takes : [];
  if (takesRaw.length > PROJECT_LIMITS.takesPerSegment) {
    throw new ProjectError(`片段 ${id} 的 take 数量超过上限`, 'too_many_takes');
  }
  const takes: ProjectTakeFile[] = [];
  const takeIds = new Set<string>();
  for (const item of takesRaw) {
    const take = normalizeTake(item, id);
    if (takeIds.has(take.id)) throw new ProjectError(`重复的 take ID：${take.id}`, 'duplicate_id');
    takeIds.add(take.id);
    takes.push(take);
  }
  let activeTakeId = typeof raw.activeTakeId === 'string' && takeIds.has(raw.activeTakeId)
    ? raw.activeTakeId
    : '';
  if (!activeTakeId && takes.length) activeTakeId = takes[takes.length - 1].id;
  const stateRaw = raw.state;
  const state: SegmentState = stateRaw === 'queued' || stateRaw === 'generating'
    || stateRaw === 'interrupted' || stateRaw === 'failed'
    ? stateRaw
    : 'idle';
  let roleId: string | undefined;
  if (typeof raw.roleId === 'string' && raw.roleId.trim()) roleId = clipStr(raw.roleId.trim(), 256);
  return {
    id,
    ...(roleId ? { roleId } : {}),
    text: clipStr(raw.text, PROJECT_LIMITS.text),
    locked: raw.locked === true,
    pauseBeforeMs: clampInt(raw.pauseBeforeMs, 0, PROJECT_LIMITS.pauseMs, 0),
    pauseAfterMs: clampInt(raw.pauseAfterMs, 0, PROJECT_LIMITS.pauseMs, 0),
    activeTakeId,
    takes,
    state,
    stateMessage: clipStr(raw.stateMessage, 600),
    ...(sanitizeOverrides(raw.overrides) ? { overrides: sanitizeOverrides(raw.overrides) } : {}),
  };
}

function normalizeChapter(raw: unknown, index: number): ProjectChapter<ProjectSnapshot> {
  if (!isRecord(raw)) throw new ProjectError('章节数据无效', 'bad_chapter');
  const id = requireId(raw.id, '章节');
  const segmentsRaw = Array.isArray(raw.segments) ? raw.segments : [];
  if (segmentsRaw.length > PROJECT_LIMITS.segmentsPerChapter) {
    throw new ProjectError(`章节 ${id} 的片段数量超过上限`, 'too_many_segments');
  }
  const segments: ProjectSegment<ProjectSnapshot>[] = [];
  const ids = new Set<string>();
  for (const item of segmentsRaw) {
    const seg = normalizeSegment(item);
    if (ids.has(seg.id)) throw new ProjectError(`重复的片段 ID：${seg.id}`, 'duplicate_id');
    ids.add(seg.id);
    segments.push(seg);
  }
  const order = finiteNum(raw.order);
  return {
    id,
    title: clipStr(raw.title, PROJECT_LIMITS.chapterTitle) || `第 ${index + 1} 章`,
    order: order !== undefined ? Math.round(order) : index,
    segments,
  };
}

function defaultSnapshotForVersion(raw: Record<string, unknown>): Partial<ProjectSnapshot> {
  const direct = raw.defaultSnapshot;
  if (isRecord(direct)) return sanitizePartialSnapshot(direct);
  return {};
}

/** v0 was the pre-workbench draft shape: chapters/segments existed but lacked
 *  ids on some rows, take metadata, pause fields and an output rate. */
function migrateV0ToV1(raw: Record<string, unknown>, now: number): Record<string, unknown> {
  let seq = 0;
  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}_${now.toString(36)}_${seq}`;
  };
  const chaptersRaw = Array.isArray(raw.chapters) ? raw.chapters : [];
  const chapters = chaptersRaw.map((row, ci) => {
    if (!isRecord(row)) return row;
    const segs = Array.isArray(row.segments) ? row.segments : [];
    return {
      ...row,
      id: typeof row.id === 'string' && PROJECT_ID_RE.test(row.id) ? row.id : nextId('ch'),
      title: row.title ?? `第 ${ci + 1} 章`,
      order: row.order ?? ci,
      segments: segs.map((seg) => {
        if (!isRecord(seg)) return seg;
        const takes = Array.isArray(seg.takes) ? seg.takes : [];
        let active = typeof seg.activeTakeId === 'string' ? seg.activeTakeId : '';
        if (!active && takes.length) {
          const last = takes[takes.length - 1];
          if (isRecord(last) && typeof last.id === 'string') active = last.id;
        }
        return {
          ...seg,
          id: typeof seg.id === 'string' && PROJECT_ID_RE.test(seg.id) ? seg.id : nextId('sg'),
          text: seg.text ?? '',
          locked: seg.locked === true,
          pauseBeforeMs: seg.pauseBeforeMs ?? 0,
          pauseAfterMs: seg.pauseAfterMs ?? 0,
          activeTakeId: active,
          takes,
        };
      }),
    };
  });
  return {
    ...raw,
    schemaVersion: 1,
    outputSampleRate: raw.outputSampleRate ?? DEFAULT_OUTPUT_SAMPLE_RATE,
    defaultSnapshot: defaultSnapshotForVersion(raw),
    chapters,
  };
}

export function projectSchemaVersion(raw: unknown): number {
  if (!isRecord(raw)) return -1;
  const v = finiteNum(raw.schemaVersion);
  if (v === undefined) return 0;
  return Number.isInteger(v) ? v : -1;
}

export function normalizeProject(raw: unknown, now = Date.now()): ReadProjectResult {
  if (!isRecord(raw)) throw new ProjectError('项目文件格式无效', 'bad_project');
  const version = projectSchemaVersion(raw);
  if (version > PROJECT_SCHEMA_VERSION) {
    throw new ProjectError('项目版本过新，请升级应用后再打开', 'unsupported_version');
  }
  let doc: Record<string, unknown> = raw;
  let migratedFrom: number | undefined;
  if (version < 1) {
    migratedFrom = version;
    doc = migrateV0ToV1(raw, now);
  }

  const id = requireId(doc.id, '项目');
  const title = clipStr(typeof doc.title === 'string' ? doc.title.trim() : '', PROJECT_LIMITS.title) || '未命名项目';
  const createdAt = Math.max(0, Math.round(finiteNum(doc.createdAt) ?? now));
  const updatedAt = Math.max(0, Math.round(finiteNum(doc.updatedAt) ?? createdAt));
  const outputSampleRate = clampInt(
    doc.outputSampleRate,
    PROJECT_AUDIO_SAMPLE_RATES[0],
    PROJECT_AUDIO_SAMPLE_RATES[PROJECT_AUDIO_SAMPLE_RATES.length - 1],
    DEFAULT_OUTPUT_SAMPLE_RATE,
  );
  const chaptersRaw = Array.isArray(doc.chapters) ? doc.chapters : [];
  if (chaptersRaw.length > PROJECT_LIMITS.chapters) {
    throw new ProjectError('章节数量超过上限', 'too_many_chapters');
  }
  const chapters: ProjectChapter<ProjectSnapshot>[] = [];
  const chapterIds = new Set<string>();
  const segmentIds = new Set<string>();
  let segmentCount = 0;
  for (let i = 0; i < chaptersRaw.length; i += 1) {
    const chapter = normalizeChapter(chaptersRaw[i], i);
    if (chapterIds.has(chapter.id)) throw new ProjectError(`重复的章节 ID：${chapter.id}`, 'duplicate_id');
    chapterIds.add(chapter.id);
    for (const seg of chapter.segments) {
      if (segmentIds.has(seg.id)) throw new ProjectError(`重复的片段 ID：${seg.id}`, 'duplicate_id');
      segmentIds.add(seg.id);
      segmentCount += 1;
    }
    chapters.push(chapter);
  }
  if (segmentCount > PROJECT_LIMITS.segments) {
    throw new ProjectError('片段数量超过上限', 'too_many_segments');
  }
  return {
    project: {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id,
      title,
      createdAt,
      updatedAt,
      outputSampleRate,
      defaultSnapshot: defaultSnapshotForVersion(doc),
      dictionary: sanitizeProjectDictionary(doc.dictionary),
      chapters,
    },
    ...(migratedFrom !== undefined ? { migratedFrom } : {}),
  };
}

export function createEmptyProject(input: {
  id: string;
  title?: string;
  now?: number;
  outputSampleRate?: number;
  defaultSnapshot?: Partial<ProjectSnapshot>;
}): ProjectFile {
  if (!PROJECT_ID_RE.test(input.id)) throw new ProjectError('项目 ID 无效', 'bad_id');
  const now = input.now ?? Date.now();
  const title = clipStr((input.title || '').trim(), PROJECT_LIMITS.title) || '未命名项目';
  const rate = clampInt(
    input.outputSampleRate,
    PROJECT_AUDIO_SAMPLE_RATES[0],
    PROJECT_AUDIO_SAMPLE_RATES[PROJECT_AUDIO_SAMPLE_RATES.length - 1],
    DEFAULT_OUTPUT_SAMPLE_RATE,
  );
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: input.id,
    title,
    createdAt: now,
    updatedAt: now,
    outputSampleRate: rate,
    defaultSnapshot: sanitizePartialSnapshot(input.defaultSnapshot || {}),
    dictionary: [],
    chapters: [],
  };
}

// ---------------------------------------------------------------- queries

export function allSegments(project: Project<unknown>): ProjectSegment<unknown>[] {
  const chapters = [...project.chapters].sort((a, b) => a.order - b.order);
  const out: ProjectSegment<unknown>[] = [];
  for (const ch of chapters) {
    for (const seg of ch.segments) out.push(seg);
  }
  return out;
}

export function orderedChapters<S>(project: Project<S>): ProjectChapter<S>[] {
  return project.chapters
    .map((ch, idx) => ({ ch, idx }))
    .sort((a, b) => (a.ch.order - b.ch.order) || (a.idx - b.idx))
    .map((x) => x.ch);
}

export function findSegment<S>(project: Project<S>, segmentId: string): ProjectSegment<S> | null {
  for (const ch of project.chapters) {
    const found = ch.segments.find((s) => s.id === segmentId);
    if (found) return found;
  }
  return null;
}

export function activeTakeOf<S>(segment: ProjectSegment<S>): ProjectTake<S> | null {
  if (!segment.activeTakeId) return null;
  return segment.takes.find((t) => t.id === segment.activeTakeId) || null;
}

export function projectAllTakes(project: ProjectFile): ProjectTakeFile[] {
  const out: ProjectTakeFile[] = [];
  for (const seg of allSegments(project)) {
    const s = seg as ProjectSegmentFile;
    out.push(...s.takes);
  }
  return out;
}

export interface ProjectStats {
  chapters: number;
  segments: number;
  generated: number;
  locked: number;
  interrupted: number;
  durationMs: number;
}

export function projectStats(project: ProjectFile): ProjectStats {
  const segments = allSegments(project) as ProjectSegmentFile[];
  let generated = 0;
  let locked = 0;
  let interrupted = 0;
  let durationMs = 0;
  for (const seg of segments) {
    if (activeTakeOf(seg)) generated += 1;
    if (seg.locked) locked += 1;
    if (seg.state === 'interrupted') interrupted += 1;
    const take = activeTakeOf(seg);
    if (take) durationMs += take.durationMs;
  }
  return {
    chapters: project.chapters.length,
    segments: segments.length,
    generated,
    locked,
    interrupted,
    durationMs,
  };
}

export function summarizeProject(project: ProjectFile): ProjectSummary {
  const stats = projectStats(project);
  return {
    id: project.id,
    title: project.title,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    chapters: stats.chapters,
    segments: stats.segments,
    generated: stats.generated,
    locked: stats.locked,
    interrupted: stats.interrupted,
    durationMs: stats.durationMs,
  };
}

export function markRunningInterrupted(project: ProjectFile): { project: ProjectFile; changed: boolean } {
  let changed = false;
  const chapters = project.chapters.map((ch) => ({
    ...ch,
    segments: ch.segments.map((seg) => {
      if (seg.state !== 'generating' && seg.state !== 'queued') return seg;
      changed = true;
      return { ...seg, state: 'interrupted' as const, stateMessage: '已中断' };
    }),
  }));
  return {
    project: changed ? { ...project, chapters, updatedAt: Date.now() } : project,
    changed,
  };
}

// ---------------------------------------------------------------- source hash

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

function fnvHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i + 1;
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** Fingerprint of everything that determines the generated audio. Changing
 *  text, effective parameters, voice or reference makes old takes stale. */
export function projectSourceHash(input: {
  text: string;
  snapshot: ProjectSnapshot;
  requestedSeed?: number | null;
}): string {
  const snap = sanitizeSnapshot(input.snapshot);
  const requestedSeed = input.requestedSeed !== undefined ? input.requestedSeed : snap.seed;
  const fingerprint = {
    v: 1,
    text: typeof input.text === 'string' ? input.text : '',
    kind: snap.kind,
    engine: snap.engine,
    localEngine: snap.localEngine || '',
    variant: snap.variant || '',
    model: snap.model || '',
    weights: snap.weights || null,
    voiceId: snap.voiceId,
    reference: snap.reference || null,
    params: snap.params,
    providerParams: snap.providerParams || null,
    expression: snap.expression || null,
    fixedSentenceSeed: snap.fixedSentenceSeed ?? null,
    requestedSeed: requestedSeed ?? null,
    ignoredTags: snap.text?.ignoredTags || [],
  };
  return fnvHash(stableStringify(fingerprint));
}

export function isTakeStale(take: ProjectTake<unknown>, currentSourceHash: string): boolean {
  return !take.sourceHash || take.sourceHash !== currentSourceHash;
}

export function uniqueId(existing: Set<string>, prefix: string): string {
  for (let i = 0; i < 1000; i += 1) {
    const id = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (!existing.has(id) && PROJECT_ID_RE.test(id)) return id;
  }
  throw new ProjectError('无法生成唯一 ID', 'id_exhausted');
}
