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
import { findTags, tagsFor } from '../../electron/cloud/markup';
import {
  getPolishProfile, normalizeLocalPolishEngine, normalizeVoxcpmMode, voxcpmStyleAllowed,
} from '../../electron/cloud/profiles';
import { INSTRUCT_CHIPS } from '../types';

/** The three knobs under the polish button, persisted as cosy-polish-opts. */
export interface PolishOpts {
  preserveWords: boolean;
  density: PolishDensity;
  extra: string;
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
}

/**
 * Build the IPC request. The closed set is a volc-only concept and follows the
 * current fidelity_boost switch; other engines always send false. Local
 * requests freeze which local model (and VoxCPM mode) the polish runs for.
 */
export function buildPolishRequest(s: PolishRequestSource, reqId: string): PolishRequest {
  const base: PolishRequest = {
    reqId,
    text: s.text,
    target: s.engine,
    preserveWords: s.opts.preserveWords,
    density: s.opts.density,
    extra: s.opts.extra.slice(0, POLISH_EXTRA_MAX),
    volcClosedSet: s.engine === 'volc' && s.volcParams.fidelityBoost === true,
  };
  if (s.engine === 'local') {
    const localEngine = normalizeLocalPolishEngine(s.localEngine);
    base.localEngine = localEngine;
    if (localEngine === 'voxcpm') base.voxcpmMode = normalizeVoxcpmMode(s.voxcpmMode);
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
export function acceptPatch(r: PolishOk, s: AcceptState, applySuggestions: boolean): AcceptResult {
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

  const out: Extract<AcceptResult, { ok: true }> = {
    ok: true,
    text: r.text,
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

/** A pair def owns two separate on-screen tokens: '<strong>' and '</strong>'. */
function pairTokens(tag: string): string[] {
  if (tag.startsWith('<')) {
    const m = /^<([A-Za-z]+)><\/\1>$/.exec(tag);
    if (m) return [`<${m[1]}>`, `</${m[1]}>`];
  }
  return [tag];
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