import type { LocalEngineId, TtsEngineId, Voice } from './types';
import {
  applyResolvedDictionaryToCloudParams,
  dictionaryEngineTerms,
  legacyCloudDictionaryEntries,
  legacyVoiceDictionaryEntries,
  resolveDictionary,
  type DictionaryEngineId,
  type DictionaryEntry,
  type DictionarySources,
  type ResolvedDictionary,
} from './dictionary';

export interface DictionaryTermRef {
  term: string;
  caseSensitive?: boolean;
}

export interface DictionaryRunContext {
  global?: DictionaryEntry[];
  project?: DictionaryEntry[];
  voice?: Voice | null;
  /** effective params of the cloud engine being synthesized */
  cloudParams?: Record<string, any> | null;
}

/** Dictionary capable engines; gsv5/voxcpm have no pronunciation mapping. */
export function dictionaryTargetFor(
  engine: TtsEngineId,
  localEngine: LocalEngineId,
): DictionaryEngineId | null {
  if (engine === 'local') {
    return localEngine === 'cosyvoice' || localEngine === 'index25' ? localEngine : null;
  }
  return engine;
}

function sourcesFor(
  engine: TtsEngineId,
  target: DictionaryEngineId,
  ctx: DictionaryRunContext,
): DictionarySources {
  const voiceRows = legacyVoiceDictionaryEntries(ctx.voice);
  const cloudRows = engine === 'local' ? [] : legacyCloudDictionaryEntries(target, ctx.cloudParams);
  return {
    global: ctx.global || [],
    project: ctx.project || [],
    voice: [...voiceRows, ...cloudRows],
  };
}

export function resolveDictionaryForRun(
  text: string,
  engine: TtsEngineId,
  localEngine: LocalEngineId,
  ctx: DictionaryRunContext = {},
): ResolvedDictionary | null {
  const target = dictionaryTargetFor(engine, localEngine);
  if (!target) return null;
  return resolveDictionary(text, target, sourcesFor(engine, target, ctx));
}

export function dictionaryProtectionTerms(
  engine: TtsEngineId,
  localEngine: LocalEngineId,
  ctx: DictionaryRunContext = {},
): DictionaryTermRef[] {
  const target = dictionaryTargetFor(engine, localEngine);
  if (!target) return [];
  return dictionaryEngineTerms(target, sourcesFor(engine, target, ctx));
}

export function applyCloudDictionaryParams<T extends Record<string, any>>(
  engine: TtsEngineId,
  params: T,
  resolved: ResolvedDictionary | null,
): T {
  if (!resolved || engine === 'local') return params;
  return applyResolvedDictionaryToCloudParams(engine, params, resolved);
}
