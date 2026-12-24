import type { ReplaceRule } from './types';
import {
  buildIndexAnnotation, cmuToCosyVoice, pinyinToCosyVoice, pronTabsFor,
} from './pronunciation';
import type { PronTab } from './pronunciation';

export type DictionaryEngineId = 'cosyvoice' | 'index25' | 'volc' | 'ali' | 'minimax';
export type DictionaryScope = 'voice' | 'global' | 'project';
export type DictionaryMode = 'annotation' | 'hotword' | 'replace' | 'instruction';
export type DictionaryScript = PronTab | 'text';

export interface DictionaryOverride {
  reading: string;
  script: DictionaryScript;
  mode: DictionaryMode;
}

export interface DictionaryEntry {
  id: string;
  term: string;
  caseSensitive: boolean;
  priority: number;
  overrides: Partial<Record<DictionaryEngineId, DictionaryOverride>>;
}

export interface DictionaryOverrideInfo {
  entry: DictionaryEntry;
  scope: DictionaryScope;
  engine: DictionaryEngineId;
  byId: string;
  byTerm: string;
  byScope: DictionaryScope;
  reason: string;
}

export interface DictionaryMatch {
  start: number;
  end: number;
  text: string;
}

export interface DictionaryApplication {
  entryId: string;
  term: string;
  scope: DictionaryScope;
  reading: string;
  script: DictionaryScript;
  mode: DictionaryMode;
  field: 'annotation' | 'pronunciation' | 'replace' | 'instruction';
  output: string;
  textChanged: boolean;
  count: number;
  matches: DictionaryMatch[];
}

export interface DictionaryError {
  entryId: string;
  term: string;
  engine: DictionaryEngineId;
  message: string;
}

export interface ResolvedDictionary {
  engine: DictionaryEngineId;
  originalText: string;
  finalText: string;
  applied: DictionaryApplication[];
  overridden: DictionaryOverrideInfo[];
  errors: DictionaryError[];
  params: {
    pronunciation: ReplaceRule[];
    replace: ReplaceRule[];
    instruction: string;
  };
}

export interface DictionarySources {
  global?: DictionaryEntry[];
  project?: DictionaryEntry[];
  voice?: DictionaryEntry[];
}

export const DICTIONARY_ENGINE_IDS: DictionaryEngineId[] = [
  'cosyvoice', 'index25', 'volc', 'ali', 'minimax',
];

export const DICTIONARY_ENGINE_LABEL: Record<DictionaryEngineId, string> = {
  cosyvoice: 'CosyVoice3',
  index25: 'IndexTTS-2.5',
  volc: '火山',
  ali: '百炼',
  minimax: 'MiniMax',
};

const ENGINE_MODES: Record<DictionaryEngineId, DictionaryMode[]> = {
  cosyvoice: ['annotation', 'replace'],
  index25: ['annotation', 'replace'],
  volc: ['hotword', 'instruction', 'replace'],
  ali: ['hotword', 'replace', 'instruction'],
  minimax: ['replace'],
};

const ENGINE_SCRIPTS: Record<DictionaryEngineId, DictionaryScript[]> = {
  cosyvoice: ['pinyin', 'cmu', 'text'],
  index25: ['pinyin', 'cmu', 'kana', 'text'],
  volc: ['text'],
  ali: ['text'],
  minimax: ['text'],
};

const MODE_LABEL: Record<DictionaryMode, string> = {
  annotation: '发音标注',
  hotword: '热词/词典',
  replace: '替换',
  instruction: '指令',
};

const SCRIPT_LABEL: Record<DictionaryScript, string> = {
  pinyin: '拼音',
  cmu: 'CMU',
  kana: '假名',
  text: '文本',
};

const SCOPE_RANK: Record<DictionaryScope, number> = {
  voice: 1,
  global: 2,
  project: 3,
};

const SCOPE_ORDER: DictionaryScope[] = ['project', 'global', 'voice'];
const TERM_MAX = 40;
const READING_MAX = 200;
const ENTRIES_CAP = 500;
const BAD_TERM = /[\u0000-\u001f\u007f<>|]/;
const BAD_READING = /[\u0000-\u001f\u007f]/;
const ENTRY_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const PROTECTED_RE = /<\/?[A-Za-z][^<>]*>|<[^<>\n]*\|[^<>\n]*>|\[[^\[\]\n]{1,40}\]/g;

export function dictionaryModes(engine: DictionaryEngineId): DictionaryMode[] {
  return [...ENGINE_MODES[engine]];
}

export function dictionaryDefaultMode(engine: DictionaryEngineId): DictionaryMode {
  return ENGINE_MODES[engine][0];
}

export function dictionaryScripts(engine: DictionaryEngineId, mode: DictionaryMode): DictionaryScript[] {
  if (mode === 'annotation') return [...pronTabsFor(engine)];
  return [...ENGINE_SCRIPTS[engine]];
}

export function dictionaryDefaultScript(engine: DictionaryEngineId, mode: DictionaryMode): DictionaryScript {
  if (mode === 'annotation') return pronTabsFor(engine)[0] || 'pinyin';
  return ENGINE_SCRIPTS[engine][0] || 'text';
}

export function dictionaryModeLabel(mode: DictionaryMode): string {
  return MODE_LABEL[mode] || mode;
}

export function dictionaryScriptLabel(script: DictionaryScript): string {
  return SCRIPT_LABEL[script] || script;
}

export function dictionaryEngineFor(
  engine: 'local' | 'volc' | 'ali' | 'minimax',
  localEngine: string,
): DictionaryEngineId {
  if (engine !== 'local') return engine;
  if (localEngine === 'cosyvoice' || localEngine === 'index25') return localEngine;
  return 'cosyvoice';
}

export function emptyDictionaryEntry(engine: DictionaryEngineId = 'cosyvoice'): DictionaryEntry {
  const mode = dictionaryDefaultMode(engine);
  return {
    id: `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    term: '',
    caseSensitive: false,
    priority: 0,
    overrides: {
      [engine]: {
        reading: '',
        script: dictionaryDefaultScript(engine, mode),
        mode,
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanTerm(value: unknown): string {
  if (typeof value !== 'string') return '';
  const term = value.trim().replace(/\s+/g, ' ');
  if (!term || term.length > TERM_MAX || BAD_TERM.test(term)) return '';
  return term;
}

function cleanReading(value: unknown): string {
  if (typeof value !== 'string') return '';
  const reading = value.trim();
  if (!reading || reading.length > READING_MAX || BAD_READING.test(reading)) return '';
  return reading;
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, READING_MAX);
}

function cleanEntryId(value: unknown, index: number): string {
  if (typeof value === 'string' && ENTRY_ID_RE.test(value.trim())) return value.trim();
  return `d_${index}_${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeOverride(
  raw: unknown,
  engine: DictionaryEngineId,
): DictionaryOverride | null {
  if (!isRecord(raw)) return null;
  const reading = cleanReading(raw.reading);
  if (!reading) return null;
  const modes = ENGINE_MODES[engine];
  const mode = typeof raw.mode === 'string' && modes.includes(raw.mode as DictionaryMode)
    ? (raw.mode as DictionaryMode)
    : dictionaryDefaultMode(engine);
  const scripts = dictionaryScripts(engine, mode);
  const script = typeof raw.script === 'string' && scripts.includes(raw.script as DictionaryScript)
    ? (raw.script as DictionaryScript)
    : dictionaryDefaultScript(engine, mode);
  return { reading, script, mode };
}

export function sanitizeDictionaryEntry(raw: unknown, index = 0, seenIds?: Set<string>): DictionaryEntry | null {
  if (!isRecord(raw)) return null;
  const term = cleanTerm(raw.term);
  if (!term) return null;
  const id = cleanEntryId(raw.id, index);
  if (seenIds) {
    if (seenIds.has(id)) return null;
    seenIds.add(id);
  }
  const priorityRaw = typeof raw.priority === 'number' && Number.isFinite(raw.priority)
    ? raw.priority
    : 0;
  const priority = Math.round(Math.min(999, Math.max(-999, priorityRaw)));
  const overrides: Partial<Record<DictionaryEngineId, DictionaryOverride>> = {};
  if (isRecord(raw.overrides)) {
    for (const engine of DICTIONARY_ENGINE_IDS) {
      const value = sanitizeOverride(raw.overrides[engine], engine);
      if (value) overrides[engine] = value;
    }
  }
  return {
    id,
    term,
    caseSensitive: raw.caseSensitive === true,
    priority,
    overrides,
  };
}

export function sanitizeDictionaryEntries(raw: unknown): DictionaryEntry[] {
  let rows: unknown[] = [];
  if (Array.isArray(raw)) rows = raw;
  else if (isRecord(raw) && Array.isArray(raw.entries)) rows = raw.entries;
  const out: DictionaryEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rows.length && out.length < ENTRIES_CAP; i += 1) {
    const entry = sanitizeDictionaryEntry(rows[i], i, seen);
    if (entry) out.push(entry);
  }
  return out;
}

export function parseDictionaryStorage(raw: unknown): DictionaryEntry[] {
  if (typeof raw === 'string') {
    try {
      return sanitizeDictionaryEntries(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return sanitizeDictionaryEntries(raw);
}

export function serializeDictionaryStorage(entries: DictionaryEntry[]): string {
  return JSON.stringify({ version: 1, entries: sanitizeDictionaryEntries(entries) });
}

export function validateDictionaryOverride(
  engine: DictionaryEngineId,
  termInput: string,
  override: DictionaryOverride,
): { ok: boolean; output: string; message: string } {
  const term = cleanTerm(termInput);
  if (!term) return { ok: false, output: '', message: '请填写词条文字' };
  const reading = cleanReading(override.reading);
  if (!reading) return { ok: false, output: '', message: '请填写读法' };
  if (!ENGINE_MODES[engine].includes(override.mode)) {
    return { ok: false, output: '', message: '当前引擎不支持该方式' };
  }
  if (override.mode === 'annotation') {
    if (!dictionaryScripts(engine, 'annotation').includes(override.script)) {
      return { ok: false, output: '', message: '当前引擎不支持该发音类型' };
    }
    const annotation = buildIndexAnnotation(term, reading, override.script as PronTab);
    if (!annotation.ok) return { ok: false, output: '', message: annotation.message };
    if (engine === 'cosyvoice') {
      const output = override.script === 'pinyin'
        ? pinyinToCosyVoice(reading)
        : cmuToCosyVoice(reading);
      if (!output) return { ok: false, output: '', message: '读音无法转换为发音标注' };
      return { ok: true, output, message: '' };
    }
    return { ok: true, output: annotation.annotation, message: '' };
  }
  if (override.mode === 'instruction') {
    return { ok: true, output: `「${term}」读作「${reading}」`, message: '' };
  }
  if (override.mode === 'hotword') {
    return { ok: true, output: `${term} → ${reading}`, message: '' };
  }
  return { ok: true, output: reading, message: '' };
}

interface CompiledCandidate {
  entry: DictionaryEntry;
  scope: DictionaryScope;
  engine: DictionaryEngineId;
  override: DictionaryOverride;
  field: DictionaryApplication['field'];
  output: string;
  rule?: ReplaceRule;
  textChanged: boolean;
  key: string;
  rank: number;
  priority: number;
}

function termKey(term: string, caseSensitive: boolean): string {
  return `${caseSensitive ? 'C' : 'I'}:${caseSensitive ? term : term.toLowerCase()}`;
}

function scopeLabel(scope: DictionaryScope): string {
  if (scope === 'project') return '项目';
  if (scope === 'global') return '全局';
  return '声音旧配置';
}

function overrideReason(winner: CompiledCandidate, loser: CompiledCandidate): string {
  if (winner.scope !== loser.scope) {
    return `${scopeLabel(winner.scope)}条目覆盖${scopeLabel(loser.scope)}条目`;
  }
  if (winner.priority !== loser.priority) {
    return `优先级 ${winner.priority} 高于 ${loser.priority}`;
  }
  return '同优先级按条目 ID 决胜';
}

function compileCandidate(
  entry: DictionaryEntry,
  scope: DictionaryScope,
  engine: DictionaryEngineId,
): { candidate?: CompiledCandidate; error?: string } {
  const override = entry.overrides[engine];
  if (!override) return {};
  if (!ENGINE_MODES[engine].includes(override.mode)) return { error: '当前引擎不支持该方式' };
  const scripts = dictionaryScripts(engine, override.mode);
  if (!scripts.includes(override.script)) return { error: '当前引擎不支持该发音类型' };
  const valid = validateDictionaryOverride(engine, entry.term, override);
  if (!valid.ok) return { error: valid.message };

  let field: CompiledCandidate['field'];
  let output = valid.output;
  let rule: ReplaceRule | undefined;
  let textChanged = false;

  if (engine === 'cosyvoice' || engine === 'index25') {
    if (override.mode === 'annotation') {
      field = 'annotation';
      textChanged = true;
    } else {
      field = 'replace';
      output = override.reading;
      textChanged = true;
    }
  } else if (engine === 'volc') {
    if (override.mode === 'hotword') {
      field = 'pronunciation';
      rule = { from: entry.term, to: override.reading };
    } else if (override.mode === 'instruction') {
      field = 'instruction';
    } else {
      field = 'replace';
      output = override.reading;
      textChanged = true;
    }
  } else if (engine === 'ali') {
    if (override.mode === 'hotword') {
      field = 'pronunciation';
      rule = { from: entry.term, to: override.reading };
    } else if (override.mode === 'instruction') {
      field = 'instruction';
    } else {
      field = 'replace';
      rule = { from: entry.term, to: override.reading };
    }
  } else {
    field = 'replace';
    output = override.reading;
    textChanged = true;
  }

  return {
    candidate: {
      entry,
      scope,
      engine,
      override,
      field,
      output,
      rule,
      textChanged,
      key: termKey(entry.term, entry.caseSensitive),
      rank: SCOPE_RANK[scope],
      priority: entry.priority,
    },
  };
}

function protectedMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false);
  PROTECTED_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PROTECTED_RE.exec(text)) !== null) {
    for (let i = m.index; i < m.index + m[0].length && i < mask.length; i += 1) mask[i] = true;
  }
  return mask;
}

function lowerWithMap(text: string): string {
  return text.toLowerCase();
}

function matchesAt(text: string, lowerText: string, index: number, candidate: CompiledCandidate): boolean {
  const term = candidate.entry.caseSensitive ? candidate.entry.term : candidate.entry.term.toLowerCase();
  const source = candidate.entry.caseSensitive ? text : lowerText;
  return source.startsWith(term, index);
}

export function resolveDictionary(
  text: string,
  engine: DictionaryEngineId,
  sources: DictionarySources = {},
): ResolvedDictionary {
  const originalText = typeof text === 'string' ? text : '';
  const rawCandidates: CompiledCandidate[] = [];
  const errors: DictionaryError[] = [];

  for (const scope of SCOPE_ORDER) {
    let rows: DictionaryEntry[] = [];
    if (scope === 'project') rows = sanitizeDictionaryEntries(sources.project || []);
    else if (scope === 'global') rows = sanitizeDictionaryEntries(sources.global || []);
    else rows = sanitizeDictionaryEntries(sources.voice || []);
    for (const entry of rows) {
      if (!entry.overrides[engine]) continue;
      const res = compileCandidate(entry, scope, engine);
      if (res.error) {
        errors.push({ entryId: entry.id, term: entry.term, engine, message: res.error });
        continue;
      }
      if (res.candidate) rawCandidates.push(res.candidate);
    }
  }

  const grouped = new Map<string, CompiledCandidate[]>();
  for (const candidate of rawCandidates) {
    const list = grouped.get(candidate.key) || [];
    list.push(candidate);
    grouped.set(candidate.key, list);
  }

  const overridden: DictionaryOverrideInfo[] = [];
  const winners: CompiledCandidate[] = [];
  for (const list of grouped.values()) {
    const sorted = [...list].sort((a, b) => {
      if (a.rank !== b.rank) return b.rank - a.rank;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
    });
    const winner = sorted[0];
    winners.push(winner);
    for (let i = 1; i < sorted.length; i += 1) {
      const loser = sorted[i];
      overridden.push({
        entry: loser.entry,
        scope: loser.scope,
        engine,
        byId: winner.entry.id,
        byTerm: winner.entry.term,
        byScope: winner.scope,
        reason: overrideReason(winner, loser),
      });
    }
  }
  overridden.sort((a, b) => {
    if (a.entry.id !== b.entry.id) return a.entry.id < b.entry.id ? -1 : 1;
    return a.entry.term < b.entry.term ? -1 : 1;
  });

  winners.sort((a, b) => {
    const la = a.entry.term.length;
    const lb = b.entry.term.length;
    if (la !== lb) return lb - la;
    if (a.rank !== b.rank) return b.rank - a.rank;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
  });

  const mask = protectedMask(originalText);
  const lowerText = lowerWithMap(originalText);
  const applications = new Map<string, DictionaryApplication>();
  const pronunciation: ReplaceRule[] = [];
  const replaceRules: ReplaceRule[] = [];
  const instructionParts: string[] = [];
  const seenPron = new Set<string>();
  const seenReplace = new Set<string>();
  let finalText = '';
  let cursor = 0;
  let i = 0;

  while (i < originalText.length) {
    if (mask[i]) {
      finalText += originalText.slice(cursor, i + 1);
      cursor = i + 1;
      i += 1;
      continue;
    }
    let best: CompiledCandidate | null = null;
    let bestLength = 0;
    for (const candidate of winners) {
      if (!matchesAt(originalText, lowerText, i, candidate)) continue;
      const end = i + candidate.entry.term.length;
      let blocked = false;
      for (let p = i; p < end; p += 1) {
        if (mask[p]) { blocked = true; break; }
      }
      if (blocked) continue;
      const len = candidate.entry.term.length;
      if (!best || len > bestLength || (len === bestLength && (
        candidate.rank > best.rank
        || (candidate.rank === best.rank && candidate.priority > best.priority)
        || (candidate.rank === best.rank && candidate.priority === best.priority && candidate.entry.id < best.entry.id)
      ))) {
        best = candidate;
        bestLength = len;
      }
    }
    if (!best) {
      i += 1;
      continue;
    }
    const matched = originalText.slice(i, i + bestLength);
    finalText += originalText.slice(cursor, i);
    finalText += best.textChanged ? best.output : matched;
    cursor = i + bestLength;
    const existing = applications.get(`${best.scope}:${best.entry.id}`);
    if (existing) {
      existing.count += 1;
      existing.matches.push({ start: i, end: i + bestLength, text: matched });
    } else {
      applications.set(`${best.scope}:${best.entry.id}`, {
        entryId: best.entry.id,
        term: best.entry.term,
        scope: best.scope,
        reading: best.override.reading,
        script: best.override.script,
        mode: best.override.mode,
        field: best.field,
        output: best.output,
        textChanged: best.textChanged,
        count: 1,
        matches: [{ start: i, end: i + bestLength, text: matched }],
      });
    }
    if (best.rule) {
      const rule = { ...best.rule };
      if (best.field === 'pronunciation') {
        const key = rule.from.toLowerCase();
        if (!seenPron.has(key)) {
          seenPron.add(key);
          pronunciation.push(rule);
        }
      } else if (best.field === 'replace') {
        const key = rule.from.toLowerCase();
        if (!seenReplace.has(key)) {
          seenReplace.add(key);
          replaceRules.push(rule);
        }
      }
    }
    if (best.field === 'instruction') {
      const phrase = best.output;
      if (!instructionParts.includes(phrase)) instructionParts.push(phrase);
    }
    i += bestLength;
  }
  finalText += originalText.slice(cursor);

  return {
    engine,
    originalText,
    finalText,
    applied: [...applications.values()],
    overridden,
    errors,
    params: {
      pronunciation,
      replace: replaceRules,
      instruction: instructionParts.join('；'),
    },
  };
}

function mergeRuleList(
  base: unknown,
  dict: ReplaceRule[],
): ReplaceRule[] {
  const out: ReplaceRule[] = [];
  const seen = new Set<string>();
  for (const rule of dict) {
    const key = rule.from.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: rule.from, to: rule.to });
  }
  if (Array.isArray(base)) {
    for (const row of base) {
      if (!isRecord(row)) continue;
      if (typeof row.from !== 'string' || typeof row.to !== 'string') continue;
      const from = row.from.trim();
      const to = row.to.trim();
      if (!from || !to) continue;
      const key = from.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from, to });
    }
  }
  return out.slice(0, 100);
}

function appendInstruction(base: unknown, extra: string): string {
  if (!extra) return typeof base === 'string' ? base : '';
  const existing = typeof base === 'string' ? base.trim() : '';
  const merged = existing ? `${existing}；${extra}` : extra;
  return merged.slice(0, 500);
}

export function applyResolvedDictionaryToCloudParams<T extends Record<string, any>>(
  engine: DictionaryEngineId,
  params: T,
  resolved: ResolvedDictionary,
): T {
  if (engine === 'volc') {
    return {
      ...params,
      pronunciation: mergeRuleList(params.pronunciation, resolved.params.pronunciation),
      instructions: appendInstruction(params.instructions, resolved.params.instruction),
    };
  }
  if (engine === 'ali') {
    return {
      ...params,
      pronunciation: mergeRuleList(params.pronunciation, resolved.params.pronunciation),
      replace: mergeRuleList(params.replace, resolved.params.replace),
      instruction: appendInstruction(params.instruction, resolved.params.instruction),
    };
  }
  return { ...params };
}

export function legacyCloudDictionaryEntries(
  engine: DictionaryEngineId,
  params: Record<string, any> | null | undefined,
): DictionaryEntry[] {
  if (!params) return [];
  const out: DictionaryEntry[] = [];
  const addRules = (field: string, mode: DictionaryMode): void => {
    const rows = Array.isArray(params[field]) ? params[field] : [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!isRecord(row)) continue;
      const term = cleanTerm(row.from);
      const reading = cleanReading(row.to);
      if (!term || !reading) continue;
      out.push({
        id: `legacy_${engine}_${field}_${i}`,
        term,
        caseSensitive: false,
        priority: 0,
        overrides: {
          [engine]: { reading, script: 'text', mode },
        },
      });
    }
  };
  if (engine === 'volc') addRules('pronunciation', 'hotword');
  else if (engine === 'ali') {
    addRules('pronunciation', 'hotword');
    addRules('replace', 'replace');
  }
  return out;
}

interface LegacyVoiceRule {
  term?: unknown;
  word?: unknown;
  from?: unknown;
  reading?: unknown;
  to?: unknown;
  pinyin?: unknown;
  script?: unknown;
  mode?: unknown;
}

export function legacyVoiceDictionaryEntries(voice: unknown): DictionaryEntry[] {
  if (!isRecord(voice)) return [];
  const raw = Array.isArray(voice.pronunciation)
    ? voice.pronunciation
    : Array.isArray(voice.pronunciation_rules)
      ? voice.pronunciation_rules
      : [];
  const out: DictionaryEntry[] = [];
  const voiceId = typeof voice.id === 'string' && voice.id ? voice.id : 'voice';
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i] as LegacyVoiceRule;
    if (!isRecord(row)) continue;
    const term = cleanTerm(row.term ?? row.word ?? row.from);
    const reading = cleanReading(row.reading ?? row.to ?? row.pinyin);
    if (!term || !reading) continue;
    const scriptRaw = typeof row.script === 'string' ? row.script : '';
    const script: DictionaryScript = scriptRaw === 'cmu' || scriptRaw === 'kana' || scriptRaw === 'text'
      ? scriptRaw
      : (/^[A-Za-z\s.]+$/.test(reading) && !/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/.test(reading) && /[A-Z]/.test(reading)
        ? 'cmu'
        : 'pinyin');
    const overrides: Partial<Record<DictionaryEngineId, DictionaryOverride>> = {};
    for (const engine of ['cosyvoice', 'index25'] as DictionaryEngineId[]) {
      if (script === 'text') overrides[engine] = { reading, script: 'text', mode: 'replace' };
      else if (dictionaryScripts(engine, 'annotation').includes(script)) {
        overrides[engine] = { reading, script, mode: 'annotation' };
      }
    }
    out.push({
      id: `legacy_voice_${voiceId}_${i}`,
      term,
      caseSensitive: false,
      priority: 0,
      overrides,
    });
  }
  return out;
}

export function dictionaryPreviewText(resolved: ResolvedDictionary): string {
  return resolved.finalText;
}

export function dictionaryApplicationSummary(app: DictionaryApplication): string {
  if (app.field === 'instruction') return `指令：${app.output}`;
  if (app.field === 'pronunciation') return `热词：${app.term} → ${app.reading}`;
  if (app.field === 'replace') {
    return app.textChanged
      ? `替换：${app.term} → ${app.output}`
      : `替换：${app.term} → ${app.reading}`;
  }
  return `${app.term} → ${app.output}`;
}

/** Terms that resolveDictionary can apply for one engine in the given scopes. */
export function dictionaryEngineTerms(
  engine: DictionaryEngineId,
  sources: DictionarySources = {},
): { term: string; caseSensitive: boolean }[] {
  const out: { term: string; caseSensitive: boolean }[] = [];
  const seen = new Set<string>();
  for (const scope of SCOPE_ORDER) {
    const rows = scope === 'project'
      ? (sources.project || [])
      : scope === 'global'
        ? (sources.global || [])
        : (sources.voice || []);
    for (const entry of sanitizeDictionaryEntries(rows)) {
      if (!entry.overrides[engine]) continue;
      const key = `${entry.caseSensitive ? 'c' : 'i'}:${entry.term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ term: entry.term, caseSensitive: entry.caseSensitive });
    }
  }
  return out.sort((a, b) => b.term.length - a.term.length);
}
