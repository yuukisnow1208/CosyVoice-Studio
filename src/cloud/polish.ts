// Task 9: pure renderer-side decisions for the AI polish panel.
//
// The store delegates here so the tricky parts (what a request carries, what
// "采用" is allowed to change, how the preview is split) can be tested without
// React, zustand or the Electron bridge. No store, no DOM, no fetch.
import type {
  PolishDensity,
  PolishOk,
  PolishRequest,
  TagDef,
  TtsEngineId,
  VolcParams,
} from '../../electron/cloud/contract';
import { POLISH_EXTRA_MAX } from '../../electron/cloud/contract';
import { MARKUP, findTags, tagsFor } from '../../electron/cloud/markup';
import {
  getPolishProfile, normalizeLocalPolishEngine, normalizeVoxcpmMode, voxcpmStyleAllowed,
} from '../../electron/cloud/profiles';
import { INSTRUCT_CHIPS } from '../types';
import type { DictionaryTermRef } from '../dictionaryRun';

/** The three knobs under the polish button, persisted as cosy-polish-opts. */
export interface PolishOpts {
  preserveWords: boolean;
  density: PolishDensity;
  extra: string;
}

export interface PolishProtectOptions {
  localEngine?: string;
  volcClosedSet?: boolean;
  dictionary?: DictionaryTermRef[];
}

export interface PolishRequestSource {
  text: string;
  engine: TtsEngineId;
  volcParams: VolcParams;
  opts: PolishOpts;
  /** target === 'local': the local model selected in the composer */
  localEngine?: string;
  /** target === 'local' & voxcpm: the synthesis mode selected in the composer */
  voxcpmMode?: string;
  /** dictionary entries whose matched words must stay intact */
  dictionary?: DictionaryTermRef[];
}

export type ProtectedKind = 'pronunciation' | 'ssml' | 'dictionary';

export interface ProtectedSpan {
  start: number;
  end: number;
  text: string;
  kind: ProtectedKind;
  term?: string;
}

export interface ProtectionResult {
  spans: ProtectedSpan[];
  terms: string[];
}

type GuardedPolishRequest = PolishRequest & {
  protectedTerms?: string[];
  protectedSpans?: { start: number; end: number; kind: ProtectedKind; text: string }[];
};

function pairTokens(tag: string): string[] {
  if (tag.startsWith('<')) {
    const m = /^<([A-Za-z]+)><\/\1>$/.exec(tag);
    if (m) return [`<${m[1]}>`, `</${m[1]}>`];
  }
  return [tag];
}

const KNOWN_MARKUP_TOKENS = new Set<string>([
  ...[MARKUP.local, MARKUP.volc, MARKUP.ali].flatMap((defs) =>
    defs.flatMap((d) => pairTokens(d.tag)),
  ),
  '<strong/>',
  '<laughter/>',
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function overlaps(spans: { start: number; end: number }[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

/**
 * Spans the polisher must not rewrite: pronunciation annotations, SSML /
 * non-vocabulary markup, phoneme brackets and dictionary hit words. Engine
 * vocabulary tags stay editable because the polisher is meant to insert and
 * adjust them.
 */
export function protectionForText(
  text: string,
  engine: TtsEngineId,
  opts: PolishProtectOptions = {},
): ProtectionResult {
  const protectedSpans: ProtectedSpan[] = [];
  const markupSpans: { start: number; end: number }[] = [];
  const angle = /<\/?[A-Za-z][^<>\n]*>|<[^<>\n|]{1,120}\|[^<>\n]{1,200}>/g;
  for (const m of text.matchAll(angle)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const end = start + raw.length;
    markupSpans.push({ start, end });
    if (/^<[^<>]*\|[^<>]*>$/.test(raw)) {
      protectedSpans.push({ start, end, text: raw, kind: 'pronunciation' });
    } else if (!KNOWN_MARKUP_TOKENS.has(raw)) {
      protectedSpans.push({ start, end, text: raw, kind: 'ssml' });
    }
  }
  const bracket = /\[[^\[\]\n]{1,40}\]/g;
  for (const m of text.matchAll(bracket)) {
    const raw = m[0];
    const start = m.index ?? 0;
    const end = start + raw.length;
    markupSpans.push({ start, end });
    if (!KNOWN_MARKUP_TOKENS.has(raw) && !overlaps(protectedSpans, start, end)) {
      protectedSpans.push({ start, end, text: raw, kind: 'pronunciation' });
    }
  }

  const seenTerms = new Set<string>();
  const terms = (opts.dictionary || [])
    .map((d) => ({ term: String(d.term || '').trim(), caseSensitive: d.caseSensitive === true }))
    .filter((d) => {
      if (!d.term) return false;
      const key = `${d.caseSensitive ? 'c' : 'i'}:${d.term}`;
      if (seenTerms.has(key)) return false;
      seenTerms.add(key);
      return true;
    })
    .sort((a, b) => b.term.length - a.term.length);

  for (const entry of terms) {
    const re = new RegExp(escapeRegExp(entry.term), entry.caseSensitive ? 'g' : 'gi');
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + (m[0]?.length ?? 0);
      if (end <= start) continue;
      if (overlaps(protectedSpans, start, end) || overlaps(markupSpans, start, end)) continue;
      protectedSpans.push({ start, end, text: text.slice(start, end), kind: 'dictionary', term: entry.term });
    }
  }

  protectedSpans.sort((a, b) => a.start - b.start || b.end - a.end);
  const unique: ProtectedSpan[] = [];
  for (const span of protectedSpans) {
    const prev = unique[unique.length - 1];
    if (prev && span.start < prev.end) continue;
    unique.push(span);
  }
  const protectedTerms = [...new Set(unique.map((s) => s.term || s.text))];
  return { spans: unique, terms: protectedTerms };
}

/**
 * Build the IPC request. The closed set is a volc-only concept and follows the
 * current fidelity_boost switch; other engines always send false. Local
 * requests freeze which local model (and VoxCPM mode) the polish runs for.
 */
export function buildPolishRequest(s: PolishRequestSource, reqId: string): PolishRequest {
  const closedSet = s.engine === 'volc' && s.volcParams.fidelityBoost === true;
  const base: GuardedPolishRequest = {
    reqId,
    text: s.text,
    target: s.engine,
    preserveWords: s.opts.preserveWords,
    density: s.opts.density,
    extra: s.opts.extra.slice(0, POLISH_EXTRA_MAX),
    volcClosedSet: closedSet,
  };
  if (s.engine === 'local') {
    const localEngine = normalizeLocalPolishEngine(s.localEngine);
    base.localEngine = localEngine;
    if (localEngine === 'voxcpm') base.voxcpmMode = normalizeVoxcpmMode(s.voxcpmMode);
  }
  const protection = protectionForText(s.text, s.engine, {
    localEngine: base.localEngine,
    volcClosedSet: closedSet,
    dictionary: s.dictionary,
  });
  if (protection.spans.length > 0) {
    base.protectedTerms = protection.terms;
    base.protectedSpans = protection.spans.map((span) => ({
      start: span.start, end: span.end, kind: span.kind, text: span.text,
    }));
  }
  return base;
}

export interface AcceptState {
  /** the text currently in the textarea */
  text: string;
  /** the text captured when the polish request started */
  source: string;
  engine: TtsEngineId;
  chips: string[];
  /** the engine selected in the composer now; when it no longer matches the
   *  run's frozen target, applying would write another engine's markup */
  currentEngine?: TtsEngineId;
  /** local model frozen when the polish started */
  localEngine?: string;
  /** local model selected now (only compared when engine === 'local') */
  currentLocalEngine?: string;
  /** VoxCPM mode frozen when the polish started */
  voxcpmMode?: string;
  /** VoxCPM mode selected now; a style is only applied if the current mode still accepts it */
  currentVoxcpmMode?: string;
  /** volc closed set frozen at polish start */
  closedSet?: boolean;
  /** dictionary terms frozen at polish start */
  dictionary?: DictionaryTermRef[];
}

export type AcceptResult =
  | {
    ok: true;
    text: string;
    undo: string;
    chips?: string[];
    customInstruct?: string;
    volcInstructions?: string;
    aliInstruction?: string;
    voxcpmStyle?: string;
  }
  | { ok: false; message: string };

const STALE_MESSAGE = '原文已修改，请重新润色';
const ENGINE_SWITCHED_MESSAGE = '引擎已切换，请重新润色';

function groupOf(label: string): string | undefined {
  return INSTRUCT_CHIPS.find((d) => d.label === label)?.group;
}

/** One suggested label per group, replacing that group's chip in place. */
function resolveChips(existing: string[], suggested: string[]): string[] | undefined {
  const defs = suggested
    .map((label) => INSTRUCT_CHIPS.find((d) => d.label === label))
    .filter((d): d is (typeof INSTRUCT_CHIPS)[number] => d !== undefined);
  if (defs.length === 0) return undefined;

  const next = [...existing];
  for (const def of defs) {
    const sameGroup: number[] = [];
    next.forEach((label, i) => { if (groupOf(label) === def.group) sameGroup.push(i); });
    if (sameGroup.length > 0) {
      // replace in place: untouched groups keep their position
      next[sameGroup[0]] = def.label;
      for (let k = sameGroup.length - 1; k >= 1; k -= 1) next.splice(sameGroup[k], 1);
    } else {
      next.push(def.label);
    }
  }
  return next;
}

/**
 * Turn a successful polish result into the state patch "采用" applies.
 *
 * The polish ran against `source` and for the engine captured at start. If the
 * textarea no longer holds it, or the header engine has been switched, the
 * result no longer describes what will be synthesized and must not be applied.
 * Suggestions reach the target engine's own field: local -> chips +
 * customInstruct, volc -> instructions, ali -> instruction.
 */
export function acceptPatch(
  r: PolishOk,
  s: AcceptState,
  applySuggestions: boolean,
  selectedIds?: string[],
): AcceptResult {
  if (s.currentEngine !== undefined && s.currentEngine !== s.engine) {
    return { ok: false, message: ENGINE_SWITCHED_MESSAGE };
  }
  const frozenLocal = normalizeLocalPolishEngine(s.localEngine);
  if (
    s.engine === 'local' &&
    s.currentLocalEngine !== undefined &&
    normalizeLocalPolishEngine(s.currentLocalEngine) !== frozenLocal
  ) {
    return { ok: false, message: ENGINE_SWITCHED_MESSAGE };
  }
  if (s.text !== s.source) return { ok: false, message: STALE_MESSAGE };

  const diff = polishDiff(s.source, r.text, s.engine, {
    localEngine: s.localEngine,
    volcClosedSet: s.closedSet,
    dictionary: s.dictionary,
  }, selectedIds);
  const out: Extract<AcceptResult, { ok: true }> = {
    ok: true,
    text: diff.acceptedText,
    undo: s.source,
  };
  if (!applySuggestions) return out;

  const profile = getPolishProfile(s.engine, s.localEngine);
  const instruction = r.instruction.trim();
  if (profile.instruction === 'custom') {
    if (instruction) out.customInstruct = instruction;
  } else if (profile.instruction === 'volc') {
    if (instruction) out.volcInstructions = instruction;
  } else if (profile.instruction === 'ali') {
    if (instruction) out.aliInstruction = instruction;
  } else if (profile.instruction === 'style') {
    const currentAllows = s.currentVoxcpmMode === undefined || voxcpmStyleAllowed(s.currentVoxcpmMode);
    if (instruction && voxcpmStyleAllowed(s.voxcpmMode) && currentAllows) {
      out.voxcpmStyle = instruction;
    }
  }
  if (profile.chips) {
    const chips = resolveChips(s.chips, r.chips);
    if (chips) out.chips = chips;
  }
  return out;
}

export interface PreviewSegment {
  text: string;
  /** present only when the token is part of the target engine's vocabulary */
  tag?: TagDef;
}

export type PolishDiffKind = 'replace' | 'insert' | 'delete';

export interface PolishDiffItem {
  id: string;
  kind: PolishDiffKind;
  before: string;
  after: string;
  /** protected content changed: the item is shown but cannot be applied */
  locked: boolean;
  reason?: string;
}

export interface PolishDiffResult {
  items: PolishDiffItem[];
  /** text after applying the selected (unlocked) items */
  acceptedText: string;
  protectedTouched: boolean;
}

interface DiffUnit {
  text: string;
  span?: ProtectedSpan;
}

interface DiffOp {
  type: 'equal' | 'delete' | 'insert';
  unit: DiffUnit;
}

function tokenizeDiff(text: string, spans: ProtectedSpan[]): DiffUnit[] {
  const units: DiffUnit[] = [];
  let pos = 0;
  for (const span of spans) {
    if (span.start > pos) {
      for (let i = pos; i < span.start;) {
        const cp = text.codePointAt(i) ?? 0;
        const ch = String.fromCodePoint(cp);
        units.push({ text: ch });
        i += ch.length;
      }
    }
    units.push({ text: text.slice(span.start, span.end), span });
    pos = span.end;
  }
  for (let i = pos; i < text.length;) {
    const cp = text.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(cp);
    units.push({ text: ch });
    i += ch.length;
  }
  return units;
}

const MYERS_MAX_D = 1200;

/** Myers diff with common prefix/suffix trimming; null when the edit is too large to preview. */
function diffUnits(a: DiffUnit[], b: DiffUnit[]): DiffOp[] | null {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix].text === b[prefix].text) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix].text === b[b.length - 1 - suffix].text
  ) suffix += 1;
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'equal', unit: a[i] });
  if (midA.length === 0) {
    for (const unit of midB) ops.push({ type: 'insert', unit });
  } else if (midB.length === 0) {
    for (const unit of midA) ops.push({ type: 'delete', unit });
  } else {
    const n = midA.length;
    const m = midB.length;
    const max = n + m;
    const limit = Math.min(max, MYERS_MAX_D);
    const offset = max + 1;
    const size = 2 * max + 3;
    const v = new Int32Array(size);
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= limit && !found; d += 1) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < n && y < m && midA[x].text === midB[y].text) {
          x += 1;
          y += 1;
        }
        v[offset + k] = x;
        if (x >= n && y >= m) {
          found = true;
          break;
        }
      }
    }
    if (!found) return null;
    const reversed: DiffOp[] = [];
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0; d -= 1) {
      const snap = trace[d];
      const k = x - y;
      let prevK: number;
      if (k === -d || (k !== d && snap[offset + k - 1] < snap[offset + k + 1])) {
        prevK = k + 1;
      } else {
        prevK = k - 1;
      }
      const prevX = snap[offset + prevK] ?? 0;
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        reversed.push({ type: 'equal', unit: midA[x - 1] });
        x -= 1;
        y -= 1;
      }
      if (d === 0) break;
      if (x === prevX) {
        reversed.push({ type: 'insert', unit: midB[y - 1] });
        y -= 1;
      } else {
        reversed.push({ type: 'delete', unit: midA[x - 1] });
        x -= 1;
      }
    }
    reversed.reverse();
    ops.push(...reversed);
  }
  for (let i = a.length - suffix; i < a.length; i += 1) ops.push({ type: 'equal', unit: a[i] });
  return ops;
}

const PROTECT_REASON: Record<ProtectedKind, string> = {
  pronunciation: '受保护：发音标注',
  ssml: '受保护：SSML 标签',
  dictionary: '受保护：词典词条',
};

function protectedReason(spans: ProtectedSpan[]): string | undefined {
  const kinds: ProtectedKind[] = [];
  for (const span of spans) {
    if (!kinds.includes(span.kind)) kinds.push(span.kind);
  }
  if (kinds.length === 0) return undefined;
  return kinds.map((kind) => PROTECT_REASON[kind]).join('、');
}

/**
 * Character-level diff with protected spans as atomic units. Protected source
 * content is never selectable; new pronunciation/SSML tokens are locked too,
 * while newly introduced dictionary words are ordinary allowed rewrites.
 */
export function polishDiff(
  source: string,
  polished: string,
  engine: TtsEngineId,
  opts: PolishProtectOptions = {},
  selectedIds?: string[],
): PolishDiffResult {
  const sourceProtection = protectionForText(source, engine, opts);
  const targetProtection = protectionForText(polished, engine, opts);
  const src = tokenizeDiff(source, sourceProtection.spans);
  const dst = tokenizeDiff(polished, targetProtection.spans);
  let ops = diffUnits(src, dst);
  let fallback = false;
  if (!ops) {
    fallback = true;
    ops = [
      ...src.map((unit): DiffOp => ({ type: 'delete', unit })),
      ...dst.map((unit): DiffOp => ({ type: 'insert', unit })),
    ];
  }

  const items: PolishDiffItem[] = [];
  const groupOfOp = new Int32Array(ops.length).fill(-1);
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      i += 1;
      continue;
    }
    const start = i;
    const deleted: DiffUnit[] = [];
    const inserted: DiffUnit[] = [];
    while (i < ops.length && ops[i].type !== 'equal') {
      if (ops[i].type === 'delete') deleted.push(ops[i].unit);
      else inserted.push(ops[i].unit);
      i += 1;
    }
    const before = deleted.map((u) => u.text).join('');
    const after = inserted.map((u) => u.text).join('');
    if (before.length === 0 && after.length === 0) continue;
    const sourceProtected = deleted.flatMap((u) => (u.span ? [u.span] : []));
    const newHardProtected = inserted
      .flatMap((u) => (u.span && u.span.kind !== 'dictionary' ? [u.span] : []));
    const reason = protectedReason([...sourceProtected, ...newHardProtected]);
    const locked = fallback
      ? sourceProtected.length > 0 || newHardProtected.length > 0
      : reason !== undefined;
    const id = `d${items.length}`;
    items.push({
      id,
      kind: deleted.length > 0 && inserted.length > 0 ? 'replace' : inserted.length > 0 ? 'insert' : 'delete',
      before,
      after,
      locked,
      ...(reason ? { reason } : {}),
    });
    for (let j = start; j < i; j += 1) groupOfOp[j] = items.length - 1;
  }

  const selected = selectedIds === undefined
    ? undefined
    : new Set(selectedIds);
  const applyItem = (index: number): boolean => {
    const item = items[index];
    if (!item || item.locked) return false;
    return selected ? selected.has(item.id) : true;
  };
  let acceptedText = '';
  for (let j = 0; j < ops.length; j += 1) {
    const op = ops[j];
    const group = groupOfOp[j];
    if (op.type === 'equal' || group < 0) {
      acceptedText += op.unit.text;
      continue;
    }
    const apply = applyItem(group);
    if (op.type === 'delete') {
      if (!apply) acceptedText += op.unit.text;
    } else if (apply) {
      acceptedText += op.unit.text;
    }
  }
  return {
    items,
    acceptedText,
    protectedTouched: items.some((item) => item.locked),
  };
}

/**
 * Split polished text for the read-only preview. Known tags of the target
 * engine become their own segment carrying the TagDef; unknown bracket text
 * ([1], [注], Markdown labels) stays an ordinary text segment.
 */
export function segmentsForPreview(
  text: string,
  engine: TtsEngineId,
  volcClosedSet: boolean,
  localEngine?: string,
): PreviewSegment[] {
  const known = new Map<string, TagDef>();
  for (const def of tagsFor(engine, { volcClosedSet, localEngine })) {
    for (const token of pairTokens(def.tag)) known.set(token, def);
  }

  const out: PreviewSegment[] = [];
  let last = 0;
  for (const found of findTags(text)) {
    if (found.index > last) out.push({ text: text.slice(last, found.index) });
    const tag = known.get(found.token);
    out.push(tag ? { text: found.token, tag } : { text: found.token });
    last = found.index + found.token.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}